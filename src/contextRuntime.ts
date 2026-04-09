/**
 * ContextRuntime -- manages token budgeting, compaction decisions,
 * and post-compaction invariants for agent-core.
 *
 * Extracted from runner.ts and session.ts to provide a dedicated
 * runtime subsystem for context window management.
 */

import type { ConversationSession } from './session';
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
// Stub compaction policy (no-op until DefaultCompactionPolicy in Task 3)
// ---------------------------------------------------------------------------

class StubCompactionPolicy implements CompactionPolicy {
  evaluate(_state: ContextRuntimeState): CompactionDecision {
    return { action: 'none', reason: 'stub policy' };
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
      warnings: ['stub policy -- no compaction performed'],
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
    this.policy = policy ?? new StubCompactionPolicy();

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
}
