import { ContextRuntime, DefaultCompactionPolicy } from '../contextRuntime';
import type {
  ContextRuntimeConfig,
  ContextRuntimeState,
  CompactionPolicy,
  CompactionResult,
  CompactionDecision,
  CompactionOptions,
} from '../contextRuntime';
import type { LLMMessage } from '../llm/types';
import type { LLMProvider } from '../llm/types';
import type { ConversationSession } from '../session';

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

// ---------------------------------------------------------------------------
// DefaultCompactionPolicy.execute() tests
// ---------------------------------------------------------------------------

describe('DefaultCompactionPolicy.execute()', () => {
  function createMockSession(
    estimatedTokens: number,
    afterPruneTokens?: number,
  ) {
    const afterPrune = afterPruneTokens ?? estimatedTokens * 0.7;
    return {
      prune: jest.fn().mockReturnValue({
        tokensSaved: estimatedTokens - afterPrune,
        messagesPruned: 3,
      }),
      estimateTokens: jest.fn()
        .mockReturnValueOnce(estimatedTokens)   // before prune
        .mockReturnValueOnce(afterPrune)         // after prune
        .mockReturnValueOnce(50000),             // after summarize
      getMessages: jest.fn().mockReturnValue([
        { role: 'system', content: 'instructions' },
        { role: 'user', content: 'old 1' },
        { role: 'assistant', content: 'reply 1' },
        { role: 'user', content: 'old 2' },
        { role: 'assistant', content: 'reply 2' },
        { role: 'user', content: 'recent 1' },
        { role: 'assistant', content: 'recent 2' },
        { role: 'user', content: 'recent 3' },
        { role: 'assistant', content: 'recent 4' },
      ]),
      replaceMessages: jest.fn(),
      buildCompactPrompt: jest.fn().mockReturnValue('conversation text'),
      config: { model: 'gpt-4' },
    } as unknown as ConversationSession;
  }

  function createMockProvider(summaryText: string = 'This is a summary') {
    return {
      name: 'mock',
      complete: jest.fn().mockResolvedValue({
        id: 'resp-1',
        model: 'gpt-4',
        content: summaryText,
        toolCalls: [],
        finishReason: 'stop',
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
        message: { role: 'assistant', content: summaryText },
      }),
      stream: jest.fn(),
    } as unknown as LLMProvider;
  }

  const policy = new DefaultCompactionPolicy();

  it('returns prune-only result when prune frees enough tokens', async () => {
    // afterPrune = 70000, which is 100000 * 0.7 <= 100000 * 0.85
    const session = createMockSession(100000);
    const provider = createMockProvider();

    const result = await policy.execute(session, provider, {});

    expect(result.method).toBe('prune');
    expect(result.beforeTokens).toBe(100000);
    expect(result.afterTokens).toBe(70000);
    expect(result.freedTokens).toBe(30000);
    expect(result.summaryInserted).toBe(false);
    expect(result.warnings).toEqual([]);
    expect(session.prune).toHaveBeenCalledWith(40000);
    expect(provider.complete).not.toHaveBeenCalled();
  });

  it('returns hybrid result when prune is insufficient and summarization succeeds', async () => {
    // afterPrune = 95000, which is > 100000 * 0.85 = 85000, so summarize
    const session = createMockSession(100000, 95000);
    const provider = createMockProvider('Summary of old conversation');

    const result = await policy.execute(session, provider, { keepRecentCount: 4 });

    expect(result.method).toBe('hybrid');
    expect(result.beforeTokens).toBe(100000);
    expect(result.afterTokens).toBe(50000); // third estimateTokens call
    expect(result.freedTokens).toBe(50000);
    expect(result.summaryInserted).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(provider.complete).toHaveBeenCalled();
    expect(session.replaceMessages).toHaveBeenCalled();

    // Verify the replacement includes system + summary + recent messages
    const replaceCall = (session.replaceMessages as jest.Mock).mock.calls[0][0];
    expect(replaceCall[0]).toEqual({ role: 'system', content: 'instructions' });
    expect(replaceCall[1]).toEqual({
      role: 'system',
      content: '[Conversation summary]\nSummary of old conversation',
    });
    // Last 4 messages should be the recent ones
    expect(replaceCall.length).toBe(6); // 1 system + 1 summary + 4 recent
  });

  it('returns prune result with warning when summarization fails', async () => {
    const session = createMockSession(100000, 95000);
    const provider = {
      name: 'mock',
      complete: jest.fn().mockRejectedValue(new Error('LLM API timeout')),
      stream: jest.fn(),
    } as unknown as LLMProvider;

    const result = await policy.execute(session, provider, {});

    expect(result.method).toBe('prune');
    expect(result.beforeTokens).toBe(100000);
    expect(result.afterTokens).toBe(95000);
    expect(result.freedTokens).toBe(5000);
    expect(result.summaryInserted).toBe(false);
    expect(result.warnings.length).toBe(1);
    expect(result.warnings[0]).toContain('LLM API timeout');
    expect(session.replaceMessages).not.toHaveBeenCalled();
  });

  it('skips summarization when too few non-system messages', async () => {
    const session = {
      prune: jest.fn().mockReturnValue({ tokensSaved: 100, messagesPruned: 0 }),
      estimateTokens: jest.fn()
        .mockReturnValueOnce(100000)  // before
        .mockReturnValueOnce(95000),  // after prune (not enough)
      getMessages: jest.fn().mockReturnValue([
        { role: 'system', content: 'instructions' },
        { role: 'user', content: 'msg 1' },
        { role: 'assistant', content: 'msg 2' },
      ]),
      replaceMessages: jest.fn(),
      buildCompactPrompt: jest.fn(),
      config: { model: 'gpt-4' },
    } as unknown as ConversationSession;
    const provider = createMockProvider();

    const result = await policy.execute(session, provider, { keepRecentCount: 4 });

    expect(result.method).toBe('prune');
    expect(result.summaryInserted).toBe(false);
    expect(result.warnings).toContain('Too few non-system messages for summarization');
    expect(provider.complete).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// ContextRuntime.evaluateAndCompact() tests
// ---------------------------------------------------------------------------

describe('ContextRuntime.evaluateAndCompact()', () => {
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

  // compactThreshold = floor(120000 * 0.85) = 102000
  // blockingThreshold = floor(120000 * 0.95) = 114000

  function createMockSession(tokens: number) {
    // Generate content large enough to produce the desired token count
    // refreshTokenEstimate uses bytes/4, so we need tokens*4 bytes
    const bigContent = 'x'.repeat(tokens * 4);
    return {
      estimateTokens: jest.fn().mockReturnValue(tokens),
      getMessages: jest.fn().mockReturnValue([
        { role: 'system', content: bigContent },
      ]),
      prune: jest.fn().mockReturnValue({ tokensSaved: 5000, messagesPruned: 2 }),
      replaceMessages: jest.fn(),
      buildCompactPrompt: jest.fn().mockReturnValue('text'),
      config: { model: 'gpt-4' },
    } as unknown as ConversationSession;
  }

  function createMockProvider(summaryText: string = 'Summary') {
    return {
      name: 'mock',
      complete: jest.fn().mockResolvedValue({
        id: 'resp-1',
        model: 'gpt-4',
        content: summaryText,
        toolCalls: [],
        finishReason: 'stop',
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
        message: { role: 'assistant', content: summaryText },
      }),
      stream: jest.fn(),
    } as unknown as LLMProvider;
  }

  it('returns none when tokens are below compactThreshold', async () => {
    const runtime = new ContextRuntime(defaultConfig);
    const session = createMockSession(50000);
    const provider = createMockProvider();

    const result = await runtime.evaluateAndCompact(session, provider);

    expect(result.method).toBe('none');
    expect(result.freedTokens).toBe(0);
    expect(result.summaryInserted).toBe(false);
    expect(result.warnings).toEqual([]);
  });

  it('executes compaction when tokens exceed compactThreshold', async () => {
    // Use a custom policy to control behavior precisely
    const mockResult: CompactionResult = {
      method: 'hybrid',
      beforeTokens: 105000,
      afterTokens: 60000,
      freedTokens: 45000,
      summaryInserted: true,
      warnings: [],
    };
    const mockPolicy: CompactionPolicy = {
      evaluate: jest.fn().mockReturnValue({ action: 'hybrid' }),
      execute: jest.fn().mockResolvedValue(mockResult),
    };

    const runtime = new ContextRuntime(defaultConfig, mockPolicy);
    const session = createMockSession(105000);
    const provider = createMockProvider();

    const result = await runtime.evaluateAndCompact(session, provider);

    expect(result.method).toBe('hybrid');
    expect(result.summaryInserted).toBe(true);
    expect(result.freedTokens).toBe(45000);
    expect(mockPolicy.execute).toHaveBeenCalled();
  });

  it('records lastCompaction with correct turnIndex after successful compaction', async () => {
    const mockResult: CompactionResult = {
      method: 'hybrid',
      beforeTokens: 105000,
      afterTokens: 60000,
      freedTokens: 45000,
      summaryInserted: true,
      warnings: [],
    };
    const mockPolicy: CompactionPolicy = {
      evaluate: jest.fn().mockReturnValue({ action: 'hybrid' }),
      execute: jest.fn().mockResolvedValue(mockResult),
    };

    const runtime = new ContextRuntime(defaultConfig, mockPolicy);
    const session = createMockSession(105000);
    const provider = createMockProvider();

    await runtime.evaluateAndCompact(session, provider, { turnIndex: 7 });

    const state = runtime.getState();
    expect(state.lastCompaction).toBeDefined();
    expect(state.lastCompaction!.turnIndex).toBe(7);
    expect(state.lastCompaction!.method).toBe('hybrid');
    expect(state.lastCompaction!.beforeTokens).toBe(105000);
    expect(state.lastCompaction!.afterTokens).toBe(60000);
    expect(state.lastCompaction!.freedTokens).toBe(45000);
    expect(state.lastCompaction!.timestamp).toBeDefined();
  });

  it('opens circuit breaker after 3 consecutive summarization failures', async () => {
    const failResult: CompactionResult = {
      method: 'prune',
      beforeTokens: 105000,
      afterTokens: 100000,
      freedTokens: 5000,
      summaryInserted: false,
      warnings: ['Summarization failed: LLM error'],
    };
    const mockPolicy: CompactionPolicy = {
      evaluate: jest.fn().mockReturnValue({ action: 'hybrid' }),
      execute: jest.fn().mockResolvedValue(failResult),
    };

    const runtime = new ContextRuntime(defaultConfig, mockPolicy);
    const session = createMockSession(105000);
    const provider = createMockProvider();

    await runtime.evaluateAndCompact(session, provider);
    await runtime.evaluateAndCompact(session, provider);
    await runtime.evaluateAndCompact(session, provider);

    const state = runtime.getState();
    expect(state.consecutiveFailures).toBe(3);
    expect(state.circuitBreakerOpen).toBe(true);
  });

  it('resets circuit breaker on successful summarization', async () => {
    const failResult: CompactionResult = {
      method: 'prune',
      beforeTokens: 105000,
      afterTokens: 100000,
      freedTokens: 5000,
      summaryInserted: false,
      warnings: ['Summarization failed: LLM error'],
    };
    const successResult: CompactionResult = {
      method: 'hybrid',
      beforeTokens: 105000,
      afterTokens: 60000,
      freedTokens: 45000,
      summaryInserted: true,
      warnings: [],
    };
    const mockPolicy: CompactionPolicy = {
      evaluate: jest.fn().mockReturnValue({ action: 'hybrid' }),
      execute: jest.fn()
        .mockResolvedValueOnce(failResult)
        .mockResolvedValueOnce(failResult)
        .mockResolvedValueOnce(successResult),
    };

    const runtime = new ContextRuntime(defaultConfig, mockPolicy);
    const session = createMockSession(105000);
    const provider = createMockProvider();

    await runtime.evaluateAndCompact(session, provider);
    await runtime.evaluateAndCompact(session, provider);
    // Two failures so far
    expect(runtime.getState().consecutiveFailures).toBe(2);

    // Now succeed
    await runtime.evaluateAndCompact(session, provider);
    const state = runtime.getState();
    expect(state.consecutiveFailures).toBe(0);
    expect(state.circuitBreakerOpen).toBe(false);
  });

  it('logs warning and returns blocked result when action is blocked', async () => {
    const mockPolicy: CompactionPolicy = {
      evaluate: jest.fn().mockReturnValue({
        action: 'blocked',
        reason: 'Token usage exceeds blocking threshold',
      }),
      execute: jest.fn(),
    };

    const runtime = new ContextRuntime(defaultConfig, mockPolicy);
    const session = createMockSession(115000);
    const provider = createMockProvider();

    const result = await runtime.evaluateAndCompact(session, provider);

    expect(result.method).toBe('none');
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warnings[0]).toContain('blocked');
    expect(mockPolicy.execute).not.toHaveBeenCalled();
  });

  it('restores stage from compacting in finally block', async () => {
    const mockPolicy: CompactionPolicy = {
      evaluate: jest.fn().mockReturnValue({ action: 'hybrid' }),
      execute: jest.fn().mockRejectedValue(new Error('crash')),
    };

    const runtime = new ContextRuntime(defaultConfig, mockPolicy);
    const session = createMockSession(105000);
    const provider = createMockProvider();

    await runtime.evaluateAndCompact(session, provider);

    const state = runtime.getState();
    // Stage should NOT be 'compacting' after completion
    expect(state.stage).not.toBe('compacting');
  });

  it('increments consecutiveFailures when execute() throws', async () => {
    const mockPolicy: CompactionPolicy = {
      evaluate: jest.fn().mockReturnValue({ action: 'hybrid' }),
      execute: jest.fn().mockRejectedValue(new Error('LLM crash')),
    };

    const runtime = new ContextRuntime(defaultConfig, mockPolicy);
    const session = createMockSession(105000);
    const provider = createMockProvider();

    await runtime.evaluateAndCompact(session, provider);

    const state = runtime.getState();
    expect(state.consecutiveFailures).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// ContextRuntime.validateInvariants() tests
// ---------------------------------------------------------------------------

describe('ContextRuntime.validateInvariants()', () => {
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

  it('returns no violations when all invariants are satisfied', () => {
    const runtime = new ContextRuntime(defaultConfig);
    const messages: LLMMessage[] = [
      { role: 'system', content: 'You are a helpful assistant.' },
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi there!' },
    ];
    // Ensure estimatedTokens is within contextWindow
    runtime.refreshTokenEstimate(messages);

    const violations = runtime.validateInvariants(messages);

    expect(violations).toEqual([]);
  });

  it('returns violation when no system message exists', () => {
    const runtime = new ContextRuntime(defaultConfig);
    const messages: LLMMessage[] = [
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi there!' },
    ];
    runtime.refreshTokenEstimate(messages);

    const violations = runtime.validateInvariants(messages);

    const systemViolation = violations.find(
      (v) => v.invariant === 'system_instructions_present',
    );
    expect(systemViolation).toBeDefined();
    expect(systemViolation!.message).toBeTruthy();
  });

  it('returns violation when no user message and no conversation summary exists', () => {
    const runtime = new ContextRuntime(defaultConfig);
    const messages: LLMMessage[] = [
      { role: 'system', content: 'You are a helpful assistant.' },
      { role: 'assistant', content: 'Hi there!' },
    ];
    runtime.refreshTokenEstimate(messages);

    const violations = runtime.validateInvariants(messages);

    const goalViolation = violations.find(
      (v) => v.invariant === 'user_goal_recoverable',
    );
    expect(goalViolation).toBeDefined();
    expect(goalViolation!.message).toBeTruthy();
  });

  it('accepts [Conversation summary] in system message as goal substitute', () => {
    const runtime = new ContextRuntime(defaultConfig);
    const messages: LLMMessage[] = [
      { role: 'system', content: 'You are a helpful assistant.' },
      { role: 'system', content: '[Conversation summary]\nUser asked about TypeScript.' },
    ];
    runtime.refreshTokenEstimate(messages);

    const violations = runtime.validateInvariants(messages);

    const goalViolation = violations.find(
      (v) => v.invariant === 'user_goal_recoverable',
    );
    expect(goalViolation).toBeUndefined();
  });

  it('returns violation when estimatedTokens exceeds contextWindow', () => {
    const runtime = new ContextRuntime(defaultConfig);
    const messages: LLMMessage[] = [
      { role: 'system', content: 'You are a helpful assistant.' },
      { role: 'user', content: 'Hello' },
    ];
    // Force estimatedTokens to exceed contextWindow
    runtime.refreshTokenEstimate(messages);
    // Manually set estimatedTokens above contextWindow for this test
    (runtime as unknown as { state: { estimatedTokens: number } }).state.estimatedTokens = 200000;

    const violations = runtime.validateInvariants(messages);

    const usageViolation = violations.find(
      (v) => v.invariant === 'usage_continuity',
    );
    expect(usageViolation).toBeDefined();
    expect(usageViolation!.message).toBeTruthy();
  });
});
