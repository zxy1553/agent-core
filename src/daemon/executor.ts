/**
 * Task Executor -- Feature 70 (Agent Daemon Phase 1, Task 4)
 *
 * Executes scheduled tasks with concurrency guards, retry logic,
 * timeout enforcement, and prompt variable substitution.
 */

import type { ScheduledTask, TaskRunRecord } from './types';
import { substitutePromptVars, buildPromptVars } from './taskLoader';

// ============================================================================
// Dependencies interface
// ============================================================================

export interface TaskExecutorDeps {
  runHeadless: (agent: unknown, prompt: string, options: unknown) => Promise<unknown>;
  agent?: unknown;
}

// ============================================================================
// TaskExecutor
// ============================================================================

export class TaskExecutor {
  private readonly deps: TaskExecutorDeps;
  private readonly activeRuns = new Map<string, number>();
  /** Delay between retries in ms. Exposed for testing. */
  retryDelayMs = 5000;

  constructor(deps: TaskExecutorDeps) {
    this.deps = deps;
  }

  /**
   * Execute a scheduled task with concurrency guard, timeout, and retry.
   * Returns null if the task is rejected due to concurrency limits.
   */
  async execute(task: ScheduledTask): Promise<TaskRunRecord | null> {
    const maxConcurrent = task.maxConcurrent ?? 1;
    const current = this.activeRuns.get(task.name) ?? 0;

    if (current >= maxConcurrent) {
      return null;
    }

    this.activeRuns.set(task.name, current + 1);

    const maxAttempts = task.onFailure === 'retry' ? (task.maxRetries ?? 0) + 1 : 1;
    const timeoutMs = (task.timeoutMinutes ?? 30) * 60000;
    const startedAt = new Date().toISOString();

    let lastError: string | undefined;
    let lastOutput = '';
    let finalAttempt = 1;

    try {
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        finalAttempt = attempt;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        try {
          const vars = buildPromptVars(task.name, task.cwd);
          const substitutedPrompt = substitutePromptVars(task.prompt, vars);

          const result = await this.deps.runHeadless(
            this.deps.agent,
            substitutedPrompt,
            { outputFormat: 'text', signal: controller.signal, maxTurns: 25 },
          );

          clearTimeout(timer);

          lastOutput = typeof result === 'string' ? result : String(result ?? '');
          lastError = undefined;
          break; // success -- stop retrying
        } catch (err: unknown) {
          clearTimeout(timer);
          lastError = err instanceof Error ? err.message : String(err);
          lastOutput = '';

          // If there are more attempts, wait before retrying
          if (attempt < maxAttempts) {
            await this.delay(this.retryDelayMs);
          }
        }
      }

      const completedAt = new Date().toISOString();
      const durationMs = new Date(completedAt).getTime() - new Date(startedAt).getTime();

      const record: TaskRunRecord = {
        taskName: task.name,
        startedAt,
        completedAt,
        durationMs,
        success: lastError === undefined,
        output: lastOutput,
        triggerType: task.trigger.type,
        attempt: finalAttempt,
      };

      if (lastError !== undefined) {
        record.error = lastError;
      }

      return record;
    } finally {
      const count = this.activeRuns.get(task.name) ?? 1;
      if (count <= 1) {
        this.activeRuns.delete(task.name);
      } else {
        this.activeRuns.set(task.name, count - 1);
      }
    }
  }

  /**
   * Get the number of active runs for a given task name.
   */
  getActiveRunCount(taskName: string): number {
    return this.activeRuns.get(taskName) ?? 0;
  }

  /** Sleep helper -- extracted for testability. */
  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
