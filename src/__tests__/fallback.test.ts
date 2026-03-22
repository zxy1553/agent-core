/**
 * Tests for Model Fallback -- Feature 50
 */

import {
  ModelAvailabilityService,
  getModelAvailabilityService,
  resetModelAvailabilityService,
  FallbackHandler,
  createFallbackHandler,
  shouldTriggerFallback,
} from '../fallback';
import { RateLimitError, NetworkError, LLMError, ContextWindowExceededError } from '../errors';
import type { FallbackConfig, ModelFallbackEvent } from '../fallback';

// ============================================================================
// ModelAvailabilityService Tests
// ============================================================================

describe('ModelAvailabilityService', () => {
  let service: ModelAvailabilityService;

  beforeEach(() => {
    service = new ModelAvailabilityService();
  });

  describe('basic availability', () => {
    it('should report healthy for unknown models', () => {
      const snapshot = service.snapshot('unknown-model');
      expect(snapshot.available).toBe(true);
    });

    it('should mark model as terminal', () => {
      service.markTerminal('model-a', 'quota');
      const snapshot = service.snapshot('model-a');
      expect(snapshot.available).toBe(false);
      expect(snapshot.reason).toBe('quota');
    });

    it('should mark model for sticky retry', () => {
      service.markRetryOncePerTurn('model-b');
      const snapshot = service.snapshot('model-b');
      expect(snapshot.available).toBe(true); // Not consumed yet
    });
  });

  describe('model selection', () => {
    it('should select first available model', () => {
      const models = ['model-a', 'model-b', 'model-c'];
      const result = service.selectFirstAvailable(models);
      expect(result.selectedModel).toBe('model-a');
      expect(result.skipped).toEqual([]);
    });

    it('should skip terminal models', () => {
      service.markTerminal('model-a', 'quota');
      const models = ['model-a', 'model-b', 'model-c'];
      const result = service.selectFirstAvailable(models);
      expect(result.selectedModel).toBe('model-b');
      expect(result.skipped).toEqual([{ model: 'model-a', reason: 'quota' }]);
    });

    it('should skip sticky_retry models after one attempt', () => {
      service.markRetryOncePerTurn('model-a');
      service.consumeStickyAttempt('model-a');
      const models = ['model-a', 'model-b'];
      const result = service.selectFirstAvailable(models);
      expect(result.selectedModel).toBe('model-b');
      expect(result.skipped).toContainEqual({ model: 'model-a', reason: 'retry_once_per_turn' });
    });

    it('should return null when all models are terminal', () => {
      service.markTerminal('model-a', 'quota');
      service.markTerminal('model-b', 'quota');
      const models = ['model-a', 'model-b'];
      const result = service.selectFirstAvailable(models);
      expect(result.selectedModel).toBeNull();
      expect(result.skipped.length).toBe(2);
    });
  });

  describe('turn reset', () => {
    it('should reset sticky_retry states on turn boundary', () => {
      service.markRetryOncePerTurn('model-a');
      service.consumeStickyAttempt('model-a');
      expect(service.snapshot('model-a').available).toBe(false);

      service.resetTurn();
      expect(service.snapshot('model-a').available).toBe(true);
    });

    it('should not reset terminal states on turn boundary', () => {
      service.markTerminal('model-a', 'quota');
      service.resetTurn();
      expect(service.snapshot('model-a').available).toBe(false);
    });
  });

  describe('full reset', () => {
    it('should reset all states', () => {
      service.markTerminal('model-a', 'quota');
      service.markRetryOncePerTurn('model-b');
      service.reset();
      expect(service.snapshot('model-a').available).toBe(true);
      expect(service.snapshot('model-b').available).toBe(true);
    });
  });
});

describe('getModelAvailabilityService singleton', () => {
  beforeEach(() => {
    resetModelAvailabilityService();
  });

  it('should return the same instance', () => {
    const instance1 = getModelAvailabilityService();
    const instance2 = getModelAvailabilityService();
    expect(instance1).toBe(instance2);
  });

  it('should reset to new instance', () => {
    const instance1 = getModelAvailabilityService();
    instance1.markTerminal('model-a', 'quota');
    resetModelAvailabilityService();
    const instance2 = getModelAvailabilityService();
    expect(instance2.snapshot('model-a').available).toBe(true);
  });
});

// ============================================================================
// shouldTriggerFallback Tests
// ============================================================================

describe('shouldTriggerFallback', () => {
  it('should trigger on RateLimitError', () => {
    const error = new RateLimitError('Rate limit exceeded', 429);
    const decision = shouldTriggerFallback(error);
    expect(decision.shouldFallback).toBe(true);
    expect(decision.reason).toBe('rate_limit');
    expect(decision.isTerminal).toBe(true);
  });

  it('should trigger on NetworkError', () => {
    const error = new NetworkError('Connection timeout', 503);
    const decision = shouldTriggerFallback(error);
    expect(decision.shouldFallback).toBe(true);
    expect(decision.reason).toBe('network');
    expect(decision.isTerminal).toBe(false);
  });

  it('should trigger on LLMError with capacity message', () => {
    const error = new LLMError('Service is overloaded', 503, 'capacity_exceeded');
    const decision = shouldTriggerFallback(error);
    expect(decision.shouldFallback).toBe(true);
    expect(decision.reason).toBe('capacity');
  });

  it('should NOT trigger on ContextWindowExceededError', () => {
    const error = new ContextWindowExceededError('Context too long', 400);
    const decision = shouldTriggerFallback(error);
    expect(decision.shouldFallback).toBe(false);
  });

  it('should NOT trigger on generic LLMError', () => {
    const error = new LLMError('Unknown error', 500, 'unknown');
    const decision = shouldTriggerFallback(error);
    expect(decision.shouldFallback).toBe(false);
  });

  it('should detect 429 in error message', () => {
    const error = new Error('429 Too Many Requests');
    const decision = shouldTriggerFallback(error);
    expect(decision.shouldFallback).toBe(true);
    expect(decision.reason).toBe('rate_limit');
  });

  it('should detect rate limit in error message', () => {
    const error = new Error('Rate limit exceeded - please wait');
    const decision = shouldTriggerFallback(error);
    expect(decision.shouldFallback).toBe(true);
    expect(decision.reason).toBe('rate_limit');
  });

  it('should detect 503 in error message', () => {
    const error = new Error('503 Service Unavailable');
    const decision = shouldTriggerFallback(error);
    expect(decision.shouldFallback).toBe(true);
    expect(decision.reason).toBe('capacity');
  });
});

// ============================================================================
// FallbackHandler Tests
// ============================================================================

describe('FallbackHandler', () => {
  let availabilityService: ModelAvailabilityService;
  let emittedEvents: ModelFallbackEvent[];
  let handler: FallbackHandler;

  beforeEach(() => {
    availabilityService = new ModelAvailabilityService();
    emittedEvents = [];
    handler = createFallbackHandler(
      'primary-model',
      {
        enabled: true,
        chain: [
          { model: 'primary-model' },
          { model: 'fallback-model-1' },
          { model: 'fallback-model-2', isLastResort: true },
        ],
      },
      availabilityService,
      (event) => emittedEvents.push(event),
    );
  });

  describe('initialization', () => {
    it('should be enabled by default', () => {
      expect(handler.isEnabled()).toBe(true);
    });

    it('should return the fallback chain', () => {
      const chain = handler.getChain();
      expect(chain).toHaveLength(3);
      expect(chain[0].model).toBe('primary-model');
      expect(chain[1].model).toBe('fallback-model-1');
      expect(chain[2].model).toBe('fallback-model-2');
      expect(chain[2].isLastResort).toBe(true);
    });

    it('should use primary model when no chain configured', () => {
      const noChainHandler = createFallbackHandler(
        'only-model',
        undefined,
        availabilityService,
      );
      expect(noChainHandler.getChain()).toHaveLength(1);
      expect(noChainHandler.getChain()[0].model).toBe('only-model');
    });
  });

  describe('error handling', () => {
    it('should fallback to next model on RateLimitError', () => {
      const error = new RateLimitError('Rate limited', 429);
      const result = handler.handleError(error, 'primary-model');

      expect(result.success).toBe(true);
      expect(result.newModel).toBe('fallback-model-1');
      expect(result.event).toBeDefined();
      expect(result.event?.reason).toBe('rate_limit');
      expect(result.event?.originalModel).toBe('primary-model');
      expect(result.event?.fallbackModel).toBe('fallback-model-1');
      expect(result.event?.isLastResort).toBe(false);
    });

    it('should fallback to next model on NetworkError', () => {
      const error = new NetworkError('Connection failed', 503);
      const result = handler.handleError(error, 'primary-model');

      // NetworkError triggers sticky retry, so same model is returned first
      expect(result.success).toBe(true);
      expect(result.newModel).toBe('primary-model');
      // No event is emitted for sticky retry (same model)
      expect(result.event).toBeUndefined();
    });

    it('should fallback to next model after sticky retry consumed', () => {
      // First error - sticky retry
      const error1 = new NetworkError('Connection failed', 503);
      const result1 = handler.handleError(error1, 'primary-model');
      expect(result1.newModel).toBe('primary-model');

      // Second error on same model - should fallback
      const error2 = new NetworkError('Connection failed again', 503);
      const result2 = handler.handleError(error2, 'primary-model');
      expect(result2.success).toBe(true);
      expect(result2.newModel).toBe('fallback-model-1');
      expect(result2.event?.reason).toBe('network');
    });

    it('should mark model as terminal on RateLimitError', () => {
      const error = new RateLimitError('Rate limited', 429);
      handler.handleError(error, 'primary-model');

      const snapshot = availabilityService.snapshot('primary-model');
      expect(snapshot.available).toBe(false);
      expect(snapshot.reason).toBe('quota');
    });

    it('should mark model as sticky_retry on NetworkError', () => {
      const error = new NetworkError('Connection failed', 503);
      handler.handleError(error, 'primary-model');

      // After handling, the model is marked for sticky_retry but the attempt is consumed
      // (since handler returns same model for sticky retry)
      const snapshot = availabilityService.snapshot('primary-model');
      expect(snapshot.available).toBe(false);
      expect(snapshot.reason).toBe('retry_once_per_turn');
    });

    it('should skip terminal models', () => {
      // First, mark primary as terminal
      availabilityService.markTerminal('primary-model', 'quota');

      const error = new NetworkError('Connection failed', 503);
      const result = handler.handleError(error, 'primary-model');

      expect(result.success).toBe(true);
      expect(result.newModel).toBe('fallback-model-1');
    });

    it('should use last resort model when others are terminal', () => {
      availabilityService.markTerminal('primary-model', 'quota');
      availabilityService.markTerminal('fallback-model-1', 'quota');

      const error = new NetworkError('Connection failed', 503);
      const result = handler.handleError(error, 'primary-model');

      expect(result.success).toBe(true);
      expect(result.newModel).toBe('fallback-model-2');
      expect(result.event?.isLastResort).toBe(true);
    });

    it('should fail when no models available', () => {
      availabilityService.markTerminal('primary-model', 'quota');
      availabilityService.markTerminal('fallback-model-1', 'quota');
      availabilityService.markTerminal('fallback-model-2', 'quota');

      const error = new NetworkError('Connection failed', 503);
      const result = handler.handleError(error, 'primary-model');

      expect(result.success).toBe(false);
      expect(result.error).toContain('No available models');
    });

    it('should not fallback for non-triggerable errors', () => {
      const error = new ContextWindowExceededError('Context too long', 400);
      const result = handler.handleError(error, 'primary-model');

      expect(result.success).toBe(false);
      expect(result.error).toContain('does not trigger fallback');
    });

    it('should emit event for user notification', () => {
      const error = new RateLimitError('Rate limited', 429);
      handler.handleError(error, 'primary-model');

      expect(emittedEvents).toHaveLength(1);
      expect(emittedEvents[0].originalModel).toBe('primary-model');
      expect(emittedEvents[0].fallbackModel).toBe('fallback-model-1');
    });
  });

  describe('disabled fallback', () => {
    it('should not handle errors when disabled', () => {
      const disabledHandler = createFallbackHandler(
        'primary-model',
        { enabled: false },
        availabilityService,
        (event) => emittedEvents.push(event),
      );

      const error = new RateLimitError('Rate limited', 429);
      const result = disabledHandler.handleError(error, 'primary-model');

      expect(result.success).toBe(false);
      expect(result.error).toContain('disabled');
      expect(emittedEvents).toHaveLength(0);
    });
  });

  describe('turn reset', () => {
    it('should reset turn state', () => {
      // First, trigger a sticky retry
      handler.handleError(new NetworkError('Failed', 503), 'primary-model');
      // Consume the sticky attempt
      availabilityService.consumeStickyAttempt('primary-model');
      expect(availabilityService.snapshot('primary-model').available).toBe(false);

      // Reset turn should make it available again
      handler.resetTurn();
      expect(availabilityService.snapshot('primary-model').available).toBe(true);
    });
  });

  describe('full reset', () => {
    it('should reset all state', () => {
      handler.handleError(new RateLimitError('Limited', 429), 'primary-model');
      expect(availabilityService.snapshot('primary-model').available).toBe(false);

      handler.reset();
      expect(availabilityService.snapshot('primary-model').available).toBe(true);
    });
  });
});
