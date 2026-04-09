/**
 * Unit tests for src/runtimeResilience.ts (Feature 76)
 *
 * Coverage:
 * - DEFAULT_RECOVERY_OPTIONS defaults (2 tests)
 * - classifyFailureSeverity for all 15 failure kinds (17 tests)
 * - evaluateRecovery for all 19 decision tree rules + edge cases (25 tests)
 * - buildRuntimeFailure classification (5 tests)
 * - deriveCompletionStatus (6 tests)
 */

import {
  DEFAULT_RECOVERY_OPTIONS,
  createEmptyPartialTurnState,
  classifyFailureSeverity,
  evaluateRecovery,
  buildRuntimeFailure,
  deriveCompletionStatus,
  type RuntimeFailure,
  type RuntimeRecoveryResult,
  type RecoveryPolicyOptions,
  type PartialTurnState,
  type BuildFailureContext,
} from '../runtimeResilience';

import {
  LLMError,
  RateLimitError,
  NetworkError,
  AbortError,
  ContextWindowExceededError,
  MaxTurnsExceededError,
} from '../errors';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeOptions(overrides: Partial<RecoveryPolicyOptions> = {}): RecoveryPolicyOptions {
  return { ...DEFAULT_RECOVERY_OPTIONS, ...overrides };
}

function makePartialState(overrides: Partial<PartialTurnState> = {}): PartialTurnState {
  return { ...createEmptyPartialTurnState(), ...overrides };
}

function makeFailure(
  kind: RuntimeFailure['kind'],
  overrides: Partial<Omit<RuntimeFailure, 'kind'>> = {},
): RuntimeFailure {
  const baseError = overrides.error ?? new Error('test error');
  const severity =
    overrides.severity ?? classifyFailureSeverity(kind, baseError);
  return {
    kind,
    severity,
    error: baseError,
    turnIndex: 0,
    phase: 'llm_call',
    partialState: createEmptyPartialTurnState(),
    retryCount: 0,
    consecutiveOverloadedCount: 0,
    model: 'test-model',
    ...overrides,
  };
}

function makeCtx(overrides: Partial<BuildFailureContext> = {}): BuildFailureContext {
  return {
    turnIndex: 0,
    phase: 'llm_call',
    partialState: createEmptyPartialTurnState(),
    retryCount: 0,
    consecutiveOverloadedCount: 0,
    model: 'test-model',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Section 1: DEFAULT_RECOVERY_OPTIONS
// ---------------------------------------------------------------------------

describe('DEFAULT_RECOVERY_OPTIONS', () => {
  it('has expected retry defaults', () => {
    expect(DEFAULT_RECOVERY_OPTIONS.maxRetryAttempts).toBe(3);
    expect(DEFAULT_RECOVERY_OPTIONS.maxOverloadedBeforeFallback).toBe(3);
    expect(DEFAULT_RECOVERY_OPTIONS.fallbackChain).toEqual([]);
  });

  it('has expected persistent retry defaults', () => {
    expect(DEFAULT_RECOVERY_OPTIONS.enablePersistentRetry).toBe(false);
    expect(DEFAULT_RECOVERY_OPTIONS.persistentRetryMaxBackoffMs).toBe(5 * 60 * 1000);
    expect(DEFAULT_RECOVERY_OPTIONS.persistentRetryCapMs).toBe(6 * 60 * 60 * 1000);
  });
});

// ---------------------------------------------------------------------------
// Section 2: classifyFailureSeverity
// ---------------------------------------------------------------------------

describe('classifyFailureSeverity', () => {
  const genericError = new Error('generic');

  // llm_request_failed
  it('llm_request_failed with RateLimitError -> transient', () => {
    const err = new RateLimitError({ retryAfter: 30 });
    expect(classifyFailureSeverity('llm_request_failed', err)).toBe('transient');
  });

  it('llm_request_failed with retryable LLMError -> transient', () => {
    const err = new NetworkError({ message: 'timeout' });
    expect(classifyFailureSeverity('llm_request_failed', err)).toBe('transient');
  });

  it('llm_request_failed with non-retryable LLMError -> terminal', () => {
    const err = new LLMError('bad key', { code: 'AUTH_ERROR', retryable: false });
    expect(classifyFailureSeverity('llm_request_failed', err)).toBe('terminal');
  });

  it('llm_request_failed with unknown Error -> transient (optimistic)', () => {
    expect(classifyFailureSeverity('llm_request_failed', genericError)).toBe('transient');
  });

  // Transient kinds
  it('llm_overloaded -> transient', () => {
    expect(classifyFailureSeverity('llm_overloaded', genericError)).toBe('transient');
  });

  it('stream_interrupted -> transient', () => {
    expect(classifyFailureSeverity('stream_interrupted', genericError)).toBe('transient');
  });

  it('context_compaction_failed -> transient', () => {
    expect(classifyFailureSeverity('context_compaction_failed', genericError)).toBe('transient');
  });

  // Recoverable kinds
  it('prompt_too_long -> recoverable', () => {
    expect(classifyFailureSeverity('prompt_too_long', genericError)).toBe('recoverable');
  });

  it('max_output_tokens -> recoverable', () => {
    expect(classifyFailureSeverity('max_output_tokens', genericError)).toBe('recoverable');
  });

  // Terminal kinds
  it('tool_execution_failed -> terminal', () => {
    expect(classifyFailureSeverity('tool_execution_failed', genericError)).toBe('terminal');
  });

  it('tool_batch_partial_failure -> terminal', () => {
    expect(classifyFailureSeverity('tool_batch_partial_failure', genericError)).toBe('terminal');
  });

  it('tool_sibling_cascade -> terminal', () => {
    expect(classifyFailureSeverity('tool_sibling_cascade', genericError)).toBe('terminal');
  });

  it('state_invariant_failed -> terminal', () => {
    expect(classifyFailureSeverity('state_invariant_failed', genericError)).toBe('terminal');
  });

  // User action kinds
  it('approval_timeout -> user_action', () => {
    expect(classifyFailureSeverity('approval_timeout', genericError)).toBe('user_action');
  });

  it('approval_rejected -> user_action', () => {
    expect(classifyFailureSeverity('approval_rejected', genericError)).toBe('user_action');
  });

  it('interrupt_requested -> user_action', () => {
    expect(classifyFailureSeverity('interrupt_requested', genericError)).toBe('user_action');
  });

  // System limit kinds
  it('max_turns_exceeded -> system_limit', () => {
    expect(classifyFailureSeverity('max_turns_exceeded', genericError)).toBe('system_limit');
  });

  it('context_window_exceeded -> system_limit', () => {
    expect(classifyFailureSeverity('context_window_exceeded', genericError)).toBe('system_limit');
  });
});

// ---------------------------------------------------------------------------
// Section 3: evaluateRecovery -- 19 decision tree rules
// ---------------------------------------------------------------------------

describe('evaluateRecovery', () => {
  const opts = makeOptions();

  // Rule 1: interrupt -> abort_run
  it('Rule 1: interrupt_requested -> abort_run', () => {
    const result = evaluateRecovery(makeFailure('interrupt_requested'), opts);
    expect(result.disposition).toBe('abort_run');
    expect(result.rollbackApplied).toBe(false);
  });

  // Rule 2: approval rejected -> retry_next_turn
  it('Rule 2: approval_rejected -> retry_next_turn', () => {
    const result = evaluateRecovery(makeFailure('approval_rejected'), opts);
    expect(result.disposition).toBe('retry_next_turn');
  });

  // Rule 3: system limits -> fail_run
  it('Rule 3a: max_turns_exceeded -> fail_run', () => {
    const result = evaluateRecovery(makeFailure('max_turns_exceeded'), opts);
    expect(result.disposition).toBe('fail_run');
  });

  it('Rule 3b: context_window_exceeded -> fail_run', () => {
    const result = evaluateRecovery(makeFailure('context_window_exceeded'), opts);
    expect(result.disposition).toBe('fail_run');
  });

  // Rule 4: state_invariant_failed -> rollback_and_fail
  it('Rule 4: state_invariant_failed -> rollback_and_fail', () => {
    const result = evaluateRecovery(makeFailure('state_invariant_failed'), opts);
    expect(result.disposition).toBe('rollback_and_fail');
  });

  it('Rule 4: state_invariant with checkpoint -> rollbackApplied=true', () => {
    const failure = makeFailure('state_invariant_failed', {
      partialState: makePartialState({ checkpointId: 'cp-123', hasFileChanges: true }),
    });
    const result = evaluateRecovery(failure, opts);
    expect(result.disposition).toBe('rollback_and_fail');
    expect(result.rollbackApplied).toBe(true);
    expect(result.checkpointRestored).toBe(true);
  });

  it('Rule 4: state_invariant without checkpoint -> warning', () => {
    const failure = makeFailure('state_invariant_failed', {
      partialState: makePartialState({ checkpointId: null, hasFileChanges: true }),
    });
    const result = evaluateRecovery(failure, opts);
    expect(result.disposition).toBe('rollback_and_fail');
    expect(result.rollbackApplied).toBe(false);
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warnings[0]).toContain('/undo');
  });

  // Rule 5: prompt_too_long -> compact_and_retry
  it('Rule 5: prompt_too_long -> compact_and_retry', () => {
    const result = evaluateRecovery(makeFailure('prompt_too_long'), opts);
    expect(result.disposition).toBe('compact_and_retry');
  });

  // Rule 6: max_output_tokens -> adjust_and_retry
  it('Rule 6: max_output_tokens -> adjust_and_retry', () => {
    const result = evaluateRecovery(makeFailure('max_output_tokens'), opts);
    expect(result.disposition).toBe('adjust_and_retry');
    expect(result.parameterAdjustments).toBeDefined();
    expect(result.parameterAdjustments!['maxTokens']).toBeDefined();
  });

  // Rule 7: overloaded at threshold -> switch_model_and_retry
  it('Rule 7: llm_overloaded at threshold -> switch_model_and_retry', () => {
    const optsWithFallback = makeOptions({ fallbackChain: ['fallback-model'], maxOverloadedBeforeFallback: 3 });
    const failure = makeFailure('llm_overloaded', { consecutiveOverloadedCount: 3 });
    const result = evaluateRecovery(failure, optsWithFallback);
    expect(result.disposition).toBe('switch_model_and_retry');
    expect(result.retryModel).toBe('fallback-model');
  });

  // Rule 8: overloaded below threshold -> retry_same_turn
  it('Rule 8: llm_overloaded below threshold -> retry_same_turn', () => {
    const failure = makeFailure('llm_overloaded', { consecutiveOverloadedCount: 1 });
    const result = evaluateRecovery(failure, makeOptions({ maxOverloadedBeforeFallback: 3 }));
    expect(result.disposition).toBe('retry_same_turn');
  });

  // Rule 9: exhausted retries + fallback available -> switch_model_and_retry
  it('Rule 9a: exhausted retries + fallback available -> switch_model_and_retry', () => {
    const optsWithFallback = makeOptions({
      maxRetryAttempts: 3,
      fallbackChain: ['fallback-model'],
    });
    const failure = makeFailure('llm_request_failed', {
      error: new NetworkError(),
      severity: 'transient',
      retryCount: 3,
    });
    const result = evaluateRecovery(failure, optsWithFallback);
    expect(result.disposition).toBe('switch_model_and_retry');
    expect(result.retryModel).toBe('fallback-model');
  });

  // Rule 9: exhausted retries + no fallback -> fail_run
  it('Rule 9b: exhausted retries + no fallback -> fail_run', () => {
    const failure = makeFailure('llm_request_failed', {
      error: new NetworkError(),
      severity: 'transient',
      retryCount: 3,
    });
    const result = evaluateRecovery(failure, makeOptions({ maxRetryAttempts: 3, fallbackChain: [] }));
    expect(result.disposition).toBe('fail_run');
  });

  // Rule 10: exhausted retries + persistent mode -> retry_same_turn
  it('Rule 10: exhausted retries + persistent mode -> retry_same_turn', () => {
    const persistentOpts = makeOptions({ maxRetryAttempts: 3, enablePersistentRetry: true });
    const failure = makeFailure('llm_request_failed', {
      error: new NetworkError(),
      severity: 'transient',
      retryCount: 3,
    });
    const result = evaluateRecovery(failure, persistentOpts);
    expect(result.disposition).toBe('retry_same_turn');
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  // Rule 11: transient LLM error -> retry_same_turn
  it('Rule 11: llm_request_failed (transient) -> retry_same_turn', () => {
    const failure = makeFailure('llm_request_failed', {
      error: new NetworkError(),
      severity: 'transient',
      retryCount: 0,
    });
    const result = evaluateRecovery(failure, opts);
    expect(result.disposition).toBe('retry_same_turn');
  });

  // Rule 12: stream_interrupted -> retry_same_turn
  it('Rule 12: stream_interrupted -> retry_same_turn', () => {
    const result = evaluateRecovery(makeFailure('stream_interrupted'), opts);
    expect(result.disposition).toBe('retry_same_turn');
  });

  // Rule 13: tool_sibling_cascade + mutations -> rollback_and_fail
  it('Rule 13a: tool_sibling_cascade + hasFileChanges -> rollback_and_fail', () => {
    const failure = makeFailure('tool_sibling_cascade', {
      partialState: makePartialState({ hasFileChanges: true, checkpointId: 'cp-abc' }),
    });
    const result = evaluateRecovery(failure, opts);
    expect(result.disposition).toBe('rollback_and_fail');
    expect(result.rollbackApplied).toBe(true);
  });

  // Rule 13: tool_sibling_cascade, no mutations -> retry_next_turn
  it('Rule 13b: tool_sibling_cascade, read-only -> retry_next_turn', () => {
    const failure = makeFailure('tool_sibling_cascade', {
      partialState: makePartialState({ hasFileChanges: false }),
    });
    const result = evaluateRecovery(failure, opts);
    expect(result.disposition).toBe('retry_next_turn');
  });

  // Rule 14: tool_execution_failed + mutations -> rollback_and_fail
  it('Rule 14: tool_execution_failed + file changes + checkpoint -> rollback_and_fail', () => {
    const failure = makeFailure('tool_execution_failed', {
      partialState: makePartialState({ hasFileChanges: true, checkpointId: 'cp-xyz' }),
    });
    const result = evaluateRecovery(failure, opts);
    expect(result.disposition).toBe('rollback_and_fail');
    expect(result.rollbackApplied).toBe(true);
    expect(result.checkpointRestored).toBe(true);
  });

  it('Rule 14: tool_execution_failed + file changes, no checkpoint -> rollback_and_fail + warning', () => {
    const failure = makeFailure('tool_execution_failed', {
      partialState: makePartialState({ hasFileChanges: true, checkpointId: null }),
    });
    const result = evaluateRecovery(failure, opts);
    expect(result.disposition).toBe('rollback_and_fail');
    expect(result.rollbackApplied).toBe(false);
    expect(result.warnings.some(w => w.includes('/undo'))).toBe(true);
  });

  // Rule 15: tool_execution_failed, read-only -> retry_next_turn
  it('Rule 15: tool_execution_failed, read-only -> retry_next_turn', () => {
    const failure = makeFailure('tool_execution_failed', {
      partialState: makePartialState({ hasFileChanges: false }),
    });
    const result = evaluateRecovery(failure, opts);
    expect(result.disposition).toBe('retry_next_turn');
  });

  // Rule 16: partial batch + mutations -> rollback_and_fail
  it('Rule 16: tool_batch_partial_failure + mutations -> rollback_and_fail', () => {
    const failure = makeFailure('tool_batch_partial_failure', {
      partialState: makePartialState({ hasFileChanges: true, checkpointId: null }),
    });
    const result = evaluateRecovery(failure, opts);
    expect(result.disposition).toBe('rollback_and_fail');
  });

  // Rule 17: partial batch read-only -> retry_next_turn
  it('Rule 17: tool_batch_partial_failure, read-only -> retry_next_turn', () => {
    const failure = makeFailure('tool_batch_partial_failure', {
      partialState: makePartialState({ hasFileChanges: false }),
    });
    const result = evaluateRecovery(failure, opts);
    expect(result.disposition).toBe('retry_next_turn');
  });

  // Rule 18: compaction failure -> degraded_continue
  it('Rule 18: context_compaction_failed -> degraded_continue', () => {
    const result = evaluateRecovery(makeFailure('context_compaction_failed'), opts);
    expect(result.disposition).toBe('degraded_continue');
  });

  // Rule 19: approval timeout -> retry_next_turn
  it('Rule 19: approval_timeout -> retry_next_turn', () => {
    const result = evaluateRecovery(makeFailure('approval_timeout'), opts);
    expect(result.disposition).toBe('retry_next_turn');
  });

  // enableAutoRollback: false suppresses rollback_and_fail -> fail_run
  it('rollback_and_fail suppressed when enableAutoRollback is false', () => {
    const ps = { ...createEmptyPartialTurnState(), hasFileChanges: true, checkpointId: 'cp_1' };
    const f = makeFailure('tool_execution_failed', { severity: 'terminal', partialState: ps, phase: 'tool_execution' });
    const opts2 = makeOptions({ enableAutoRollback: false });
    const r = evaluateRecovery(f, opts2);
    expect(r.disposition).toBe('fail_run');
    expect(r.warnings).toContainEqual(expect.stringContaining('auto-rollback'));
  });

  // Edge case: result always carries failureKind and severity
  it('result always includes failureKind and severity', () => {
    const failure = makeFailure('interrupt_requested');
    const result = evaluateRecovery(failure, opts);
    expect(result.failureKind).toBe('interrupt_requested');
    expect(result.severity).toBe('user_action');
  });
});

// ---------------------------------------------------------------------------
// Section 4: buildRuntimeFailure
// ---------------------------------------------------------------------------

describe('buildRuntimeFailure', () => {
  it('classifies AbortError -> interrupt_requested', () => {
    const err = new AbortError();
    const failure = buildRuntimeFailure(err, makeCtx());
    expect(failure.kind).toBe('interrupt_requested');
    expect(failure.severity).toBe('user_action');
  });

  it('classifies ContextWindowExceededError -> context_window_exceeded', () => {
    const err = new ContextWindowExceededError();
    const failure = buildRuntimeFailure(err, makeCtx());
    expect(failure.kind).toBe('context_window_exceeded');
    expect(failure.severity).toBe('system_limit');
  });

  it('classifies MaxTurnsExceededError -> max_turns_exceeded', () => {
    const err = new MaxTurnsExceededError(10, 10);
    const failure = buildRuntimeFailure(err, makeCtx());
    expect(failure.kind).toBe('max_turns_exceeded');
    expect(failure.severity).toBe('system_limit');
  });

  it('classifies overloaded message -> llm_overloaded', () => {
    const err = new Error('Service overloaded, please retry');
    const failure = buildRuntimeFailure(err, makeCtx());
    expect(failure.kind).toBe('llm_overloaded');
    expect(failure.severity).toBe('transient');
  });

  it('classifies generic error -> llm_request_failed', () => {
    const err = new Error('something unexpected happened');
    const failure = buildRuntimeFailure(err, makeCtx());
    expect(failure.kind).toBe('llm_request_failed');
    // Generic error has no retryable flag -> treated as transient
    expect(failure.severity).toBe('transient');
  });

  it('stamps all ctx fields onto the failure', () => {
    const partialState = makePartialState({ hasFileChanges: true });
    const ctx = makeCtx({
      turnIndex: 5,
      phase: 'tool_execution',
      partialState,
      retryCount: 2,
      consecutiveOverloadedCount: 1,
      model: 'model-x',
    });
    const failure = buildRuntimeFailure(new Error('x'), ctx);
    expect(failure.turnIndex).toBe(5);
    expect(failure.phase).toBe('tool_execution');
    expect(failure.partialState).toBe(partialState);
    expect(failure.retryCount).toBe(2);
    expect(failure.consecutiveOverloadedCount).toBe(1);
    expect(failure.model).toBe('model-x');
  });
});

// ---------------------------------------------------------------------------
// Section 5: deriveCompletionStatus
// ---------------------------------------------------------------------------

describe('deriveCompletionStatus', () => {
  function makeResult(
    disposition: RuntimeRecoveryResult['disposition'],
    kind: RuntimeRecoveryResult['failureKind'] = 'llm_request_failed',
  ): RuntimeRecoveryResult {
    return {
      disposition,
      failureKind: kind,
      severity: 'transient',
      rollbackApplied: false,
      checkpointRestored: false,
      warnings: [],
    };
  }

  it('empty history -> completed', () => {
    expect(deriveCompletionStatus([])).toBe('completed');
  });

  it('abort_run in history -> interrupted', () => {
    expect(deriveCompletionStatus([makeResult('abort_run')])).toBe('interrupted');
  });

  it('fail_run in history -> failed', () => {
    expect(deriveCompletionStatus([makeResult('fail_run')])).toBe('failed');
  });

  it('rollback_and_fail in history -> failed', () => {
    expect(deriveCompletionStatus([makeResult('rollback_and_fail')])).toBe('failed');
  });

  it('max_turns_exceeded kind -> aborted even with fail_run disposition', () => {
    expect(
      deriveCompletionStatus([makeResult('fail_run', 'max_turns_exceeded')]),
    ).toBe('aborted');
  });

  it('context_window_exceeded kind -> aborted even with fail_run disposition', () => {
    expect(
      deriveCompletionStatus([makeResult('fail_run', 'context_window_exceeded')]),
    ).toBe('aborted');
  });

  it('degraded_continue only -> degraded_completed', () => {
    expect(deriveCompletionStatus([makeResult('degraded_continue')])).toBe('degraded_completed');
  });

  it('retry_same_turn only (successful retries) -> completed', () => {
    expect(deriveCompletionStatus([makeResult('retry_same_turn')])).toBe('completed');
  });

  it('abort_run takes priority over fail_run', () => {
    const history = [makeResult('fail_run'), makeResult('abort_run')];
    expect(deriveCompletionStatus(history)).toBe('interrupted');
  });

  it('fail_run takes priority over degraded_continue', () => {
    const history = [makeResult('degraded_continue'), makeResult('fail_run')];
    expect(deriveCompletionStatus(history)).toBe('failed');
  });
});
