/**
 * TaskScheduler -- Feature 70 (Task 3)
 *
 * Manages cron jobs and interval timers for scheduled task execution.
 * Wraps node-cron for cron expressions and setInterval for interval triggers.
 */

import * as cron from 'node-cron';
import { getLogger } from '../logger';
import type { ScheduledTask } from './types';

/** Minimum allowed interval in milliseconds (10 seconds). */
const MIN_INTERVAL_MS = 10000;

interface RegisteredTrigger {
  taskName: string;
  type: 'cron' | 'interval';
  cronJob?: cron.ScheduledTask;
  intervalHandle?: ReturnType<typeof setInterval>;
}

export class TaskScheduler {
  private readonly triggers = new Map<string, RegisteredTrigger>();
  private readonly log = getLogger().child('TaskScheduler');

  /**
   * Register a scheduled task with a callback.
   * Sets up either a cron job or an interval timer based on the task trigger.
   * Disabled tasks are skipped. If the task is already registered, the old
   * trigger is stopped before the new one is created.
   */
  register(task: ScheduledTask, callback: () => void): void {
    // Skip disabled tasks
    if (task.enabled === false) {
      this.log.warn(`Skipping disabled task: ${task.name}`);
      return;
    }

    // If already registered, stop old trigger first
    if (this.triggers.has(task.name)) {
      this.log.info(`Re-registering task "${task.name}", stopping old trigger`);
      this.stopTrigger(this.triggers.get(task.name)!);
    }

    if (task.trigger.type === 'cron') {
      const { expression, timezone } = task.trigger;
      const options: { timezone?: string } = {};
      if (timezone) {
        options.timezone = timezone;
      }
      const job = cron.schedule(expression, callback, options);
      this.triggers.set(task.name, {
        taskName: task.name,
        type: 'cron',
        cronJob: job,
      });
      this.log.info(`Registered cron task "${task.name}" with expression "${expression}"`);
    } else {
      // Interval trigger -- clamp to minimum
      let intervalMs = task.trigger.intervalMs;
      if (intervalMs < MIN_INTERVAL_MS) {
        this.log.warn(
          `Interval for task "${task.name}" (${intervalMs}ms) is below minimum; clamping to ${MIN_INTERVAL_MS}ms`,
        );
        intervalMs = MIN_INTERVAL_MS;
      }
      const handle = setInterval(callback, intervalMs);
      this.triggers.set(task.name, {
        taskName: task.name,
        type: 'interval',
        intervalHandle: handle,
      });
      this.log.info(`Registered interval task "${task.name}" every ${intervalMs}ms`);
    }
  }

  /**
   * Stop all registered triggers (cron jobs and intervals).
   */
  unregisterAll(): void {
    for (const trigger of this.triggers.values()) {
      this.stopTrigger(trigger);
    }
    this.triggers.clear();
    this.log.info('All tasks unregistered');
  }

  /**
   * Return the names of all currently registered tasks.
   */
  getRegisteredTasks(): string[] {
    return Array.from(this.triggers.keys());
  }

  private stopTrigger(trigger: RegisteredTrigger): void {
    if (trigger.cronJob) {
      trigger.cronJob.stop();
    }
    if (trigger.intervalHandle) {
      clearInterval(trigger.intervalHandle);
    }
  }
}
