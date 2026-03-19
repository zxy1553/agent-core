/**
 * Client module -- LLM provider initialization and access.
 *
 * Replaces the old OpenAI SDK-based client. Now uses our own
 * LLMProvider abstraction from src/llm/.
 */
import type { LLMProvider, LLMProviderConfig } from './llm';
import { createProvider } from './llm';
import type { ClientConfig } from './types';
import { getLogger } from './logger';

const log = getLogger();

/**
 * Default model identifier
 */
export const DEFAULT_MODEL = 'gpt-5.2-codex';

/**
 * API request timeout (5 minutes)
 */
export const API_TIMEOUT = 300_000;

/**
 * Stored provider instance
 */
let providerInstance: LLMProvider | null = null;

/**
 * Flag to track if the client has been initialized
 */
let isInitialized = false;

/**
 * Stored provider config (for re-creation or inspection)
 */
let storedConfig: LLMProviderConfig | null = null;

/**
 * Initialize the LLM provider.
 *
 * @param config - Client configuration (apiKey, baseURL, model)
 * @param providerName - Which provider backend to use (default: "timi")
 */
export function initializeClient(
  config: ClientConfig,
  providerName: string = 'timi',
): void {
  if (isInitialized) {
    log.debug('Already initialized, skipping...');
    return;
  }

  const providerConfig: LLMProviderConfig = {
    apiKey: config.apiKey,
    baseURL: config.baseURL || '',
    model: config.model || DEFAULT_MODEL,
    timeout: API_TIMEOUT,
    defaultHeaders: {
      'Content-Type': 'application/json',
    },
  };

  providerInstance = createProvider(providerName, providerConfig);
  storedConfig = providerConfig;
  isInitialized = true;

  log.info(`Initialized with provider "${providerName}"`);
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
 * Ensure client is initialized, auto-initialize from environment if possible.
 * @throws Error if TIMI_API_KEY is not set
 */
export function ensureClientInitialized(): void {
  if (isInitialized) return;

  const apiKey = process.env.TIMI_API_KEY;
  const baseURL = process.env.TIMI_BASE_URL;

  if (!apiKey) {
    throw new Error(
      '[AgentCore] TIMI_API_KEY environment variable is not set. ' +
      'Call initializeClient() or set TIMI_API_KEY in your environment.',
    );
  }

  initializeClient({ apiKey, baseURL });
}

/**
 * Cleanup client instance (mainly for testing)
 */
export function cleanupClient(): void {
  providerInstance = null;
  storedConfig = null;
  isInitialized = false;
}
