/**
 * Token Counting / Usage Tracking (Feature #27)
 *
 * Provides detailed per-turn and cumulative token usage tracking,
 * cost calculation, and usage normalization utilities.
 *
 * Design reference:
 * - OpenCode: Session.getUsage() with cache read/write/reasoning breakdown
 * - Codex: TokenUsage with cached_input_tokens, reasoning_output_tokens
 * - Aider: TokenCounter with per-message counting
 */

import type { LLMUsage } from './llm';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Extended token usage breakdown with cache and reasoning token tracking.
 * Superset of LLMUsage -- every LLMUsage can be normalized to DetailedUsage.
 */
export interface DetailedUsage {
  /** Non-cached input tokens */
  inputTokens: number;
  /** Output tokens (excluding reasoning) */
  outputTokens: number;
  /** Reasoning/thinking tokens (model-specific, default 0) */
  reasoningTokens: number;
  /** Tokens served from prompt cache (default 0) */
  cacheReadTokens: number;
  /** Tokens written to prompt cache (default 0) */
  cacheWriteTokens: number;
  /** Sum of all token categories */
  totalTokens: number;
}

/**
 * Per-turn usage record with metadata.
 */
export interface TurnUsageRecord {
  /** Zero-based turn number */
  turnIndex: number;
  /** When the turn completed (epoch ms) */
  timestamp: number;
  /** Model used for this turn */
  model: string;
  /** Detailed token usage breakdown */
  usage: DetailedUsage;
  /** Optional cost in USD (requires pricing info) */
  cost?: number;
}

/**
 * Pricing model for cost calculation (per million tokens).
 */
export interface UsagePricing {
  /** Cost per million input tokens */
  input: number;
  /** Cost per million output tokens */
  output: number;
  /** Cost per million cache-read tokens (optional, defaults to 0) */
  cacheRead?: number;
  /** Cost per million cache-write tokens (optional, defaults to 0) */
  cacheWrite?: number;
}

/**
 * Session-level usage summary.
 */
export interface UsageSummary {
  /** Number of turns with recorded usage */
  turnCount: number;
  /** Cumulative usage across all turns */
  totalUsage: DetailedUsage;
  /** Cumulative cost (sum of all turn costs) */
  totalCost: number;
  /** Per-turn usage records */
  turnUsages: TurnUsageRecord[];
}

// ---------------------------------------------------------------------------
// Functions
// ---------------------------------------------------------------------------

/**
 * Safely clamp a number: NaN / non-finite / negative -> 0.
 */
function safe(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return value;
}

/**
 * Normalize a basic LLMUsage (or partial DetailedUsage) into a full
 * DetailedUsage with all fields populated and non-negative.
 */
export function normalizeUsage(raw: LLMUsage | DetailedUsage): DetailedUsage {
  const detailed = raw as Partial<DetailedUsage>;
  return {
    inputTokens: safe(detailed.inputTokens ?? 0),
    outputTokens: safe(detailed.outputTokens ?? 0),
    reasoningTokens: safe(detailed.reasoningTokens ?? 0),
    cacheReadTokens: safe(detailed.cacheReadTokens ?? 0),
    cacheWriteTokens: safe(detailed.cacheWriteTokens ?? 0),
    totalTokens: safe(detailed.totalTokens ?? 0),
  };
}

/**
 * Sum multiple DetailedUsage objects into one aggregate.
 * Returns a zero-valued DetailedUsage if the array is empty.
 */
export function sumUsage(usages: DetailedUsage[]): DetailedUsage {
  const result: DetailedUsage = {
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
  };

  for (const u of usages) {
    result.inputTokens += u.inputTokens;
    result.outputTokens += u.outputTokens;
    result.reasoningTokens += u.reasoningTokens;
    result.cacheReadTokens += u.cacheReadTokens;
    result.cacheWriteTokens += u.cacheWriteTokens;
    result.totalTokens += u.totalTokens;
  }

  return result;
}

/**
 * Calculate cost in USD given a usage breakdown and pricing model.
 *
 * Pricing is specified per million tokens. Reasoning tokens are charged
 * at the output rate (same convention as OpenCode).
 *
 * Returns 0 if usage or pricing is empty.
 */
export function calculateCost(usage: DetailedUsage, pricing: UsagePricing): number {
  const perMillion = 1_000_000;
  return (
    (usage.inputTokens * pricing.input) / perMillion +
    (usage.outputTokens * pricing.output) / perMillion +
    (usage.reasoningTokens * pricing.output) / perMillion +
    (usage.cacheReadTokens * (pricing.cacheRead ?? 0)) / perMillion +
    (usage.cacheWriteTokens * (pricing.cacheWrite ?? 0)) / perMillion
  );
}

/**
 * Create a TurnUsageRecord from raw LLM usage data.
 *
 * @param turnIndex - Zero-based turn number
 * @param model - Model identifier
 * @param raw - Raw usage from LLM response
 * @param pricing - Optional pricing for cost calculation
 */
export function createTurnUsageRecord(
  turnIndex: number,
  model: string,
  raw: LLMUsage | DetailedUsage,
  pricing?: UsagePricing,
): TurnUsageRecord {
  const usage = normalizeUsage(raw);
  const record: TurnUsageRecord = {
    turnIndex,
    timestamp: Date.now(),
    model,
    usage,
  };

  if (pricing) {
    record.cost = calculateCost(usage, pricing);
  }

  return record;
}

/**
 * Create an empty DetailedUsage (all zeros).
 */
export function emptyUsage(): DetailedUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
  };
}
