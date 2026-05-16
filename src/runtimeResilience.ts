/**
 * Runtime Resilience Module (Feature 76)
 *
 * Provides a policy-driven resilience engine that classifies failures and
 * produces deterministic recovery decisions. All recovery logic flows through
 * `evaluateRecovery()` -- a pure function that takes a `RuntimeFailure` and
 * returns a `RuntimeRecoveryResult`.
 *
 * Patterns adopted from:
 * - Claude Code: RecoverableError, consecutive-529 counter, tombstone messages, sibling cascade
 * - Gemini CLI: FallbackIntent disposition enum, FailureKind taxonomy
 * - Codex: TurnStatus end-of-run states, atomic stream retry, clear_pending on abort
 * - OpenCode: Retry-After header parsing (Feature 32 integration)
 */

import { getLogger } from './logger';
import {
  LLMError,
  RateLimitError,
  AbortError,
  ContextWindowExceededError,
  MaxTurnsExceededError,
} from './errors';
import type { ToolCallRecord } from './types';

const logger = getLogger().child('RuntimeResilience');

// ---------------------------------------------------------------------------
// Task 1: Type definitions
// ---------------------------------------------------------------------------

/**
 * How serious is this failure?
 *
 * - transient: Temporary, retry is safe (network blip, rate limit, 529)
 * - terminal: Permanent, retry will not help (invalid key, model not found)
 * - recoverable: Auto-fixable without retry (prompt too long -> compaction, max tokens -> adjust)
 * - user_action: User-initiated action (interrupt, approval rejection) -- not an error
 * - system_limit: Safety boundary reached (max turns, context window full post-compaction)
 */
export type FailureSeverity =
  | 'transient'
  | 'terminal'
  | 'recoverable'
  | 'user_action'
  | 'system_limit';

/**
 * Which phase of the turn the failure occurred in.
 */
export type TurnPhase =
  | 'llm_call'
  | 'stream'
  | 'tool_approval'
  | 'tool_execution'
  | 'post_tool'
  | 'compaction'
  | 'validation';

/**
 * Exhaustive taxonomy of all ways a turn/run can fail.
 * Inspired by Claude Code RecoverableError + Gemini CLI FailureKind.
 */
export type RuntimeFailureKind =
  | 'llm_request_failed'         // Provider returned error (retryable or not)
  | 'llm_overloaded'             // 529/overloaded (Claude Code: consecutive counter)
  | 'stream_interrupted'         // SSE/streaming broke mid-response
  | 'prompt_too_long'            // Context exceeds limit (recoverable: trigger compaction)
  | 'max_output_tokens'          // Output truncated (recoverable: reduce max_tokens)
  | 'tool_execution_failed'      // Tool threw or returned error
  | 'tool_batch_partial_failure' // Some tools in parallel batch succeeded, others failed
  | 'tool_sibling_cascade'       // Tool failure cascaded to abort sibling tools (Claude Code)
  | 'approval_timeout'           // User didn't respond to approval prompt in time
  | 'approval_rejected'          // User denied tool execution
  | 'interrupt_requested'        // User pressed Ctrl+C or called /interrupt
  | 'context_compaction_failed'  // ContextRuntime compaction failed
  | 'state_invariant_failed'     // Post-compaction or post-turn invariant broken
  | 'max_turns_exceeded'         // Safety limit reached
  | 'context_window_exceeded';   // Context window full after compaction

/**
 * Why tools were aborted mid-batch.
 * Adapted from Claude Code StreamingToolExecutor.AbortReason.
 */
export type ToolAbortReason =
  | 'sibling_error'
  | 'user_interrupted'
  | 'model_fallback';

/**
 * Tracks what already happened in a turn before the failure occurred.
 * All reference projects treat streamed text as lost on failure (atomic retry).
 */
export interface PartialTurnState {
  /** Tool calls that completed successfully before the failure. */
  completedToolCalls: ToolCallRecord[];
  /** Tool calls that failed. */
  failedToolCalls: ToolCallRecord[];
  /** Names of tool calls that were queued but not started. */
  pendingToolCalls: string[];
  /** Checkpoint ID if one was taken before mutating operations, or null. */
  checkpointId: string | null;
  /** Whether any tool produced file system mutations this turn. */
  hasFileChanges: boolean;
  /**
   * Whether partial streaming happened before failure.
   * When true, the turn loop injects a <turn_aborted> marker (Codex pattern).
   */
  orphanedAssistantContent: boolean;
  /** Why tools were aborted, if applicable. */
  toolAbortReason?: ToolAbortReason;
}

/**
 * A structured failure wrapping the raw error with runtime context.
 */
export interface RuntimeFailure {
  kind: RuntimeFailureKind;
  severity: FailureSeverity;
  error: Error;
  turnIndex: number;
  phase: TurnPhase;
  partialState: PartialTurnState;
  /** Number of prior retry attempts for this turn. */
  retryCount: number;
  /**
   * How many consecutive 529/overloaded responses have been received.
   * Used to trigger model fallback (Claude Code pattern: MAX_529_RETRIES).
   */
  consecutiveOverloadedCount: number;
  /** The model that was active when the failure occurred. */
  model: string;
}

/**
 * What the recovery policy decides to do.
 * Inspired by Gemini CLI FallbackIntent, expanded for runtime scope.
 */
export type RecoveryDisposition =
  | 'retry_same_turn'        // Retry the LLM call with same context
  | 'retry_next_turn'        // Add failure info to context, start new turn
  | 'switch_model_and_retry' // Use fallback model, retry same turn
  | 'compact_and_retry'      // Trigger compaction then retry (prompt_too_long)
  | 'adjust_and_retry'       // Adjust parameters then retry (max_output_tokens)
  | 'rollback_and_fail'      // Restore checkpoint if available, then fail
  | 'fail_run'               // Stop with error, session preserved
  | 'abort_run'              // Hard stop (interrupt), session preserved
  | 'degraded_continue';     // Continue but mark run as degraded

/**
 * The policy's output: what to do and structured metadata.
 */
export interface RuntimeRecoveryResult {
  disposition: RecoveryDisposition;
  failureKind: RuntimeFailureKind;
  severity: FailureSeverity;
  rollbackApplied: boolean;
  checkpointRestored: boolean;
  userVisibleMessage?: string;
  warnings: string[];
  /** Present when disposition is switch_model_and_retry. */
  retryModel?: string;
  /** Present when disposition is adjust_and_retry. */
  parameterAdjustments?: Record<string, unknown>;
}

/**
 * Configuration for the recovery policy.
 * Passed explicitly -- no singleton reads (Feature 66 compliance).
 */
export interface RecoveryPolicyOptions {
  /** Maximum retry attempts before escalating. Default: 3 */
  maxRetryAttempts: number;
  /**
   * Consecutive overloaded responses before triggering model fallback.
   * Mirrors Claude Code MAX_529_RETRIES. Default: 3
   */
  maxOverloadedBeforeFallback: number;
  /** Ordered list of fallback model identifiers. */
  fallbackChain: string[];
  /** Whether to auto-restore checkpoint on rollback_and_fail. */
  enableAutoRollback: boolean;
  /**
   * When true, retries continue past maxRetryAttempts with capped backoff.
   * Intended for daemon/CI mode (Claude Code UNATTENDED_RETRY pattern).
   */
  enablePersistentRetry: boolean;
  /** Backoff cap in ms for persistent retry. Default: 5 * 60 * 1000 (5 min) */
  persistentRetryMaxBackoffMs: number;
  /** Absolute cap for persistent retry session. Default: 6 * 60 * 60 * 1000 (6 hrs) */
  persistentRetryCapMs: number;
}

/**
 * Deterministic end-of-run states.
 * Modelled after Codex TurnStatus.
 */
export type RunCompletionStatus =
  | 'completed'           // All turns succeeded, no issues
  | 'failed'              // Unrecoverable error, run stopped
  | 'interrupted'         // User interrupted
  | 'aborted'             // System abort (max turns, context window full)
  | 'degraded_completed'; // Completed but with fallback/recovery events

/**
 * Default values for RecoveryPolicyOptions.
 */
export const DEFAULT_RECOVERY_OPTIONS: RecoveryPolicyOptions = {
  maxRetryAttempts: 3,
  maxOverloadedBeforeFallback: 3,
  fallbackChain: [],
  enableAutoRollback: true,
  enablePersistentRetry: false,
  persistentRetryMaxBackoffMs: 5 * 60 * 1000,
  persistentRetryCapMs: 6 * 60 * 60 * 1000,
};

/**
 * Creates a zeroed-out PartialTurnState for use at turn start.
 */
export function createEmptyPartialTurnState(): PartialTurnState {
  return {
    completedToolCalls: [],
    failedToolCalls: [],
    pendingToolCalls: [],
    checkpointId: null,
    hasFileChanges: false,
    orphanedAssistantContent: false,
  };
}

// ---------------------------------------------------------------------------
// Task 2: classifyFailureSeverity
// ---------------------------------------------------------------------------

/**
 * Maps a RuntimeFailureKind + error properties to a FailureSeverity.
 *
 * The error parameter is used to refine severity based on retryable flags
 * and specific error subclass properties (e.g. RateLimitError.retryAfter).
 */
export function classifyFailureSeverity(
  kind: RuntimeFailureKind,
  error: Error,
): FailureSeverity {
  switch (kind) {
    case 'llm_request_failed':
      // RateLimitError is always transient (has retryAfter guidance)
      if (error instanceof RateLimitError) return 'transient';
      // Other LLMError subclasses: use their retryable flag
      if (error instanceof LLMError) {
        return error.retryable ? 'transient' : 'terminal';
      }
      // Unknown error -- opresponsesstically assume transient
      return 'transient';

    case 'llm_overloaded':
      // Always transient; consecutive counter drives fallback (Claude Code pattern)
      return 'transient';

    case 'stream_interrupted':
      // Always retryable (Codex atomic stream retry pattern)
      return 'transient';

    case 'prompt_too_long':
      // Auto-fixable via compaction (Claude Code RecoverableError pattern)
      return 'recoverable';

    case 'max_output_tokens':
      // Auto-fixable by reducing maxTokens (Claude Code RecoverableError pattern)
      return 'recoverable';

    case 'tool_execution_failed':
      // Dead-lettered tool calls are terminal
      return 'terminal';

    case 'tool_batch_partial_failure':
      // Can't cleanly retry when some already succeeded
      return 'terminal';

    case 'tool_sibling_cascade':
      // Cascade from sibling failure -- terminal
      return 'terminal';

    case 'approval_timeout':
      return 'user_action';

    case 'approval_rejected':
      return 'user_action';

    case 'interrupt_requested':
      return 'user_action';

    case 'context_compaction_failed':
      // Transient -- circuit breaker handles repeats
      return 'transient';

    case 'state_invariant_failed':
      // Corrupted state cannot be recovered from
      return 'terminal';

    case 'max_turns_exceeded':
      return 'system_limit';

    case 'context_window_exceeded':
      // Post-compaction -- compaction was already attempted
      return 'system_limit';

    default: {
      // Exhaustiveness check
      const _exhaustive: never = kind;
      logger.warn('classifyFailureSeverity: unknown kind', { kind: _exhaustive });
      return 'terminal';
    }
  }
}

// ---------------------------------------------------------------------------
// Task 3: evaluateRecovery
// ---------------------------------------------------------------------------

/**
 * Helper: build a rollback_and_fail result with appropriate rollback metadata.
 *
 * When no checkpoint is available, adds a warning about potential inconsistency.
 * When enableAutoRollback is false, suppresses rollback_and_fail and returns fail_run instead.
 */
function makeRollbackResult(
  base: Pick<RuntimeRecoveryResult, 'failureKind' | 'severity' | 'userVisibleMessage'>,
  partialState: PartialTurnState,
  enableAutoRollback: boolean,
): RuntimeRecoveryResult {
  // When auto-rollback is disabled, degrade to fail_run with a warning
  if (!enableAutoRollback) {
    return {
      disposition: 'fail_run',
      failureKind: base.failureKind,
      severity: base.severity,
      rollbackApplied: false,
      checkpointRestored: false,
      userVisibleMessage: base.userVisibleMessage,
      warnings: ['auto-rollback is disabled; skipping checkpoint restore.'],
    };
  }

  const warnings: string[] = [];
  let rollbackApplied = false;
  let checkpointRestored = false;

  if (partialState.checkpointId !== null) {
    // Caller is responsible for actually calling CheckpointManager.restore().
    // We set the flags here to signal the intent.
    rollbackApplied = true;
    checkpointRestored = true;
  } else if (partialState.hasFileChanges) {
    warnings.push(
      'File changes may be in an inconsistent state. Use /undo to rollback manually.',
    );
  }

  return {
    disposition: 'rollback_and_fail',
    failureKind: base.failureKind,
    severity: base.severity,
    rollbackApplied,
    checkpointRestored,
    userVisibleMessage: base.userVisibleMessage,
    warnings,
  };
}

/**
 * Pure policy function: given a RuntimeFailure and options, return a
 * RuntimeRecoveryResult specifying what the runtime should do.
 *
 * Rules are applied in priority order (rule 1 takes precedence over rule 19).
 */
export function evaluateRecovery(
  failure: RuntimeFailure,
  options: RecoveryPolicyOptions,
): RuntimeRecoveryResult {
  const { kind, severity, partialState, retryCount, consecutiveOverloadedCount } = failure;

  // Rule 1: User-initiated abort -- never retry
  if (kind === 'interrupt_requested') {
    return {
      disposition: 'abort_run',
      failureKind: kind,
      severity,
      rollbackApplied: false,
      checkpointRestored: false,
      userVisibleMessage: 'Run interrupted by user.',
      warnings: [],
    };
  }

  // Rule 2: User rejected approval -- skip tool, inform LLM
  if (kind === 'approval_rejected') {
    return {
      disposition: 'retry_next_turn',
      failureKind: kind,
      severity,
      rollbackApplied: false,
      checkpointRestored: false,
      userVisibleMessage: 'Tool execution was denied.',
      warnings: [],
    };
  }

  // Rule 3: System limits -- fail deterministically
  if (kind === 'max_turns_exceeded' || kind === 'context_window_exceeded') {
    return {
      disposition: 'fail_run',
      failureKind: kind,
      severity,
      rollbackApplied: false,
      checkpointRestored: false,
      warnings: [],
    };
  }

  // Rule 4: State corruption -- rollback and fail
  if (kind === 'state_invariant_failed') {
    return makeRollbackResult(
      {
        failureKind: kind,
        severity,
        userVisibleMessage: 'Internal state invariant violated. Run stopped.',
      },
      partialState,
      options.enableAutoRollback,
    );
  }

  // Rule 5: Prompt too long -- trigger compaction then retry
  if (kind === 'prompt_too_long') {
    return {
      disposition: 'compact_and_retry',
      failureKind: kind,
      severity,
      rollbackApplied: false,
      checkpointRestored: false,
      warnings: [],
    };
  }

  // Rule 6: Output truncated -- reduce maxTokens and retry
  if (kind === 'max_output_tokens') {
    return {
      disposition: 'adjust_and_retry',
      failureKind: kind,
      severity,
      rollbackApplied: false,
      checkpointRestored: false,
      parameterAdjustments: { maxTokens: 2000 },
      warnings: [],
    };
  }

  // Rule 7: Overloaded at/past threshold -- switch model
  if (
    kind === 'llm_overloaded' &&
    consecutiveOverloadedCount >= options.maxOverloadedBeforeFallback
  ) {
    const retryModel = options.fallbackChain[0];
    return {
      disposition: 'switch_model_and_retry',
      failureKind: kind,
      severity,
      rollbackApplied: false,
      checkpointRestored: false,
      retryModel,
      warnings: [],
    };
  }

  // Rule 8: Overloaded below threshold -- retry with backoff
  if (kind === 'llm_overloaded') {
    return {
      disposition: 'retry_same_turn',
      failureKind: kind,
      severity,
      rollbackApplied: false,
      checkpointRestored: false,
      warnings: [],
    };
  }

  // Rules 9 & 10: Exhausted retries
  if (retryCount >= options.maxRetryAttempts) {
    // Rule 10: Persistent mode -- keep retrying with capped backoff
    if (options.enablePersistentRetry) {
      return {
        disposition: 'retry_same_turn',
        failureKind: kind,
        severity,
        rollbackApplied: false,
        checkpointRestored: false,
        warnings: ['Persistent retry mode: continuing past retry limit.'],
      };
    }

    // Rule 9: Try fallback chain first
    const retryModel = options.fallbackChain[0];
    if (retryModel !== undefined) {
      return {
        disposition: 'switch_model_and_retry',
        failureKind: kind,
        severity,
        rollbackApplied: false,
        checkpointRestored: false,
        retryModel,
        warnings: [],
      };
    }

    // No fallback -- fail
    return {
      disposition: 'fail_run',
      failureKind: kind,
      severity,
      rollbackApplied: false,
      checkpointRestored: false,
      warnings: [],
    };
  }

  // Rule 11: Transient LLM error -- retry same turn
  if (kind === 'llm_request_failed' && severity === 'transient') {
    return {
      disposition: 'retry_same_turn',
      failureKind: kind,
      severity,
      rollbackApplied: false,
      checkpointRestored: false,
      warnings: [],
    };
  }

  // Rule 12: Stream interruption -- atomic retry (Codex pattern)
  if (kind === 'stream_interrupted') {
    return {
      disposition: 'retry_same_turn',
      failureKind: kind,
      severity,
      rollbackApplied: false,
      checkpointRestored: false,
      warnings: [],
    };
  }

  // Rule 13: Tool sibling cascade
  if (kind === 'tool_sibling_cascade') {
    if (partialState.hasFileChanges) {
      return makeRollbackResult(
        {
          failureKind: kind,
          severity,
          userVisibleMessage: 'Sibling tool failure with file mutations. Rolling back.',
        },
        partialState,
        options.enableAutoRollback,
      );
    }
    return {
      disposition: 'retry_next_turn',
      failureKind: kind,
      severity,
      rollbackApplied: false,
      checkpointRestored: false,
      warnings: [],
    };
  }

  // Rule 14 & 15: Tool execution failure
  if (kind === 'tool_execution_failed') {
    if (partialState.hasFileChanges) {
      // Rule 14: With mutations -- rollback
      return makeRollbackResult(
        {
          failureKind: kind,
          severity,
          userVisibleMessage: 'Tool failure with file mutations. Rolling back.',
        },
        partialState,
        options.enableAutoRollback,
      );
    }
    // Rule 15: Read-only -- tell LLM, try next turn
    return {
      disposition: 'retry_next_turn',
      failureKind: kind,
      severity,
      rollbackApplied: false,
      checkpointRestored: false,
      warnings: [],
    };
  }

  // Rule 16 & 17: Partial batch
  if (kind === 'tool_batch_partial_failure') {
    if (partialState.hasFileChanges) {
      // Rule 16: With mutations -- rollback
      return makeRollbackResult(
        {
          failureKind: kind,
          severity,
          userVisibleMessage: 'Partial tool batch failure with file mutations. Rolling back.',
        },
        partialState,
        options.enableAutoRollback,
      );
    }
    // Rule 17: Read-only -- keep successful results, tell LLM about failures
    return {
      disposition: 'retry_next_turn',
      failureKind: kind,
      severity,
      rollbackApplied: false,
      checkpointRestored: false,
      warnings: [],
    };
  }

  // Rule 18: Compaction failure -- degrade and continue
  if (kind === 'context_compaction_failed') {
    return {
      disposition: 'degraded_continue',
      failureKind: kind,
      severity,
      rollbackApplied: false,
      checkpointRestored: false,
      warnings: ['Context compaction failed. Continuing in degraded mode.'],
    };
  }

  // Rule 19: Approval timeout -- skip tool, inform LLM
  if (kind === 'approval_timeout') {
    return {
      disposition: 'retry_next_turn',
      failureKind: kind,
      severity,
      rollbackApplied: false,
      checkpointRestored: false,
      warnings: [],
    };
  }

  // Catch-all: terminal LLM failures and unknown kinds
  return {
    disposition: 'fail_run',
    failureKind: kind,
    severity,
    rollbackApplied: false,
    checkpointRestored: false,
    warnings: [],
  };
}

// ---------------------------------------------------------------------------
// Task 4: buildRuntimeFailure and deriveCompletionStatus
// ---------------------------------------------------------------------------

/**
 * Context provided to buildRuntimeFailure to stamp the RuntimeFailure
 * with turn-level runtime state.
 */
export interface BuildFailureContext {
  turnIndex: number;
  phase: TurnPhase;
  partialState: PartialTurnState;
  retryCount: number;
  consecutiveOverloadedCount: number;
  model: string;
}

/**
 * Private helper: classify an unknown error into a RuntimeFailureKind.
 *
 * Uses instanceof checks for well-known LLMError subclasses first,
 * then falls back to string matching for provider-level quirks.
 */
function classifyErrorKind(error: unknown): RuntimeFailureKind {
  if (error instanceof AbortError) {
    return 'interrupt_requested';
  }

  if (error instanceof ContextWindowExceededError) {
    return 'context_window_exceeded';
  }

  if (error instanceof MaxTurnsExceededError) {
    return 'max_turns_exceeded';
  }

  // String-based matching for provider responses that haven't been fully classified
  const msg =
    error instanceof Error
      ? error.message.toLowerCase()
      : String(error).toLowerCase();

  if (
    msg.includes('overloaded') ||
    msg.includes('529') ||
    msg.includes('service overloaded')
  ) {
    return 'llm_overloaded';
  }

  if (
    msg.includes('context_length_exceeded') ||
    msg.includes('context window') ||
    msg.includes('maximum context length') ||
    msg.includes('too many tokens') ||
    msg.includes('prompt too long')
  ) {
    return 'prompt_too_long';
  }

  if (
    msg.includes('max_tokens') ||
    msg.includes('max output tokens') ||
    msg.includes('maximum output')
  ) {
    return 'max_output_tokens';
  }

  return 'llm_request_failed';
}

/**
 * Construct a RuntimeFailure from a caught error and turn context.
 *
 * Classifies the failure kind, determines severity, and wraps everything into
 * the typed RuntimeFailure structure. The caller is responsible for maintaining
 * the consecutiveOverloadedCount counter.
 */
export function buildRuntimeFailure(
  error: unknown,
  ctx: BuildFailureContext,
): RuntimeFailure {
  const kind = classifyErrorKind(error);
  const errorObj = error instanceof Error ? error : new Error(String(error));
  const severity = classifyFailureSeverity(kind, errorObj);

  logger.debug('buildRuntimeFailure', {
    kind,
    severity,
    turn: ctx.turnIndex,
    phase: ctx.phase,
    model: ctx.model,
    retryCount: ctx.retryCount,
  });

  return {
    kind,
    severity,
    error: errorObj,
    turnIndex: ctx.turnIndex,
    phase: ctx.phase,
    partialState: ctx.partialState,
    retryCount: ctx.retryCount,
    consecutiveOverloadedCount: ctx.consecutiveOverloadedCount,
    model: ctx.model,
  };
}

/**
 * Derive the final RunCompletionStatus from the history of recovery results.
 *
 * Called at the end of a run (normal completion or failure) to produce a
 * deterministic status for adapters, headless output, and metrics.
 *
 * Rules (Codex TurnStatus pattern):
 * - No recovery results (all turns normal) -> completed
 * - Any abort_run -> interrupted
 * - Any fail_run or rollback_and_fail -> failed
 * - Max turns / context window -> aborted
 * - Any degraded_continue but run finished -> degraded_completed
 * - Otherwise (e.g. all retries successful) -> completed
 */
export function deriveCompletionStatus(
  history: RuntimeRecoveryResult[],
): RunCompletionStatus {
  if (history.length === 0) {
    return 'completed';
  }

  for (const result of history) {
    if (result.disposition === 'abort_run') {
      return 'interrupted';
    }
  }

  // max_turns_exceeded or context_window_exceeded -> aborted (checked before fail_run
  // because evaluateRecovery assigns fail_run disposition to these kinds)
  for (const result of history) {
    if (
      result.failureKind === 'max_turns_exceeded' ||
      result.failureKind === 'context_window_exceeded'
    ) {
      return 'aborted';
    }
  }

  for (const result of history) {
    if (result.disposition === 'fail_run' || result.disposition === 'rollback_and_fail') {
      return 'failed';
    }
  }

  for (const result of history) {
    if (result.disposition === 'degraded_continue') {
      return 'degraded_completed';
    }
  }

  return 'completed';
}
