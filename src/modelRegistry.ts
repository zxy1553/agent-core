/**
 * Model Registry -- provider-agnostic model metadata.
 *
 * This module owns all static model metadata (context windows, display names,
 * capabilities, env-var mappings) and can be queried WITHOUT initializing any
 * LLM provider.  It deliberately has NO dependency on `./llm` or `./llm/types`.
 *
 * Sources (highest to lowest priority):
 *   1. Config file (providers.*.models from config hierarchy)
 *   2. models.dev external data (community-maintained)
 *   3. Built-in registry (BUILTIN_MODEL_REGISTRY)
 *   4. Hardcoded defaults
 */

import type { ModelCapabilities } from './modalityValidation';
import { getModelsDevContextWindow, getModelsDevModel, getModelsDevPricing } from './models-dev';
import type { UsagePricing } from './usage';
import type { AgentCoreConfig } from './config';
import { getLogger } from './logger';

function log() { return getLogger().child('ModelRegistry'); }

// ---------------------------------------------------------------------------
// Per-provider environment variable mappings (connection info only)
// ---------------------------------------------------------------------------

/**
 * Describes which env vars a provider reads for auto-configuration.
 * NOTE: Model lists are NOT stored here -- they live in the config system.
 */
export interface ProviderEnvMapping {
  /** Provider identifier (matches the registry name) */
  provider: string;
  /** Human-readable label shown in the model picker, e.g. "Timi" or "Venus" */
  displayLabel: string;
  /** Env var name for the API key */
  apiKeyEnv: string;
  /** Env var name for the base URL */
  baseURLEnv: string;
  /** Env var name for the default model (optional) */
  modelEnv?: string;
  /** Fallback default model when the env var is unset */
  defaultModel: string;
}

export const PROVIDER_ENV_MAP: Record<string, ProviderEnvMapping> = {
  timi: {
    provider: 'timi',
    displayLabel: 'Timi',
    apiKeyEnv: 'TIMI_API_KEY',
    baseURLEnv: 'TIMI_BASE_URL',
    modelEnv: 'TIMI_MODEL',
    defaultModel: 'gpt-5.4-pro',
  },
  venus: {
    provider: 'venus',
    displayLabel: 'Venus',
    apiKeyEnv: 'VENUS_API_KEY',
    baseURLEnv: 'VENUS_BASE_URL',
    modelEnv: 'VENUS_MODEL',
    defaultModel: 'gpt-5.4',
  },
};

// ---------------------------------------------------------------------------
// Built-in model registry (fallback when config has no models)
// ---------------------------------------------------------------------------

/**
 * Describes a single model available on a provider.
 */
export interface ModelEntry {
  /** Model identifier sent in API requests (e.g. "gpt-5.4-pro") */
  model: string;
  /** Human-readable display name (e.g. "GPT-5.4 Pro") */
  displayName: string;
  /** Context window size in tokens (e.g. 200_000 for Claude Opus 4.6) */
  contextWindow: number;
  /** Maximum output tokens the model can generate (optional, for future use) */
  maxOutputTokens?: number;
}

/**
 * Describes one selectable model entry for display in a picker UI.
 */
export interface ModelDisplayEntry {
  /** The provider identifier (e.g. "timi", "venus") */
  provider: string;
  /** The model identifier sent in API requests (e.g. "gpt-5.4-pro") */
  model: string;
  /** Human-friendly display string, e.g. "gpt-5.4-pro(Timi)" */
  display: string;
  /** Whether the provider env vars are properly configured */
  configured: boolean;
  /** Whether this entry is the currently active one */
  active: boolean;
}

/**
 * Built-in model metadata, used ONLY as a fallback when config does not
 * define models for a provider.
 */
export const BUILTIN_MODEL_REGISTRY: Record<string, Record<string, ModelEntry>> = {
  timi: {
    'gpt-5.4-pro':                  { model: 'gpt-5.4-pro',                  displayName: 'GPT-5.4 Pro',                  contextWindow: 128_000 },
    'gpt-5.4':                      { model: 'gpt-5.4',                      displayName: 'GPT-5.4',                      contextWindow: 128_000 },
    'gemini-3.1-pro-preview':       { model: 'gemini-3.1-pro-preview',       displayName: 'Gemini 3.1 Pro Preview',       contextWindow: 1_048_576 },
    'gemini-3.1-pro-preview-bft':   { model: 'gemini-3.1-pro-preview-bft',   displayName: 'Gemini 3.1 Pro Preview BFT',   contextWindow: 1_048_576 },
    'gemini-2.5-pro':               { model: 'gemini-2.5-pro',               displayName: 'Gemini 2.5 Pro',               contextWindow: 1_048_576 },
  },
  venus: {
    'claude-opus-4-6':              { model: 'claude-opus-4-6',              displayName: 'Claude Opus 4.6',              contextWindow: 200_000 },
    'gpt-5.4':                      { model: 'gpt-5.4',                      displayName: 'GPT-5.4',                      contextWindow: 128_000 },
    'claude-opus-4-5-20251101':     { model: 'claude-opus-4-5-20251101',     displayName: 'Claude Opus 4.5',              contextWindow: 200_000 },
    'claude-sonnet-4-6':            { model: 'claude-sonnet-4-6',            displayName: 'Claude Sonnet 4.6',            contextWindow: 200_000 },
    'gemini-3.1-pro':               { model: 'gemini-3.1-pro',               displayName: 'Gemini 3.1 Pro',               contextWindow: 1_048_576 },
    'kimi-k2.5':                    { model: 'kimi-k2.5',                    displayName: 'Kimi K2.5',                    contextWindow: 128_000 },
    'glm-5':                        { model: 'glm-5',                        displayName: 'GLM-5',                        contextWindow: 128_000 },
  },
};

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Default model identifier (used when no provider-specific model is set) */
export const DEFAULT_MODEL = 'gpt-5.4-pro';

/** Default context window size (tokens) used when the model is not found. */
export const DEFAULT_CONTEXT_WINDOW = 128_000;

/** Default provider name */
export const DEFAULT_PROVIDER = 'timi';

/** API request timeout (5 minutes) */
export const API_TIMEOUT = 300_000;

// ---------------------------------------------------------------------------
// Model Capabilities Registry
// ---------------------------------------------------------------------------

/**
 * Built-in model capabilities for modality validation.
 * Maps model slug to its input modality support.
 */
export const BUILTIN_MODEL_CAPABILITIES: Record<string, ModelCapabilities> = {
  // GPT models (text + image)
  'gpt-5.4-pro': {
    id: 'gpt-5.4-pro',
    name: 'GPT-5.4 Pro',
    input: { text: true, image: true, audio: false, video: false, pdf: false },
  },
  'gpt-5.4': {
    id: 'gpt-5.4',
    name: 'GPT-5.4',
    input: { text: true, image: true, audio: false, video: false, pdf: false },
  },

  // Claude models (text + image + PDF)
  'claude-opus-4-6': {
    id: 'claude-opus-4-6',
    name: 'Claude Opus 4.6',
    input: { text: true, image: true, audio: false, video: false, pdf: true },
  },
  'claude-opus-4-5-20251101': {
    id: 'claude-opus-4-5-20251101',
    name: 'Claude Opus 4.5',
    input: { text: true, image: true, audio: false, video: false, pdf: true },
  },
  'claude-sonnet-4-6': {
    id: 'claude-sonnet-4-6',
    name: 'Claude Sonnet 4.6',
    input: { text: true, image: true, audio: false, video: false, pdf: true },
  },

  // Gemini models (text + image + audio + video + PDF)
  'gemini-3.1-pro-preview': {
    id: 'gemini-3.1-pro-preview',
    name: 'Gemini 3.1 Pro Preview',
    input: { text: true, image: true, audio: true, video: true, pdf: true },
  },
  'gemini-3.1-pro-preview-bft': {
    id: 'gemini-3.1-pro-preview-bft',
    name: 'Gemini 3.1 Pro Preview BFT',
    input: { text: true, image: true, audio: true, video: true, pdf: true },
  },
  'gemini-2.5-pro': {
    id: 'gemini-2.5-pro',
    name: 'Gemini 2.5 Pro',
    input: { text: true, image: true, audio: true, video: true, pdf: true },
  },
  'gemini-3.1-pro': {
    id: 'gemini-3.1-pro',
    name: 'Gemini 3.1 Pro',
    input: { text: true, image: true, audio: true, video: true, pdf: true },
  },

  // Other models (conservative: text + image)
  'kimi-k2.5': {
    id: 'kimi-k2.5',
    name: 'Kimi K2.5',
    input: { text: true, image: true, audio: false, video: false, pdf: false },
  },
  'glm-5': {
    id: 'glm-5',
    name: 'GLM-5',
    input: { text: true, image: true, audio: false, video: false, pdf: false },
  },
};

/**
 * Default model capabilities for unknown models.
 * Conservative: text + image only.
 */
export const DEFAULT_MODEL_CAPABILITIES: ModelCapabilities = {
  id: 'unknown',
  name: 'Unknown Model',
  input: { text: true, image: true, audio: false, video: false, pdf: false },
};

// ---------------------------------------------------------------------------
// Module-local config state
// ---------------------------------------------------------------------------

/** Cached reference to the app config (set via updateModelRegistryConfig) */
let cachedAppConfig: AgentCoreConfig | null = null;

/**
 * Update the cached app config for the model registry.
 * Called when config is loaded or reloaded at runtime.
 */
export function updateModelRegistryConfig(config: AgentCoreConfig): void {
  cachedAppConfig = config;
}

/**
 * Reset the cached app config (for testing only).
 */
export function resetModelRegistryConfig(): void {
  cachedAppConfig = null;
}

// ---------------------------------------------------------------------------
// Config-aware model helpers
// ---------------------------------------------------------------------------

/**
 * Get the resolved model list for a given provider.
 *
 * Priority:
 *   1. Config file (providers.xxx.models) -- if present, this is the source of truth
 *   2. Built-in registry (BUILTIN_MODEL_REGISTRY) -- fallback
 */
export function getResolvedModels(providerName: string): ModelEntry[] {
  // Try config first
  const providerConf = cachedAppConfig?.providers?.[providerName];
  if (providerConf?.models && Object.keys(providerConf.models).length > 0) {
    return Object.entries(providerConf.models).map(([slug, mc]) => ({
      model: slug,
      displayName: mc.name,
      contextWindow: mc.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
      maxOutputTokens: mc.maxOutputTokens,
    }));
  }

  // Fallback to built-in registry
  const builtinModels = BUILTIN_MODEL_REGISTRY[providerName];
  if (builtinModels) {
    return Object.values(builtinModels);
  }

  return [];
}

/**
 * Get the display label for a provider.
 * Config displayLabel > PROVIDER_ENV_MAP displayLabel > provider name.
 */
export function getProviderDisplayLabel(providerName: string): string {
  const configLabel = cachedAppConfig?.providers?.[providerName]?.displayLabel;
  if (configLabel) return configLabel;
  const mapping = PROVIDER_ENV_MAP[providerName];
  return mapping?.displayLabel ?? providerName;
}

/**
 * Get all known provider names (union of PROVIDER_ENV_MAP + config providers).
 */
export function getAllProviderNames(): string[] {
  const names = new Set<string>(Object.keys(PROVIDER_ENV_MAP));
  if (cachedAppConfig?.providers) {
    for (const name of Object.keys(cachedAppConfig.providers)) {
      names.add(name);
    }
  }
  return Array.from(names);
}

/**
 * Get the environment variable mapping for a provider.
 * Returns undefined if the provider has no known env mapping.
 */
export function getProviderEnvConfig(providerName: string): ProviderEnvMapping | undefined {
  return PROVIDER_ENV_MAP[providerName];
}

/**
 * Get all provider env mappings (for UI display / help text).
 */
export function getAllProviderEnvConfigs(): Record<string, ProviderEnvMapping> {
  return { ...PROVIDER_ENV_MAP };
}

// ---------------------------------------------------------------------------
// Model metadata lookup
// ---------------------------------------------------------------------------

/**
 * Look up the context window size for a given model slug.
 *
 * Resolution strategy (highest to lowest priority):
 *   1. Config models (providers.*.models from config hierarchy)
 *   2. models.dev external data
 *   3. Built-in registry (BUILTIN_MODEL_REGISTRY)
 *   4. DEFAULT_CONTEXT_WINDOW (128K)
 */
export function getModelContextWindow(modelSlug: string): number {
  // Priority 1: config models
  const configEntry = getConfigModelEntry(modelSlug);
  if (configEntry) return configEntry.contextWindow;

  // Priority 2: models.dev external data
  const modelsDevWindow = getModelsDevContextWindow(modelSlug);
  if (modelsDevWindow !== undefined) return modelsDevWindow;

  // Priority 3: built-in registry
  const builtinEntry = getBuiltinModelEntry(modelSlug);
  if (builtinEntry) return builtinEntry.contextWindow;

  // Priority 4: default fallback
  return DEFAULT_CONTEXT_WINDOW;
}

/**
 * Look up the full ModelEntry for a given model slug.
 * Returns undefined if no match is found.
 *
 * Resolution order: config models -> models.dev -> built-in registry.
 * Supports both exact and prefix matching (longest prefix wins).
 */
export function getModelEntry(modelSlug: string): ModelEntry | undefined {
  // Priority 1: config models
  const configEntry = getConfigModelEntry(modelSlug);
  if (configEntry) return configEntry;

  // Priority 2: models.dev external data
  const modelsDevModelData = getModelsDevModel(modelSlug);
  if (modelsDevModelData) {
    return {
      model: modelsDevModelData.id,
      displayName: modelsDevModelData.name,
      contextWindow: modelsDevModelData.limit.context,
      maxOutputTokens: modelsDevModelData.limit.output,
    };
  }

  // Priority 3: built-in registry
  return getBuiltinModelEntry(modelSlug);
}

/**
 * Look up pricing for a model slug.
 *
 * Resolution strategy:
 *   1. Config models (providers.*.models.*.pricing) -- future extension
 *   2. models.dev external data (community-maintained pricing)
 *   3. Built-in fallback pricing table
 *   4. undefined (no pricing available)
 *
 * Returns UsagePricing (per million token rates) or undefined.
 */
export function getModelPricing(modelSlug: string): UsagePricing | undefined {
  // Priority 1: models.dev (has real-time pricing data)
  const devPricing = getModelsDevPricing(modelSlug);
  if (devPricing) {
    return {
      input: devPricing.input,
      output: devPricing.output,
      cacheRead: devPricing.cacheRead,
      cacheWrite: devPricing.cacheWrite,
    };
  }

  // Priority 2: built-in fallback
  const fallback = BUILTIN_MODEL_PRICING[modelSlug];
  if (fallback) return fallback;

  // Prefix match on built-in pricing (longest wins)
  let bestMatch: UsagePricing | undefined;
  let bestLength = 0;
  for (const [key, pricing] of Object.entries(BUILTIN_MODEL_PRICING)) {
    if (modelSlug.startsWith(key) && key.length > bestLength) {
      bestMatch = pricing;
      bestLength = key.length;
    }
  }

  return bestMatch;
}

/**
 * Built-in fallback pricing table (per million tokens, USD).
 * Used when models.dev data is unavailable.
 * Prices are approximate and may lag behind actual provider pricing.
 */
const BUILTIN_MODEL_PRICING: Record<string, UsagePricing> = {
  // Claude models
  'claude-opus-4': { input: 15.0, output: 75.0, cacheRead: 1.5, cacheWrite: 18.75 },
  'claude-sonnet-4': { input: 3.0, output: 15.0, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-haiku-3': { input: 0.25, output: 1.25, cacheRead: 0.03, cacheWrite: 0.3 },

  // GPT models
  'gpt-5.4-pro': { input: 2.5, output: 10.0 },
  'gpt-5.4': { input: 5.0, output: 15.0 },
  'gpt-4o': { input: 2.5, output: 10.0, cacheRead: 1.25 },
  'gpt-4o-mini': { input: 0.15, output: 0.6, cacheRead: 0.075 },

  // Gemini models
  'gemini-3.1-pro': { input: 1.25, output: 10.0 },
  'gemini-2.5-pro': { input: 1.25, output: 10.0 },
  'gemini-2.5-flash': { input: 0.15, output: 0.6 },
};

// ---------------------------------------------------------------------------
// Internal lookup helpers (by source)
// ---------------------------------------------------------------------------

/**
 * Look up a ModelEntry from the config file (providers.*.models from config hierarchy).
 * Supports exact match then longest-prefix match.
 */
export function getConfigModelEntry(modelSlug: string): ModelEntry | undefined {
  const entries: ModelEntry[] = [];
  for (const providerName of getAllProviderNames()) {
    const providerConf = cachedAppConfig?.providers?.[providerName];
    if (providerConf?.models) {
      for (const [slug, mc] of Object.entries(providerConf.models)) {
        entries.push({
          model: slug,
          displayName: mc.name,
          contextWindow: mc.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
          maxOutputTokens: mc.maxOutputTokens,
        });
      }
    }
  }
  return findBestMatch(entries, modelSlug);
}

/**
 * Look up a ModelEntry from the built-in registry (BUILTIN_MODEL_REGISTRY).
 * Supports exact match then longest-prefix match.
 */
export function getBuiltinModelEntry(modelSlug: string): ModelEntry | undefined {
  const entries: ModelEntry[] = [];
  for (const models of Object.values(BUILTIN_MODEL_REGISTRY)) {
    for (const entry of Object.values(models)) {
      entries.push(entry);
    }
  }
  return findBestMatch(entries, modelSlug);
}

/**
 * Find best matching ModelEntry: exact match first, then longest prefix match.
 */
export function findBestMatch(entries: ModelEntry[], modelSlug: string): ModelEntry | undefined {
  // Exact match
  const exact = entries.find((e) => e.model === modelSlug);
  if (exact) return exact;

  // Prefix match (longest wins)
  let bestMatch: ModelEntry | undefined;
  for (const entry of entries) {
    if (modelSlug.startsWith(entry.model)) {
      if (!bestMatch || entry.model.length > bestMatch.model.length) {
        bestMatch = entry;
      }
    }
  }
  return bestMatch;
}

// ---------------------------------------------------------------------------
// Model Capabilities
// ---------------------------------------------------------------------------

/**
 * Look up model capabilities by model slug.
 *
 * Supports exact match, then longest-prefix match (e.g. "gpt-5.4-pro-20260301"
 * matches "gpt-5.4-pro"). Falls back to a default (text + image) for
 * completely unknown models.
 *
 * @param modelSlug - The model identifier to look up.
 * @returns ModelCapabilities (never undefined -- defaults for unknown models).
 */
export function getModelCapabilities(modelSlug: string): ModelCapabilities {
  // Exact match
  if (BUILTIN_MODEL_CAPABILITIES[modelSlug]) {
    return BUILTIN_MODEL_CAPABILITIES[modelSlug];
  }

  // Prefix match (longest wins)
  let bestMatch: ModelCapabilities | undefined;
  for (const [key, caps] of Object.entries(BUILTIN_MODEL_CAPABILITIES)) {
    if (modelSlug.startsWith(key)) {
      if (!bestMatch || key.length > bestMatch.id.length) {
        bestMatch = caps;
      }
    }
  }
  if (bestMatch) return bestMatch;

  // Default fallback
  return { ...DEFAULT_MODEL_CAPABILITIES, id: modelSlug, name: modelSlug };
}

// ---------------------------------------------------------------------------
// Model display helpers
// ---------------------------------------------------------------------------

/**
 * Build the display string for a model+provider pair.
 * Format: "model(Label)"  e.g. "gpt-5.4-pro(Timi)"
 */
export function formatModelDisplay(model: string, providerName: string): string {
  const label = getProviderDisplayLabel(providerName);
  return `${model}(${label})`;
}

/**
 * Get a list of all selectable models for display in a picker UI.
 *
 * Accepts an optional `providerNames` parameter. If not provided, uses
 * `getAllProviderNames()` (config + PROVIDER_ENV_MAP only, no provider init).
 */
export function getModelDisplayList(providerNames?: string[]): ModelDisplayEntry[] {
  const providers = providerNames ?? getAllProviderNames();
  const entries: ModelDisplayEntry[] = [];

  for (const providerName of providers) {
    const models = getResolvedModels(providerName);
    for (const modelEntry of models) {
      entries.push({
        provider: providerName,
        model: modelEntry.model,
        display: formatModelDisplay(modelEntry.model, providerName),
        configured: false, // caller can enrich with provider status
        active: false,     // caller can enrich with active model info
      });
    }
  }

  return entries;
}
