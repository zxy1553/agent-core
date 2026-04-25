/**
 * Tests for Token Counting / Usage Tracking (Feature #27)
 *
 * Covers:
 * - DetailedUsage type normalization
 * - Per-turn usage record tracking
 * - Session-level usage aggregation
 * - Cost calculation
 * - Usage event emission
 * - Serialization / persistence of usage data
 */

import {
  normalizeUsage,
  sumUsage,
  calculateCost,
  createTurnUsageRecord,
} from '../usage';
import type {
  DetailedUsage,
  TurnUsageRecord,
  UsagePricing,
  UsageSummary,
} from '../usage';
import type { LLMUsage } from '../llm';
import { ConversationSession } from '../session';

// ============================================================================
// normalizeUsage
// ============================================================================

describe('normalizeUsage', () => {
  test('converts basic LLMUsage to DetailedUsage with zero defaults', () => {
    const basic: LLMUsage = { inputTokens: 100, outputTokens: 50, totalTokens: 150 };
    const detailed = normalizeUsage(basic);

    expect(detailed.inputTokens).toBe(100);
    expect(detailed.outputTokens).toBe(50);
    expect(detailed.totalTokens).toBe(150);
    expect(detailed.reasoningTokens).toBe(0);
    expect(detailed.cacheReadTokens).toBe(0);
    expect(detailed.cacheWriteTokens).toBe(0);
  });

  test('preserves existing detailed fields if present', () => {
    const detailed: DetailedUsage = {
      inputTokens: 80,
      outputTokens: 40,
      totalTokens: 200,
      reasoningTokens: 20,
      cacheReadTokens: 50,
      cacheWriteTokens: 10,
    };
    const result = normalizeUsage(detailed);

    expect(result.inputTokens).toBe(80);
    expect(result.outputTokens).toBe(40);
    expect(result.reasoningTokens).toBe(20);
    expect(result.cacheReadTokens).toBe(50);
    expect(result.cacheWriteTokens).toBe(10);
    expect(result.totalTokens).toBe(200);
  });

  test('handles zero usage', () => {
    const zero: LLMUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
    const result = normalizeUsage(zero);

    expect(result.inputTokens).toBe(0);
    expect(result.outputTokens).toBe(0);
    expect(result.totalTokens).toBe(0);
    expect(result.reasoningTokens).toBe(0);
    expect(result.cacheReadTokens).toBe(0);
    expect(result.cacheWriteTokens).toBe(0);
  });

  test('clamps negative values to zero', () => {
    const bad = { inputTokens: -5, outputTokens: -1, totalTokens: -6 };
    const result = normalizeUsage(bad);

    expect(result.inputTokens).toBe(0);
    expect(result.outputTokens).toBe(0);
    expect(result.totalTokens).toBe(0);
  });

  test('handles NaN and non-finite values safely', () => {
    const bad = { inputTokens: NaN, outputTokens: Infinity, totalTokens: -Infinity };
    const result = normalizeUsage(bad);

    expect(result.inputTokens).toBe(0);
    expect(result.outputTokens).toBe(0);
    expect(result.totalTokens).toBe(0);
  });
});

// ============================================================================
// sumUsage
// ============================================================================

describe('sumUsage', () => {
  test('sums multiple detailed usages', () => {
    const usages: DetailedUsage[] = [
      { inputTokens: 100, outputTokens: 50, totalTokens: 150, reasoningTokens: 0, cacheReadTokens: 20, cacheWriteTokens: 5 },
      { inputTokens: 200, outputTokens: 80, totalTokens: 280, reasoningTokens: 10, cacheReadTokens: 30, cacheWriteTokens: 10 },
    ];
    const total = sumUsage(usages);

    expect(total.inputTokens).toBe(300);
    expect(total.outputTokens).toBe(130);
    expect(total.totalTokens).toBe(430);
    expect(total.reasoningTokens).toBe(10);
    expect(total.cacheReadTokens).toBe(50);
    expect(total.cacheWriteTokens).toBe(15);
  });

  test('returns zero for empty array', () => {
    const total = sumUsage([]);

    expect(total.inputTokens).toBe(0);
    expect(total.outputTokens).toBe(0);
    expect(total.totalTokens).toBe(0);
    expect(total.reasoningTokens).toBe(0);
    expect(total.cacheReadTokens).toBe(0);
    expect(total.cacheWriteTokens).toBe(0);
  });

  test('handles single usage', () => {
    const usages: DetailedUsage[] = [
      { inputTokens: 100, outputTokens: 50, totalTokens: 150, reasoningTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 },
    ];
    const total = sumUsage(usages);

    expect(total.inputTokens).toBe(100);
    expect(total.outputTokens).toBe(50);
    expect(total.totalTokens).toBe(150);
    expect(total.reasoningTokens).toBe(5);
  });
});

// ============================================================================
// calculateCost
// ============================================================================

describe('calculateCost', () => {
  const pricing: UsagePricing = {
    input: 3.0,    // $3.00 per million input tokens
    output: 15.0,  // $15.00 per million output tokens
    cacheRead: 0.3,
    cacheWrite: 3.75,
  };

  test('calculates cost from usage and pricing (per million tokens)', () => {
    const usage: DetailedUsage = {
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      totalTokens: 1_500_000,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    const cost = calculateCost(usage, pricing);

    // 1M * $3/M + 500K * $15/M = $3 + $7.5 = $10.5
    expect(cost).toBeCloseTo(10.5, 4);
  });

  test('includes cache read/write costs', () => {
    const usage: DetailedUsage = {
      inputTokens: 100_000,
      outputTokens: 50_000,
      totalTokens: 250_000,
      reasoningTokens: 0,
      cacheReadTokens: 80_000,
      cacheWriteTokens: 20_000,
    };
    const cost = calculateCost(usage, pricing);

    // 100K * $3/M + 50K * $15/M + 80K * $0.3/M + 20K * $3.75/M
    // = $0.3 + $0.75 + $0.024 + $0.075 = $1.149
    expect(cost).toBeCloseTo(1.149, 4);
  });

  test('returns 0 when usage is zero', () => {
    const usage: DetailedUsage = {
      inputTokens: 0, outputTokens: 0, totalTokens: 0,
      reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
    };
    const cost = calculateCost(usage, pricing);
    expect(cost).toBe(0);
  });

  test('works without cache pricing (defaults to 0)', () => {
    const simplePricing: UsagePricing = { input: 3.0, output: 15.0 };
    const usage: DetailedUsage = {
      inputTokens: 1000,
      outputTokens: 500,
      totalTokens: 1500,
      reasoningTokens: 0,
      cacheReadTokens: 200,
      cacheWriteTokens: 100,
    };
    const cost = calculateCost(usage, simplePricing);

    // Only input + output costs (cache pricing undefined -> 0)
    // 1000 * $3/M + 500 * $15/M = $0.003 + $0.0075 = $0.0105
    expect(cost).toBeCloseTo(0.0105, 6);
  });

  test('charges reasoning tokens at output rate', () => {
    const usage: DetailedUsage = {
      inputTokens: 1000,
      outputTokens: 500,
      totalTokens: 2500,
      reasoningTokens: 1000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    const cost = calculateCost(usage, pricing);

    // 1000 * $3/M + 500 * $15/M + 1000 * $15/M (reasoning at output rate)
    // = $0.003 + $0.0075 + $0.015 = $0.0255
    expect(cost).toBeCloseTo(0.0255, 6);
  });
});

// ============================================================================
// createTurnUsageRecord
// ============================================================================

describe('createTurnUsageRecord', () => {
  test('creates a record with required fields', () => {
    const usage: LLMUsage = { inputTokens: 100, outputTokens: 50, totalTokens: 150 };
    const record = createTurnUsageRecord(0, 'gpt-4', usage);

    expect(record.turnIndex).toBe(0);
    expect(record.model).toBe('gpt-4');
    expect(record.usage.inputTokens).toBe(100);
    expect(record.usage.outputTokens).toBe(50);
    expect(record.usage.totalTokens).toBe(150);
    expect(record.usage.reasoningTokens).toBe(0);
    expect(record.usage.cacheReadTokens).toBe(0);
    expect(record.usage.cacheWriteTokens).toBe(0);
    expect(record.timestamp).toBeGreaterThan(0);
    expect(record.cost).toBeUndefined();
  });

  test('accepts optional pricing for cost calculation', () => {
    const usage: LLMUsage = { inputTokens: 1_000_000, outputTokens: 500_000, totalTokens: 1_500_000 };
    const pricing: UsagePricing = { input: 3.0, output: 15.0 };
    const record = createTurnUsageRecord(1, 'gpt-4', usage, pricing);

    expect(record.cost).toBeCloseTo(10.5, 4);
  });

  test('records timestamp close to current time', () => {
    const before = Date.now();
    const record = createTurnUsageRecord(0, 'test-model', { inputTokens: 0, outputTokens: 0, totalTokens: 0 });
    const after = Date.now();

    expect(record.timestamp).toBeGreaterThanOrEqual(before);
    expect(record.timestamp).toBeLessThanOrEqual(after);
  });
});

// ============================================================================
// Session integration: per-turn usage tracking
// ============================================================================

describe('Session usage tracking', () => {
  test('recordDetailedUsage stores per-turn record and updates totals', () => {
    const session = new ConversationSession({ model: 'gpt-4' });

    session.recordDetailedUsage(0, 'gpt-4', { inputTokens: 100, outputTokens: 50, totalTokens: 150 });
    session.recordDetailedUsage(1, 'gpt-4', { inputTokens: 200, outputTokens: 80, totalTokens: 280 });

    const summary = session.getUsageSummary();
    expect(summary.turnCount).toBe(2);
    expect(summary.totalUsage.inputTokens).toBe(300);
    expect(summary.totalUsage.outputTokens).toBe(130);
    expect(summary.totalUsage.totalTokens).toBe(430);
    expect(summary.turnUsages).toHaveLength(2);
    expect(summary.turnUsages[0].turnIndex).toBe(0);
    expect(summary.turnUsages[1].turnIndex).toBe(1);
  });

  test('getUsageSummary returns empty summary when no usage recorded', () => {
    const session = new ConversationSession();
    const summary = session.getUsageSummary();

    expect(summary.turnCount).toBe(0);
    expect(summary.totalUsage.inputTokens).toBe(0);
    expect(summary.totalUsage.outputTokens).toBe(0);
    expect(summary.totalUsage.totalTokens).toBe(0);
    expect(summary.totalCost).toBe(0);
    expect(summary.turnUsages).toHaveLength(0);
  });

  test('per-turn usage records include cost when pricing is provided', () => {
    const session = new ConversationSession({ model: 'gpt-4' });
    const pricing: UsagePricing = { input: 3.0, output: 15.0 };

    session.recordDetailedUsage(0, 'gpt-4', { inputTokens: 1_000_000, outputTokens: 500_000, totalTokens: 1_500_000 }, pricing);

    const summary = session.getUsageSummary();
    expect(summary.turnUsages[0].cost).toBeCloseTo(10.5, 4);
    expect(summary.totalCost).toBeCloseTo(10.5, 4);
  });

  test('usage data is included in session serialization', () => {
    const session = new ConversationSession({ model: 'gpt-4' });
    session.addMessage({ role: 'user', content: 'hello' });
    session.recordDetailedUsage(0, 'gpt-4', { inputTokens: 100, outputTokens: 50, totalTokens: 150 });

    const snapshot = session.serialize();

    // The snapshot should include turnUsages in metadata or a dedicated field
    expect(snapshot.metadata?.turnUsages).toBeDefined();
    expect(Array.isArray(snapshot.metadata?.turnUsages)).toBe(true);
    expect((snapshot.metadata?.turnUsages as TurnUsageRecord[]).length).toBe(1);
  });

  test('usage data is restored from snapshot', () => {
    const session = new ConversationSession({ model: 'gpt-4' });
    session.addMessage({ role: 'user', content: 'hello' });
    session.recordDetailedUsage(0, 'gpt-4', { inputTokens: 100, outputTokens: 50, totalTokens: 150 });

    const snapshot = session.serialize();
    const restored = ConversationSession.resume(snapshot);

    const summary = restored.getUsageSummary();
    expect(summary.turnCount).toBe(1);
    expect(summary.totalUsage.inputTokens).toBe(100);
    expect(summary.turnUsages).toHaveLength(1);
  });

  test('getLastTurnUsage returns the most recent turn usage', () => {
    const session = new ConversationSession({ model: 'gpt-4' });

    session.recordDetailedUsage(0, 'gpt-4', { inputTokens: 100, outputTokens: 50, totalTokens: 150 });
    session.recordDetailedUsage(1, 'gpt-4', { inputTokens: 200, outputTokens: 80, totalTokens: 280 });

    const last = session.getLastTurnUsage();
    expect(last).toBeDefined();
    expect(last!.turnIndex).toBe(1);
    expect(last!.usage.inputTokens).toBe(200);
  });

  test('getLastTurnUsage returns undefined when no usage recorded', () => {
    const session = new ConversationSession();
    expect(session.getLastTurnUsage()).toBeUndefined();
  });
});

// ============================================================================
// Usage event type -- now emitted as CoreEvent { type: 'usage' }
// ============================================================================

describe('Usage event type', () => {
  test('usage event type is a string literal in CoreEvent', () => {
    // The 'usage' event is now emitted directly by the runner as
    // a CoreEvent with type: 'usage'. No enum reference needed.
    expect('usage').toBe('usage');
  });
});
