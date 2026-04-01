/**
 * Client module -- LLM provider initialization and access.
 *
 * Supports multiple LLM providers (timi, venus, ...) selected via the
 * LLM_PROVIDER environment variable.  Each provider resolves its own
 * env vars (API key, base URL, model).
 *
 * Provider selection priority:
 *   1. Explicit `providerName` argument to initializeClient()
 *   2. LLM_PROVIDER env var
 *   3. Fallback to 'timi'
 *
 * Model list priority:
 *   1. Config file (providers.xxx.models from ~/.agent-core/config.json or agent-core.json)
 *   2. Built-in model registry (BUILTIN_MODEL_REGISTRY, fallback only)
 */
import type { LLMProvider, LLMProviderConfig } from './llm';
import { createProvider, listProviders } from './llm';
import type { ClientConfig } from './types';
import { getLogger } from './logger';
import type { AgentCoreConfig } from './config';
import { getModelsDevContextWindow, getModelsDevModel } from './models-dev';

function log() { return getLogger(); }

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

const PROVIDER_ENV_MAP: Record<string, ProviderEnvMapping> = {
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
 * Built-in model metadata, used ONLY as a fallback when config does not
 * define models for a provider. This keeps the system functional even
 * without a config file. Keyed by provider -> model slug -> metadata.
 *
 * To add a new model, users should add it to ~/.agent-core/config.json
 * (or agent-core.json) instead of editing this code.
 */
const BUILTIN_MODEL_REGISTRY: Record<string, Record<string, ModelEntry>> = {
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

/**
 * Default model identifier (used when no provider-specific model is set)
 */
export const DEFAULT_MODEL = 'gpt-5.4-pro';

/**
 * Default context window size (tokens) used when the model is not found
 * in the registry. Conservative fallback -- does not penalize known models.
 */
export const DEFAULT_CONTEXT_WINDOW = 128_000;

/**
 * Default provider name
 */
export const DEFAULT_PROVIDER = 'timi';

/**
 * API request timeout (5 minutes)
 */
export const API_TIMEOUT = 300_000;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/** Stored provider instance */
let providerInstance: LLMProvider | null = null;

/** Flag to track if the client has been initialized */
let isInitialized = false;

/** Stored provider config (for re-creation or inspection) */
let storedConfig: LLMProviderConfig | null = null;

/** Active provider name */
let activeProviderName: string | null = null;

/** Cached reference to the app config (set during ensureClientInitialized) */
let cachedAppConfig: AgentCoreConfig | null = null;

// ---------------------------------------------------------------------------
// Config-aware model helpers
// ---------------------------------------------------------------------------

/**
 * Get the resolved model list for a given provider.
 *
 * Priority:
 *   1. Config file (providers.xxx.models) -- if present, this is the source of truth
 *   2. Built-in registry (BUILTIN_MODEL_REGISTRY) -- fallback
 *
 * Returns an array of ModelEntry objects.
 */
function getResolvedModels(providerName: string): ModelEntry[] {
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
function getProviderDisplayLabel(providerName: string): string {
  const configLabel = cachedAppConfig?.providers?.[providerName]?.displayLabel;
  if (configLabel) return configLabel;
  const mapping = PROVIDER_ENV_MAP[providerName];
  return mapping?.displayLabel ?? providerName;
}

/**
 * Get all known provider names (union of PROVIDER_ENV_MAP + config providers).
 */
function getAllProviderNames(): string[] {
  const names = new Set<string>(Object.keys(PROVIDER_ENV_MAP));
  if (cachedAppConfig?.providers) {
    for (const name of Object.keys(cachedAppConfig.providers)) {
      names.add(name);
    }
  }
  return Array.from(names);
}

// ---------------------------------------------------------------------------
// Provider discovery
// ---------------------------------------------------------------------------

/**
 * Get the list of all registered provider names.
 */
export function getAvailableProviders(): string[] {
  return listProviders();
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

/**
 * Check which providers have their required env vars configured.
 * Returns an array of { provider, configured, missingVars }.
 */
export function getProviderStatus(): Array<{
  provider: string;
  configured: boolean;
  missingVars: string[];
}> {
  const providerNames = getAllProviderNames();
  return providerNames.map((providerName) => {
    // Check if config has apiKey for this provider
    const configApiKey = cachedAppConfig?.providers?.[providerName]?.apiKey;
    if (configApiKey) {
      return { provider: providerName, configured: true, missingVars: [] };
    }

    // Fall back to env var check
    const mapping = PROVIDER_ENV_MAP[providerName];
    if (!mapping) {
      return { provider: providerName, configured: false, missingVars: ['apiKey'] };
    }
    const missingVars: string[] = [];
    if (!process.env[mapping.apiKeyEnv]) {
      missingVars.push(mapping.apiKeyEnv);
    }
    if (!process.env[mapping.baseURLEnv]) {
      missingVars.push(mapping.baseURLEnv);
    }
    return {
      provider: providerName,
      configured: missingVars.length === 0,
      missingVars,
    };
  });
}

/**
 * Get the name of the currently active provider.
 * Returns null if not initialized.
 */
export function getActiveProviderName(): string | null {
  return activeProviderName;
}

// ---------------------------------------------------------------------------
// Model display helpers
// ---------------------------------------------------------------------------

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
 * Build the display string for a model+provider pair.
 * Format: "model(Label)"  e.g. "gpt-5.4-pro(Timi)"
 */
export function formatModelDisplay(model: string, providerName: string): string {
  const label = getProviderDisplayLabel(providerName);
  return `${model}(${label})`;
}

/**
 * Get the display string for the currently active model.
 * Returns null if not initialized.
 */
export function getActiveModelDisplay(): string | null {
  if (!activeProviderName || !storedConfig) return null;
  return formatModelDisplay(storedConfig.model, activeProviderName);
}

/**
 * Get a list of all selectable models for display in a picker UI.
 * Each entry includes a human-friendly display string like "gpt-5.4-pro(Timi)".
 *
 * Model list is resolved from config first, falling back to the built-in
 * registry. The active model is the one matching both the active provider
 * and the current storedConfig.model.
 */
export function getModelDisplayList(): ModelDisplayEntry[] {
  const statuses = getProviderStatus();
  const statusMap = new Map(statuses.map((s) => [s.provider, s]));
  const entries: ModelDisplayEntry[] = [];

  for (const providerName of getAllProviderNames()) {
    const status = statusMap.get(providerName);
    const configured = status?.configured ?? false;
    const currentModel = storedConfig?.model ?? '';
    const models = getResolvedModels(providerName);

    for (const modelEntry of models) {
      const active = providerName === activeProviderName
        && modelEntry.model === currentModel;
      entries.push({
        provider: providerName,
        model: modelEntry.model,
        display: formatModelDisplay(modelEntry.model, providerName),
        configured,
        active,
      });
    }
  }

  return entries;
}

// ---------------------------------------------------------------------------
// Resolve provider config from environment
// ---------------------------------------------------------------------------

/**
 * Resolve ClientConfig from environment variables for a given provider.
 * Returns null if required env vars (API key) are missing.
 */
function resolveEnvConfig(providerName: string): ClientConfig | null {
  const mapping = PROVIDER_ENV_MAP[providerName];

  if (!mapping) {
    // Unknown provider -- caller must supply config explicitly
    return null;
  }

  const apiKey = process.env[mapping.apiKeyEnv];
  if (!apiKey) return null;

  const baseURL = process.env[mapping.baseURLEnv] || '';
  const model = (mapping.modelEnv && process.env[mapping.modelEnv]) || mapping.defaultModel;

  return { apiKey, baseURL, model };
}

/**
 * Determine the provider name from environment or fallback.
 */
function resolveProviderName(): string {
  return process.env.LLM_PROVIDER || DEFAULT_PROVIDER;
}

// ---------------------------------------------------------------------------
// Initialization
// ---------------------------------------------------------------------------

/**
 * Initialize the LLM provider.
 *
 * @param config - Client configuration (apiKey, baseURL, model)
 * @param providerName - Which provider backend to use.
 *   Resolution order: explicit arg > LLM_PROVIDER env var > 'timi'
 */
export function initializeClient(
  config: ClientConfig,
  providerName?: string,
): void {
  if (isInitialized) {
    log().debug('Already initialized, skipping...');
    return;
  }

  const effectiveProvider = providerName || resolveProviderName();
  const mapping = PROVIDER_ENV_MAP[effectiveProvider];
  const defaultModel = mapping?.defaultModel ?? DEFAULT_MODEL;

  const providerConfig: LLMProviderConfig = {
    apiKey: config.apiKey,
    baseURL: config.baseURL || '',
    model: config.model || defaultModel,
    timeout: API_TIMEOUT,
    defaultHeaders: {
      'Content-Type': 'application/json',
    },
  };

  providerInstance = createProvider(effectiveProvider, providerConfig);
  storedConfig = providerConfig;
  activeProviderName = effectiveProvider;
  isInitialized = true;

  log().info(`Initialized with provider "${effectiveProvider}", model "${providerConfig.model}"`);
}

/**
 * Check if client is initialized
 */
export function isClientInitialized(): boolean {
  return isInitialized;
}

/**
 * Get the current LLM provider instance.
 * @throws Error if not initialized
 */
export function getProvider(): LLMProvider {
  if (!isInitialized || !providerInstance) {
    throw new Error(
      'LLM provider not initialized. Call initializeClient() first.',
    );
  }
  return providerInstance;
}

/**
 * Get the stored provider config.
 * @throws Error if not initialized
 */
export function getProviderConfig(): LLMProviderConfig {
  if (!storedConfig) {
    throw new Error(
      'LLM provider not initialized. Call initializeClient() first.',
    );
  }
  return storedConfig;
}

/**
 * Ensure client is initialized, auto-initialize from config or environment.
 *
 * Resolution order:
 *   1. If already initialized, return immediately.
 *   2. If AgentCoreConfig is provided (from the config system), use its
 *      provider/providers settings.
 *   3. Fall back to legacy env var resolution (LLM_PROVIDER, *_API_KEY, etc.).
 *
 * @param appConfig - Optional resolved AgentCoreConfig from the config system.
 * @throws Error if no provider config can be resolved.
 */
export function ensureClientInitialized(appConfig?: AgentCoreConfig): void {
  if (isInitialized) return;

  // Cache the app config so model helpers can use it
  if (appConfig) {
    cachedAppConfig = appConfig;
  }

  // --- Try config-based initialization first ---
  if (appConfig) {
    const configProvider = appConfig.provider;
    if (configProvider && appConfig.providers?.[configProvider]) {
      const providerConf = appConfig.providers[configProvider];
      if (providerConf?.apiKey) {
        const clientConf: ClientConfig = {
          apiKey: providerConf.apiKey,
          baseURL: providerConf.baseURL || '',
          model: appConfig.model || providerConf.model,
        };
        initializeClient(clientConf, configProvider);
        return;
      }
    }
  }

  // --- Legacy env var resolution ---
  const providerName = resolveProviderName();
  const config = resolveEnvConfig(providerName);

  if (!config) {
    const mapping = PROVIDER_ENV_MAP[providerName];
    const keyEnv = mapping?.apiKeyEnv ?? `${providerName.toUpperCase()}_API_KEY`;
    throw new Error(
      `[AgentCore] No provider configuration found. ` +
      `Set up config (agent-core.json or ~/.agent-core/config.json), or set ${keyEnv} in your environment. ` +
      `Available providers: ${listProviders().join(', ')}.`,
    );
  }

  initializeClient(config, providerName);
}

/**
 * Switch to a different provider at runtime.
 *
 * Tears down the current provider and initializes a new one.
 * If config is not provided, resolves from environment variables.
 *
 * @param providerName - The provider to switch to.
 * @param config - Optional explicit config. If omitted, reads from env vars.
 * @throws Error if the provider's env vars are not configured and no config is given.
 */
export function switchProvider(providerName: string, config?: ClientConfig): void {
  // Tear down current state
  cleanupClient();

  if (config) {
    initializeClient(config, providerName);
  } else {
    const envConfig = resolveEnvConfig(providerName);
    if (!envConfig) {
      const mapping = PROVIDER_ENV_MAP[providerName];
      const keyEnv = mapping?.apiKeyEnv ?? `${providerName.toUpperCase()}_API_KEY`;
      throw new Error(
        `[AgentCore] Cannot switch to provider "${providerName}": ` +
        `${keyEnv} environment variable is not set.`,
      );
    }
    initializeClient(envConfig, providerName);
  }
}

/**
 * Switch to a different model on the same (or different) provider.
 *
 * If the target provider is the same as the current one, only the model
 * is changed without tearing down the HTTP client. If the provider
 * differs, a full provider switch is performed.
 *
 * @param providerName - The provider that hosts the target model.
 * @param model - The model identifier to switch to.
 */
export function switchModel(providerName: string, model: string): void {
  if (providerName === activeProviderName && storedConfig) {
    // Same provider -- just update the model in config
    storedConfig.model = model;
    log().info(`Switched model to "${model}" on provider "${providerName}"`);
  } else {
    // Different provider -- full switch with overridden model
    // First try to get config from cachedAppConfig (merged config)
    const appProviderConfig = cachedAppConfig?.providers?.[providerName];
    let clientConfig: ClientConfig | null = null;

    if (appProviderConfig?.apiKey) {
      // Use config from merged config (home + CWD)
      clientConfig = {
        apiKey: appProviderConfig.apiKey,
        baseURL: appProviderConfig.baseURL || '',
        model: model,
      };
    } else {
      // Fall back to environment variables
      clientConfig = resolveEnvConfig(providerName);
      if (clientConfig) {
        clientConfig.model = model;
      }
    }

    if (!clientConfig) {
      const mapping = PROVIDER_ENV_MAP[providerName];
      const keyEnv = mapping?.apiKeyEnv ?? `${providerName.toUpperCase()}_API_KEY`;
      throw new Error(
        `[AgentCore] Cannot switch to provider "${providerName}": ` +
        `No provider config found and ${keyEnv} environment variable is not set.`,
      );
    }

    switchProvider(providerName, clientConfig);
  }
}

// ---------------------------------------------------------------------------
// Model metadata lookup
// ---------------------------------------------------------------------------

/**
 * Look up the context window size for a given model slug.
 *
 * Resolution strategy (highest to lowest priority):
 *   1. Config models (providers.*.models from config hierarchy) -- user-defined
 *   2. models.dev external data -- community-maintained, auto-refreshed
 *   3. Built-in registry (BUILTIN_MODEL_REGISTRY) -- hardcoded fallback
 *   4. DEFAULT_CONTEXT_WINDOW (128K) -- final fallback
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
  const modelsDevModel = getModelsDevModel(modelSlug);
  if (modelsDevModel) {
    return {
      model: modelsDevModel.id,
      displayName: modelsDevModel.name,
      contextWindow: modelsDevModel.limit.context,
      maxOutputTokens: modelsDevModel.limit.output,
    };
  }

  // Priority 3: built-in registry
  return getBuiltinModelEntry(modelSlug);
}

// ---------------------------------------------------------------------------
// Internal lookup helpers (by source)
// ---------------------------------------------------------------------------

/**
 * Look up a ModelEntry from the config file (providers.*.models from config hierarchy).
 * Supports exact match then longest-prefix match.
 */
function getConfigModelEntry(modelSlug: string): ModelEntry | undefined {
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
function getBuiltinModelEntry(modelSlug: string): ModelEntry | undefined {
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
function findBestMatch(entries: ModelEntry[], modelSlug: string): ModelEntry | undefined {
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

/**
 * Update the cached app config reference.
 * Called when config is reloaded at runtime.
 */
export function updateCachedConfig(config: AgentCoreConfig): void {
  cachedAppConfig = config;
}

// ---------------------------------------------------------------------------
// Model Capabilities Registry (Feature 56)
// ---------------------------------------------------------------------------

import type { ModelCapabilities } from './modalityValidation';

/**
 * Built-in model capabilities for modality validation.
 * Maps model slug to its input modality support.
 *
 * Sources:
 * - GPT models: OpenAI documentation (text + image)
 * - Claude models: Anthropic documentation (text + image + PDF)
 * - Gemini models: Google documentation (text + image + audio + video + PDF)
 * - Kimi / GLM: text + image only (conservative default)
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
const DEFAULT_MODEL_CAPABILITIES: ModelCapabilities = {
  id: 'unknown',
  name: 'Unknown Model',
  input: { text: true, image: true, audio: false, video: false, pdf: false },
};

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

/**
 * Cleanup client instance (mainly for testing)
 */
export function cleanupClient(): void {
  providerInstance = null;
  storedConfig = null;
  activeProviderName = null;
  isInitialized = false;
  // Note: cachedAppConfig is NOT cleared here because it's the global
  // application config that should persist across provider switches.
  // Only reset it via resetCachedConfig() for testing purposes.
}

/**
 * Reset the cached app config (for testing only).
 */
export function resetCachedConfig(): void {
  cachedAppConfig = null;
}
