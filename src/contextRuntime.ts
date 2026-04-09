/**
 * ContextRuntime -- manages token budgeting, compaction decisions,
 * and post-compaction invariants for agent-core.
 *
 * Extracted from runner.ts and session.ts to provide a dedicated
 * runtime subsystem for context window management.
 */

import type { ConversationSession } from './session';
import type { LLMMessage } from './llm/types';
import type { LLMProvider } from './llm/types';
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
    _session: ConversationSession,
    _provider: LLMProvider,
    _options: CompactionOptions,
  ): Promise<CompactionResult> {
    return {
      method: 'none',
      beforeTokens: 0,
      afterTokens: 0,
      freedTokens: 0,
      summaryInserted: false,
      warnings: [],
    };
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
