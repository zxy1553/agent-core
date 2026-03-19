/**
 * LLM module public API.
 *
 * This is the single entry point for all LLM provider functionality.
 * Upper layers (agent loop, runner) should only import from here.
 */

// --- Core types ---
export type {
  LLMProvider,
  LLMProviderConfig,
  LLMRequest,
  LLMResponse,
  LLMStreamEvent,
  LLMStreamEventType,
  LLMMessage,
  LLMContentPart,
  LLMToolDefinition,
  LLMToolCall,
  LLMUsage,
  FinishReason,
  MessageRole,
  ProviderFactory,
  ProviderEntry,
} from './types';

// --- Provider factory and registry ---
export {
  createProvider,
  registerProvider,
  unregisterProvider,
  listProviders,
} from './providers';

// --- Concrete providers (for direct instantiation) ---
export { TIMIProvider } from './providers/timi';
export { VenusProvider } from './providers/venus';

// --- Normalizer utilities (for custom provider authors) ---
export {
  deepCleanNulls,
  normalizeFinishReason,
  normalizeUsage,
  normalizeToolCalls,
  extractContentFromChoices,
  extractContentFromOutput,
} from './normalizer';
