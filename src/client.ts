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
import {
  DEFAULT_MODEL,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_PROVIDER,
  API_TIMEOUT,
  PROVIDER_ENV_MAP,
  BUILTIN_MODEL_CAPABILITIES,
  getModelContextWindow,
  getModelEntry,
  getModelCapabilities,
  getResolvedModels,
  getProviderDisplayLabel,
  getAllProviderNames,
  formatModelDisplay,
  getModelDisplayList,
  getProviderEnvConfig,
  getAllProviderEnvConfigs,
  updateModelRegistryConfig,
  resetModelRegistryConfig,
  type ProviderEnvMapping,
  type ModelEntry,
  type ModelDisplayEntry,
} from './modelRegistry';

function log() { return getLogger(); }

// --- Backward-compatible re-exports from modelRegistry (Feature 80, AC-80.11) ---
export {
  DEFAULT_MODEL,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_PROVIDER,
  API_TIMEOUT,
  BUILTIN_MODEL_CAPABILITIES,
  getModelContextWindow,
  getModelEntry,
  getModelCapabilities,
  formatModelDisplay,
  getModelDisplayList,
  getProviderEnvConfig,
  getAllProviderEnvConfigs,
} from './modelRegistry';
export type { ProviderEnvMapping, ModelEntry, ModelDisplayEntry } from './modelRegistry';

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

/**
 * Cached reference to the app config.
 * Kept locally for provider lifecycle (API key lookup when switching providers).
 * Model metadata is delegated to modelRegistry via updateModelRegistryConfig().
 */
let cachedAppConfig: AgentCoreConfig | null = null;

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
 * Get the display string for the currently active model.
 * Returns null if not initialized.
 */
export function getActiveModelDisplay(): string | null {
  if (!activeProviderName || !storedConfig) return null;
  return formatModelDisplay(storedConfig.model, activeProviderName);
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

  // Cache the app config so provider lifecycle functions can use it,
  // and forward to modelRegistry so model helpers can use it.
  if (appConfig) {
    cachedAppConfig = appConfig;
    updateModelRegistryConfig(appConfig);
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
    let clientConfig: ClientConfig | null;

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
 * Update the cached app config reference.
 * Called when config is reloaded at runtime.
 */
export function updateCachedConfig(config: AgentCoreConfig): void {
  cachedAppConfig = config;
  updateModelRegistryConfig(config);
}

/**
 * Reset the cached app config (for testing only).
 */
export function resetCachedConfig(): void {
  cachedAppConfig = null;
  resetModelRegistryConfig();
}
