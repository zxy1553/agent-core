/**
 * Retry / Error Recovery -- Feature 32
 *
 * Standalone, generic retry utility with exponential backoff and jitter.
 * Designed to wrap LLM API calls (both streaming and non-streaming).
 *
 * Key features:
 * - Exponential backoff with configurable jitter (+/- 30%)
 * - RateLimitError.retryAfter override
 * - AbortSignal integration
 * - onRetry callback for UI progress reporting
 * - Pluggable shouldRetry predicate (defaults to LLMError.retryable)
 *
 * Design references:
 * - Codex: codex-client/src/retry.rs (RetryPolicy, backoff, run_with_retry)
 * - Gemini CLI: utils/retry.ts (retryWithBackoff, isRetryableError)
 */

import { LLMError, AbortError, RateLimitError, classifyError } from './errors';
import { getLogger } from './logger';

function log() {
  return getLogger().child('Retry');
}

// ============================================================================
// Types
// ============================================================================

export interface RetryOptions {
  /** Total number of attempts (including the first). Must be >= 1. Default: 3. */
  maxAttempts: number;

  /** Base delay in ms before the first retry. Default: 1000. */
  initialDelayMs: number;

  /** Maximum delay cap in ms. Default: 30000. */
  maxDelayMs: number;

  /**
   * Custom predicate to decide whether to retry a given error.
   * Default: `isRetryableError()` which checks `LLMError.retryable`.
   */
  shouldRetry?: (error: LLMError, attempt: number) => boolean;

  /**
   * Called before each retry delay. Useful for emitting progress/status
   * events to the UI layer.
   */
  onRetry?: (attempt: number, error: LLMError, delayMs: number) => void;

  /** AbortSignal -- checked before each attempt. */
  signal?: AbortSignal;
}

export const DEFAULT_RETRY_OPTIONS: RetryOptions = {
  maxAttempts: 3,
  initialDelayMs: 1000,
  maxDelayMs: 30000,
};

// ============================================================================
// Backoff computation
// ============================================================================

/**
 * Compute the backoff delay for a given attempt.
 *
 * Formula: `min(maxDelay, initialDelay * 2^(attempt - 1)) * jitter`
 * where jitter is a random multiplier in [0.7, 1.3] (30% jitter).
 *
 * @param attempt   1-based attempt number (1 = first retry)
 * @param initialDelayMs  base delay in ms
 * @param maxDelayMs      maximum delay cap in ms
 * @returns delay in ms
 */
export function computeBackoff(
  attempt: number,
  initialDelayMs: number,
  maxDelayMs: number,
): number {
  if (attempt <= 0) return initialDelayMs;
  const exp = Math.pow(2, attempt - 1);
  const raw = initialDelayMs * exp;
  const capped = Math.min(maxDelayMs, raw);
  // Jitter: +/- 30%
  const jitter = 0.7 + Math.random() * 0.6;
  return Math.floor(capped * jitter);
}

// ============================================================================
// Retry predicate
// ============================================================================

/**
 * Default retry predicate. Returns true if the classified error is retryable.
 *
 * Retryable:
 * - RateLimitError (429)
 * - NetworkError (timeout, connection reset, 5xx)
 *
 * NOT retryable:
 * - ContextWindowExceededError
 * - ModelNotFoundError
 * - ContentFilterError
 * - AbortError
 * - ToolExecutionError
 * - ToolApprovalDeniedError
 * - MaxTurnsExceededError
 * - Unknown errors (LLMError with retryable=false)
 */
export function isRetryableError(error: LLMError, _attempt: number): boolean {
  return error.retryable;
}

// ============================================================================
// Sleep utility
// ============================================================================

/**
 * Sleep for a given duration, respecting an optional AbortSignal.
 * Throws AbortError if the signal fires during the sleep.
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new AbortError());
  }

  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(new AbortError());
    };

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// ============================================================================
// retryWithBackoff
// ============================================================================

/**
 * Retry an async function with exponential backoff and jitter.
 *
 * @param fn       The async function to execute and potentially retry.
 * @param options  Retry configuration (all fields optional, defaults applied).
 * @returns        The result of `fn` on the first successful attempt.
 * @throws         The last classified error if all attempts are exhausted,
 *                 or a non-retryable error immediately.
 */
export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  options?: Partial<RetryOptions>,
): Promise<T> {
  const {
    maxAttempts,
    initialDelayMs,
    maxDelayMs,
    shouldRetry = isRetryableError,
    onRetry,
    signal,
  } = { ...DEFAULT_RETRY_OPTIONS, ...options };

  if (maxAttempts < 1) {
    throw new Error('maxAttempts must be >= 1');
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    // Check abort before each attempt
    if (signal?.aborted) {
      throw new AbortError();
    }

    try {
      return await fn();
    } catch (error) {
      // Classify the error into our structured hierarchy
      const classified =
        error instanceof LLMError ? error : classifyError(error);

      // AbortError is never retried -- re-throw immediately
      if (classified instanceof AbortError) {
        throw classified;
      }

      const isLastAttempt = attempt >= maxAttempts;

      // Check if the error is retryable
      if (isLastAttempt || !shouldRetry(classified, attempt)) {
        log().warn('Not retrying', {
          attempt,
          maxAttempts,
          code: classified.code,
          retryable: classified.retryable,
          isLastAttempt,
        });
        throw classified;
      }

      // Compute delay: use RateLimitError.retryAfter if available
      let delayMs: number;
      if (
        classified instanceof RateLimitError &&
        classified.retryAfter !== undefined &&
        classified.retryAfter > 0
      ) {
        // retryAfter is in seconds -- convert to ms
        delayMs = Math.ceil(classified.retryAfter * 1000);
        log().info('Using retryAfter from RateLimitError', {
          attempt,
          retryAfterSeconds: classified.retryAfter,
          delayMs,
        });
      } else {
        delayMs = computeBackoff(attempt, initialDelayMs, maxDelayMs);
      }

      log().warn('Retrying after transient error', {
        attempt,
        maxAttempts,
        code: classified.code,
        delayMs,
        message: classified.message,
      });

      // Notify caller before sleeping
      if (onRetry) {
        try {
          onRetry(attempt, classified, delayMs);
        } catch {
          // onRetry errors must not break the retry loop
        }
      }

      await sleep(delayMs, signal);
    }
  }

  // Unreachable in practice (the loop either returns or throws), but
  // TypeScript needs an explicit throw to satisfy the return type.
  throw new Error('Retry attempts exhausted');
}

// ============================================================================
// Dead-letter tool tracking
// ============================================================================

/**
 * Tracks consecutive failure counts per tool name within a session.
 * When a tool fails `threshold` times in a row, the tracker returns
 * a warning annotation for the LLM.
 */
export class ToolFailureTracker {
  private readonly consecutiveFailures = new Map<string, number>();
  private readonly threshold: number;

  constructor(threshold = 3) {
    this.threshold = threshold;
  }

  /**
   * Record a tool success -- resets the failure counter for that tool.
   */
  recordSuccess(toolName: string): void {
    this.consecutiveFailures.delete(toolName);
  }

  /**
   * Record a tool failure. Returns a warning string if the consecutive
   * failure count has reached the threshold, or undefined otherwise.
   */
  recordFailure(toolName: string): string | undefined {
    const count = (this.consecutiveFailures.get(toolName) ?? 0) + 1;
    this.consecutiveFailures.set(toolName, count);

    log().debug('[Feature 32] Tool failure recorded', {
      tool: toolName,
      consecutiveFailures: count,
      threshold: this.threshold,
    });

    if (count >= this.threshold) {
      log().warn('[Feature 32] Dead-letter threshold reached', {
        tool: toolName,
        consecutiveFailures: count,
        threshold: this.threshold,
      });
      return (
        `[WARNING] Tool "${toolName}" has failed ${count} consecutive time(s). ` +
        `It may be unavailable or misconfigured. Consider using an alternative approach.`
      );
    }

    return undefined;
  }

  /**
   * Get the current consecutive failure count for a tool.
   */
  getFailureCount(toolName: string): number {
    return this.consecutiveFailures.get(toolName) ?? 0;
  }

  /**
   * Reset all tracked state.
   */
  reset(): void {
    this.consecutiveFailures.clear();
  }
}
