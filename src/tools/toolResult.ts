/**
 * Tool Result helpers -- factories and normalization for Feature 35.
 *
 * These utilities make it easy to construct ToolResult values and
 * normalize the union type (string | ToolResult) returned by tool execute().
 */

import type { ToolResult, ToolResultInput } from '../types';
import { ToolErrorType } from '../types';

// Re-export for convenience -- tools can import from here
export { ToolErrorType };

// ---------------------------------------------------------------------------
// Type guard
// ---------------------------------------------------------------------------

/**
 * Check whether a value is a structured ToolResult (vs a plain string).
 */
export function isToolResult(value: ToolResultInput): value is ToolResult {
  return typeof value === 'object' && value !== null && 'llmContent' in value;
}

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

/**
 * Normalize a raw tool return value into a ToolResult.
 *
 * - If the value is already a ToolResult, return it as-is.
 * - If the value is a plain string, wrap it in `{ llmContent: str }`.
 */
export function normalizeToolResult(raw: ToolResultInput): ToolResult {
  if (isToolResult(raw)) {
    return raw;
  }
  return { llmContent: raw };
}

// ---------------------------------------------------------------------------
// Factories
// ---------------------------------------------------------------------------

/**
 * Create a successful ToolResult.
 *
 * @param llmContent  - Content sent to the LLM.
 * @param displayContent - Optional content for user display (falls back to llmContent).
 * @param metadata - Optional structured metadata for downstream consumers.
 */
export function toolResult(
  llmContent: string,
  displayContent?: string,
  metadata?: Record<string, unknown>,
): ToolResult {
  const result: ToolResult = { llmContent };
  if (displayContent !== undefined) {
    result.displayContent = displayContent;
  }
  if (metadata !== undefined) {
    result.metadata = metadata;
  }
  return result;
}

/**
 * Create an error ToolResult.
 *
 * @param message - Human-readable error message (also used as llmContent).
 * @param type - Machine-readable error classification.
 * @param displayContent - Optional user-facing error display (falls back to message).
 */
export function toolError(
  message: string,
  type: ToolErrorType,
  displayContent?: string,
): ToolResult {
  return {
    llmContent: message,
    displayContent,
    error: { message, type },
  };
}
