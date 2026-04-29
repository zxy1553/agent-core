/**
 * Task System (Feature #21)
 *
 * Independent task scheduling and lifecycle management for agent-core.
 *
 * Key concepts:
 * - SessionTask: interface for any executable unit of work (like Codex SessionTask trait)
 * - TaskManager: owns and coordinates running tasks within a session
 * - TaskKind: categorizes task types (Regular, Compact, Review, Background)
 * - Lifecycle: pending -> running -> completed/failed/aborted
 *
 * Design references:
 * - Codex tasks/mod.rs: SessionTask trait, spawn_task, abort_all_tasks, RunningTask
 * - Gemini-CLI Task class: id, taskState, eventBus
 * - OpenCode session.abort() for basic cancellation
 *
 * Single-active-task model: spawn() aborts any currently running task before
 * starting the new one. Multi-task concurrency is deferred to Feature 22.
 */

import type { ConversationSession } from './session';
import { CoreEventEmitter } from './events';
import { getLogger } from './logger';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Task execution states. */
export type TaskState = 'pending' | 'running' | 'completed' | 'failed' | 'aborted' | 'aborting';

/** Categorizes the type of work a task performs. */
export enum TaskKind {
  /** Normal user request processing (chat turn). */
  Regular = 'regular',
  /** Context compaction. */
  Compact = 'compact',
  /** Code review mode (future). */
  Review = 'review',
  /** Background execution (future, Feature 22). */
  Background = 'background',
}

/** Result of task execution. */
export interface TaskResult {
  success: boolean;
  output?: string;
  error?: Error;
}

/** Context provided to running tasks. */
export interface TaskContext {
  /** Unique task identifier. */
  readonly taskId: string;
  /** The conversation session this task operates on. */
  readonly session: ConversationSession;
  /** CoreEventEmitter for typed event distribution. */
  readonly emitter: CoreEventEmitter;
  /** Convenience wrapper: emit a CoreEvent via the emitter. */
  readonly emitEvent: (event: Parameters<CoreEventEmitter['emit']>[0]) => void;
}

/**
 * SessionTask -- the contract for any executable unit of work.
 *
 * Implementations must be able to:
 * 1. Declare their kind (for categorization/routing)
 * 2. Execute via run() with an AbortSignal for cancellation
 * 3. Optionally clean up via abort() when externally cancelled
 */
export interface SessionTask {
  /** Identifies the type of work. */
  readonly kind: TaskKind;

  /**
   * Execute the task.
   * @param ctx -- context with taskId, session, and event emitter
   * @param signal -- AbortSignal; the task should respect cancellation
   * @returns task result on completion
   */
  run(ctx: TaskContext, signal: AbortSignal): Promise<TaskResult>;

  /**
   * Optional cleanup when the task is externally aborted.
   * Called after the AbortSignal is triggered and a grace period elapses.
   */
  abort?(ctx: TaskContext): Promise<void>;
}

/** Options for spawning a task. */
export interface SpawnOptions {
  /** CoreEventEmitter for this task's events. */
  emitter?: CoreEventEmitter;
  /** Convenience callback for emitting events (alternative to providing an emitter). */
  emitEvent?: (event: Parameters<CoreEventEmitter['emit']>[0]) => void;
}

// ---------------------------------------------------------------------------
// Task lifecycle events
// ---------------------------------------------------------------------------

/** Lifecycle event types. */
export type TaskLifecycleEventType =
  | 'task_spawned'
  | 'task_running'
  | 'task_completed'
  | 'task_failed'
  | 'task_aborted';

/** Lifecycle event payload. */
export interface TaskLifecycleEvent {
  type: TaskLifecycleEventType;
  taskId: string;
  kind: TaskKind;
  timestamp: number;
  /** Present on task_completed. */
  result?: TaskResult;
  /** Present on task_failed. */
  error?: Error;
  /** Present on task_aborted. */
  reason?: string;
}

/** Lifecycle event handler. */
export type TaskLifecycleHandler = (event: TaskLifecycleEvent) => void;

// ---------------------------------------------------------------------------
// RunningTask -- runtime state of a managed task
// ---------------------------------------------------------------------------

/**
 * MutableRunningTask is the internal mutable representation.
 * The public RunningTask interface exposes readonly fields.
 */
class MutableRunningTask {
  state: TaskState = 'pending';
  result?: TaskResult;

  // done promise + resolver
  readonly donePromise: Promise<void>;
  private _resolveDone!: () => void;

  constructor(
    readonly id: string,
    readonly kind: TaskKind,
    readonly task: SessionTask,
    readonly abortController: AbortController,
    readonly startedAt: number,
    readonly context: TaskContext,
  ) {
    this.donePromise = new Promise<void>((resolve) => {
      this._resolveDone = resolve;
    });
  }

  /** Mark this task as done (any terminal state). */
  resolve(): void {
    this._resolveDone();
  }
}

/** Public read interface for a running task. */
export interface RunningTask {
  readonly id: string;
  readonly kind: TaskKind;
  readonly state: TaskState;
  readonly task: SessionTask;
  readonly abortController: AbortController;
  readonly startedAt: number;
  readonly context: TaskContext;
  /** Resolves when task reaches a terminal state (completed/failed/aborted). */
  readonly done: Promise<void>;
}

// ---------------------------------------------------------------------------
// TaskManager
// ---------------------------------------------------------------------------

/** Lazy logger accessor. */
function log() { return getLogger().child('TaskManager'); }

/** Auto-incrementing task ID counter. */
let taskIdCounter = 0;

/** Default graceful abort timeout (ms). */
const GRACEFUL_ABORT_TIMEOUT_MS = 200;

/**
 * TaskManager -- owns and coordinates task lifecycle within a session.
 *
 * Single-active-task model: only one task can be "active" (pending/running)
 * at a time. Spawning a new task aborts the previous one.
 *
 * All tasks (including completed) are retained in history for inspection.
 */
export class TaskManager {
  /** All tasks in creation order. */
  private tasks: Map<string, MutableRunningTask> = new Map();

  /** Currently active task ID (pending or running). */
  private activeTaskId: string | null = null;

  /** Event listeners. */
  private listeners: Set<TaskLifecycleHandler> = new Set();

  /** Cached public views of tasks (for identity equality). */
  private publicViews: Map<string, RunningTask> = new Map();

  // -----------------------------------------------------------------------
  // Public API
  // -----------------------------------------------------------------------

  /**
   * Spawn a new task.
   *
   * If there is a currently active task, it is aborted first (with reason "replaced").
   * The new task transitions: pending -> running, and its run() is invoked.
   *
   * @returns the RunningTask handle
   */
  async spawn(
    task: SessionTask,
    session: ConversationSession,
    options?: SpawnOptions,
  ): Promise<RunningTask> {
    // Abort any active task first
    if (this.activeTaskId) {
      await this._abortTask(this.activeTaskId, 'replaced');
    }

    const id = `task_${Date.now()}_${++taskIdCounter}`;
    const abortController = new AbortController();
    const emitter = options?.emitter ?? new CoreEventEmitter();
    const customEmitEvent = options?.emitEvent;

    const context: TaskContext = {
      taskId: id,
      session,
      emitter,
      emitEvent: customEmitEvent
        ? (event) => { customEmitEvent(event); emitter.emit(event); }
        : (event) => { emitter.emit(event); },
    };

    const running = new MutableRunningTask(
      id,
      task.kind,
      task,
      abortController,
      Date.now(),
      context,
    );

    this.tasks.set(id, running);
    this.activeTaskId = id;

    // Emit spawned
    this._emit({
      type: 'task_spawned',
      taskId: id,
      kind: task.kind,
      timestamp: Date.now(),
    });

    // Start execution (non-blocking -- runs in background)
    this._executeTask(running);

    return this._toPublic(running);
  }

  /**
   * Abort a specific task by ID.
   * No-op if the task doesn't exist or is already in a terminal state.
   */
  async abort(taskId: string, reason?: string): Promise<void> {
    await this._abortTask(taskId, reason);
  }

  /**
   * Abort all currently running tasks.
   */
  async abortAll(reason?: string): Promise<void> {
    const active = this.activeTaskId;
    if (active) {
      await this._abortTask(active, reason);
    }
  }

  /**
   * Wait for a specific task to complete.
   * @returns the task result, or undefined if the task doesn't exist or times out.
   */
  async wait(taskId: string, timeoutMs?: number): Promise<TaskResult | undefined> {
    const task = this.tasks.get(taskId);
    if (!task) return undefined;

    if (timeoutMs !== undefined && timeoutMs > 0) {
      const result = await Promise.race([
        task.donePromise.then(() => task.result),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), timeoutMs)),
      ]);
      return result;
    }

    await task.donePromise;
    return task.result;
  }

  /** Get the currently active (pending or running) task, or undefined. */
  getActive(): RunningTask | undefined {
    if (!this.activeTaskId) return undefined;
    const task = this.tasks.get(this.activeTaskId);
    if (!task) return undefined;
    if (task.state !== 'pending' && task.state !== 'running' && task.state !== 'aborting') return undefined;
    return this._toPublic(task);
  }

  /** Get a task by ID (including completed/failed/aborted). */
  get(taskId: string): RunningTask | undefined {
    const task = this.tasks.get(taskId);
    return task ? this._toPublic(task) : undefined;
  }

  /** List all tasks in creation order. */
  listAll(): RunningTask[] {
    return Array.from(this.tasks.values()).map((t) => this._toPublic(t));
  }

  /**
   * Subscribe to task lifecycle events.
   * @returns unsubscribe function
   */
  on(handler: TaskLifecycleHandler): () => void {
    this.listeners.add(handler);
    return () => { this.listeners.delete(handler); };
  }

  /** Remove all event listeners. */
  removeAllListeners(): void {
    this.listeners.clear();
  }

  // -----------------------------------------------------------------------
  // Internal
  // -----------------------------------------------------------------------

  /**
   * Execute a task in the background.
   * Transitions: pending -> running -> completed/failed.
   */
  private _executeTask(task: MutableRunningTask): void {
    // Transition to running
    task.state = 'running';
    this._emit({
      type: 'task_running',
      taskId: task.id,
      kind: task.kind,
      timestamp: Date.now(),
    });

    // Run the task (async, not awaited)
    task.task.run(task.context, task.abortController.signal).then(
      (result) => {
        // Only transition if still running (not aborted/aborting externally)
        if (task.state !== 'running') return;

        task.state = 'completed';
        task.result = result;

        // Clear active if this is the active task
        if (this.activeTaskId === task.id) {
          this.activeTaskId = null;
        }

        this._emit({
          type: 'task_completed',
          taskId: task.id,
          kind: task.kind,
          timestamp: Date.now(),
          result,
        });

        task.resolve();
      },
      (error: unknown) => {
        // Only transition if still running (not aborted/aborting externally)
        if (task.state !== 'running') return;

        const err = error instanceof Error ? error : new Error(String(error));
        task.state = 'failed';
        task.result = { success: false, error: err };

        // Clear active if this is the active task
        if (this.activeTaskId === task.id) {
          this.activeTaskId = null;
        }

        this._emit({
          type: 'task_failed',
          taskId: task.id,
          kind: task.kind,
          timestamp: Date.now(),
          error: err,
        });

        log().error('Task failed', {
          taskId: task.id,
          kind: task.kind,
          error: err.message,
        });

        task.resolve();
      },
    );
  }

  /**
   * Internal abort implementation.
   *
   * Steps:
   * 1. Cancel the AbortController signal
   * 2. Wait a grace period for the task to respond
   * 3. Call task.abort() if defined
   * 4. Transition to 'aborted' state
   */
  private async _abortTask(taskId: string, reason?: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) return;

    // Only abort tasks that are still active
    if (task.state !== 'pending' && task.state !== 'running') return;

    // Step 0: Mark as aborting to prevent run() completion handler from racing
    task.state = 'aborting';

    // Step 1: Cancel the signal
    task.abortController.abort();

    // Step 2: Brief grace period for the task to handle the signal
    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(GRACEFUL_ABORT_TIMEOUT_MS, 50)));

    // Step 3: Call task.abort() if defined
    if (task.task.abort) {
      try {
        await task.task.abort(task.context);
      } catch (err) {
        log().warn('Error in task.abort()', {
          taskId: task.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Step 4: Transition to aborted (if not already transitioned by run())
    // Use _readState to bypass TS narrowing -- after the awaits above,
    // _executeTask's .then() handler may have already changed the state.
    const currentState = TaskManager._readState(task);
    if (currentState !== 'completed' && currentState !== 'failed' && currentState !== 'aborted') {
      task.state = 'aborted';
      task.result = { success: false, output: 'Task aborted' };

      if (this.activeTaskId === taskId) {
        this.activeTaskId = null;
      }

      this._emit({
        type: 'task_aborted',
        taskId: task.id,
        kind: task.kind,
        timestamp: Date.now(),
        reason,
      });

      task.resolve();
    }
  }

  /**
   * Read task state, bypassing TypeScript's control-flow narrowing.
   * TS narrowing does not account for mutations that occur during `await`,
   * so we use this identity function to widen the type back to TaskState.
   */
  private static _readState(task: MutableRunningTask): TaskState {
    return task.state;
  }

  /** Emit a lifecycle event to all listeners. */
  private _emit(event: TaskLifecycleEvent): void {
    for (const handler of this.listeners) {
      try {
        handler(event);
      } catch (err) {
        log().error('Error in task lifecycle handler', {
          eventType: event.type,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  /** Create a public read-only view of a MutableRunningTask (cached for identity). */
  private _toPublic(task: MutableRunningTask): RunningTask {
    const cached = this.publicViews.get(task.id);
    if (cached) return cached;

    const view: RunningTask = {
      get id() { return task.id; },
      get kind() { return task.kind; },
      get state() { return task.state; },
      get task() { return task.task; },
      get abortController() { return task.abortController; },
      get startedAt() { return task.startedAt; },
      get context() { return task.context; },
      get done() { return task.donePromise; },
    };
    this.publicViews.set(task.id, view);
    return view;
  }
}
