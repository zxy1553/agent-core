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
 */
import type { LLMProvider, LLMProviderConfig } from './llm';
import { createProvider, listProviders } from './llm';
import type { ClientConfig } from './types';
import { getLogger } from './logger';
import type { AgentCoreConfig } from './config';

function log() { return getLogger(); }

// ---------------------------------------------------------------------------
// Per-provider environment variable mappings
// ---------------------------------------------------------------------------

/**
 * Describes which env vars a provider reads for auto-configuration.
 */
/**
 * Describes a single model available on a provider.
 */
export interface ModelEntry {
  /** Model identifier sent in API requests (e.g. "gpt-5.4-pro") */
  model: string;
  /** Human-readable display name (e.g. "GPT-5.4 Pro") */
  displayName: string;
}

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
  /** All available models on this provider */
  models: ModelEntry[];
}

const PROVIDER_ENV_MAP: Record<string, ProviderEnvMapping> = {
  timi: {
    provider: 'timi',
    displayLabel: 'Timi',
    apiKeyEnv: 'TIMI_API_KEY',
    baseURLEnv: 'TIMI_BASE_URL',
    modelEnv: 'TIMI_MODEL',
    defaultModel: 'gpt-5.4-pro',
    models: [
      { model: 'gpt-5.4-pro', displayName: 'GPT-5.4 Pro' },
      { model: 'gpt-5.4', displayName: 'GPT-5.4' },
      { model: 'gemini-3.1-pro-preview', displayName: 'Gemini 3.1 Pro Preview' },
      { model: 'gemini-3.1-pro-preview-bft', displayName: 'Gemini 3.1 Pro Preview BFT' },
      { model: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro' },
    ],
  },
  venus: {
    provider: 'venus',
    displayLabel: 'Venus',
    apiKeyEnv: 'VENUS_API_KEY',
    baseURLEnv: 'VENUS_BASE_URL',
    modelEnv: 'VENUS_MODEL',
    defaultModel: 'gpt-5.4',
    models: [
      { model: 'claude-opus-4-6', displayName: 'Claude Opus 4.6' },
      { model: 'gpt-5.4', displayName: 'GPT-5.4' },
      { model: 'claude-opus-4-5-20251101', displayName: 'Claude Opus 4.5' },
      { model: 'claude-sonnet-4-6', displayName: 'Claude Sonnet 4.6' },
      { model: 'gemini-3.1-pro', displayName: 'Gemini 3.1 Pro' },
      { model: 'kimi-k2.5', displayName: 'Kimi K2.5' },
      { model: 'glm-5', displayName: 'GLM-5' },
    ],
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
  return Object.values(PROVIDER_ENV_MAP).map((mapping) => {
    const missingVars: string[] = [];
    if (!process.env[mapping.apiKeyEnv]) {
      missingVars.push(mapping.apiKeyEnv);
    }
    if (!process.env[mapping.baseURLEnv]) {
      missingVars.push(mapping.baseURLEnv);
    }
    return {
      provider: mapping.provider,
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
  const mapping = PROVIDER_ENV_MAP[providerName];
  const label = mapping?.displayLabel ?? providerName;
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
 * Expands all models across all providers. The active model is the one
 * matching both the active provider and the current storedConfig.model.
 *
 * Only providers with env var mappings are included.
 * The list is ordered by provider (PROVIDER_ENV_MAP insertion order),
 * then by model order within each provider.
 */
export function getModelDisplayList(): ModelDisplayEntry[] {
  const statuses = getProviderStatus();
  const statusMap = new Map(statuses.map((s) => [s.provider, s]));
  const entries: ModelDisplayEntry[] = [];

  for (const mapping of Object.values(PROVIDER_ENV_MAP)) {
    const status = statusMap.get(mapping.provider);
    const configured = status?.configured ?? false;
    const currentModel = storedConfig?.model ?? '';

    for (const modelEntry of mapping.models) {
      const active = mapping.provider === activeProviderName
        && modelEntry.model === currentModel;
      entries.push({
        provider: mapping.provider,
        model: modelEntry.model,
        display: formatModelDisplay(modelEntry.model, mapping.provider),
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
      `Set up agent-core.json config file, or set ${keyEnv} in your environment. ` +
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
    const envConfig = resolveEnvConfig(providerName);
    if (!envConfig) {
      const mapping = PROVIDER_ENV_MAP[providerName];
      const keyEnv = mapping?.apiKeyEnv ?? `${providerName.toUpperCase()}_API_KEY`;
      throw new Error(
        `[AgentCore] Cannot switch to provider "${providerName}": ` +
        `${keyEnv} environment variable is not set.`,
      );
    }
    envConfig.model = model;
    switchProvider(providerName, envConfig);
  }
}

/**
 * Cleanup client instance (mainly for testing)
 */
export function cleanupClient(): void {
  providerInstance = null;
  storedConfig = null;
  activeProviderName = null;
  isInitialized = false;
}
