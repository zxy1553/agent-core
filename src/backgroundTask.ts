/**
 * Background Task System (Feature #22)
 *
 * Async background task execution. Allows spawning long-running tasks
 * (tests, builds, deployments) that run independently from the main
 * conversation loop. Progress reporting via events, task result collection
 * on completion.
 *
 * Key differences from TaskManager (Feature #21):
 * - TaskManager enforces single-active-task (spawn aborts previous).
 * - BackgroundTaskManager supports CONCURRENT tasks.
 * - Background tasks coexist with the foreground conversation task.
 *
 * Design references:
 * - Codex spawn_task / collab handlers: concurrent sub-agent tasks
 * - OpenCode background-agents plugin: async delegation pattern
 */

import { exec as execCb, type ChildProcess } from 'child_process';
import { getLogger } from './logger';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** State of a background task. */
export type BackgroundTaskState =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'aborted';

/** Options for spawning a background task. */
export interface BackgroundTaskOptions {
  /** Human-readable label for the task (e.g. "Run unit tests"). */
  label: string;
  /** The shell command to execute in the background. */
  command: string;
  /** Optional timeout in milliseconds. 0 or undefined = no timeout. */
  timeoutMs?: number;
  /** Optional working directory for the command. Defaults to process.cwd(). */
  cwd?: string;
}

/** Progress report callback. */
export type ProgressReporter = (message: string) => void;

/** Event emitter callback for background task lifecycle events. */
export interface BackgroundTaskEventHandlers {
  onSpawned?: (taskId: string, label: string) => void;
  onProgress?: (taskId: string, message: string) => void;
  onCompleted?: (taskId: string, label: string, result: string, elapsedMs: number) => void;
  onFailed?: (taskId: string, label: string, error: string, elapsedMs: number) => void;
  onAborted?: (taskId: string, label: string, reason: string | undefined) => void;
}

/** Snapshot of a background task for external consumption. */
export interface BackgroundTaskInfo {
  taskId: string;
  label: string;
  state: BackgroundTaskState;
  command: string;
  startedAt: number;
  elapsedMs: number;
  result?: string;
  error?: string;
}

// ---------------------------------------------------------------------------
// Internal: BackgroundRunningTask
// ---------------------------------------------------------------------------

/** Internal mutable state for a running background task. */
class BackgroundRunningTask {
  state: BackgroundTaskState = 'pending';
  result?: string;
  error?: string;

  readonly donePromise: Promise<void>;
  private _resolveDone!: () => void;

  /** Child process handle (set when command starts). */
  childProcess?: ChildProcess;

  constructor(
    readonly id: string,
    readonly label: string,
    readonly command: string,
    readonly abortController: AbortController,
    readonly startedAt: number,
    readonly cwd: string,
    readonly timeoutMs: number | undefined,
  ) {
    this.donePromise = new Promise<void>((resolve) => {
      this._resolveDone = resolve;
    });
  }

  resolve(): void {
    this._resolveDone();
  }
}

// ---------------------------------------------------------------------------
// BackgroundTaskManager
// ---------------------------------------------------------------------------

/** Lazy logger accessor. */
function log() { return getLogger().child('BackgroundTaskManager'); }

/** Auto-incrementing ID counter. */
let bgTaskIdCounter = 0;

/** Max output size for captured command output (512 KB). */
const MAX_OUTPUT_SIZE = 512 * 1024;

/** Max output chars included in auto-notification messages (AC-22.17). */
export const NOTIFICATION_OUTPUT_LIMIT = 2000;

/**
 * BackgroundTaskManager -- manages concurrent background tasks.
 *
 * Unlike TaskManager (Feature 21) which enforces single-active-task,
 * this manager allows multiple tasks to run concurrently.
 */
export class BackgroundTaskManager {
  private tasks: Map<string, BackgroundRunningTask> = new Map();
  private eventHandlers: BackgroundTaskEventHandlers;
  /** Tracks task IDs whose terminal results have been injected into the LLM context. */
  private notifiedSet: Set<string> = new Set();

  constructor(eventHandlers?: BackgroundTaskEventHandlers) {
    this.eventHandlers = eventHandlers ?? {};
  }

  /** Update event handlers (e.g. after bridge is created). */
  setEventHandlers(handlers: BackgroundTaskEventHandlers): void {
    this.eventHandlers = handlers;
  }

  /**
   * Spawn a new background task that executes a shell command.
   *
   * The task starts immediately and runs concurrently with any other
   * active tasks. Does NOT abort existing tasks.
   */
  spawn(options: BackgroundTaskOptions): BackgroundTaskInfo {
    const id = `bg_${Date.now()}_${++bgTaskIdCounter}`;
    const cwd = options.cwd ?? process.cwd();
    const abortController = new AbortController();
    const startedAt = Date.now();

    const task = new BackgroundRunningTask(
      id,
      options.label,
      options.command,
      abortController,
      startedAt,
      cwd,
      options.timeoutMs,
    );

    this.tasks.set(id, task);

    // Emit spawned event
    log().info('Background task spawned', { taskId: id, label: options.label, command: options.command });
    this.eventHandlers.onSpawned?.(id, options.label);

    // Start execution (non-blocking)
    this._executeTask(task);

    return this._toInfo(task);
  }

  /** List all background tasks. */
  list(): BackgroundTaskInfo[] {
    return Array.from(this.tasks.values()).map((t) => this._toInfo(t));
  }

  /** Get a specific task by ID. */
  get(taskId: string): BackgroundTaskInfo | undefined {
    const task = this.tasks.get(taskId);
    return task ? this._toInfo(task) : undefined;
  }

  /** Abort a specific background task. */
  async abort(taskId: string, reason?: string): Promise<boolean> {
    const task = this.tasks.get(taskId);
    if (!task) return false;
    if (task.state !== 'pending' && task.state !== 'running') return false;

    task.abortController.abort();

    // Kill the child process if it exists
    if (task.childProcess && !task.childProcess.killed) {
      try {
        task.childProcess.kill('SIGTERM');
      } catch {
        // Process may have already exited
      }
    }

    // Wait briefly for natural completion
    await new Promise<void>((r) => setTimeout(r, 100));

    // Force transition if still not terminal
    if (task.state === 'pending' || task.state === 'running') {
      task.state = 'aborted';
      task.error = reason ?? 'Task aborted';
      this.eventHandlers.onAborted?.(task.id, task.label, reason);
      log().info('Background task aborted', { taskId: task.id, label: task.label, reason });
      task.resolve();
    }

    return true;
  }

  /** Abort all background tasks. */
  async abortAll(reason?: string): Promise<void> {
    const activeIds = Array.from(this.tasks.entries())
      .filter(([, t]) => t.state === 'pending' || t.state === 'running')
      .map(([id]) => id);

    for (const id of activeIds) {
      await this.abort(id, reason);
    }
  }

  /**
   * Wait for a specific task to complete (or timeout).
   * Returns the task info after completion.
   */
  async waitForCompletion(taskId: string, timeoutMs?: number): Promise<BackgroundTaskInfo | undefined> {
    const task = this.tasks.get(taskId);
    if (!task) return undefined;

    // Already terminal
    if (task.state !== 'pending' && task.state !== 'running') {
      return this._toInfo(task);
    }

    if (timeoutMs !== undefined && timeoutMs > 0) {
      await Promise.race([
        task.donePromise,
        new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
      ]);
    } else {
      await task.donePromise;
    }

    return this._toInfo(task);
  }

  /** Get the count of currently active (running or pending) tasks. */
  get activeCount(): number {
    let count = 0;
    for (const task of this.tasks.values()) {
      if (task.state === 'pending' || task.state === 'running') count++;
    }
    return count;
  }

  /** Get total task count (all states). */
  get totalCount(): number {
    return this.tasks.size;
  }

  /** Clear completed/failed/aborted tasks from history. */
  clearTerminated(): number {
    let cleared = 0;
    for (const [id, task] of this.tasks.entries()) {
      if (task.state === 'completed' || task.state === 'failed' || task.state === 'aborted') {
        this.tasks.delete(id);
        this.notifiedSet.delete(id);
        cleared++;
      }
    }
    return cleared;
  }

  // -----------------------------------------------------------------------
  // Auto-Notification Injection (Plan C -- AC-22.14, AC-22.15)
  // -----------------------------------------------------------------------

  /**
   * Return tasks that reached a terminal state (completed/failed/aborted)
   * but whose result has NOT yet been injected into the LLM context.
   *
   * This is called at turn-start by the runner to build notification messages.
   */
  getUnnotifiedCompletions(): BackgroundTaskInfo[] {
    const results: BackgroundTaskInfo[] = [];
    for (const [id, task] of this.tasks.entries()) {
      if (this.notifiedSet.has(id)) continue;
      if (task.state === 'completed' || task.state === 'failed' || task.state === 'aborted') {
        results.push(this._toInfo(task));
      }
    }
    return results;
  }

  /**
   * Mark task IDs as notified -- their completion has been injected
   * into the LLM context. Prevents duplicate injection on future turns.
   */
  markNotified(taskIds: string[]): void {
    for (const id of taskIds) {
      this.notifiedSet.add(id);
    }
  }

  /** Check whether a task ID has been marked as notified. */
  isNotified(taskId: string): boolean {
    return this.notifiedSet.has(taskId);
  }

  // -----------------------------------------------------------------------
  // Internal
  // -----------------------------------------------------------------------

  private _executeTask(task: BackgroundRunningTask): void {
    task.state = 'running';

    const timeoutMs = task.timeoutMs;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    // Setup abort listener to kill child process
    const onAbort = () => {
      if (task.childProcess && !task.childProcess.killed) {
        try {
          task.childProcess.kill('SIGTERM');
        } catch {
          // Already exited
        }
      }
      if (timeoutHandle) clearTimeout(timeoutHandle);
    };
    task.abortController.signal.addEventListener('abort', onAbort, { once: true });

    // Execute the command
    try {
      const child = execCb(
        task.command,
        {
          cwd: task.cwd,
          maxBuffer: MAX_OUTPUT_SIZE,
          signal: task.abortController.signal,
          env: { ...process.env },
        },
        (error, stdout, stderr) => {
          // Remove abort listener
          task.abortController.signal.removeEventListener('abort', onAbort);
          if (timeoutHandle) clearTimeout(timeoutHandle);

          // If already in a terminal state (e.g. aborted), skip
          if (task.state !== 'running') {
            task.resolve();
            return;
          }

          const elapsedMs = Date.now() - task.startedAt;

          if (error) {
            // Check if it was an abort
            if (task.abortController.signal.aborted) {
              task.state = 'aborted';
              task.error = 'Task aborted';
              this.eventHandlers.onAborted?.(task.id, task.label, 'signal');
              log().info('Background task aborted via signal', { taskId: task.id });
            } else {
              task.state = 'failed';
              const output = (stdout || '') + (stderr ? `\n[stderr]\n${stderr}` : '');
              task.error = error.message;
              task.result = output.substring(0, MAX_OUTPUT_SIZE);
              this.eventHandlers.onFailed?.(task.id, task.label, error.message, elapsedMs);
              log().info('Background task failed', { taskId: task.id, error: error.message, elapsedMs });
            }
          } else {
            task.state = 'completed';
            const output = (stdout || '') + (stderr ? `\n[stderr]\n${stderr}` : '');
            task.result = output.substring(0, MAX_OUTPUT_SIZE);
            this.eventHandlers.onCompleted?.(task.id, task.label, task.result, elapsedMs);
            log().info('Background task completed', { taskId: task.id, label: task.label, elapsedMs });
          }

          task.resolve();
        },
      );

      task.childProcess = child;

      // Setup timeout
      if (timeoutMs && timeoutMs > 0) {
        timeoutHandle = setTimeout(() => {
          if (task.state === 'running') {
            log().warn('Background task timed out', { taskId: task.id, timeoutMs });
            if (child && !child.killed) {
              try { child.kill('SIGTERM'); } catch { /* already exited */ }
            }
            // Give process a moment to die, then force-transition
            setTimeout(() => {
              if (task.state === 'running') {
                task.state = 'failed';
                task.error = `Task timed out after ${timeoutMs}ms`;
                const elapsedMs = Date.now() - task.startedAt;
                this.eventHandlers.onFailed?.(task.id, task.label, task.error, elapsedMs);
                task.resolve();
              }
            }, 200);
          }
        }, timeoutMs);
      }

      // Emit progress on stdout data
      child.stdout?.on('data', (chunk: Buffer) => {
        const text = chunk.toString().trim();
        if (text) {
          this.eventHandlers.onProgress?.(task.id, text.substring(0, 500));
        }
      });

    } catch (err) {
      task.abortController.signal.removeEventListener('abort', onAbort);
      task.state = 'failed';
      task.error = err instanceof Error ? err.message : String(err);
      const elapsedMs = Date.now() - task.startedAt;
      this.eventHandlers.onFailed?.(task.id, task.label, task.error, elapsedMs);
      log().error('Background task spawn failed', { taskId: task.id, error: task.error });
      task.resolve();
    }
  }

  private _toInfo(task: BackgroundRunningTask): BackgroundTaskInfo {
    return {
      taskId: task.id,
      label: task.label,
      state: task.state,
      command: task.command,
      startedAt: task.startedAt,
      elapsedMs: Date.now() - task.startedAt,
      result: task.result,
      error: task.error,
    };
  }
}

// ---------------------------------------------------------------------------
// Notification Message Builder
// ---------------------------------------------------------------------------

/**
 * Build a notification message string for a completed background task.
 * This message is injected into the LLM conversation context at turn-start.
 *
 * Output is truncated to the last NOTIFICATION_OUTPUT_LIMIT characters
 * to avoid excessive context usage (AC-22.17).
 */
export function buildNotificationMessage(task: BackgroundTaskInfo): string {
  const status = task.state;
  const duration = (task.elapsedMs / 1000).toFixed(1) + 's';
  let msg = `[System] Background task ${status}: "${task.label}" (${task.taskId})\n`;
  msg += `  Status: ${status}\n`;
  msg += `  Duration: ${duration}\n`;

  if (task.error) {
    msg += `  Error: ${task.error}\n`;
  }
  if (task.result) {
    const output = task.result.length > NOTIFICATION_OUTPUT_LIMIT
      ? '...(truncated)\n' + task.result.slice(-NOTIFICATION_OUTPUT_LIMIT)
      : task.result;
    msg += `  Output:\n${output}\n`;
  }
  return msg;
}

/**
 * Reset the internal task ID counter. Used in tests only.
 * @internal
 */
export function _resetBgTaskIdCounter(): void {
  bgTaskIdCounter = 0;
}
