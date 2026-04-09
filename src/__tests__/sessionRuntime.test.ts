import { SessionRuntimeState, type SessionRuntimeStateSnapshot } from '../sessionRuntimeState';
import { ConversationSession } from '../session';

describe('SessionRuntimeState', () => {
  let state: SessionRuntimeState;

  beforeEach(() => {
    state = new SessionRuntimeState();
  });

  test('initial snapshot is clean idle state', () => {
    const snap = state.snapshot();
    expect(snap.lastRunStatus).toBe('idle');
    expect(snap.activeTaskIds).toEqual([]);
    expect(snap.pendingApprovalIds).toEqual([]);
    expect(snap.activeTurnId).toBeNull();
    expect(snap.activeRequestId).toBeNull();
  });

  test('beginRun sets running state', () => {
    const ac = new AbortController();
    state.beginRun('req-1', ac);
    const snap = state.snapshot();
    expect(snap.lastRunStatus).toBe('running');
    expect(snap.activeRequestId).toBe('req-1');
  });

  test('finishRun sets terminal state', () => {
    state.beginRun('req-1', null);
    state.finishRun('completed');
    const snap = state.snapshot();
    expect(snap.lastRunStatus).toBe('completed');
  });

  test('task tracking add/remove', () => {
    state.addActiveTask('task-1');
    state.addActiveTask('task-2');
    expect(state.snapshot().activeTaskIds).toEqual(['task-1', 'task-2']);
    state.removeActiveTask('task-1');
    expect(state.snapshot().activeTaskIds).toEqual(['task-2']);
  });

  test('approval tracking add/remove/clear', () => {
    state.addPendingApproval('appr-1');
    state.addPendingApproval('appr-2');
    expect(state.snapshot().pendingApprovalIds).toEqual(['appr-1', 'appr-2']);
    state.removePendingApproval('appr-1');
    expect(state.snapshot().pendingApprovalIds).toEqual(['appr-2']);
    state.clearPendingApprovals();
    expect(state.snapshot().pendingApprovalIds).toEqual([]);
  });

  test('reset clears all state back to idle', () => {
    state.beginRun('req-1', null);
    state.addActiveTask('t-1');
    state.addPendingApproval('a-1');
    state.reset();
    const snap = state.snapshot();
    expect(snap.lastRunStatus).toBe('idle');
    expect(snap.activeTaskIds).toEqual([]);
    expect(snap.pendingApprovalIds).toEqual([]);
  });

  test('abort controller can be set and retrieved', () => {
    const ac = new AbortController();
    state.setAbortController(ac);
    expect(state.getAbortController()).toBe(ac);
    state.setAbortController(null);
    expect(state.getAbortController()).toBeNull();
  });

  test('snapshot is a copy, not a reference', () => {
    state.addActiveTask('t-1');
    const snap1 = state.snapshot();
    state.addActiveTask('t-2');
    const snap2 = state.snapshot();
    expect(snap1.activeTaskIds).toEqual(['t-1']);
    expect(snap2.activeTaskIds).toEqual(['t-1', 't-2']);
  });
});

describe('Resume contract (AC-78.4)', () => {
  test('resumed session has fresh runtime state', () => {
    const original = new ConversationSession({ model: 'test' });
    original.addMessage({ role: 'user', content: 'hello' });
    original.beginActiveRun('req-1', null);
    original.markTaskActive('task-1');
    original.markApprovalPending('appr-1');
    original.incrementTurn();

    const snapshot = original.serialize();
    const resumed = ConversationSession.resume(snapshot);

    // Durable state restored
    expect(resumed.getMessages().length).toBe(1);
    expect(resumed.turnCount).toBe(1);

    // Runtime state fresh (not carried from original)
    const runtime = resumed.getLiveRuntimeView();
    expect(runtime.isRunning).toBe(false);
    expect(runtime.lastRunStatus).toBe('idle');
    expect(runtime.activeTaskCount).toBe(0);
    expect(runtime.pendingApprovalCount).toBe(0);
  });

  test('resumed session preserves metadata', () => {
    const original = new ConversationSession();
    original.setMetadata('key', 'value');
    const snapshot = original.serialize();
    const resumed = ConversationSession.resume(snapshot);
    expect(resumed.getMetadata('key')).toBe('value');
  });
});
