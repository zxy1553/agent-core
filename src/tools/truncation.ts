/**
 * Tool Output Truncation Module
 *
 * Provides utilities for truncating large tool outputs to prevent
 * context window overflow when sending results back to the LLM.
 *
 * Design references:
 *   - opencode: Truncate namespace (line + byte limits, head/tail direction)
 *   - gemini-cli: formatTruncatedToolOutput (line-based with width guard)
 *   - codex: TruncationPolicy (token/byte-based with configurable limits)
 *
 * This module is intentionally simple and dependency-free: no file persistence,
 * no scheduled cleanup, no framework dependencies. It focuses purely on
 * producing a truncated string with a clear indicator of what was removed.
 */

// ============================================================================
// Constants
// ============================================================================

/** Default maximum number of lines to keep. */
export const DEFAULT_MAX_LINES = 2000;

/** Default maximum byte size to keep (50 KB). */
export const DEFAULT_MAX_BYTES = 50 * 1024;

/** Maximum width for a single line (characters). Lines exceeding this are trimmed. */
export const MAX_LINE_WIDTH = 2000;

// ============================================================================
// Types
// ============================================================================

export interface TruncationOptions {
  /** Maximum number of lines to keep. Default: 2000. */
  maxLines?: number;
  /** Maximum byte size to keep. Default: 50KB. */
  maxBytes?: number;
  /** Which end to preserve: 'head' keeps the beginning, 'tail' keeps the end. Default: 'head'. */
  direction?: 'head' | 'tail';
  /** Whether to trim individual long lines to MAX_LINE_WIDTH. Default: true. */
  trimLongLines?: boolean;
}

export type TruncationResult =
  | { content: string; truncated: false }
  | { content: string; truncated: true; originalLines: number; originalBytes: number; removedLines: number; removedBytes: number };

// ============================================================================
// Core truncation function
// ============================================================================

/**
 * Truncate tool output if it exceeds line or byte limits.
 *
 * The function preserves content from the specified direction (head or tail)
 * and appends/prepends a notice indicating how much was removed.
 *
 * If the content is within both limits, it is returned unchanged with
 * `truncated: false`.
 */
export function truncateOutput(
  text: string,
  options: TruncationOptions = {},
): TruncationResult {
  const maxLines = options.maxLines ?? DEFAULT_MAX_LINES;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const direction = options.direction ?? 'head';
  const trimLongLines = options.trimLongLines ?? true;

  const lines = text.split('\n');
  const totalBytes = Buffer.byteLength(text, 'utf-8');
  const totalLines = lines.length;

  // Within limits -- return unchanged
  if (totalLines <= maxLines && totalBytes <= maxBytes) {
    return { content: text, truncated: false };
  }

  // Collect lines from the chosen direction, respecting both limits
  const collected: string[] = [];
  let collectedBytes = 0;
  let hitByteLimit = false;

  if (direction === 'head') {
    for (let i = 0; i < lines.length && collected.length < maxLines; i++) {
      let line = lines[i];
      if (trimLongLines && line.length > MAX_LINE_WIDTH) {
        line = line.substring(0, MAX_LINE_WIDTH) + '... [LINE TRUNCATED]';
      }
      const lineBytes = Buffer.byteLength(line, 'utf-8') + (collected.length > 0 ? 1 : 0); // +1 for \n
      if (collectedBytes + lineBytes > maxBytes) {
        hitByteLimit = true;
        break;
      }
      collected.push(line);
      collectedBytes += lineBytes;
    }
  } else {
    // tail: iterate from the end
    for (let i = lines.length - 1; i >= 0 && collected.length < maxLines; i--) {
      let line = lines[i];
      if (trimLongLines && line.length > MAX_LINE_WIDTH) {
        line = line.substring(0, MAX_LINE_WIDTH) + '... [LINE TRUNCATED]';
      }
      const lineBytes = Buffer.byteLength(line, 'utf-8') + (collected.length > 0 ? 1 : 0);
      if (collectedBytes + lineBytes > maxBytes) {
        hitByteLimit = true;
        break;
      }
      collected.unshift(line);
      collectedBytes += lineBytes;
    }
  }

  const removedLines = totalLines - collected.length;
  const removedBytes = totalBytes - collectedBytes;
  const preview = collected.join('\n');

  // Build the truncation notice
  const unit = hitByteLimit ? 'bytes' : 'lines';
  const removed = hitByteLimit ? removedBytes : removedLines;
  const notice = `[OUTPUT TRUNCATED: ${removed} ${unit} removed. Original: ${totalLines} lines / ${totalBytes} bytes. Use offset/limit parameters to read specific sections.]`;

  const content =
    direction === 'head'
      ? `${preview}\n\n...${notice}`
      : `...${notice}\n\n${preview}`;

  return {
    content,
    truncated: true,
    originalLines: totalLines,
    originalBytes: totalBytes,
    removedLines,
    removedBytes,
  };
}

// ============================================================================
// Convenience wrappers
// ============================================================================

/**
 * Truncate from the head (keep beginning, cut tail).
 * Most useful for file reads where the start is most relevant.
 */
export function truncateHead(
  text: string,
  maxLines?: number,
  maxBytes?: number,
): TruncationResult {
  return truncateOutput(text, { maxLines, maxBytes, direction: 'head' });
}

/**
 * Truncate from the tail (keep end, cut beginning).
 * Most useful for shell command output where the latest output matters.
 */
export function truncateTail(
  text: string,
  maxLines?: number,
  maxBytes?: number,
): TruncationResult {
  return truncateOutput(text, { maxLines, maxBytes, direction: 'tail' });
}

/**
 * Quick check: would this text be truncated under the given limits?
 */
export function wouldTruncate(
  text: string,
  maxLines: number = DEFAULT_MAX_LINES,
  maxBytes: number = DEFAULT_MAX_BYTES,
): boolean {
  const lines = text.split('\n').length;
  const bytes = Buffer.byteLength(text, 'utf-8');
  return lines > maxLines || bytes > maxBytes;
}
