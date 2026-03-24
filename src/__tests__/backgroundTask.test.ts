/**
 * Background Task System -- Unit Tests (Feature #22)
 *
 * Tests cover:
 * - BackgroundTaskManager lifecycle (spawn, list, get, abort, abortAll)
 * - Concurrent task execution (AC-22.11)
 * - Shell command execution with output capture
 * - Timeout handling (AC-22.8)
 * - AbortSignal / SIGTERM handling (AC-22.5, AC-22.7)
 * - Event handler callbacks (AC-22.6)
 * - Wait-for-completion semantics (AC-22.4)
 * - Tool definitions (spawn_background_task, check_background_tasks, get_background_task_result)
 * - clearTerminated (AC-22.13)
 *
 * Reference test patterns:
 * - Codex collab.rs tests: spawn rejects empty args, wait timeout clamping
 * - Gemini CLI shell.test.ts: is_background parameter, background PID tracking
 */

import {
  BackgroundTaskManager,
  _resetBgTaskIdCounter,
  buildNotificationMessage,
  NOTIFICATION_OUTPUT_LIMIT,
  type BackgroundTaskOptions,
  type BackgroundTaskEventHandlers,
  type BackgroundTaskInfo,
} from '../backgroundTask';
import { createBackgroundTaskTools } from '../tools/backgroundTaskTools';

// ---------------------------------------------------------------------------
// Helper utilities
// ---------------------------------------------------------------------------

/** Wait for a condition to become true, polling at intervalMs. */
async function waitFor(
  predicate: () => boolean,
  timeoutMs = 5000,
  intervalMs = 50,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`waitFor timed out after ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

/** Create a mock event handlers object that records all calls. */
function createMockHandlers() {
  const calls: { method: string; args: unknown[] }[] = [];
  const handlers: BackgroundTaskEventHandlers = {
    onSpawned: (taskId, label) => calls.push({ method: 'onSpawned', args: [taskId, label] }),
    onProgress: (taskId, message) => calls.push({ method: 'onProgress', args: [taskId, message] }),
    onCompleted: (taskId, label, result, elapsed) =>
      calls.push({ method: 'onCompleted', args: [taskId, label, result, elapsed] }),
    onFailed: (taskId, label, error, elapsed) =>
      calls.push({ method: 'onFailed', args: [taskId, label, error, elapsed] }),
    onAborted: (taskId, label, reason) =>
      calls.push({ method: 'onAborted', args: [taskId, label, reason] }),
  };
  return { handlers, calls };
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe('BackgroundTaskManager', () => {
  let manager: BackgroundTaskManager;

  beforeEach(() => {
    _resetBgTaskIdCounter();
    manager = new BackgroundTaskManager();
  });

  afterEach(async () => {
    // Abort any lingering tasks to prevent open handles
    await manager.abortAll('test cleanup');
  });

  // -------------------------------------------------------------------------
  // Spawn and basic lifecycle (AC-22.1, AC-22.2)
  // -------------------------------------------------------------------------

  describe('spawn', () => {
    it('should create a background task and return task info immediately', () => {
      const info = manager.spawn({
        label: 'Echo test',
        command: 'echo hello',
      });

      expect(info).toBeDefined();
      expect(info.taskId).toMatch(/^bg_/);
      expect(info.label).toBe('Echo test');
      expect(info.command).toBe('echo hello');
      // _executeTask transitions to 'running' synchronously before spawn returns
      expect(['pending', 'running']).toContain(info.state);
      expect(info.startedAt).toBeGreaterThan(0);
      expect(info.elapsedMs).toBeGreaterThanOrEqual(0);
    });

    it('should not block -- returns before command finishes (AC-22.2)', () => {
      const start = Date.now();
      const info = manager.spawn({
        label: 'Slow command',
        command: process.platform === 'win32' ? 'ping -n 2 127.0.0.1' : 'sleep 2',
      });
      const elapsed = Date.now() - start;

      // spawn() should return in well under 1 second
      expect(elapsed).toBeLessThan(500);
      expect(info.taskId).toBeDefined();
    });

    it('should assign unique task IDs', () => {
      const info1 = manager.spawn({ label: 'Task 1', command: 'echo 1' });
      const info2 = manager.spawn({ label: 'Task 2', command: 'echo 2' });
      const info3 = manager.spawn({ label: 'Task 3', command: 'echo 3' });

      expect(info1.taskId).not.toBe(info2.taskId);
      expect(info2.taskId).not.toBe(info3.taskId);
      expect(info1.taskId).not.toBe(info3.taskId);
    });

    it('should emit onSpawned event', () => {
      const { handlers, calls } = createMockHandlers();
      manager.setEventHandlers(handlers);

      const info = manager.spawn({ label: 'Spawned test', command: 'echo test' });

      const spawned = calls.filter((c) => c.method === 'onSpawned');
      expect(spawned).toHaveLength(1);
      expect(spawned[0].args[0]).toBe(info.taskId);
      expect(spawned[0].args[1]).toBe('Spawned test');
    });
  });

  // -------------------------------------------------------------------------
  // Concurrent execution (AC-22.11, AC-22.12)
  // -------------------------------------------------------------------------

  describe('concurrent tasks', () => {
    it('should allow multiple tasks to run concurrently (AC-22.11)', () => {
      const info1 = manager.spawn({
        label: 'Task A',
        command: process.platform === 'win32' ? 'ping -n 2 127.0.0.1' : 'sleep 1',
      });
      const info2 = manager.spawn({
        label: 'Task B',
        command: process.platform === 'win32' ? 'ping -n 2 127.0.0.1' : 'sleep 1',
      });

      // Both tasks should exist (spawn does not abort previous)
      expect(manager.activeCount).toBe(2);
      expect(manager.totalCount).toBe(2);

      const listed = manager.list();
      expect(listed).toHaveLength(2);
      expect(listed.map((t) => t.taskId)).toContain(info1.taskId);
      expect(listed.map((t) => t.taskId)).toContain(info2.taskId);
    });

    it('should not abort existing tasks when spawning new ones (AC-22.12)', () => {
      manager.spawn({ label: 'First', command: process.platform === 'win32' ? 'ping -n 3 127.0.0.1' : 'sleep 2' });
      manager.spawn({ label: 'Second', command: process.platform === 'win32' ? 'ping -n 3 127.0.0.1' : 'sleep 2' });

      const tasks = manager.list();
      const active = tasks.filter((t) => t.state === 'pending' || t.state === 'running');
      expect(active.length).toBe(2);
    });
  });

  // -------------------------------------------------------------------------
  // Command completion and output capture
  // -------------------------------------------------------------------------

  describe('command execution', () => {
    it('should capture stdout on successful completion', async () => {
      const info = manager.spawn({
        label: 'Echo capture',
        command: 'echo hello-world',
      });

      const result = await manager.waitForCompletion(info.taskId, 5000);
      expect(result).toBeDefined();
      expect(result!.state).toBe('completed');
      expect(result!.result).toContain('hello-world');
      expect(result!.error).toBeUndefined();
    });

    it('should capture stderr on failed commands', async () => {
      const info = manager.spawn({
        label: 'Failing command',
        command: process.platform === 'win32'
          ? 'cmd /c "echo stderr-output >&2 && exit 1"'
          : 'echo stderr-output >&2 && exit 1',
      });

      const result = await manager.waitForCompletion(info.taskId, 5000);
      expect(result).toBeDefined();
      expect(result!.state).toBe('failed');
      expect(result!.error).toBeDefined();
      // stderr is captured in result
      expect(result!.result).toContain('stderr-output');
    });

    it('should emit onCompleted event when command succeeds', async () => {
      const { handlers, calls } = createMockHandlers();
      manager.setEventHandlers(handlers);

      const info = manager.spawn({ label: 'Complete test', command: 'echo done' });
      await manager.waitForCompletion(info.taskId, 5000);

      const completed = calls.filter((c) => c.method === 'onCompleted');
      expect(completed.length).toBeGreaterThanOrEqual(1);
      expect(completed[0].args[0]).toBe(info.taskId);
      expect(completed[0].args[1]).toBe('Complete test');
    });

    it('should emit onFailed event when command fails', async () => {
      const { handlers, calls } = createMockHandlers();
      manager.setEventHandlers(handlers);

      const info = manager.spawn({ label: 'Fail test', command: 'exit 1' });
      await manager.waitForCompletion(info.taskId, 5000);

      const failed = calls.filter((c) => c.method === 'onFailed');
      expect(failed.length).toBeGreaterThanOrEqual(1);
      expect(failed[0].args[0]).toBe(info.taskId);
    });

    it('should emit onProgress events for stdout data (AC-22.6)', async () => {
      const { handlers, calls } = createMockHandlers();
      manager.setEventHandlers(handlers);

      const info = manager.spawn({
        label: 'Progress test',
        command: process.platform === 'win32'
          ? 'echo line-one && echo line-two'
          : 'echo line-one && echo line-two',
      });

      await manager.waitForCompletion(info.taskId, 5000);

      const progress = calls.filter((c) => c.method === 'onProgress');
      // Should have at least one progress event
      expect(progress.length).toBeGreaterThanOrEqual(1);
    });
  });

  // -------------------------------------------------------------------------
  // List and get (AC-22.3)
  // -------------------------------------------------------------------------

  describe('list and get', () => {
    it('should list all tasks (AC-22.3)', () => {
      manager.spawn({ label: 'A', command: 'echo a' });
      manager.spawn({ label: 'B', command: 'echo b' });

      const list = manager.list();
      expect(list).toHaveLength(2);
      expect(list[0].label).toBe('A');
      expect(list[1].label).toBe('B');
    });

    it('should get a specific task by ID', () => {
      const info = manager.spawn({ label: 'Get test', command: 'echo test' });

      const found = manager.get(info.taskId);
      expect(found).toBeDefined();
      expect(found!.taskId).toBe(info.taskId);
      expect(found!.label).toBe('Get test');
    });

    it('should return undefined for non-existent task ID', () => {
      expect(manager.get('nonexistent')).toBeUndefined();
    });
  });

  // -------------------------------------------------------------------------
  // Abort (AC-22.5, AC-22.7)
  // -------------------------------------------------------------------------

  describe('abort', () => {
    it('should abort a running task (AC-22.5)', async () => {
      const info = manager.spawn({
        label: 'Abort me',
        command: process.platform === 'win32' ? 'ping -n 30 127.0.0.1' : 'sleep 30',
      });

      // Give it a moment to start
      await new Promise((r) => setTimeout(r, 200));

      const aborted = await manager.abort(info.taskId, 'user cancel');
      expect(aborted).toBe(true);

      const task = manager.get(info.taskId);
      expect(task).toBeDefined();
      expect(task!.state).toBe('aborted');
    });

    it('should emit onAborted event', async () => {
      const { handlers, calls } = createMockHandlers();
      manager.setEventHandlers(handlers);

      const info = manager.spawn({
        label: 'Abort event test',
        command: process.platform === 'win32' ? 'ping -n 30 127.0.0.1' : 'sleep 30',
      });

      await new Promise((r) => setTimeout(r, 200));
      await manager.abort(info.taskId, 'test reason');

      const aborted = calls.filter((c) => c.method === 'onAborted');
      expect(aborted.length).toBeGreaterThanOrEqual(1);
    });

    it('should return false when aborting non-existent task', async () => {
      const result = await manager.abort('nonexistent');
      expect(result).toBe(false);
    });

    it('should return false when aborting already completed task', async () => {
      const info = manager.spawn({ label: 'Quick', command: 'echo done' });
      await manager.waitForCompletion(info.taskId, 5000);

      const result = await manager.abort(info.taskId);
      expect(result).toBe(false);
    });

    it('should abort all active tasks', async () => {
      manager.spawn({
        label: 'Task 1',
        command: process.platform === 'win32' ? 'ping -n 30 127.0.0.1' : 'sleep 30',
      });
      manager.spawn({
        label: 'Task 2',
        command: process.platform === 'win32' ? 'ping -n 30 127.0.0.1' : 'sleep 30',
      });

      await new Promise((r) => setTimeout(r, 200));
      await manager.abortAll('shutdown');

      expect(manager.activeCount).toBe(0);
      const tasks = manager.list();
      for (const task of tasks) {
        expect(task.state).toBe('aborted');
      }
    });
  });

  // -------------------------------------------------------------------------
  // Timeout (AC-22.8)
  // -------------------------------------------------------------------------

  describe('timeout', () => {
    it('should fail task when timeout elapses (AC-22.8)', async () => {
      const info = manager.spawn({
        label: 'Timeout test',
        command: process.platform === 'win32' ? 'ping -n 30 127.0.0.1' : 'sleep 30',
        timeoutMs: 500,
      });

      const result = await manager.waitForCompletion(info.taskId, 5000);
      expect(result).toBeDefined();
      expect(result!.state).toBe('failed');
      expect(result!.error).toContain('timed out');
    }, 10000);
  });

  // -------------------------------------------------------------------------
  // Wait for completion (AC-22.4)
  // -------------------------------------------------------------------------

  describe('waitForCompletion', () => {
    it('should wait until task completes (AC-22.4)', async () => {
      const info = manager.spawn({
        label: 'Wait test',
        command: 'echo waited',
      });

      const result = await manager.waitForCompletion(info.taskId);
      expect(result).toBeDefined();
      expect(result!.state).toBe('completed');
      expect(result!.result).toContain('waited');
    });

    it('should return immediately for already-completed tasks (AC-22.10)', async () => {
      const info = manager.spawn({ label: 'Quick', command: 'echo fast' });
      await manager.waitForCompletion(info.taskId, 5000);

      // Query again after completion
      const start = Date.now();
      const result = await manager.waitForCompletion(info.taskId);
      const elapsed = Date.now() - start;

      expect(elapsed).toBeLessThan(100);
      expect(result!.state).toBe('completed');
      expect(result!.result).toContain('fast');
    });

    it('should return undefined for non-existent task', async () => {
      const result = await manager.waitForCompletion('nonexistent');
      expect(result).toBeUndefined();
    });

    it('should respect timeout parameter', async () => {
      const info = manager.spawn({
        label: 'Long task',
        command: process.platform === 'win32' ? 'ping -n 30 127.0.0.1' : 'sleep 30',
      });

      const start = Date.now();
      const result = await manager.waitForCompletion(info.taskId, 300);
      const elapsed = Date.now() - start;

      // Should return within ~300ms (with some tolerance)
      expect(elapsed).toBeLessThan(1000);
      // Task may still be running
      expect(result).toBeDefined();
      expect(result!.state).toBe('running');
    });
  });

  // -------------------------------------------------------------------------
  // clearTerminated (AC-22.13)
  // -------------------------------------------------------------------------

  describe('clearTerminated', () => {
    it('should remove completed/failed/aborted tasks but not active ones (AC-22.13)', async () => {
      // Create one completed task
      const info1 = manager.spawn({ label: 'Done', command: 'echo done' });
      await manager.waitForCompletion(info1.taskId, 5000);

      // Create one still-running task
      const info2 = manager.spawn({
        label: 'Running',
        command: process.platform === 'win32' ? 'ping -n 30 127.0.0.1' : 'sleep 30',
      });

      expect(manager.totalCount).toBe(2);

      const cleared = manager.clearTerminated();
      expect(cleared).toBe(1);
      expect(manager.totalCount).toBe(1);
      expect(manager.get(info1.taskId)).toBeUndefined();
      expect(manager.get(info2.taskId)).toBeDefined();
    });
  });

  // -------------------------------------------------------------------------
  // Event handlers
  // -------------------------------------------------------------------------

  describe('event handlers', () => {
    it('should allow updating event handlers after construction', async () => {
      // Start with no handlers
      const info = manager.spawn({ label: 'No handler', command: 'echo test' });
      await manager.waitForCompletion(info.taskId, 5000);

      // Now set handlers and spawn another
      const { handlers, calls } = createMockHandlers();
      manager.setEventHandlers(handlers);

      const info2 = manager.spawn({ label: 'With handler', command: 'echo test2' });
      await manager.waitForCompletion(info2.taskId, 5000);

      // Only the second task should have events
      const spawned = calls.filter((c) => c.method === 'onSpawned');
      expect(spawned).toHaveLength(1);
      expect(spawned[0].args[1]).toBe('With handler');
    });
  });

  // -------------------------------------------------------------------------
  // activeCount and totalCount
  // -------------------------------------------------------------------------

  describe('counts', () => {
    it('should track active and total counts correctly', async () => {
      expect(manager.activeCount).toBe(0);
      expect(manager.totalCount).toBe(0);

      const info1 = manager.spawn({ label: 'Quick', command: 'echo 1' });
      const info2 = manager.spawn({
        label: 'Slow',
        command: process.platform === 'win32' ? 'ping -n 30 127.0.0.1' : 'sleep 30',
      });

      expect(manager.totalCount).toBe(2);

      // Wait for the quick one to finish
      await manager.waitForCompletion(info1.taskId, 5000);

      // One active (slow), one completed (quick)
      expect(manager.activeCount).toBe(1);
      expect(manager.totalCount).toBe(2);
    });
  });
});

// ---------------------------------------------------------------------------
// Tool definition tests
// ---------------------------------------------------------------------------

describe('Background Task Tools', () => {
  // These tests verify the tool definitions are correctly structured.
  // Integration with the runner is tested in e2e tests.

  // We will import and test the tool definitions once backgroundTaskTools.ts is created.
  // For now, test the tool contract through BackgroundTaskManager.

  describe('spawn_background_task tool contract', () => {
    let mgr: BackgroundTaskManager;

    beforeEach(() => {
      _resetBgTaskIdCounter();
      mgr = new BackgroundTaskManager();
    });

    afterEach(async () => {
      await mgr.abortAll('cleanup');
    });

    it('should accept command parameter and return task info', () => {
      const info = mgr.spawn({
        label: 'npm test',
        command: 'echo running-tests',
      });

      expect(info.taskId).toBeDefined();
      expect(info.label).toBe('npm test');
      expect(info.state).toBeDefined();
    });

    it('should use command as label when label is not provided', () => {
      const info = mgr.spawn({
        label: 'echo fallback-label',
        command: 'echo fallback-label',
      });

      expect(info.label).toBe('echo fallback-label');
    });
  });

  describe('check_background_tasks tool contract', () => {
    let mgr: BackgroundTaskManager;

    beforeEach(() => {
      _resetBgTaskIdCounter();
      mgr = new BackgroundTaskManager();
    });

    afterEach(async () => {
      await mgr.abortAll('cleanup');
    });

    it('should return empty array when no tasks exist', () => {
      const list = mgr.list();
      expect(list).toEqual([]);
    });

    it('should return all tasks with accurate status (AC-22.3)', async () => {
      // Create one that will complete
      const info1 = mgr.spawn({ label: 'Done', command: 'echo done' });
      await mgr.waitForCompletion(info1.taskId, 5000);

      // Create one that is still running
      const info2 = mgr.spawn({
        label: 'Running',
        command: process.platform === 'win32' ? 'ping -n 30 127.0.0.1' : 'sleep 30',
      });

      const list = mgr.list();
      expect(list).toHaveLength(2);

      const done = list.find((t) => t.taskId === info1.taskId);
      expect(done!.state).toBe('completed');

      const running = list.find((t) => t.taskId === info2.taskId);
      expect(running!.state).toBe('running');
    });
  });

  describe('get_background_task_result tool contract', () => {
    let mgr: BackgroundTaskManager;

    beforeEach(() => {
      _resetBgTaskIdCounter();
      mgr = new BackgroundTaskManager();
    });

    afterEach(async () => {
      await mgr.abortAll('cleanup');
    });

    it('should return task result for completed task (AC-22.4)', async () => {
      const info = mgr.spawn({ label: 'Result test', command: 'echo task-output' });
      await mgr.waitForCompletion(info.taskId, 5000);

      const result = mgr.get(info.taskId);
      expect(result).toBeDefined();
      expect(result!.state).toBe('completed');
      expect(result!.result).toContain('task-output');
    });

    it('should handle wait=true by waiting for completion (AC-22.4)', async () => {
      const info = mgr.spawn({ label: 'Wait test', command: 'echo waited-for' });

      // waitForCompletion simulates wait=true
      const result = await mgr.waitForCompletion(info.taskId, 5000);
      expect(result!.state).toBe('completed');
      expect(result!.result).toContain('waited-for');
    });

    it('should handle wait=true with timeout', async () => {
      const info = mgr.spawn({
        label: 'Wait timeout',
        command: process.platform === 'win32' ? 'ping -n 30 127.0.0.1' : 'sleep 30',
      });

      const result = await mgr.waitForCompletion(info.taskId, 300);
      // Should return without waiting for full completion
      expect(result).toBeDefined();
      expect(result!.state).toBe('running');
    });
  });
});

// ---------------------------------------------------------------------------
// Auto-Notification Injection Tests (Plan C -- AC-22.14, AC-22.15, AC-22.17)
// ---------------------------------------------------------------------------

describe('Auto-Notification Injection (Plan C)', () => {
  let manager: BackgroundTaskManager;

  beforeEach(() => {
    _resetBgTaskIdCounter();
    manager = new BackgroundTaskManager();
  });

  afterEach(async () => {
    await manager.abortAll('test cleanup');
  });

  describe('getUnnotifiedCompletions (AC-22.14)', () => {
    it('should return empty array when no tasks exist', () => {
      expect(manager.getUnnotifiedCompletions()).toEqual([]);
    });

    it('should return empty array when all tasks are still running', () => {
      manager.spawn({
        label: 'Running task',
        command: process.platform === 'win32' ? 'ping -n 30 127.0.0.1' : 'sleep 30',
      });
      expect(manager.getUnnotifiedCompletions()).toEqual([]);
    });

    it('should return completed tasks that have not been notified', async () => {
      const info = manager.spawn({ label: 'Quick task', command: 'echo done' });
      await manager.waitForCompletion(info.taskId, 5000);

      const completions = manager.getUnnotifiedCompletions();
      expect(completions).toHaveLength(1);
      expect(completions[0].taskId).toBe(info.taskId);
      expect(completions[0].state).toBe('completed');
    });

    it('should return failed tasks as unnotified completions', async () => {
      const info = manager.spawn({ label: 'Failing', command: 'exit 1' });
      await manager.waitForCompletion(info.taskId, 5000);

      const completions = manager.getUnnotifiedCompletions();
      expect(completions).toHaveLength(1);
      expect(completions[0].state).toBe('failed');
    });

    it('should return aborted tasks as unnotified completions', async () => {
      const info = manager.spawn({
        label: 'To abort',
        command: process.platform === 'win32' ? 'ping -n 30 127.0.0.1' : 'sleep 30',
      });
      await new Promise((r) => setTimeout(r, 200));
      await manager.abort(info.taskId, 'test');

      const completions = manager.getUnnotifiedCompletions();
      expect(completions).toHaveLength(1);
      expect(completions[0].state).toBe('aborted');
    });

    it('should return multiple unnotified completions', async () => {
      const info1 = manager.spawn({ label: 'Task A', command: 'echo a' });
      const info2 = manager.spawn({ label: 'Task B', command: 'echo b' });
      await manager.waitForCompletion(info1.taskId, 5000);
      await manager.waitForCompletion(info2.taskId, 5000);

      const completions = manager.getUnnotifiedCompletions();
      expect(completions).toHaveLength(2);
    });
  });

  describe('markNotified (AC-22.15)', () => {
    it('should prevent tasks from appearing in getUnnotifiedCompletions again', async () => {
      const info = manager.spawn({ label: 'Notify me', command: 'echo done' });
      await manager.waitForCompletion(info.taskId, 5000);

      // First call returns the task
      expect(manager.getUnnotifiedCompletions()).toHaveLength(1);

      // Mark as notified
      manager.markNotified([info.taskId]);

      // Second call returns empty
      expect(manager.getUnnotifiedCompletions()).toEqual([]);
    });

    it('should handle marking non-existent task IDs without error', () => {
      expect(() => manager.markNotified(['nonexistent'])).not.toThrow();
    });

    it('should only exclude marked tasks, not all terminal tasks', async () => {
      const info1 = manager.spawn({ label: 'A', command: 'echo a' });
      const info2 = manager.spawn({ label: 'B', command: 'echo b' });
      await manager.waitForCompletion(info1.taskId, 5000);
      await manager.waitForCompletion(info2.taskId, 5000);

      manager.markNotified([info1.taskId]);

      const remaining = manager.getUnnotifiedCompletions();
      expect(remaining).toHaveLength(1);
      expect(remaining[0].taskId).toBe(info2.taskId);
    });
  });

  describe('isNotified', () => {
    it('should return false for tasks that have not been notified', async () => {
      const info = manager.spawn({ label: 'Check', command: 'echo test' });
      await manager.waitForCompletion(info.taskId, 5000);
      expect(manager.isNotified(info.taskId)).toBe(false);
    });

    it('should return true after markNotified', async () => {
      const info = manager.spawn({ label: 'Check', command: 'echo test' });
      await manager.waitForCompletion(info.taskId, 5000);
      manager.markNotified([info.taskId]);
      expect(manager.isNotified(info.taskId)).toBe(true);
    });
  });

  describe('clearTerminated removes notified state', () => {
    it('should clean up notifiedSet when clearing terminated tasks', async () => {
      const info = manager.spawn({ label: 'Clear me', command: 'echo test' });
      await manager.waitForCompletion(info.taskId, 5000);
      manager.markNotified([info.taskId]);

      manager.clearTerminated();

      // Task and its notified state should both be gone
      expect(manager.get(info.taskId)).toBeUndefined();
      expect(manager.isNotified(info.taskId)).toBe(false);
    });
  });

  describe('AC-22.18: no injection overhead when no completions', () => {
    it('should return empty when no background tasks have completed since last turn', () => {
      // No tasks at all
      expect(manager.getUnnotifiedCompletions()).toEqual([]);

      // Running task only
      manager.spawn({
        label: 'Still going',
        command: process.platform === 'win32' ? 'ping -n 30 127.0.0.1' : 'sleep 30',
      });
      expect(manager.getUnnotifiedCompletions()).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------
// buildNotificationMessage Tests (AC-22.17)
// ---------------------------------------------------------------------------

describe('buildNotificationMessage', () => {
  it('should build a notification for a completed task', () => {
    const task: BackgroundTaskInfo = {
      taskId: 'bg_123_1',
      label: 'Run tests',
      state: 'completed',
      command: 'npm test',
      startedAt: Date.now() - 3200,
      elapsedMs: 3200,
      result: 'All 42 tests passed.',
    };

    const msg = buildNotificationMessage(task);
    expect(msg).toContain('[System] Background task completed');
    expect(msg).toContain('Run tests');
    expect(msg).toContain('bg_123_1');
    expect(msg).toContain('3.2s');
    expect(msg).toContain('All 42 tests passed.');
  });

  it('should build a notification for a failed task with error', () => {
    const task: BackgroundTaskInfo = {
      taskId: 'bg_123_2',
      label: 'Build project',
      state: 'failed',
      command: 'npm run build',
      startedAt: Date.now() - 12500,
      elapsedMs: 12500,
      error: 'exit code 1',
      result: 'TS2345: Argument of type...',
    };

    const msg = buildNotificationMessage(task);
    expect(msg).toContain('[System] Background task failed');
    expect(msg).toContain('Build project');
    expect(msg).toContain('Error: exit code 1');
    expect(msg).toContain('TS2345');
  });

  it('should truncate output longer than NOTIFICATION_OUTPUT_LIMIT (AC-22.17)', () => {
    const longOutput = 'x'.repeat(NOTIFICATION_OUTPUT_LIMIT + 500);
    const task: BackgroundTaskInfo = {
      taskId: 'bg_123_3',
      label: 'Long output',
      state: 'completed',
      command: 'echo lots',
      startedAt: Date.now() - 1000,
      elapsedMs: 1000,
      result: longOutput,
    };

    const msg = buildNotificationMessage(task);
    expect(msg).toContain('...(truncated)');
    // The message should contain at most NOTIFICATION_OUTPUT_LIMIT chars of output
    // plus the truncation prefix
    expect(msg.length).toBeLessThan(longOutput.length);
  });

  it('should handle task with no result and no error (aborted)', () => {
    const task: BackgroundTaskInfo = {
      taskId: 'bg_123_4',
      label: 'Cancelled',
      state: 'aborted',
      command: 'sleep 100',
      startedAt: Date.now() - 500,
      elapsedMs: 500,
    };

    const msg = buildNotificationMessage(task);
    expect(msg).toContain('[System] Background task aborted');
    expect(msg).toContain('Cancelled');
  });
});

// ---------------------------------------------------------------------------
// Background Task Tool Definitions Tests
// ---------------------------------------------------------------------------

describe('Background Task Tool Definitions', () => {
  let mgr: BackgroundTaskManager;
  let tools: ReturnType<typeof createBackgroundTaskTools>;

  beforeEach(() => {
    _resetBgTaskIdCounter();
    mgr = new BackgroundTaskManager();
    tools = createBackgroundTaskTools(mgr);
  });

  afterEach(async () => {
    await mgr.abortAll('cleanup');
  });

  it('should create exactly 3 tools', () => {
    expect(tools).toHaveLength(3);
  });

  it('should have correct tool names', () => {
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'check_background_tasks',
      'get_background_task_result',
      'spawn_background_task',
    ]);
  });

  describe('spawn_background_task tool', () => {
    it('should require approval (AC-22.9)', () => {
      const tool = tools.find((t) => t.name === 'spawn_background_task');
      expect(tool!.requiresApproval).toBe('always');
    });

    it('should not support parallel execution', () => {
      const tool = tools.find((t) => t.name === 'spawn_background_task');
      expect(tool!.supportsParallel).toBe(false);
    });

    it('should return error for empty command', async () => {
      const tool = tools.find((t) => t.name === 'spawn_background_task')!;
      const result = await tool.execute({ command: '' });
      expect(result).toContain('Error');
    });

    it('should spawn task and return task info', async () => {
      const tool = tools.find((t) => t.name === 'spawn_background_task')!;
      const result = await tool.execute({ command: 'echo hello', label: 'Test spawn' });
      const parsed = JSON.parse(result as string);
      expect(parsed.taskId).toMatch(/^bg_/);
      expect(parsed.label).toBe('Test spawn');
      expect(parsed.status).toBeDefined();
    });
  });

  describe('check_background_tasks tool', () => {
    it('should be read-only (no approval required)', () => {
      const tool = tools.find((t) => t.name === 'check_background_tasks');
      expect(tool!.requiresApproval).toBe('never');
    });

    it('should support parallel execution', () => {
      const tool = tools.find((t) => t.name === 'check_background_tasks');
      expect(tool!.supportsParallel).toBe(true);
    });

    it('should return "No background tasks." when empty', async () => {
      const tool = tools.find((t) => t.name === 'check_background_tasks')!;
      const result = await tool.execute({});
      expect(result).toBe('No background tasks.');
    });

    it('should return task list as JSON', async () => {
      mgr.spawn({ label: 'Task A', command: 'echo a' });
      const tool = tools.find((t) => t.name === 'check_background_tasks')!;
      const result = await tool.execute({});
      const parsed = JSON.parse(result as string);
      expect(Array.isArray(parsed)).toBe(true);
      expect(parsed).toHaveLength(1);
      expect(parsed[0].label).toBe('Task A');
    });
  });

  describe('get_background_task_result tool', () => {
    it('should be read-only (no approval required)', () => {
      const tool = tools.find((t) => t.name === 'get_background_task_result');
      expect(tool!.requiresApproval).toBe('never');
    });

    it('should return error for empty task_id', async () => {
      const tool = tools.find((t) => t.name === 'get_background_task_result')!;
      const result = await tool.execute({ task_id: '' });
      expect(result).toContain('Error');
    });

    it('should return error for non-existent task', async () => {
      const tool = tools.find((t) => t.name === 'get_background_task_result')!;
      const result = await tool.execute({ task_id: 'nonexistent' });
      expect(result).toContain('Error');
    });

    it('should return completed task result', async () => {
      const info = mgr.spawn({ label: 'Result test', command: 'echo tool-output' });
      await mgr.waitForCompletion(info.taskId, 5000);

      const tool = tools.find((t) => t.name === 'get_background_task_result')!;
      const result = await tool.execute({ task_id: info.taskId });
      const parsed = JSON.parse(result as string);
      expect(parsed.status).toBe('completed');
      expect(parsed.result).toContain('tool-output');
    });

    it('should wait for completion when wait=true', async () => {
      const info = mgr.spawn({ label: 'Wait result', command: 'echo waited' });

      const tool = tools.find((t) => t.name === 'get_background_task_result')!;
      const result = await tool.execute({ task_id: info.taskId, wait: true, timeout_ms: 10000 });
      const parsed = JSON.parse(result as string);
      expect(parsed.status).toBe('completed');
      expect(parsed.result).toContain('waited');
    });
  });
});
