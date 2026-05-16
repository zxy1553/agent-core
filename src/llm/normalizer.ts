/**
 * Common response normalization utilities.
 *
 * These helpers are shared across all providers to clean up raw API
 * responses before converting them into unified LLMResponse / LLMStreamEvent.
 *
 * The goal: upper layers never encounter null fields, missing usage,
 * unexpected finish_reason values, or any other provider-specific quirks.
 */

import type { FinishReason, LLMUsage, LLMToolCall } from './types';
import { getLogger } from '../logger';

function log() { return getLogger().child('LLM:Normalizer'); }

// ---------------------------------------------------------------------------
// Null / undefined cleaning
// ---------------------------------------------------------------------------

/**
 * Recursively remove null and undefined values from an object tree.
 * Arrays have null entries filtered out.
 *
 * This is the generalized version of the old cleanApiResponse / cleanResponseDelta.
 */
export function deepCleanNulls<T>(obj: T): T {
  if (obj === null || obj === undefined) {
    return obj;
  }

  if (Array.isArray(obj)) {
    return obj
      .filter((item) => item !== null && item !== undefined)
      .map((item) => deepCleanNulls(item)) as unknown as T;
  }

  if (typeof obj === 'object') {
    const cleaned: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      if (value !== null && value !== undefined) {
        cleaned[key] = deepCleanNulls(value);
      }
    }
    return cleaned as T;
  }

  return obj;
}

// ---------------------------------------------------------------------------
// Finish reason normalization
// ---------------------------------------------------------------------------

/**
 * Map a raw finish_reason / status string from any provider into a
 * normalized FinishReason.
 *
 * Unknown values default to 'stop' to prevent infinite agent loops.
 * This is the single place where the "max turns exceeded" class of bugs
 * gets killed -- if the model says it's done but uses a non-standard
 * status string, we still treat it as 'stop'.
 */
export function normalizeFinishReason(raw: string | null | undefined): FinishReason {
  if (!raw) return 'stop';

  const lower = raw.toLowerCase().trim();

  // Stop variants
  if (
    lower === 'stop' ||
    lower === 'end_turn' ||
    lower === 'completed' ||
    lower === 'complete'
  ) {
    return 'stop';
  }

  // Tool call variants
  if (
    lower === 'tool_calls' ||
    lower === 'tool_use' ||
    lower === 'requires_action' ||
    lower === 'function_call'
  ) {
    return 'tool_calls';
  }

  // Length / max tokens variants
  if (
    lower === 'length' ||
    lower === 'max_tokens' ||
    lower === 'max_output_tokens' ||
    lower === 'incomplete'
  ) {
    return 'length';
  }

  // Content filter
  if (
    lower === 'content_filter' ||
    lower === 'content_filtered'
  ) {
    return 'content_filter';
  }

  // Anything else: treat as stop to prevent loops
log().warn(`Unknown finish_reason "${raw}", treating as "stop"`);
  return 'stop';
}

// ---------------------------------------------------------------------------
// Usage normalization
// ---------------------------------------------------------------------------

/**
 * Normalize usage data from various raw formats into a clean LLMUsage.
 * Handles: null fields, missing fields, snake_case / camelCase variants,
 * and cache token fields from Anthropic / OpenAI responses (Feature #49).
 */
export function normalizeUsage(raw: Record<string, unknown> | null | undefined): LLMUsage {
  if (!raw) {
    return { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  }

  const inputTokens =
    toNumber(raw.input_tokens) ??
    toNumber(raw.inputTokens) ??
    toNumber(raw.prompt_tokens) ??
    0;

  const outputTokens =
    toNumber(raw.output_tokens) ??
    toNumber(raw.outputTokens) ??
    toNumber(raw.completion_tokens) ??
    0;

  const totalTokens =
    toNumber(raw.total_tokens) ??
    toNumber(raw.totalTokens) ??
    (inputTokens + outputTokens);

  // --- Cache token parsing (Feature #49) ---
  // Anthropic-style: top-level cache_read_input_tokens / cache_creation_input_tokens
  // OpenAI-style: nested prompt_tokens_details.cached_tokens
  const promptDetails = raw.prompt_tokens_details as Record<string, unknown> | undefined;
  const cacheReadTokens =
    toNumber(raw.cache_read_input_tokens) ??
    toNumber(raw.cacheReadTokens) ??
    toNumber(promptDetails?.cached_tokens) ??
    0;

  const cacheWriteTokens =
    toNumber(raw.cache_creation_input_tokens) ??
    toNumber(raw.cacheWriteTokens) ??
    0;

  const result: LLMUsage = { inputTokens, outputTokens, totalTokens };

  // Only include cache fields when non-zero to keep backward compatibility
  if (cacheReadTokens > 0) result.cacheReadTokens = cacheReadTokens;
  if (cacheWriteTokens > 0) result.cacheWriteTokens = cacheWriteTokens;

  return result;
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && !isNaN(value)) return value;
  if (typeof value === 'string') {
    const n = Number(value);
    if (!isNaN(n)) return n;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Tool call normalization
// ---------------------------------------------------------------------------

/**
 * Normalize a raw tool_calls array from the API into clean LLMToolCall[].
 * Handles missing ids, null arguments, etc.
 */
export function normalizeToolCalls(
  raw: unknown[] | null | undefined,
): LLMToolCall[] {
  if (!raw || !Array.isArray(raw)) return [];

  return raw
    .filter((item): item is Record<string, unknown> =>
      item !== null && item !== undefined && typeof item === 'object',
    )
    .map((item, index) => {
      const fn = (item.function ?? {}) as Record<string, unknown>;
      return {
        id: String(item.id ?? item.call_id ?? `call_${Date.now()}_${index}`),
        type: 'function' as const,
        function: {
          name: String(fn.name ?? 'unknown'),
          arguments: typeof fn.arguments === 'string'
            ? fn.arguments
            : JSON.stringify(fn.arguments ?? {}),
        },
      };
    });
}

// ---------------------------------------------------------------------------
// Text extraction helpers
// ---------------------------------------------------------------------------

/**
 * Extract text content from a choices-style response (Chat Completions API).
 */
export function extractContentFromChoices(
  choices: unknown[] | null | undefined,
): { content: string; toolCalls: LLMToolCall[]; finishReason: FinishReason } {
  if (!choices || !Array.isArray(choices) || choices.length === 0) {
    return { content: '', toolCalls: [], finishReason: 'stop' };
  }

  const choice = choices[0] as Record<string, unknown>;
  const message = (choice.message ?? {}) as Record<string, unknown>;
  const rawContent = message.content;
  const content = typeof rawContent === 'string' ? rawContent : '';

  const toolCalls = normalizeToolCalls(message.tool_calls as unknown[] | undefined);
  const finishReason = normalizeFinishReason(choice.finish_reason as string | undefined);

  return { content, toolCalls, finishReason };
}

/**
 * Extract text content from a Responses API output array.
 */
export function extractContentFromOutput(
  output: unknown[] | null | undefined,
): { content: string; toolCalls: LLMToolCall[]; finishReason: FinishReason } {
  if (!output || !Array.isArray(output) || output.length === 0) {
    return { content: '', toolCalls: [], finishReason: 'stop' };
  }

  let content = '';
  const toolCalls: LLMToolCall[] = [];

  for (const item of output) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;

    if (entry.type === 'message') {
      const messageContent = entry.content;
      if (Array.isArray(messageContent)) {
        for (const part of messageContent) {
          if (part && typeof part === 'object') {
            const p = part as Record<string, unknown>;
            if (p.type === 'output_text' || p.type === 'text') {
              content += String(p.text ?? '');
            }
          }
        }
      }
    } else if (entry.type === 'function_call') {
      toolCalls.push({
        id: String(entry.call_id ?? entry.id ?? `call_${Date.now()}`),
        type: 'function',
        function: {
          name: String(entry.name ?? 'unknown'),
          arguments: typeof entry.arguments === 'string'
            ? entry.arguments
            : JSON.stringify(entry.arguments ?? {}),
        },
      });
    }
  }

  // For Responses API, if there are tool calls, finish reason is tool_calls
  const finishReason: FinishReason = toolCalls.length > 0 ? 'tool_calls' : 'stop';

  return { content, toolCalls, finishReason };
}
