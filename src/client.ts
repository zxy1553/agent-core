import OpenAI from 'openai';
import { setDefaultOpenAIClient, setTracingDisabled } from '@openai/agents';
import type { ClientConfig } from './types';

/**
 * Default model for TIMI API
 */
export const DEFAULT_MODEL = 'gpt-5.2-codex';

/**
 * API request timeout (5 minutes)
 */
export const API_TIMEOUT = 300000;

/**
 * Stored client instance
 */
let clientInstance: OpenAI | null = null;

/**
 * Flag to track if client has been initialized
 */
let isInitialized = false;

/**
 * Initialize the OpenAI client with TIMI configuration
 * 
 * @description This function MUST be called before using any agent functionality.
 * It configures the SDK to use TIMI API instead of OpenAI's official API.
 */
export function initializeClient(config: ClientConfig): void {
  if (isInitialized) {
    console.log('[AgentCore] Already initialized, skipping...');
    return;
  }

  // Create custom OpenAI client with TIMI configuration
  const timiClient = new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseURL,
    timeout: API_TIMEOUT,
    defaultHeaders: {
      'Content-Type': 'application/json',
    },
  });

  // Store the client reference
  clientInstance = timiClient;

  // Set as default client for @openai/agents SDK
  setDefaultOpenAIClient(timiClient);

  // Disable tracing since we're not using OpenAI's official API
  setTracingDisabled(true);

  isInitialized = true;
  console.log(`[AgentCore] Initialized with TIMI API`);
}

/**
 * Check if client is initialized
 */
export function isClientInitialized(): boolean {
  return isInitialized;
}

/**
 * Get client - ensures client is initialized before use
 * @throws Error if not initialized
 */
export function getClient(): OpenAI {
  if (!isInitialized || !clientInstance) {
    throw new Error(
      'OpenAI client not initialized. Call initializeClient() first.'
    );
  }
  return clientInstance;
}

/**
 * Ensure client is initialized, auto-initialize from environment if possible
 * @throws Error if TIMI_API_KEY is not set
 */
export function ensureClientInitialized(): void {
  if (isInitialized) return;

  const apiKey = process.env.TIMI_API_KEY;
  const baseURL = process.env.TIMI_BASE_URL;

  if (!apiKey) {
    throw new Error(
      '[AgentCore] TIMI_API_KEY environment variable is not set. ' +
      'Call initializeClient() or set TIMI_API_KEY in your environment.'
    );
  }

  initializeClient({ apiKey, baseURL });
}

/**
 * Cleanup client instance (mainly for testing)
 */
export function cleanupClient(): void {
  clientInstance = null;
  isInitialized = false;
}
