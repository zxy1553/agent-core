/**
 * AgentDaemon Orchestrator -- Feature 70 (Task 5)
 *
 * Top-level coordinator that wires together TaskScheduler, TaskExecutor,
 * DaemonHistory, and the task loader into a single lifecycle-managed daemon.
 */

import type { Agent } from '../agent';
import type { AgentCoreConfig } from '../config';
import { getLogger } from '../logger';
import type { ScheduledTask, TaskRunRecord, DaemonStatus, DaemonTaskStatus } from './types';
import { loadAllTasks } from './taskLoader';
import { TaskScheduler } from './scheduler';
import { TaskExecutor } from './executor';
import type { TaskExecutorDeps } from './executor';
import { DaemonHistory } from './history';

// ============================================================================
// Options
// ============================================================================

export interface AgentDaemonOptions {
  /** The agent instance (from bootstrap()). */
  agent: Agent;
  /** Resolved application config. */
  config: AgentCoreConfig;
  /** Headless runner function. */
  runHeadless: TaskExecutorDeps['runHeadless'];
  /** Directory for history JSONL files. Default: .agent-core/daemon/history */
  historyDir?: string;
  /** Directory for task .md files. Default: .agent-core/tasks */
  tasksDir?: string;
}

// ============================================================================
// AgentDaemon
// ============================================================================

export class AgentDaemon {
  private readonly agent: Agent;
  private readonly config: AgentCoreConfig;
  private readonly scheduler: TaskScheduler;
  private readonly executor: TaskExecutor;
  private readonly history: DaemonHistory;
  private readonly tasksDir: string;
  private readonly log = getLogger().child('AgentDaemon');

  private running = false;
  private startedAt = '';
  private tasks: ScheduledTask[] = [];
  private totalExecutions = 0;
  private taskRunCounts = new Map<string, number>();
  private lastRuns = new Map<string, TaskRunRecord>();

  constructor(options: AgentDaemonOptions) {
    this.agent = options.agent;
    this.config = options.config;
    this.tasksDir = options.tasksDir ?? '.agent-core/tasks';

    const historyDir = options.historyDir ?? '.agent-core/daemon/history';
    this.history = new DaemonHistory(historyDir);

    this.scheduler = new TaskScheduler();
    this.executor = new TaskExecutor({
      runHeadless: options.runHeadless,
      agent: this.agent,
    });
  }

  /**
   * Load tasks, filter enabled, register triggers with the scheduler.
   */
  async start(): Promise<void> {
    if (this.running) {
      this.log.warn('Daemon is already running');
      return;
    }

    const allTasks = loadAllTasks(this.config, this.tasksDir);
    this.tasks = allTasks.filter((t) => t.enabled !== false);

    this.log.info('Starting daemon', {
      totalLoaded: allTasks.length,
      enabledCount: this.tasks.length,
    });

    for (const task of this.tasks) {
      this.scheduler.register(task, () => {
        this._onTrigger(task).catch((err) => {
          this.log.error('Unhandled error in trigger callback', {
            task: task.name,
            error: err instanceof Error ? err.message : String(err),
          });
        });
      });
    }

    this.running = true;
    this.startedAt = new Date().toISOString();
    this.log.info('Daemon started', { startedAt: this.startedAt });
  }

  /**
   * Unregister all triggers and allow brief drain time for active runs.
   */
  async stop(): Promise<void> {
    if (!this.running) {
      return;
    }

    this.log.info('Stopping daemon');
    this.scheduler.unregisterAll();

    // Brief wait for any in-flight executions to settle
    await new Promise<void>((resolve) => setTimeout(resolve, 1000));

    this.running = false;
    this.log.info('Daemon stopped');
  }

  /**
   * Manually trigger a task by name.
   * Returns the run record, or null if the task is not found or execution
   * was rejected (e.g. concurrency limit).
   */
  async triggerManually(taskName: string): Promise<TaskRunRecord | null> {
    const task = this.tasks.find((t) => t.name === taskName);
    if (!task) {
      this.log.warn('Manual trigger: task not found', { taskName });
      return null;
    }

    return this._onTrigger(task);
  }

  /**
   * Return current daemon status.
   */
  getStatus(): DaemonStatus {
    const taskStatuses: DaemonTaskStatus[] = this.tasks.map((task) => ({
      name: task.name,
      enabled: task.enabled !== false,
      triggerType: task.trigger.type,
      activeRuns: this.executor.getActiveRunCount(task.name),
      totalRuns: this.countRunsForTask(task.name),
      lastRun: this.lastRuns.get(task.name),
    }));

    return {
      running: this.running,
      startedAt: this.startedAt,
      tasks: taskStatuses,
      totalExecutions: this.totalExecutions,
    };
  }

  // --------------------------------------------------------------------------
  // Internal
  // --------------------------------------------------------------------------

  /** Execute a task and record the result in history. */
  private async _onTrigger(task: ScheduledTask): Promise<TaskRunRecord | null> {
    this.log.info('Executing task', { task: task.name });

    const record = await this.executor.execute(task);
    if (!record) {
      this.log.warn('Task execution rejected (concurrency limit)', { task: task.name });
      return null;
    }

    this.totalExecutions++;
    this.taskRunCounts.set(task.name, (this.taskRunCounts.get(task.name) ?? 0) + 1);
    this.lastRuns.set(task.name, record);

    // Persist to history (fire-and-forget with error logging)
    this.history.append(record).catch((err) => {
      this.log.error('Failed to write history', {
        task: task.name,
        error: err instanceof Error ? err.message : String(err),
      });
    });

    if (record.success) {
      this.log.info('Task completed successfully', {
        task: task.name,
        durationMs: record.durationMs,
      });
    } else {
      this.log.warn('Task failed', {
        task: task.name,
        error: record.error,
        attempt: record.attempt,
      });
    }

    return record;
  }

  /** Count total runs for a task. */
  private countRunsForTask(taskName: string): number {
    return this.taskRunCounts.get(taskName) ?? 0;
  }
}
