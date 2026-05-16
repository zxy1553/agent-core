/**
 * Models.dev Integration -- External model metadata source.
 *
 * Fetches model metadata (context window, output limits, capabilities) from
 * the community-maintained models.dev API (https://models.dev/api.json).
 *
 * Architecture (opresponseszed for fast startup):
 *   1. **Primary: Built-in snapshot** (src/models-snapshot.json) -- generated at build time
 *   2. Fallback: Local cache file (~/.agent-core/cache/models.json)
 *   3. Background refresh from models.dev API (non-blocking, hourly, optional)
 *   4. User config (agent-core.json providers.*.models) always takes priority
 *
 * The built-in snapshot eliminates startup latency -- no network request needed.
 * Background refresh updates the cache for future runs but never blocks startup.
 *
 * To regenerate the snapshot:
 *   npx ts-node scripts/generate-models-snapshot.ts
 *
 * Reference: opencode/packages/opencode/src/provider/models.ts
 */

import { z } from 'zod';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { getLogger } from './logger';

// Built-in snapshot (generated at build time)
// Falls back to empty object if not yet generated
let builtinSnapshot: ModelsDevData | null = null;
let builtinSnapshotGeneratedAt: number | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const snapshot = require('./models-snapshot.json');
  builtinSnapshot = snapshot.data ?? snapshot;
  const generatedAt = snapshot?._meta?.generatedAt;
  if (typeof generatedAt === 'string') {
    const parsed = Date.parse(generatedAt);
    if (Number.isFinite(parsed)) {
      builtinSnapshotGeneratedAt = parsed;
    }
  }
} catch {
  // Snapshot not generated yet -- will use cache or fetch
}


function log() { return getLogger().child('ModelsDev'); }

// ============================================================================
// Configuration
// ============================================================================

/** Default models.dev API URL. Override via AGENT_CORE_MODELS_URL env var. */
const MODELS_DEV_URL = process.env.AGENT_CORE_MODELS_URL || 'https://models.dev';

/** Local cache directory under the user's home. */
const CACHE_DIR = path.join(os.homedir(), '.agent-core', 'cache');

/** Local cache file path. */
const CACHE_FILE = path.join(CACHE_DIR, 'models.json');

/** Refresh interval: 1 hour (in milliseconds). */
const REFRESH_INTERVAL_MS = 60 * 60 * 1000;

/** Fetch timeout: 10 seconds. */
const FETCH_TIMEOUT_MS = 10_000;

/** Set to true via AGENT_CORE_DISABLE_MODELS_FETCH env var to skip network fetch. */
const DISABLE_FETCH = process.env.AGENT_CORE_DISABLE_MODELS_FETCH === '1'
  || process.env.AGENT_CORE_DISABLE_MODELS_FETCH === 'true';

// ============================================================================
// Zod schemas (matching models.dev API format)
// ============================================================================

/**
 * Schema for a single model entry from models.dev.
 * We only validate the fields we actually use; the rest is passed through.
 */
export const ModelsDevModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  family: z.string().optional(),
  release_date: z.string().optional(),
  reasoning: z.boolean().optional(),
  tool_call: z.boolean().optional(),
  limit: z.object({
    context: z.number(),
    input: z.number().optional(),
    output: z.number(),
  }),
  cost: z.object({
    input: z.number(),
    output: z.number(),
    cache_read: z.number().optional(),
    cache_write: z.number().optional(),
  }).optional(),
}).passthrough();

export type ModelsDevModel = z.infer<typeof ModelsDevModelSchema>;

/**
 * Schema for a provider entry from models.dev.
 */
export const ModelsDevProviderSchema = z.object({
  id: z.string(),
  name: z.string(),
  env: z.array(z.string()).optional(),
  api: z.string().optional(),
  npm: z.string().optional(),
  models: z.record(z.string(), ModelsDevModelSchema),
}).passthrough();

export type ModelsDevProvider = z.infer<typeof ModelsDevProviderSchema>;

/**
 * The top-level models.dev response: a map of provider ID -> Provider.
 */
export type ModelsDevData = Record<string, ModelsDevProvider>;

// ============================================================================
// State
// ============================================================================

/** Cached models.dev data (null = not loaded yet). */
let cachedData: ModelsDevData | null = null;

/** Whether the initial load has been attempted. */
let loadAttempted = false;

/** Refresh timer handle (for cleanup). */
let refreshTimer: ReturnType<typeof setInterval> | null = null;

// ============================================================================
// File I/O helpers
// ============================================================================

/**
 * Ensure the cache directory exists.
 */
function ensureCacheDir(): void {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  } catch {
    // Ignore -- will fail gracefully on read/write
  }
}

/**
 * Read the local cache file. Returns null if missing or invalid.
 */
function readCacheFile(): ModelsDevData | null {
  try {
    if (!fs.existsSync(CACHE_FILE)) return null;
    const raw = fs.readFileSync(CACHE_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null) {
      return parsed as ModelsDevData;
    }
    return null;
  } catch (err) {
    log().debug('Failed to read models cache file', { error: String(err) });
    return null;
  }
}

/**
 * Write data to the local cache file.
 */
function writeCacheFile(data: string): void {
  try {
    ensureCacheDir();
    fs.writeFileSync(CACHE_FILE, data, 'utf-8');
    log().debug('Models cache written', { path: CACHE_FILE });
  } catch (err) {
    log().debug('Failed to write models cache file', { error: String(err) });
  }
}

function getCacheFileTimestamp(): number | null {
  try {
    if (!fs.existsSync(CACHE_FILE)) return null;
    return fs.statSync(CACHE_FILE).mtimeMs;
  } catch (err) {
    log().debug('Failed to stat models cache file', { error: String(err) });
    return null;
  }
}

function getNewestKnownDataTimestamp(): number | null {
  const candidates = [builtinSnapshotGeneratedAt, getCacheFileTimestamp()]
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (candidates.length === 0) return null;
  return Math.max(...candidates);
}

function shouldRefreshImmediately(now = Date.now()): boolean {
  const newestKnownTimestamp = getNewestKnownDataTimestamp();
  if (!newestKnownTimestamp) return true;
  return now - newestKnownTimestamp >= REFRESH_INTERVAL_MS;
}


// ============================================================================
// Network fetch
// ============================================================================

/**
 * Fetch the latest model data from models.dev API.
 * Returns the raw JSON string on success, null on failure.
 * Non-blocking -- errors are logged and swallowed.
 */
async function fetchModelsDevApi(): Promise<string | null> {
  if (DISABLE_FETCH) {
    log().debug('Models.dev fetch disabled via AGENT_CORE_DISABLE_MODELS_FETCH');
    return null;
  }

  const url = `${MODELS_DEV_URL}/api.json`;
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': 'agent-core/1.0' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (!response.ok) {
      log().warn('Models.dev API returned non-OK status', {
        status: response.status,
        statusText: response.statusText,
      });
      return null;
    }

    const text = await response.text();
    log().debug('Models.dev API fetched successfully', { bytes: text.length });
    return text;
  } catch (err) {
    log().debug('Failed to fetch models.dev API', { error: String(err) });
    return null;
  }
}

// ============================================================================
// Data loading (lazy, non-blocking)
// ============================================================================

/**
 * Load models.dev data. Resolution order:
 *   1. Built-in snapshot (src/models-snapshot.json) -- fastest, no I/O
 *   2. Local cache file (~/.agent-core/cache/models.json)
 *   3. null (caller falls back to built-in registry)
 *
 * This function is synchronous and fast -- it prefers the bundled snapshot.
 * Network fetch happens asynchronously via refresh() and never blocks.
 */
function loadData(): ModelsDevData | null {
  if (cachedData) return cachedData;

  // 1. Try built-in snapshot first (fastest -- no disk I/O)
  if (builtinSnapshot && Object.keys(builtinSnapshot).length > 0) {
    cachedData = builtinSnapshot;
    log().debug('Models data loaded from built-in snapshot', {
      providerCount: Object.keys(builtinSnapshot).length,
    });
    return cachedData;
  }

  // 2. Fall back to disk cache
  const fromCache = readCacheFile();
  if (fromCache) {
    cachedData = fromCache;
    log().debug('Models data loaded from cache', {
      providerCount: Object.keys(fromCache).length,
    });
    return cachedData;
  }

  return null;
}

/**
 * Refresh models.dev data from the network.
 * Updates both in-memory cache and disk cache.
 * Non-blocking -- errors are logged and swallowed.
 */
export async function refreshModelsDev(): Promise<void> {
  const jsonText = await fetchModelsDevApi();
  if (!jsonText) return;

  try {
    const parsed = JSON.parse(jsonText);
    if (typeof parsed === 'object' && parsed !== null) {
      cachedData = parsed as ModelsDevData;
      writeCacheFile(jsonText);
      log().info('Models.dev data refreshed', {
        providerCount: Object.keys(cachedData).length,
      });
    }
  } catch (err) {
    log().warn('Failed to parse models.dev response', { error: String(err) });
  }
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Get the current models.dev data.
 * Returns null if not yet loaded (caller should fall back to built-in registry).
 *
 * This is a synchronous, non-blocking call -- it reads from memory or disk
 * cache only. Use initModelsDev() to trigger background network fetch.
 */
export function getModelsDevData(): ModelsDevData | null {
  if (!loadAttempted) {
    loadAttempted = true;
    loadData();
  }
  return cachedData;
}

/**
 * Look up a model's context window from models.dev data.
 *
 * @param modelSlug - The model identifier (e.g. "claude-opus-4", "gpt-4o")
 * @returns The context window size in tokens, or undefined if not found.
 */
export function getModelsDevContextWindow(modelSlug: string): number | undefined {
  const data = getModelsDevData();
  if (!data) return undefined;

  // Search across all providers
  for (const provider of Object.values(data)) {
    if (!provider.models) continue;

    // Exact match
    const exactModel = provider.models[modelSlug];
    if (exactModel?.limit?.context) {
      return exactModel.limit.context;
    }
  }

  // Prefix match (longest wins) -- handles versioned model slugs
  // e.g. "claude-opus-4-20250101" matches "claude-opus-4"
  let bestMatch: { slug: string; context: number } | null = null;
  for (const provider of Object.values(data)) {
    if (!provider.models) continue;
    for (const [slug, model] of Object.entries(provider.models)) {
      if (modelSlug.startsWith(slug) && model.limit?.context) {
        if (!bestMatch || slug.length > bestMatch.slug.length) {
          bestMatch = { slug, context: model.limit.context };
        }
      }
    }
  }

  return bestMatch?.context;
}

/**
 * Look up a model's max output tokens from models.dev data.
 *
 * @param modelSlug - The model identifier
 * @returns The max output tokens, or undefined if not found.
 */
export function getModelsDevOutputLimit(modelSlug: string): number | undefined {
  const data = getModelsDevData();
  if (!data) return undefined;

  for (const provider of Object.values(data)) {
    if (!provider.models) continue;
    const model = provider.models[modelSlug];
    if (model?.limit?.output) {
      return model.limit.output;
    }
  }

  return undefined;
}

/**
 * Look up a model's pricing from models.dev data.
 *
 * models.dev stores cost as USD per million tokens:
 *   { input: number, output: number, cache_read?: number, cache_write?: number }
 *
 * @param modelSlug - The model identifier
 * @returns Pricing in per-million-token rates, or undefined if not found.
 */
export function getModelsDevPricing(modelSlug: string): { input: number; output: number; cacheRead?: number; cacheWrite?: number } | undefined {
  const model = getModelsDevModel(modelSlug);
  if (!model?.cost) return undefined;

  return {
    input: model.cost.input,
    output: model.cost.output,
    cacheRead: model.cost.cache_read,
    cacheWrite: model.cost.cache_write,
  };
}

/**
 * Look up a model's full metadata from models.dev data.
 *
 * @param modelSlug - The model identifier
 * @returns The model metadata, or undefined if not found.
 */
export function getModelsDevModel(modelSlug: string): ModelsDevModel | undefined {
  const data = getModelsDevData();
  if (!data) return undefined;

  for (const provider of Object.values(data)) {
    if (!provider.models) continue;

    // Exact match first
    const exact = provider.models[modelSlug];
    if (exact) return exact;
  }

  // Prefix match (longest wins)
  let bestMatch: ModelsDevModel | undefined;
  let bestLength = 0;
  for (const provider of Object.values(data)) {
    if (!provider.models) continue;
    for (const [slug, model] of Object.entries(provider.models)) {
      if (modelSlug.startsWith(slug) && slug.length > bestLength) {
        bestMatch = model;
        bestLength = slug.length;
      }
    }
  }

  return bestMatch;
}

/**
 * Initialize the models.dev background refresh.
 *
 * Call this once at application startup. It:
 *   1. Triggers an immediate background fetch (non-blocking)
 *   2. Sets up hourly refresh interval
 *
 * Safe to call multiple times -- subsequent calls are no-ops.
 */
export function initModelsDev(): void {
  // Load from cache immediately (sync)
  if (!loadAttempted) {
    loadAttempted = true;
    loadData();
  }

  // Start background refresh if not already running
  if (!refreshTimer && !DISABLE_FETCH) {
    const shouldRefreshNow = shouldRefreshImmediately();

    if (shouldRefreshNow) {
      // Immediate async refresh only when local data is stale or absent.
      refreshModelsDev().catch(() => {
        // Errors already logged inside refreshModelsDev
      });
    } else {
      log().debug('Skipping immediate models.dev refresh; local data is still fresh', {
        intervalMs: REFRESH_INTERVAL_MS,
      });
    }

    // Periodic refresh
    refreshTimer = setInterval(() => {
      refreshModelsDev().catch(() => {});
    }, REFRESH_INTERVAL_MS);

    // Don't hold the process open for this timer
    if (refreshTimer && typeof refreshTimer === 'object' && 'unref' in refreshTimer) {
      refreshTimer.unref();
    }

    log().debug('Models.dev background refresh initialized', {
      intervalMs: REFRESH_INTERVAL_MS,
      disabled: DISABLE_FETCH,
      immediateRefresh: shouldRefreshNow,
    });
  }
}


/**
 * Stop the background refresh timer.
 * Primarily for testing and cleanup.
 */
export function stopModelsDevRefresh(): void {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
}

/**
 * Reset all models.dev state (for testing).
 */
export function resetModelsDev(): void {
  stopModelsDevRefresh();
  cachedData = null;
  loadAttempted = false;
}
