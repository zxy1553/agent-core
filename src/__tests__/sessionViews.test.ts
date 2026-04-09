import {
  buildMessageHistoryView,
  buildSessionSummaryView,
  buildLiveRuntimeView,
  buildUsageView,
} from '../sessionViews';
import { ConversationSession } from '../session';
import { ConversationSession } from '../session';
import type { SessionRecord } from '../sessionRecord';
import type { SessionRuntimeStateSnapshot } from '../sessionRuntimeState';

function makeRecord(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    version: 1,
    id: 'test-session',
    createdAt: 1000,
    messages: [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
    ],
    tokenUsage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
    turnCount: 1,
    config: { model: 'test-model', instructions: 'be helpful' },
    metadata: { key: 'value' },
    usageHistory: [],
    ...overrides,
  };
}

function makeRuntimeSnapshot(overrides: Partial<SessionRuntimeStateSnapshot> = {}): SessionRuntimeStateSnapshot {
  return {
    activeTurnId: null,
    activeTaskIds: [],
    pendingApprovalIds: [],
    lastRunStatus: 'idle',
    activeRequestId: null,
    ...overrides,
  };
}

describe('buildMessageHistoryView', () => {
  test('returns frozen message array with counts', () => {
    const record = makeRecord();
    const view = buildMessageHistoryView(record);
    expect(view.messageCount).toBe(2);
    expect(view.turnCount).toBe(1);
    expect(view.messages.length).toBe(2);
    expect(Object.isFrozen(view.messages)).toBe(true);
  });

  test('empty messages returns zero counts', () => {
    const record = makeRecord({ messages: [], turnCount: 0 });
    const view = buildMessageHistoryView(record);
    expect(view.messageCount).toBe(0);
    expect(view.messages).toEqual([]);
  });
});

describe('buildSessionSummaryView', () => {
  test('extracts identity and config', () => {
    const record = makeRecord();
    const view = buildSessionSummaryView(record);
    expect(view.id).toBe('test-session');
    expect(view.createdAt).toBe(1000);
    expect(view.model).toBe('test-model');
    expect(view.instructions).toBe('be helpful');
    expect(view.messageCount).toBe(2);
    expect(view.turnCount).toBe(1);
    expect(view.metadata).toEqual({ key: 'value' });
  });

  test('metadata is frozen', () => {
    const record = makeRecord();
    const view = buildSessionSummaryView(record);
    expect(Object.isFrozen(view.metadata)).toBe(true);
  });

  test('handles missing metadata gracefully', () => {
    const record = makeRecord({ metadata: undefined });
    const view = buildSessionSummaryView(record);
    expect(view.metadata).toEqual({});
    expect(Object.isFrozen(view.metadata)).toBe(true);
  });
});

describe('buildLiveRuntimeView', () => {
  test('idle state', () => {
    const view = buildLiveRuntimeView(makeRuntimeSnapshot());
    expect(view.isRunning).toBe(false);
    expect(view.lastRunStatus).toBe('idle');
    expect(view.activeTaskCount).toBe(0);
    expect(view.pendingApprovalCount).toBe(0);
    expect(view.activeRequestId).toBeNull();
  });

  test('running state with tasks and approvals', () => {
    const view = buildLiveRuntimeView(makeRuntimeSnapshot({
      lastRunStatus: 'running',
      activeTaskIds: ['t1', 't2'],
      pendingApprovalIds: ['a1'],
      activeRequestId: 'req-1',
    }));
    expect(view.isRunning).toBe(true);
    expect(view.activeTaskCount).toBe(2);
    expect(view.pendingApprovalCount).toBe(1);
    expect(view.activeRequestId).toBe('req-1');
  });

  test('completed state is not running', () => {
    const view = buildLiveRuntimeView(makeRuntimeSnapshot({ lastRunStatus: 'completed' }));
    expect(view.isRunning).toBe(false);
    expect(view.lastRunStatus).toBe('completed');
  });
});

describe('buildUsageView', () => {
  test('returns token counts and empty history', () => {
    const record = makeRecord();
    const view = buildUsageView(record);
    expect(view.inputTokens).toBe(100);
    expect(view.outputTokens).toBe(50);
    expect(view.totalTokens).toBe(150);
    expect(view.turnCount).toBe(1);
    expect(view.usageHistory).toEqual([]);
  });

  test('usageHistory is frozen', () => {
    const record = makeRecord();
    const view = buildUsageView(record);
    expect(Object.isFrozen(view.usageHistory)).toBe(true);
  });

  test('summary aggregates turn usages', () => {
    const record = makeRecord({
      usageHistory: [
        {
          turnIndex: 0,
          timestamp: 2000,
          model: 'test-model',
          usage: {
            inputTokens: 10,
            outputTokens: 5,
            totalTokens: 15,
            reasoningTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
          cost: 0.001,
        },
      ],
    });
    const view = buildUsageView(record);
    expect(view.summary.turnCount).toBe(1);
    expect(view.summary.totalCost).toBeCloseTo(0.001);
    expect(view.summary.totalUsage.inputTokens).toBe(10);
    expect(view.summary.totalUsage.outputTokens).toBe(5);
  });

  test('summary with no history has zero totals', () => {
    const record = makeRecord({ usageHistory: [] });
    const view = buildUsageView(record);
    expect(view.summary.turnCount).toBe(0);
    expect(view.summary.totalCost).toBe(0);
    expect(view.summary.totalUsage.inputTokens).toBe(0);
  });
});

describe('ConversationSession view methods', () => {
  test('getMessageHistoryView returns frozen read-only view', () => {
    const session = new ConversationSession({ model: 'test' });
    session.addMessage({ role: 'user', content: 'hello' });
    session.addMessage({ role: 'assistant', content: 'hi' });

    const view = session.getMessageHistoryView();
    expect(view.messageCount).toBe(2);
    expect(view.turnCount).toBe(0);
    expect(Object.isFrozen(view.messages)).toBe(true);
  });

  test('getSessionSummaryView returns session identity', () => {
    const session = new ConversationSession({ model: 'gpt-4', instructions: 'be nice' });
    const view = session.getSessionSummaryView();
    expect(view.id).toMatch(/^session_/);
    expect(view.model).toBe('gpt-4');
    expect(view.instructions).toBe('be nice');
  });

  test('getLiveRuntimeView reflects current runtime state', () => {
    const session = new ConversationSession();
    expect(session.getLiveRuntimeView().isRunning).toBe(false);

    session.beginActiveRun('req-1', null);
    expect(session.getLiveRuntimeView().isRunning).toBe(true);

    session.finishActiveRun('completed');
    expect(session.getLiveRuntimeView().isRunning).toBe(false);
    expect(session.getLiveRuntimeView().lastRunStatus).toBe('completed');
  });

  test('getUsageView reflects token usage', () => {
    const session = new ConversationSession();
    session.recordUsage({ inputTokens: 100, outputTokens: 50, totalTokens: 150 });
    const view = session.getUsageView();
    expect(view.inputTokens).toBe(100);
    expect(view.totalTokens).toBe(150);
  });
});
