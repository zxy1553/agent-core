import { ContextRuntime, DefaultCompactionPolicy } from '../contextRuntime';
import type { ContextRuntimeConfig, ContextRuntimeState } from '../contextRuntime';
import type { LLMMessage } from '../llm/types';

function makeContent(approxTokens: number): string {
  return 'x'.repeat(approxTokens * 4);
}

describe('ContextRuntime', () => {
  const defaultConfig: ContextRuntimeConfig = {
    contextWindow: 128000,
    reservedOutputTokens: 8000,
    warningRatio: 0.7,
    compactRatio: 0.85,
    blockingRatio: 0.95,
    pruneKeepTokens: 40000,
    keepRecentCount: 4,
    circuitBreakerThreshold: 3,
  };

  describe('initialization', () => {
    it('computes effectiveWindow and thresholds from config', () => {
      const runtime = new ContextRuntime(defaultConfig);
      const state = runtime.getState();

      expect(state.contextWindow).toBe(128000);
      expect(state.reservedOutputTokens).toBe(8000);
      expect(state.effectiveWindow).toBe(120000);
      expect(state.warningThreshold).toBe(84000);
      expect(state.compactThreshold).toBe(102000);
      expect(state.blockingThreshold).toBe(114000);
      expect(state.stage).toBe('healthy');
      expect(state.estimatedTokens).toBe(0);
      expect(state.consecutiveFailures).toBe(0);
      expect(state.circuitBreakerOpen).toBe(false);
    });

    it('stores config values', () => {
      const runtime = new ContextRuntime(defaultConfig);
      const config = runtime.getConfig();

      expect(config.contextWindow).toBe(128000);
      expect(config.reservedOutputTokens).toBe(8000);
      expect(config.warningRatio).toBe(0.7);
      expect(config.compactRatio).toBe(0.85);
      expect(config.blockingRatio).toBe(0.95);
      expect(config.pruneKeepTokens).toBe(40000);
      expect(config.keepRecentCount).toBe(4);
      expect(config.circuitBreakerThreshold).toBe(3);
    });

    it('has no lastCompaction initially', () => {
      const runtime = new ContextRuntime(defaultConfig);
      const state = runtime.getState();

      expect(state.lastCompaction).toBeUndefined();
    });

    it('accepts custom config values', () => {
      const customConfig: ContextRuntimeConfig = {
        contextWindow: 200000,
        reservedOutputTokens: 10000,
        warningRatio: 0.6,
        compactRatio: 0.8,
        blockingRatio: 0.9,
        pruneKeepTokens: 50000,
        keepRecentCount: 6,
        circuitBreakerThreshold: 5,
      };
      const runtime = new ContextRuntime(customConfig);
      const state = runtime.getState();

      // effectiveWindow = 200000 - 10000 = 190000
      expect(state.effectiveWindow).toBe(190000);
      // warningThreshold = floor(190000 * 0.6) = 114000
      expect(state.warningThreshold).toBe(114000);
      // compactThreshold = floor(190000 * 0.8) = 152000
      expect(state.compactThreshold).toBe(152000);
      // blockingThreshold = floor(190000 * 0.9) = 171000
      expect(state.blockingThreshold).toBe(171000);
    });
  });

  describe('refreshTokenEstimate', () => {
    it('should update estimatedTokens and derive healthy stage', () => {
      const runtime = new ContextRuntime(defaultConfig);
      const messages: LLMMessage[] = [
        { role: 'user', content: makeContent(15000) },
      ];

      runtime.refreshTokenEstimate(messages);
      const state = runtime.getState();

      expect(state.estimatedTokens).toBe(15000);
      expect(state.stage).toBe('healthy');
    });

    it('should derive warning stage when above warningThreshold', () => {
      const runtime = new ContextRuntime(defaultConfig);
      // warningThreshold = 84000
      const messages: LLMMessage[] = [
        { role: 'user', content: makeContent(85000) },
      ];

      runtime.refreshTokenEstimate(messages);
      const state = runtime.getState();

      expect(state.estimatedTokens).toBe(85000);
      expect(state.stage).toBe('warning');
    });

    it('should derive compact_required stage when above compactThreshold', () => {
      const runtime = new ContextRuntime(defaultConfig);
      // compactThreshold = 102000
      const messages: LLMMessage[] = [
        { role: 'user', content: makeContent(105000) },
      ];

      runtime.refreshTokenEstimate(messages);
      const state = runtime.getState();

      expect(state.estimatedTokens).toBe(105000);
      expect(state.stage).toBe('compact_required');
    });

    it('should derive compact_required when above blockingThreshold too', () => {
      const runtime = new ContextRuntime(defaultConfig);
      // blockingThreshold = 114000
      const messages: LLMMessage[] = [
        { role: 'user', content: makeContent(115000) },
      ];

      runtime.refreshTokenEstimate(messages);
      const state = runtime.getState();

      expect(state.estimatedTokens).toBe(115000);
      expect(state.stage).toBe('compact_required');
    });

    it('should not override compacting stage', () => {
      const runtime = new ContextRuntime(defaultConfig);
      // First, set stage to compacting by accessing internal state
      // We need to trigger compacting state - use refreshTokenEstimate then manually set
      // For now, we test via the public API by checking the behavior
      const messages: LLMMessage[] = [
        { role: 'user', content: makeContent(15000) },
      ];

      // Force the stage to 'compacting' via internal mechanism
      // We'll use Object access to set it for testing
      (runtime as unknown as { state: { stage: string } }).state.stage = 'compacting';

      runtime.refreshTokenEstimate(messages);
      const state = runtime.getState();

      expect(state.estimatedTokens).toBe(15000);
      expect(state.stage).toBe('compacting');
    });

    it('should handle multipart content messages', () => {
      const runtime = new ContextRuntime(defaultConfig);
      const messages: LLMMessage[] = [
        {
          role: 'user',
          content: [
            { type: 'text', text: makeContent(10000) },
            { type: 'text', text: makeContent(5000) },
          ],
        },
      ];

      runtime.refreshTokenEstimate(messages);
      const state = runtime.getState();

      expect(state.estimatedTokens).toBe(15000);
      expect(state.stage).toBe('healthy');
    });

    it('should handle empty content', () => {
      const runtime = new ContextRuntime(defaultConfig);
      const messages: LLMMessage[] = [
        { role: 'user', content: '' },
      ];

      runtime.refreshTokenEstimate(messages);
      const state = runtime.getState();

      expect(state.estimatedTokens).toBe(0);
      expect(state.stage).toBe('healthy');
    });
  });

  describe('uses DefaultCompactionPolicy by default', () => {
    it('should use DefaultCompactionPolicy when no policy is provided', () => {
      const runtime = new ContextRuntime(defaultConfig);
      expect(runtime.getPolicy()).toBeInstanceOf(DefaultCompactionPolicy);
    });
  });
});

describe('DefaultCompactionPolicy', () => {
  function makeState(overrides: Partial<ContextRuntimeState>): ContextRuntimeState {
    return {
      estimatedTokens: 0,
      contextWindow: 128000,
      reservedOutputTokens: 8000,
      effectiveWindow: 120000,
      warningThreshold: 84000,
      compactThreshold: 102000,
      blockingThreshold: 114000,
      stage: 'healthy',
      consecutiveFailures: 0,
      circuitBreakerOpen: false,
      ...overrides,
    };
  }

  const policy = new DefaultCompactionPolicy();

  it('returns none when below compactThreshold', () => {
    const state = makeState({ estimatedTokens: 50000 });
    const decision = policy.evaluate(state);
    expect(decision).toEqual({ action: 'none' });
  });

  it('returns none when in warning stage but below compactThreshold', () => {
    const state = makeState({ estimatedTokens: 90000, stage: 'warning' });
    const decision = policy.evaluate(state);
    expect(decision).toEqual({ action: 'none' });
  });

  it('returns hybrid when above compactThreshold', () => {
    const state = makeState({ estimatedTokens: 105000 });
    const decision = policy.evaluate(state);
    expect(decision).toEqual({ action: 'hybrid' });
  });

  it('returns blocked when above blockingThreshold', () => {
    const state = makeState({ estimatedTokens: 115000 });
    const decision = policy.evaluate(state);
    expect(decision.action).toBe('blocked');
    expect(decision.reason).toBeDefined();
    expect(typeof decision.reason).toBe('string');
  });

  it('returns prune when circuit breaker is open', () => {
    const state = makeState({
      estimatedTokens: 105000,
      circuitBreakerOpen: true,
    });
    const decision = policy.evaluate(state);
    expect(decision).toEqual({ action: 'prune' });
  });
});
