/**
 * ContextRuntime -- manages token budgeting, compaction decisions,
 * and post-compaction invariants for agent-core.
 *
 * Extracted from runner.ts and session.ts to provide a dedicated
 * runtime subsystem for context window management.
 */

import { ConversationSession } from './session';
import type { LLMMessage } from './llm/types';
import type { LLMProvider, LLMRequest } from './llm/types';
import { getLogger } from './logger';

const logger = getLogger().child('ContextRuntime');

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ContextRuntimeConfig {
  contextWindow: number;
  reservedOutputTokens: number;
  warningRatio: number;           // default 0.7
  compactRatio: number;           // default 0.85
  blockingRatio: number;          // default 0.95
  pruneKeepTokens: number;        // default 40000
  keepRecentCount: number;        // default 4
  circuitBreakerThreshold: number; // default 3
}

export type ContextStage = 'healthy' | 'warning' | 'compact_required' | 'compacting';

export interface ContextRuntimeState {
  estimatedTokens: number;
  contextWindow: number;
  reservedOutputTokens: number;
  effectiveWindow: number;
  warningThreshold: number;
  compactThreshold: number;
  blockingThreshold: number;
  stage: ContextStage;
  consecutiveFailures: number;
  circuitBreakerOpen: boolean;
  lastCompaction?: CompactionRecord;
}

export interface CompactionRecord {
  method: CompactionMethod;
  beforeTokens: number;
  afterTokens: number;
  freedTokens: number;
  turnIndex: number;
  timestamp: string;
}

export type CompactionMethod = 'prune' | 'summarize' | 'hybrid' | 'none';

export interface CompactionDecision {
  action: 'none' | 'prune' | 'summarize' | 'hybrid' | 'blocked';
  reason?: string;
}

export interface CompactionOptions {
  pruneKeepTokens?: number;
  keepRecentCount?: number;
  summaryModel?: string;
  turnIndex?: number;
}

export interface CompactionResult {
  method: CompactionMethod;
  beforeTokens: number;
  afterTokens: number;
  freedTokens: number;
  summaryInserted: boolean;
  warnings: string[];
}

export interface CompactionPolicy {
  evaluate(state: ContextRuntimeState): CompactionDecision;
  execute(
    session: ConversationSession,
    provider: LLMProvider,
    options: CompactionOptions,
  ): Promise<CompactionResult>;
}

export interface InvariantViolation {
  invariant: string;
  message: string;
}

// ---------------------------------------------------------------------------
// DefaultCompactionPolicy -- three-tier threshold evaluation
// ---------------------------------------------------------------------------

export class DefaultCompactionPolicy implements CompactionPolicy {
  evaluate(state: ContextRuntimeState): CompactionDecision {
    // Below compact threshold -- no action needed
    if (state.estimatedTokens < state.compactThreshold) {
      return { action: 'none' };
    }

    // At or above blocking threshold -- block further messages
    if (state.estimatedTokens >= state.blockingThreshold) {
      return {
        action: 'blocked',
        reason: `Token usage ${state.estimatedTokens} exceeds blocking threshold ${state.blockingThreshold}`,
      };
    }

    // Circuit breaker open -- skip summarization, prune only
    if (state.circuitBreakerOpen) {
      return { action: 'prune' };
    }

    // Between compact and blocking thresholds -- hybrid compaction
    return { action: 'hybrid' };
  }

  async execute(
    session: ConversationSession,
    provider: LLMProvider,
    options: CompactionOptions,
  ): Promise<CompactionResult> {
    const {
      pruneKeepTokens = 40000,
      keepRecentCount = 4,
    } = options;
    const warnings: string[] = [];

    // Stage 1: Prune
    const beforeTokens = session.estimateTokens();
    const pruneResult = session.prune(pruneKeepTokens);
    const afterPrune = session.estimateTokens();

    logger.debug('Prune result', {
      beforeTokens,
      afterPrune,
      tokensSaved: pruneResult.tokensSaved,
      messagesPruned: pruneResult.messagesPruned,
    });

    // If pruning freed enough tokens (>= 15% reduction), return prune-only
    if (afterPrune <= beforeTokens * 0.85) {
      return {
        method: 'prune',
        beforeTokens,
        afterTokens: afterPrune,
        freedTokens: beforeTokens - afterPrune,
        summaryInserted: false,
        warnings,
      };
    }

    // Stage 2: LLM Summarization
    try {
      const messages = session.getMessages();
      const systemMessages = messages.filter((m: LLMMessage) => m.role === 'system');
      const nonSystemMessages = messages.filter((m: LLMMessage) => m.role !== 'system');

      // Skip summarization if too few non-system messages
      if (nonSystemMessages.length <= keepRecentCount) {
        warnings.push('Too few non-system messages for summarization');
        return {
          method: 'prune',
          beforeTokens,
          afterTokens: afterPrune,
          freedTokens: beforeTokens - afterPrune,
          summaryInserted: false,
          warnings,
        };
      }

      const rawSplitIndex = nonSystemMessages.length - keepRecentCount;
      const safeSplitIndex = ConversationSession.findSafeCompactionSplit(
        nonSystemMessages,
        rawSplitIndex,
      );
      const oldMessages = nonSystemMessages.slice(0, safeSplitIndex);
      const recentMessages = nonSystemMessages.slice(safeSplitIndex);

      if (oldMessages.length === 0) {
        warnings.push('Safe split left no messages to summarize');
        return {
          method: 'prune',
          beforeTokens,
          afterTokens: afterPrune,
          freedTokens: beforeTokens - afterPrune,
          summaryInserted: false,
          warnings,
        };
      }
      const conversationText = session.buildCompactPrompt(oldMessages);

      const request: LLMRequest = {
        model: session.config.model ?? 'gpt-4',
        instructions: ConversationSession.STRUCTURED_SUMMARY_TEMPLATE,
        messages: [
          {
            role: 'user' as const,
            content: `Summarize the following conversation history:\n\n${conversationText}`,
          },
        ],
      };

      const response = await provider.complete(request);
      const summary = response.content;

      const summaryMsg: LLMMessage = {
        role: 'system',
        content: `[Conversation summary]\n${summary}`,
      };

      session.replaceMessages([...systemMessages, summaryMsg, ...recentMessages]);
      const afterTokens = session.estimateTokens();

      return {
        method: pruneResult.messagesPruned > 0 ? 'hybrid' : 'summarize',
        beforeTokens,
        afterTokens,
        freedTokens: beforeTokens - afterTokens,
        summaryInserted: true,
        warnings,
      };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      logger.warn('LLM summarization failed during compaction', { error: errorMsg });
      warnings.push(`Summarization failed: ${errorMsg}`);
      return {
        method: 'prune',
        beforeTokens,
        afterTokens: afterPrune,
        freedTokens: beforeTokens - afterPrune,
        summaryInserted: false,
        warnings,
      };
    }
  }
}

// ---------------------------------------------------------------------------
// ContextRuntime
// ---------------------------------------------------------------------------

export class ContextRuntime {
  private readonly config: Readonly<ContextRuntimeConfig>;
  private readonly policy: CompactionPolicy;
  private state: ContextRuntimeState;

  constructor(config: ContextRuntimeConfig, policy?: CompactionPolicy) {
    this.config = Object.freeze({ ...config });
    this.policy = policy ?? new DefaultCompactionPolicy();

    const effectiveWindow = config.contextWindow - config.reservedOutputTokens;

    this.state = {
      estimatedTokens: 0,
      contextWindow: config.contextWindow,
      reservedOutputTokens: config.reservedOutputTokens,
      effectiveWindow,
      warningThreshold: Math.floor(effectiveWindow * config.warningRatio),
      compactThreshold: Math.floor(effectiveWindow * config.compactRatio),
      blockingThreshold: Math.floor(effectiveWindow * config.blockingRatio),
      stage: 'healthy',
      consecutiveFailures: 0,
      circuitBreakerOpen: false,
    };

    logger.debug('ContextRuntime initialized', {
      contextWindow: config.contextWindow,
      effectiveWindow,
      warningThreshold: this.state.warningThreshold,
      compactThreshold: this.state.compactThreshold,
      blockingThreshold: this.state.blockingThreshold,
    });
  }

  /** Return a snapshot of the current state. */
  getState(): Readonly<ContextRuntimeState> {
    return { ...this.state };
  }

  /** Return the frozen config. */
  getConfig(): Readonly<ContextRuntimeConfig> {
    return this.config;
  }

  /** Return the compaction policy. */
  getPolicy(): CompactionPolicy {
    return this.policy;
  }

  /**
   * Estimate tokens from messages using bytes/4 heuristic and update state.
   * After updating estimatedTokens, derives the current stage from thresholds.
   */
  refreshTokenEstimate(messages: LLMMessage[]): void {
    let totalBytes = 0;
    for (const msg of messages) {
      totalBytes += ContextRuntime._messageBytes(msg);
    }
    this.state.estimatedTokens = Math.floor(totalBytes / 4);
    this._deriveStage();

    logger.debug('Token estimate refreshed', {
      estimatedTokens: this.state.estimatedTokens,
      stage: this.state.stage,
    });
  }

  /**
   * Derive the context stage from current estimatedTokens and thresholds.
   * Does not override 'compacting' stage (that is set during active compaction).
   */
  private _deriveStage(): void {
    if (this.state.stage === 'compacting') {
      return;
    }

    const tokens = this.state.estimatedTokens;
    if (tokens >= this.state.compactThreshold) {
      this.state.stage = 'compact_required';
    } else if (tokens >= this.state.warningThreshold) {
      this.state.stage = 'warning';
    } else {
      this.state.stage = 'healthy';
    }
  }

  /**
   * Main entry point called by runner.ts after each turn.
   * Evaluates whether compaction is needed and executes the policy.
   * Includes circuit breaker logic for consecutive summarization failures.
   */
  async evaluateAndCompact(
    session: ConversationSession,
    provider: LLMProvider,
    options?: CompactionOptions,
  ): Promise<CompactionResult> {
    // Step 1: Refresh token estimate from actual messages
    this.refreshTokenEstimate(session.getMessages());

    // Step 2: Evaluate policy
    const decision = this.policy.evaluate(this.state);

    // Step 3: Handle no-op
    if (decision.action === 'none') {
      return {
        method: 'none',
        beforeTokens: this.state.estimatedTokens,
        afterTokens: this.state.estimatedTokens,
        freedTokens: 0,
        summaryInserted: false,
        warnings: [],
      };
    }

    // Step 4: Handle blocked
    if (decision.action === 'blocked') {
      logger.warn('Context window blocked', { reason: decision.reason });
      return {
        method: 'none',
        beforeTokens: this.state.estimatedTokens,
        afterTokens: this.state.estimatedTokens,
        freedTokens: 0,
        summaryInserted: false,
        warnings: [`Context blocked: ${decision.reason ?? 'unknown'}`],
      };
    }

    // Step 5: Execute compaction
    this.state.stage = 'compacting';
    try {
      const mergedOptions: CompactionOptions = {
        pruneKeepTokens: this.config.pruneKeepTokens,
        keepRecentCount: this.config.keepRecentCount,
        ...options,
      };

      const result = await this.policy.execute(session, provider, mergedOptions);

      // Step 6: Circuit breaker logic
      const hasSummarizationFailure = result.warnings.some(
        (w) => w.includes('Summarization failed'),
      );

      if (result.summaryInserted) {
        // Success -- reset circuit breaker
        this.state.consecutiveFailures = 0;
        this.state.circuitBreakerOpen = false;
      } else if (hasSummarizationFailure) {
        this.state.consecutiveFailures++;
        if (this.state.consecutiveFailures >= this.config.circuitBreakerThreshold) {
          this.state.circuitBreakerOpen = true;
          logger.warn('Circuit breaker opened after consecutive failures', {
            consecutiveFailures: this.state.consecutiveFailures,
          });
        }
      }

      // Step 7: Record lastCompaction
      this.state.lastCompaction = {
        method: result.method,
        beforeTokens: result.beforeTokens,
        afterTokens: result.afterTokens,
        freedTokens: result.freedTokens,
        turnIndex: mergedOptions.turnIndex ?? 0,
        timestamp: new Date().toISOString(),
      };

      return result;
    } catch (err) {
      // Circuit breaker: count thrown errors as failures
      this.state.consecutiveFailures++;
      if (this.state.consecutiveFailures >= this.config.circuitBreakerThreshold) {
        this.state.circuitBreakerOpen = true;
        logger.warn('Circuit breaker opened after consecutive failures', {
          consecutiveFailures: this.state.consecutiveFailures,
        });
      }

      const errorMsg = err instanceof Error ? err.message : String(err);
      logger.error('evaluateAndCompact failed', { error: errorMsg });

      return {
        method: 'none',
        beforeTokens: this.state.estimatedTokens,
        afterTokens: this.state.estimatedTokens,
        freedTokens: 0,
        summaryInserted: false,
        warnings: [`Compaction failed: ${errorMsg}`],
      };
    } finally {
      // Step 8: Refresh token estimate after compaction, then re-derive stage
      this.refreshTokenEstimate(session.getMessages());
      if (this.state.stage === 'compacting') {
        this.state.stage = 'healthy';
      }
      this._deriveStage();
    }
  }

  /**
   * Validate post-compaction invariants on the given messages.
   * Returns an array of violations (empty if all invariants pass).
   * Violations are logged as warnings, not hard errors.
   */
  validateInvariants(messages: LLMMessage[]): InvariantViolation[] {
    const violations: InvariantViolation[] = [];

    // 1. system_instructions_present
    const hasSystem = messages.some((m) => m.role === 'system');
    if (!hasSystem) {
      violations.push({
        invariant: 'system_instructions_present',
        message: 'No system message found; system instructions are missing',
      });
    }

    // 2. user_goal_recoverable
    const hasUser = messages.some((m) => m.role === 'user');
    const hasSummary = messages.some(
      (m) =>
        m.role === 'system' &&
        typeof m.content === 'string' &&
        m.content.includes('[Conversation summary]'),
    );
    if (!hasUser && !hasSummary) {
      violations.push({
        invariant: 'user_goal_recoverable',
        message:
          'No user message or conversation summary found; user goal is not recoverable',
      });
    }

    // 3. pending_approvals_preserved
    // TODO(73): Implement when RuntimeController exposes pending approval count
    // to ContextRuntime. Currently checked at RuntimeController level.

    // 4. plan_state_preserved
    // TODO(73): Implement best-effort heuristic -- scan for plan markers
    // (e.g., "[Plan]", "Step N:", todo-style patterns) in messages or summary.
    // Deferred because plan format is not yet standardized across features.

    // 5. file_references_represented
    // TODO(73): Implement best-effort heuristic -- check if recently edited
    // file paths from DiffTracker appear in recent messages or summary.
    // Deferred because DiffTracker integration is not yet wired to ContextRuntime.

    // 6. usage_continuity
    if (this.state.estimatedTokens > this.state.contextWindow) {
      violations.push({
        invariant: 'usage_continuity',
        message: `Estimated tokens (${this.state.estimatedTokens}) exceed context window (${this.state.contextWindow})`,
      });
    }

    // Log violations as warnings
    for (const v of violations) {
      logger.warn(`Invariant violation: ${v.invariant}`, { message: v.message });
    }

    return violations;
  }

  /**
   * Compute the byte length of a single LLMMessage content.
   */
  private static _messageBytes(msg: LLMMessage): number {
    if (typeof msg.content === 'string') {
      return Buffer.byteLength(msg.content, 'utf8');
    }
    if (Array.isArray(msg.content)) {
      let bytes = 0;
      for (const part of msg.content) {
        if ('text' in part && typeof part.text === 'string') {
          bytes += Buffer.byteLength(part.text, 'utf8');
        }
      }
      return bytes;
    }
    return 0;
  }
}
