/**
 * Tests for Task System (Feature #21)
 *
 * Tests cover:
 * - TaskState transitions: pending -> running -> completed/failed/aborted
 * - TaskManager.spawn() creates and runs a task
 * - TaskManager.spawn() aborts previous task before starting new one
 * - TaskManager.abort() cancels a running task via AbortSignal
 * - TaskManager.abortAll() cancels all running tasks
 * - TaskManager.wait() resolves when task completes
 * - TaskManager.wait() times out after specified duration
 * - TaskManager.getActive() returns current running task
 * - TaskManager.get() returns task by ID (including completed)
 * - TaskManager.listAll() returns all tasks
 * - Task lifecycle events emitted: task_spawned, task_running, task_completed, task_failed, task_aborted
 * - Graceful abort: signal cancellation -> timeout -> task.abort() called
 * - RegularTask wraps runAgent and forwards abort signal
 * - Error in task.run() transitions to 'failed' state
 * - TaskKind categorization
 */

import { TaskManager, TaskKind } from '../task';
import type {
  SessionTask,
  TaskContext,
  TaskResult,
  TaskState,
  RunningTask,
  TaskLifecycleEvent,
  SpawnOptions,
} from '../task';
import { ConversationSession } from '../session';

// ---------------------------------------------------------------------------
// Helpers -- minimal mock tasks
// ---------------------------------------------------------------------------

/** A simple task that completes immediately. */
class InstantTask implements SessionTask {
  readonly kind = TaskKind.Regular;
  async run(_ctx: TaskContext, _signal: AbortSignal): Promise<TaskResult> {
    return { success: true, output: 'done' };
  }
}

/** A task that waits until aborted or a specified delay. */
class SlowTask implements SessionTask {
  readonly kind = TaskKind.Regular;
  private _abortCalled = false;
  private _runCalled = false;

  get abortCalled(): boolean { return this._abortCalled; }
  get runCalled(): boolean { return this._runCalled; }

  constructor(private delayMs: number = 60_000) {}

  async run(_ctx: TaskContext, signal: AbortSignal): Promise<TaskResult> {
    this._runCalled = true;
    return new Promise<TaskResult>((resolve) => {
      const timer = setTimeout(() => {
        resolve({ success: true, output: 'slow-done' });
      }, this.delayMs);

      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        resolve({ success: false, output: 'aborted' });
      }, { once: true });
    });
  }

  async abort(_ctx: TaskContext): Promise<void> {
    this._abortCalled = true;
  }
}

/** A task that throws an error during execution. */
class FailingTask implements SessionTask {
  readonly kind = TaskKind.Regular;
  async run(_ctx: TaskContext, _signal: AbortSignal): Promise<TaskResult> {
    throw new Error('task-crashed');
  }
}

/** A task that returns a failed result (not an exception). */
class SoftFailTask implements SessionTask {
  readonly kind = TaskKind.Regular;
  async run(_ctx: TaskContext, _signal: AbortSignal): Promise<TaskResult> {
    return { success: false, error: new Error('soft-fail') };
  }
}

/** A compact-type task for testing task kinds. */
class CompactTask implements SessionTask {
  readonly kind = TaskKind.Compact;
  async run(_ctx: TaskContext, _signal: AbortSignal): Promise<TaskResult> {
    return { success: true, output: 'compacted' };
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Task System (Feature 21)', () => {
  let manager: TaskManager;
  let session: ConversationSession;

  beforeEach(() => {
    manager = new TaskManager();
    session = new ConversationSession({ model: 'test-model' });
  });

  afterEach(async () => {
    // Ensure all tasks are cleaned up
    await manager.abortAll('test-cleanup');
  });

  // -------------------------------------------------------------------------
  // TaskManager.spawn() basics
  // -------------------------------------------------------------------------

  describe('spawn()', () => {
    it('should create a running task and return RunningTask', async () => {
      const task = new InstantTask();
      const running = await manager.spawn(task, session);

      expect(running).toBeDefined();
      expect(running.id).toMatch(/^task_/);
      expect(running.kind).toBe(TaskKind.Regular);
      expect(running.task).toBe(task);
      expect(running.startedAt).toBeGreaterThan(0);
      expect(running.context.session).toBe(session);

      // Wait for completion
      await running.done;
      expect(running.state).toBe('completed');
    });

    it('should abort the previously active task before spawning a new one', async () => {
      const slow = new SlowTask();
      const running1 = await manager.spawn(slow, session);

      // running1 should be active
      expect(manager.getActive()).toBe(running1);

      // Spawn a second task -- should abort running1
      const instant = new InstantTask();
      const running2 = await manager.spawn(instant, session);

      // Wait for both to settle
      await running1.done;
      await running2.done;

      expect(running1.state).toBe('aborted');
      expect(slow.abortCalled).toBe(true);
      expect(running2.state).toBe('completed');
    });

    it('should set task state to completed when run() succeeds', async () => {
      const task = new InstantTask();
      const running = await manager.spawn(task, session);
      await running.done;

      expect(running.state).toBe('completed');
    });

    it('should set task state to failed when run() throws', async () => {
      const task = new FailingTask();
      const running = await manager.spawn(task, session);
      await running.done;

      expect(running.state).toBe('failed');
    });

    it('should set task state to completed (not failed) when run() returns success:false', async () => {
      // A soft-fail result is still a normal completion -- the task didn't crash
      const task = new SoftFailTask();
      const running = await manager.spawn(task, session);
      await running.done;

      // run() returned successfully (didn't throw), so state is 'completed'
      expect(running.state).toBe('completed');
    });

    it('should pass TaskContext with taskId and session to run()', async () => {
      let receivedCtx: TaskContext | undefined;
      const customTask: SessionTask = {
        kind: TaskKind.Regular,
        async run(ctx, _signal) {
          receivedCtx = ctx;
          return { success: true };
        },
      };

      const running = await manager.spawn(customTask, session);
      await running.done;

      expect(receivedCtx).toBeDefined();
      expect(receivedCtx!.taskId).toBe(running.id);
      expect(receivedCtx!.session).toBe(session);
      expect(typeof receivedCtx!.emitEvent).toBe('function');
    });

    it('should pass AbortSignal to run()', async () => {
      let receivedSignal: AbortSignal | undefined;
      const customTask: SessionTask = {
        kind: TaskKind.Regular,
        async run(_ctx, signal) {
          receivedSignal = signal;
          return { success: true };
        },
      };

      const running = await manager.spawn(customTask, session);
      await running.done;

      expect(receivedSignal).toBeDefined();
      expect(receivedSignal).toBe(running.abortController.signal);
    });
  });

  // -------------------------------------------------------------------------
  // TaskManager.abort() / abortAll()
  // -------------------------------------------------------------------------

  describe('abort()', () => {
    it('should cancel the AbortSignal of a running task', async () => {
      const slow = new SlowTask();
      const running = await manager.spawn(slow, session);

      expect(running.abortController.signal.aborted).toBe(false);

      await manager.abort(running.id);
      await running.done;

      expect(running.abortController.signal.aborted).toBe(true);
      expect(running.state).toBe('aborted');
    });

    it('should call task.abort() if defined', async () => {
      const slow = new SlowTask();
      const running = await manager.spawn(slow, session);

      await manager.abort(running.id, 'test-reason');
      await running.done;

      expect(slow.abortCalled).toBe(true);
    });

    it('should be a no-op for non-existent task IDs', async () => {
      // Should not throw
      await manager.abort('nonexistent-id');
    });

    it('should be a no-op for already-completed tasks', async () => {
      const task = new InstantTask();
      const running = await manager.spawn(task, session);
      await running.done;

      // Should not throw or change state
      await manager.abort(running.id);
      expect(running.state).toBe('completed');
    });
  });

  describe('abortAll()', () => {
    it('should abort all running tasks', async () => {
      // We can only have one active due to spawn-aborts-previous, but
      // let's at least test the API
      const slow = new SlowTask();
      const running = await manager.spawn(slow, session);

      await manager.abortAll('cleanup');
      await running.done;

      expect(running.state).toBe('aborted');
      expect(slow.abortCalled).toBe(true);
    });

    it('should handle empty task list gracefully', async () => {
      // Should not throw
      await manager.abortAll();
    });
  });

  // -------------------------------------------------------------------------
  // TaskManager.wait()
  // -------------------------------------------------------------------------

  describe('wait()', () => {
    it('should resolve when task completes', async () => {
      const task = new InstantTask();
      const running = await manager.spawn(task, session);
      const result = await manager.wait(running.id);

      expect(result).toBeDefined();
      expect(result!.success).toBe(true);
      expect(result!.output).toBe('done');
    });

    it('should resolve with undefined for non-existent task', async () => {
      const result = await manager.wait('nonexistent');
      expect(result).toBeUndefined();
    });

    it('should timeout and return undefined when task takes too long', async () => {
      const slow = new SlowTask(60_000);
      const running = await manager.spawn(slow, session);

      const result = await manager.wait(running.id, 50);
      expect(result).toBeUndefined();

      // Cleanup
      await manager.abort(running.id);
      await running.done;
    });
  });

  // -------------------------------------------------------------------------
  // TaskManager.getActive() / get() / listAll()
  // -------------------------------------------------------------------------

  describe('getActive()', () => {
    it('should return the currently running task', async () => {
      const slow = new SlowTask();
      const running = await manager.spawn(slow, session);

      expect(manager.getActive()).toBe(running);

      // Cleanup
      await manager.abort(running.id);
      await running.done;
    });

    it('should return undefined when no task is running', () => {
      expect(manager.getActive()).toBeUndefined();
    });

    it('should return undefined after task completes', async () => {
      const task = new InstantTask();
      const running = await manager.spawn(task, session);
      await running.done;

      expect(manager.getActive()).toBeUndefined();
    });
  });

  describe('get()', () => {
    it('should return task by ID including completed tasks', async () => {
      const task = new InstantTask();
      const running = await manager.spawn(task, session);
      await running.done;

      const found = manager.get(running.id);
      expect(found).toBe(running);
      expect(found?.state).toBe('completed');
    });

    it('should return undefined for unknown IDs', () => {
      expect(manager.get('unknown')).toBeUndefined();
    });
  });

  describe('listAll()', () => {
    it('should return all tasks in creation order', async () => {
      // Spawn 3 tasks in sequence (each aborts previous)
      const t1 = new SlowTask();
      const r1 = await manager.spawn(t1, session);

      const t2 = new SlowTask();
      const r2 = await manager.spawn(t2, session);

      const t3 = new InstantTask();
      const r3 = await manager.spawn(t3, session);

      // Wait for all
      await r1.done;
      await r2.done;
      await r3.done;

      const all = manager.listAll();
      expect(all).toHaveLength(3);
      expect(all[0].id).toBe(r1.id);
      expect(all[1].id).toBe(r2.id);
      expect(all[2].id).toBe(r3.id);
    });
  });

  // -------------------------------------------------------------------------
  // Task lifecycle events
  // -------------------------------------------------------------------------

  describe('lifecycle events', () => {
    it('should emit task_spawned when a task is spawned', async () => {
      const events: TaskLifecycleEvent[] = [];
      manager.on(events.push.bind(events));

      const task = new InstantTask();
      const running = await manager.spawn(task, session);
      await running.done;

      const spawned = events.find((e) => e.type === 'task_spawned');
      expect(spawned).toBeDefined();
      expect(spawned!.taskId).toBe(running.id);
      expect(spawned!.kind).toBe(TaskKind.Regular);
    });

    it('should emit task_running when task starts executing', async () => {
      const events: TaskLifecycleEvent[] = [];
      manager.on(events.push.bind(events));

      const task = new InstantTask();
      const running = await manager.spawn(task, session);
      await running.done;

      const runningEvt = events.find((e) => e.type === 'task_running');
      expect(runningEvt).toBeDefined();
      expect(runningEvt!.taskId).toBe(running.id);
    });

    it('should emit task_completed when task finishes successfully', async () => {
      const events: TaskLifecycleEvent[] = [];
      manager.on(events.push.bind(events));

      const task = new InstantTask();
      const running = await manager.spawn(task, session);
      await running.done;

      const completed = events.find((e) => e.type === 'task_completed');
      expect(completed).toBeDefined();
      expect(completed!.taskId).toBe(running.id);
      expect(completed!.result?.success).toBe(true);
    });

    it('should emit task_failed when task throws', async () => {
      const events: TaskLifecycleEvent[] = [];
      manager.on(events.push.bind(events));

      const task = new FailingTask();
      const running = await manager.spawn(task, session);
      await running.done;

      const failed = events.find((e) => e.type === 'task_failed');
      expect(failed).toBeDefined();
      expect(failed!.taskId).toBe(running.id);
      expect(failed!.error?.message).toBe('task-crashed');
    });

    it('should emit task_aborted when task is aborted', async () => {
      const events: TaskLifecycleEvent[] = [];
      manager.on(events.push.bind(events));

      const slow = new SlowTask();
      const running = await manager.spawn(slow, session);

      await manager.abort(running.id, 'user-cancel');
      await running.done;

      const aborted = events.find((e) => e.type === 'task_aborted');
      expect(aborted).toBeDefined();
      expect(aborted!.taskId).toBe(running.id);
      expect(aborted!.reason).toBe('user-cancel');
    });

    it('should emit events in order: spawned -> running -> completed', async () => {
      const types: string[] = [];
      manager.on((e) => types.push(e.type));

      const task = new InstantTask();
      const running = await manager.spawn(task, session);
      await running.done;

      // Filter to just this task's events
      expect(types).toContain('task_spawned');
      expect(types).toContain('task_running');
      expect(types).toContain('task_completed');

      const spawnedIdx = types.indexOf('task_spawned');
      const runningIdx = types.indexOf('task_running');
      const completedIdx = types.indexOf('task_completed');
      expect(spawnedIdx).toBeLessThan(runningIdx);
      expect(runningIdx).toBeLessThan(completedIdx);
    });
  });

  // -------------------------------------------------------------------------
  // TaskKind categorization
  // -------------------------------------------------------------------------

  describe('TaskKind', () => {
    it('should support Regular and Compact kinds', async () => {
      const regular = new InstantTask();
      const r1 = await manager.spawn(regular, session);
      await r1.done;
      expect(r1.kind).toBe(TaskKind.Regular);

      const compact = new CompactTask();
      const r2 = await manager.spawn(compact, session);
      await r2.done;
      expect(r2.kind).toBe(TaskKind.Compact);
    });
  });

  // -------------------------------------------------------------------------
  // Graceful abort behavior
  // -------------------------------------------------------------------------

  describe('graceful abort', () => {
    it('should cancel the signal first, then call task.abort()', async () => {
      const callOrder: string[] = [];

      const customTask: SessionTask = {
        kind: TaskKind.Regular,
        async run(_ctx, signal) {
          return new Promise<TaskResult>((resolve) => {
            signal.addEventListener('abort', () => {
              callOrder.push('signal-aborted');
              resolve({ success: false, output: 'aborted' });
            }, { once: true });
          });
        },
        async abort() {
          callOrder.push('abort-called');
        },
      };

      const running = await manager.spawn(customTask, session);
      await manager.abort(running.id);
      await running.done;

      expect(callOrder).toContain('signal-aborted');
      expect(callOrder).toContain('abort-called');
      // Signal cancellation should happen before abort() is called
      expect(callOrder.indexOf('signal-aborted')).toBeLessThan(
        callOrder.indexOf('abort-called'),
      );
    });
  });

  // -------------------------------------------------------------------------
  // Event listener management
  // -------------------------------------------------------------------------

  describe('event listener management', () => {
    it('on() should return an unsubscribe function', async () => {
      const events: TaskLifecycleEvent[] = [];
      const unsub = manager.on(events.push.bind(events));

      const task1 = new InstantTask();
      const r1 = await manager.spawn(task1, session);
      await r1.done;

      const countBefore = events.length;
      expect(countBefore).toBeGreaterThan(0);

      // Unsubscribe
      unsub();

      const task2 = new InstantTask();
      const r2 = await manager.spawn(task2, session);
      await r2.done;

      // No new events after unsubscribe
      expect(events.length).toBe(countBefore);
    });

    it('removeAllListeners() should clear all handlers', async () => {
      const events: TaskLifecycleEvent[] = [];
      manager.on(events.push.bind(events));
      manager.on(events.push.bind(events)); // second listener

      manager.removeAllListeners();

      const task = new InstantTask();
      const running = await manager.spawn(task, session);
      await running.done;

      expect(events.length).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // SpawnOptions
  // -------------------------------------------------------------------------

  describe('SpawnOptions', () => {
    it('should accept custom emitEvent function', async () => {
      const emitted: unknown[] = [];
      const customEmit = (event: unknown) => { emitted.push(event); };

      let receivedCtx: TaskContext | undefined;
      const customTask: SessionTask = {
        kind: TaskKind.Regular,
        async run(ctx, _signal) {
          receivedCtx = ctx;
          ctx.emitEvent({ type: 'status', message: 'hello from task' } as never);
          return { success: true };
        },
      };

      const running = await manager.spawn(customTask, session, {
        emitEvent: customEmit,
      });
      await running.done;

      expect(receivedCtx).toBeDefined();
      // The custom emitEvent should have been called
      expect(emitted.length).toBeGreaterThan(0);
    });
  });
});
