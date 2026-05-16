/**
 * Unified LLM Provider type definitions.
 *
 * This module defines the contract between upper layers (agent loop, runner)
 * and the concrete LLM backends (DeepSeek, custom providers, etc.).
 *
 * Design principles:
 * - Zero dependency on any SDK (no @openai/agents, no openai)
 * - Each provider is responsible for normalizing its own wire format
 *   into these unified types -- all incompatibilities are absorbed here
 * - Upper layers never see raw API responses
 */

// ---------------------------------------------------------------------------
// Provider configuration
// ---------------------------------------------------------------------------

export interface LLMProviderConfig {
  /** API key for authentication */
  apiKey: string;
  /** Base URL of the API endpoint */
  baseURL: string;
  /** Default model identifier */
  model: string;
  /** Request timeout in milliseconds (default: 300_000) */
  timeout?: number;
  /** Additional default headers to send with every request */
  defaultHeaders?: Record<string, string>;
}

// ---------------------------------------------------------------------------
// Message types
// ---------------------------------------------------------------------------

export type MessageRole = 'system' | 'user' | 'assistant' | 'tool';

export interface LLMMessage {
  role: MessageRole;
  content: string | LLMContentPart[];
  /** Tool call ID -- present when role is 'tool' (tool result message) */
  toolCallId?: string;
  /** Tool calls made by the assistant */
  toolCalls?: LLMToolCall[];
  /** Optional name for the message sender */
  name?: string;
}

export interface LLMContentPart {
  type: 'text' | 'image_url';
  text?: string;
  imageUrl?: { url: string; detail?: 'auto' | 'low' | 'high' };
}

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

export interface LLMToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface LLMToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

// ---------------------------------------------------------------------------
// Request
// ---------------------------------------------------------------------------

export interface LLMRequest {
  /** Model identifier */
  model: string;
  /** System instructions (will be prepended as a system message if the
   *  provider supports it, or translated to the provider's equivalent) */
  instructions?: string;
  /** Conversation messages */
  messages: LLMMessage[];
  /** Available tools */
  tools?: LLMToolDefinition[];
  /** Tool choice strategy */
  toolChoice?: 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } };
  /** Maximum tokens to generate */
  maxOutputTokens?: number;
  /** Temperature (0-2) */
  temperature?: number;
  /** Top-p sampling */
  topP?: number;
  /** Stop sequences */
  stop?: string[];
  /** Whether to stream the response */
  stream?: boolean;
  /** Previous response ID for multi-turn (provider-specific, optional) */
  previousResponseId?: string;
  /** Abort signal */
  signal?: AbortSignal;
  /** Cache control hints for providers that support explicit caching (Feature #49).
   *  When set, the provider should mark appropriate content blocks with
   *  cache control directives (e.g., Anthropic's cache_control). */
  cacheControl?: {
    /** Enable caching for this request. Default: true when provider supports it. */
    enabled?: boolean;
    /** Strategy for placing cache breakpoints.
     *  - 'auto': Provider decides (e.g., Anthropic auto-caching at top level)
     *  - 'manual': Place explicit breakpoints on system prompt + tools + last user msg */
    strategy?: 'auto' | 'manual';
  };
}

// ---------------------------------------------------------------------------
// Response
// ---------------------------------------------------------------------------

export type FinishReason =
  | 'stop'
  | 'tool_calls'
  | 'length'
  | 'content_filter'
  | 'error';

export interface LLMResponse {
  /** Provider-assigned response ID */
  id: string;
  /** Model that actually served the request */
  model: string;
  /** The assistant's text output (convenience -- extracted from choices/output) */
  content: string;
  /** Tool calls requested by the model */
  toolCalls: LLMToolCall[];
  /** Why the model stopped generating */
  finishReason: FinishReason;
  /** Token usage */
  usage: LLMUsage;
  /** The full assistant message (for feeding back into conversation) */
  message: LLMMessage;
  /** Raw response from the provider (escape hatch, for debugging only) */
  rawResponse?: unknown;
}

export interface LLMUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  /** Tokens served from prompt cache (provider-reported). Feature #49. */
  cacheReadTokens?: number;
  /** Tokens written to prompt cache (provider-reported). Feature #49. */
  cacheWriteTokens?: number;
}

// ---------------------------------------------------------------------------
// Streaming
// ---------------------------------------------------------------------------

export type LLMStreamEventType =
  | 'content_delta'
  | 'content_done'
  | 'thinking_delta'
  | 'thinking_done'
  | 'tool_call_delta'
  | 'tool_call_done'
  | 'error'
  | 'done';

export interface LLMStreamEvent {
  type: LLMStreamEventType;
  /** Incremental text content */
  contentDelta?: string;
  /** Incremental thinking/reasoning content */
  thinkingDelta?: string;
  /** Tool call being built up incrementally */
  toolCallDelta?: {
    index: number;
    id?: string;
    function?: {
      name?: string;
      arguments?: string;
    };
  };
  /** Completed tool call */
  toolCall?: LLMToolCall;
  /** Usage info (available on 'done' event) */
  usage?: LLMUsage;
  /** Finish reason (available on 'done' event) */
  finishReason?: FinishReason;
  /** Response ID (available on 'done' event) */
  responseId?: string;
  /** Error message */
  error?: string;
  /** Raw SSE event data (escape hatch) */
  rawEvent?: unknown;
}

// ---------------------------------------------------------------------------
// Provider interface
// ---------------------------------------------------------------------------

/**
 * LLMProvider is the core abstraction.
 *
 * Each concrete provider (DeepSeek, custom providers, ...) implements this interface.
 * The provider is responsible for:
 * 1. Converting LLMRequest into its wire format
 * 2. Sending the HTTP request
 * 3. Normalizing the wire response into LLMResponse / LLMStreamEvent
 *
 * All incompatibilities (null fields, missing usage, strange finish_reason
 * values, etc.) MUST be absorbed inside the provider. The caller never
 * deals with raw API quirks.
 */
export interface LLMProvider {
  /** Human-readable provider name (e.g. "deepseek") */
  readonly name: string;

  /**
   * Non-streaming completion.
   * Returns a fully normalized LLMResponse.
   */
  complete(request: LLMRequest): Promise<LLMResponse>;

  /**
   * Streaming completion.
   * Yields normalized LLMStreamEvent objects.
   * The last event is always { type: 'done' }.
   */
  stream(request: LLMRequest): AsyncIterable<LLMStreamEvent>;
}

// ---------------------------------------------------------------------------
// Provider registry helper types
// ---------------------------------------------------------------------------

export type ProviderFactory = (config: LLMProviderConfig) => LLMProvider;

export interface ProviderEntry {
  name: string;
  factory: ProviderFactory;
}
