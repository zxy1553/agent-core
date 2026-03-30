/**
 * Retry / Error Recovery tests -- Feature 32
 *
 * Covers:
 *   AC-1: retryWithBackoff retries up to maxAttempts with exponential backoff + jitter
 *   AC-2: RateLimitError.retryAfter overrides computed backoff delay
 *   AC-3: AbortSignal checked before each attempt; aborted throws AbortError
 *   AC-4: Non-retryable errors thrown immediately without retry
 *   AC-5: onRetry callback invoked before each retry delay
 *   AC-7: Retry config from config.retry section (tested via schema)
 *   AC-9: Dead-letter annotation warns LLM after N consecutive tool failures
 */
import {
  retryWithBackoff,
  computeBackoff,
  isRetryableError,
  sleep,
  ToolFailureTracker,
  DEFAULT_RETRY_OPTIONS,
} from '../retry';
import type { RetryOptions } from '../retry';
import {
  LLMError,
  RateLimitError,
  NetworkError,
  AbortError,
  ModelNotFoundError,
  ContextWindowExceededError,
  ContentFilterError,
  ToolExecutionError,
  MaxTurnsExceededError,
  ToolApprovalDeniedError,
} from '../errors';
import { HttpError } from '../http/types';


// ============================================================================
// computeBackoff
// ============================================================================

describe('computeBackoff', () => {
  it('should return initialDelayMs * jitter for attempt 1', () => {
    const delays: number[] = [];
    for (let i = 0; i < 100; i++) {
      delays.push(computeBackoff(1, 1000, 30000));
    }
    // All should be in [700, 1300] range (1000 * [0.7, 1.3])
    for (const d of delays) {
      expect(d).toBeGreaterThanOrEqual(700);
      expect(d).toBeLessThanOrEqual(1300);
    }
  });

  it('should double the base delay for each subsequent attempt', () => {
    // attempt=2 -> base * 2^1 = 2000 * jitter -> [1400, 2600]
    const delays: number[] = [];
    for (let i = 0; i < 100; i++) {
      delays.push(computeBackoff(2, 1000, 30000));
    }
    for (const d of delays) {
      expect(d).toBeGreaterThanOrEqual(1400);
      expect(d).toBeLessThanOrEqual(2600);
    }
  });

  it('should cap at maxDelayMs', () => {
    // attempt=10, base=1000 -> 1000 * 2^9 = 512000, capped at 5000
    const delays: number[] = [];
    for (let i = 0; i < 100; i++) {
      delays.push(computeBackoff(10, 1000, 5000));
    }
    for (const d of delays) {
      expect(d).toBeGreaterThanOrEqual(3500);   // 5000 * 0.7
      expect(d).toBeLessThanOrEqual(6500);       // 5000 * 1.3
    }
  });

  it('should handle attempt <= 0 by returning initialDelay with jitter', () => {
    // attempt=0 uses initialDelayMs directly
    const d = computeBackoff(0, 1000, 30000);
    // computeBackoff returns initialDelayMs when attempt <= 0
    expect(d).toBeGreaterThanOrEqual(700);
    expect(d).toBeLessThanOrEqual(1300);
  });
});

// ============================================================================
// isRetryableError (AC-4 predicate tests)
// ============================================================================

describe('isRetryableError', () => {
  it('should return true for RateLimitError', () => {
    expect(isRetryableError(new RateLimitError(), 1)).toBe(true);
  });

  it('should return true for NetworkError', () => {
    expect(isRetryableError(new NetworkError(), 1)).toBe(true);
  });

  it('should return false for ContextWindowExceededError', () => {
    expect(isRetryableError(new ContextWindowExceededError(), 1)).toBe(false);
  });

  it('should return false for ModelNotFoundError', () => {
    expect(isRetryableError(new ModelNotFoundError('gpt-5'), 1)).toBe(false);
  });

  it('should return false for ContentFilterError', () => {
    expect(isRetryableError(new ContentFilterError(), 1)).toBe(false);
  });

  it('should return false for AbortError', () => {
    expect(isRetryableError(new AbortError(), 1)).toBe(false);
  });

  it('should return false for ToolExecutionError', () => {
    expect(isRetryableError(new ToolExecutionError('test', new Error('boom')), 1)).toBe(false);
  });

  it('should return false for MaxTurnsExceededError', () => {
    expect(isRetryableError(new MaxTurnsExceededError(10, 10), 1)).toBe(false);
  });

  it('should return false for ToolApprovalDeniedError', () => {
    expect(isRetryableError(new ToolApprovalDeniedError('cmd'), 1)).toBe(false);
  });

  it('should return false for generic non-retryable LLMError', () => {
    const err = new LLMError('unknown', { code: 'UNKNOWN', retryable: false });
    expect(isRetryableError(err, 1)).toBe(false);
  });

  it('should return true for generic retryable LLMError', () => {
    const err = new LLMError('server error', { code: 'SERVER_ERROR', retryable: true });
    expect(isRetryableError(err, 1)).toBe(true);
  });
});

// ============================================================================
// sleep
// ============================================================================

describe('sleep', () => {
  it('should resolve after the given duration', async () => {
    const start = Date.now();
    await sleep(50);
    const elapsed = Date.now() - start;
    expect(elapsed).toBeGreaterThanOrEqual(40);
  });

  it('should reject with AbortError if signal is already aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(sleep(1000, ac.signal)).rejects.toThrow(AbortError);
  });

  it('should reject with AbortError if signal fires during sleep', async () => {
    const ac = new AbortController();
    const p = sleep(5000, ac.signal);
    setTimeout(() => ac.abort(), 20);
    await expect(p).rejects.toThrow(AbortError);
  });
});

// ============================================================================
// retryWithBackoff -- AC-1: basic retry behavior
// ============================================================================

describe('retryWithBackoff', () => {
  describe('AC-1: retries up to maxAttempts with backoff', () => {
    it('should return immediately on first success', async () => {
      const fn = jest.fn().mockResolvedValue('ok');
      const result = await retryWithBackoff(fn, { maxAttempts: 3, initialDelayMs: 10 });
      expect(result).toBe('ok');
      expect(fn).toHaveBeenCalledTimes(1);
    });

    it('should retry on retryable error and succeed on second attempt', async () => {
      const fn = jest.fn()
        .mockRejectedValueOnce(new RateLimitError())
        .mockResolvedValue('ok');

      const result = await retryWithBackoff(fn, {
        maxAttempts: 3,
        initialDelayMs: 10,
        maxDelayMs: 50,
      });

      expect(result).toBe('ok');
      expect(fn).toHaveBeenCalledTimes(2);
    });

    it('should throw after maxAttempts retryable failures', async () => {
      const fn = jest.fn().mockRejectedValue(new NetworkError());

      await expect(
        retryWithBackoff(fn, {
          maxAttempts: 3,
          initialDelayMs: 10,
          maxDelayMs: 50,
        }),
      ).rejects.toThrow(NetworkError);

      expect(fn).toHaveBeenCalledTimes(3);
    });

    it('should throw if maxAttempts < 1', async () => {
      const fn = jest.fn();
      await expect(retryWithBackoff(fn, { maxAttempts: 0 })).rejects.toThrow(
        'maxAttempts must be >= 1',
      );
      expect(fn).not.toHaveBeenCalled();
    });

    it('should not retry when maxAttempts is 1', async () => {
      const fn = jest.fn().mockRejectedValue(new RateLimitError());
      await expect(
        retryWithBackoff(fn, { maxAttempts: 1, initialDelayMs: 10 }),
      ).rejects.toThrow(RateLimitError);
      expect(fn).toHaveBeenCalledTimes(1);
    });
  });

  // ==========================================================================
  // AC-2: RateLimitError.retryAfter override
  // ==========================================================================

  describe('AC-2: RateLimitError.retryAfter overrides computed backoff', () => {
    it('should use retryAfter seconds converted to ms', async () => {
      const fn = jest.fn()
        .mockRejectedValueOnce(new RateLimitError({ retryAfter: 0.05 })) // 50ms
        .mockResolvedValue('ok');

      const start = Date.now();
      const result = await retryWithBackoff(fn, {
        maxAttempts: 3,
        initialDelayMs: 5000, // Would normally be ~5s, but retryAfter overrides
        maxDelayMs: 10000,
      });
      const elapsed = Date.now() - start;

      expect(result).toBe('ok');
      expect(fn).toHaveBeenCalledTimes(2);
      // Should be around 50ms (retryAfter), not 5000ms (initialDelayMs)
      expect(elapsed).toBeLessThan(500);
    });

    it('should use computed backoff when retryAfter is undefined', async () => {
      const fn = jest.fn()
        .mockRejectedValueOnce(new RateLimitError()) // no retryAfter
        .mockResolvedValue('ok');

      const result = await retryWithBackoff(fn, {
        maxAttempts: 3,
        initialDelayMs: 10,
        maxDelayMs: 50,
      });

      expect(result).toBe('ok');
      expect(fn).toHaveBeenCalledTimes(2);
    });
  });

  // ==========================================================================
  // AC-3: AbortSignal integration
  // ==========================================================================

  describe('AC-3: AbortSignal', () => {
    it('should throw AbortError immediately if signal is already aborted', async () => {
      const fn = jest.fn().mockResolvedValue('ok');
      const ac = new AbortController();
      ac.abort();

      await expect(
        retryWithBackoff(fn, { maxAttempts: 3, signal: ac.signal }),
      ).rejects.toThrow(AbortError);

      expect(fn).not.toHaveBeenCalled();
    });

    it('should throw AbortError if signal fires during retry sleep', async () => {
      const fn = jest.fn().mockRejectedValue(new RateLimitError());
      const ac = new AbortController();

      // Abort after a short delay (during the backoff sleep)
      setTimeout(() => ac.abort(), 30);

      await expect(
        retryWithBackoff(fn, {
          maxAttempts: 5,
          initialDelayMs: 2000,
          signal: ac.signal,
        }),
      ).rejects.toThrow(AbortError);
    });

    it('should throw AbortError from fn without retrying', async () => {
      const fn = jest.fn().mockRejectedValue(new AbortError());

      await expect(
        retryWithBackoff(fn, { maxAttempts: 3, initialDelayMs: 10 }),
      ).rejects.toThrow(AbortError);

      expect(fn).toHaveBeenCalledTimes(1);
    });
  });

  // ==========================================================================
  // AC-4: Non-retryable errors thrown immediately
  // ==========================================================================

  describe('AC-4: non-retryable errors are not retried', () => {
    it('should not retry ModelNotFoundError', async () => {
      const fn = jest.fn().mockRejectedValue(new ModelNotFoundError('gpt-5'));

      await expect(
        retryWithBackoff(fn, { maxAttempts: 3, initialDelayMs: 10 }),
      ).rejects.toThrow(ModelNotFoundError);

      expect(fn).toHaveBeenCalledTimes(1);
    });

    it('should not retry ContextWindowExceededError', async () => {
      const fn = jest.fn().mockRejectedValue(new ContextWindowExceededError());

      await expect(
        retryWithBackoff(fn, { maxAttempts: 3, initialDelayMs: 10 }),
      ).rejects.toThrow(ContextWindowExceededError);

      expect(fn).toHaveBeenCalledTimes(1);
    });

    it('should not retry ContentFilterError', async () => {
      const fn = jest.fn().mockRejectedValue(new ContentFilterError());

      await expect(
        retryWithBackoff(fn, { maxAttempts: 3, initialDelayMs: 10 }),
      ).rejects.toThrow(ContentFilterError);

      expect(fn).toHaveBeenCalledTimes(1);
    });

    it('should classify raw errors and not retry non-retryable ones', async () => {
      // A raw Error with "model not found" should be classified and not retried
      const fn = jest.fn().mockRejectedValue(new Error('model not found'));

      await expect(
        retryWithBackoff(fn, { maxAttempts: 3, initialDelayMs: 10 }),
      ).rejects.toThrow(ModelNotFoundError);

      expect(fn).toHaveBeenCalledTimes(1);
    });

    it('should classify raw errors and retry retryable ones', async () => {
      // A raw Error with "timeout" should be classified as NetworkError (retryable)
      const fn = jest.fn()
        .mockRejectedValueOnce(new Error('Connection timeout'))
        .mockResolvedValue('ok');

      const result = await retryWithBackoff(fn, {
        maxAttempts: 3,
        initialDelayMs: 10,
        maxDelayMs: 50,
      });

      expect(result).toBe('ok');
      expect(fn).toHaveBeenCalledTimes(2);
    });

    it('should not retry HTTP 400 API errors', async () => {
      const fn = jest.fn().mockRejectedValue(new HttpError(
        'HTTP 400: Bad Request',
        'API_ERROR',
        400,
        { error: { type: 'invalid_request_error', message: 'tool_use ids must be unique' } },
      ));

      await expect(
        retryWithBackoff(fn, { maxAttempts: 3, initialDelayMs: 10, maxDelayMs: 50 }),
      ).rejects.toMatchObject({ code: 'API_ERROR', retryable: false, statusCode: 400 });

      expect(fn).toHaveBeenCalledTimes(1);
    });

  });

  // ==========================================================================
  // AC-5: onRetry callback
  // ==========================================================================

  describe('AC-5: onRetry callback', () => {
    it('should invoke onRetry before each retry delay', async () => {
      const fn = jest.fn()
        .mockRejectedValueOnce(new RateLimitError())
        .mockRejectedValueOnce(new NetworkError())
        .mockResolvedValue('ok');

      const onRetry = jest.fn();

      await retryWithBackoff(fn, {
        maxAttempts: 4,
        initialDelayMs: 10,
        maxDelayMs: 50,
        onRetry,
      });

      expect(onRetry).toHaveBeenCalledTimes(2);

      // First onRetry call: attempt=1, error=RateLimitError
      const [attempt1, error1, delay1] = onRetry.mock.calls[0];
      expect(attempt1).toBe(1);
      expect(error1).toBeInstanceOf(RateLimitError);
      expect(typeof delay1).toBe('number');
      expect(delay1).toBeGreaterThan(0);

      // Second onRetry call: attempt=2, error=NetworkError
      const [attempt2, error2, delay2] = onRetry.mock.calls[1];
      expect(attempt2).toBe(2);
      expect(error2).toBeInstanceOf(NetworkError);
      expect(typeof delay2).toBe('number');
    });

    it('should not break retry loop if onRetry throws', async () => {
      const fn = jest.fn()
        .mockRejectedValueOnce(new RateLimitError())
        .mockResolvedValue('ok');

      const onRetry = jest.fn().mockImplementation(() => {
        throw new Error('callback error');
      });

      // Should not throw despite onRetry throwing
      const result = await retryWithBackoff(fn, {
        maxAttempts: 3,
        initialDelayMs: 10,
        maxDelayMs: 50,
        onRetry,
      });

      expect(result).toBe('ok');
      expect(onRetry).toHaveBeenCalledTimes(1);
    });
  });

  // ==========================================================================
  // Custom shouldRetry predicate
  // ==========================================================================

  describe('custom shouldRetry predicate', () => {
    it('should use custom predicate instead of default', async () => {
      const fn = jest.fn().mockRejectedValue(new RateLimitError());

      // Custom predicate says never retry
      const shouldRetry = jest.fn().mockReturnValue(false);

      await expect(
        retryWithBackoff(fn, {
          maxAttempts: 3,
          initialDelayMs: 10,
          shouldRetry,
        }),
      ).rejects.toThrow(RateLimitError);

      expect(fn).toHaveBeenCalledTimes(1);
      expect(shouldRetry).toHaveBeenCalledTimes(1);
    });

    it('should pass attempt number to custom predicate', async () => {
      const fn = jest.fn()
        .mockRejectedValueOnce(new NetworkError())
        .mockRejectedValueOnce(new NetworkError())
        .mockResolvedValue('ok');

      const shouldRetry = jest.fn().mockReturnValue(true);

      await retryWithBackoff(fn, {
        maxAttempts: 5,
        initialDelayMs: 10,
        maxDelayMs: 50,
        shouldRetry,
      });

      expect(shouldRetry).toHaveBeenCalledTimes(2);
      expect(shouldRetry.mock.calls[0][1]).toBe(1);
      expect(shouldRetry.mock.calls[1][1]).toBe(2);
    });
  });
});

// ============================================================================
// DEFAULT_RETRY_OPTIONS
// ============================================================================

describe('DEFAULT_RETRY_OPTIONS', () => {
  it('should have sensible defaults', () => {
    expect(DEFAULT_RETRY_OPTIONS.maxAttempts).toBe(3);
    expect(DEFAULT_RETRY_OPTIONS.initialDelayMs).toBe(1000);
    expect(DEFAULT_RETRY_OPTIONS.maxDelayMs).toBe(30000);
  });
});

// ============================================================================
// ToolFailureTracker -- AC-9: dead-letter annotation
// ============================================================================

describe('ToolFailureTracker (AC-9)', () => {
  let tracker: ToolFailureTracker;

  beforeEach(() => {
    tracker = new ToolFailureTracker(3);
  });

  it('should return undefined for failures below threshold', () => {
    expect(tracker.recordFailure('read_file')).toBeUndefined();
    expect(tracker.recordFailure('read_file')).toBeUndefined();
  });

  it('should return warning when threshold is reached', () => {
    tracker.recordFailure('read_file');
    tracker.recordFailure('read_file');
    const warning = tracker.recordFailure('read_file');

    expect(warning).toBeDefined();
    expect(warning).toContain('read_file');
    expect(warning).toContain('3 consecutive');
    expect(warning).toContain('WARNING');
  });

  it('should continue returning warnings after threshold', () => {
    for (let i = 0; i < 3; i++) tracker.recordFailure('read_file');
    const warning4 = tracker.recordFailure('read_file');
    expect(warning4).toBeDefined();
    expect(warning4).toContain('4 consecutive');
  });

  it('should reset failure count on success', () => {
    tracker.recordFailure('read_file');
    tracker.recordFailure('read_file');
    tracker.recordSuccess('read_file');

    // After reset, should need 3 more failures
    expect(tracker.recordFailure('read_file')).toBeUndefined();
    expect(tracker.recordFailure('read_file')).toBeUndefined();
    expect(tracker.recordFailure('read_file')).toBeDefined();
  });

  it('should track different tools independently', () => {
    tracker.recordFailure('read_file');
    tracker.recordFailure('read_file');
    tracker.recordFailure('write_file'); // different tool

    // read_file at 2, write_file at 1 -- neither at threshold
    expect(tracker.getFailureCount('read_file')).toBe(2);
    expect(tracker.getFailureCount('write_file')).toBe(1);
  });

  it('should report correct failure counts', () => {
    expect(tracker.getFailureCount('read_file')).toBe(0);
    tracker.recordFailure('read_file');
    expect(tracker.getFailureCount('read_file')).toBe(1);
    tracker.recordSuccess('read_file');
    expect(tracker.getFailureCount('read_file')).toBe(0);
  });

  it('should clear all state on reset()', () => {
    tracker.recordFailure('read_file');
    tracker.recordFailure('write_file');
    tracker.reset();

    expect(tracker.getFailureCount('read_file')).toBe(0);
    expect(tracker.getFailureCount('write_file')).toBe(0);
  });

  it('should support custom threshold', () => {
    const custom = new ToolFailureTracker(1);
    const warning = custom.recordFailure('test');
    expect(warning).toBeDefined();
  });
});

// ============================================================================
// Config schema integration -- AC-7
// ============================================================================

describe('AC-7: retry config schema', () => {
  // Import config schema for validation testing
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { ConfigSchema } = require('../config');

  it('should accept valid retry config', () => {
    const result = ConfigSchema.safeParse({
      retry: {
        maxAttempts: 5,
        initialDelayMs: 2000,
        maxDelayMs: 60000,
      },
    });
    expect(result.success).toBe(true);
  });

  it('should accept empty retry config', () => {
    const result = ConfigSchema.safeParse({
      retry: {},
    });
    expect(result.success).toBe(true);
  });

  it('should accept config without retry section', () => {
    const result = ConfigSchema.safeParse({});
    expect(result.success).toBe(true);
  });

  it('should reject maxAttempts < 1', () => {
    const result = ConfigSchema.safeParse({
      retry: { maxAttempts: 0 },
    });
    expect(result.success).toBe(false);
  });

  it('should reject maxAttempts > 10', () => {
    const result = ConfigSchema.safeParse({
      retry: { maxAttempts: 11 },
    });
    expect(result.success).toBe(false);
  });

  it('should reject negative initialDelayMs', () => {
    const result = ConfigSchema.safeParse({
      retry: { initialDelayMs: -1 },
    });
    expect(result.success).toBe(false);
  });
});
