/**
 * Daemon Types -- Feature 70 (Task 1) Tests
 *
 * Basic compile/type tests for daemon types and config schema.
 */
import type {
  CronTrigger,
  IntervalTrigger,
  ScheduledTask,
  TaskRunRecord,
  DaemonTaskStatus,
  DaemonStatus,
  PromptTemplateVars,
} from '../daemon';

describe('Daemon Types', () => {
  test('cron-triggered scheduled task type-checks', () => {
    const trigger: CronTrigger = {
      type: 'cron',
      expression: '0 9 * * *',
      timezone: 'Asia/Shanghai',
    };

    const task: ScheduledTask = {
      name: 'daily-report',
      description: 'Generate daily status report',
      prompt: 'Summarize the work done today.',
      trigger,
      enabled: true,
      timeoutMinutes: 10,
      maxConcurrent: 1,
      onFailure: 'retry',
      maxRetries: 3,
    };

    expect(task.name).toBe('daily-report');
    expect(task.trigger.type).toBe('cron');
    expect(trigger.expression).toBe('0 9 * * *');
  });

  test('interval-triggered scheduled task type-checks', () => {
    const trigger: IntervalTrigger = {
      type: 'interval',
      intervalMs: 60000,
    };

    const task: ScheduledTask = {
      name: 'health-check',
      prompt: 'Check system health and report any issues.',
      trigger,
      onFailure: 'log',
    };

    expect(task.name).toBe('health-check');
    expect(task.trigger.type).toBe('interval');
    expect(trigger.intervalMs).toBe(60000);
  });

  test('task run record captures execution details', () => {
    const record: TaskRunRecord = {
      taskName: 'daily-report',
      startedAt: '2026-04-10T09:00:00.000Z',
      completedAt: '2026-04-10T09:02:30.000Z',
      durationMs: 150000,
      success: true,
      output: 'Report generated successfully.',
      triggerType: 'cron',
      attempt: 1,
      usage: { inputTokens: 500, outputTokens: 200 },
    };

    expect(record.taskName).toBe('daily-report');
    expect(record.success).toBe(true);
    expect(record.durationMs).toBe(150000);
    expect(record.usage?.inputTokens).toBe(500);
  });

  test('daemon status aggregates task statuses', () => {
    const taskStatus: DaemonTaskStatus = {
      name: 'daily-report',
      enabled: true,
      triggerType: 'cron',
      activeRuns: 0,
      totalRuns: 5,
    };

    const status: DaemonStatus = {
      running: true,
      startedAt: '2026-04-10T08:00:00.000Z',
      tasks: [taskStatus],
      totalExecutions: 5,
    };

    expect(status.running).toBe(true);
    expect(status.tasks).toHaveLength(1);
    expect(status.totalExecutions).toBe(5);
  });

  test('prompt template vars have expected shape', () => {
    const vars: PromptTemplateVars = {
      date: '2026-04-10',
      time: '09:00:00',
      datetime: '2026-04-10T09:00:00.000Z',
      cwd: '/home/user/project',
      task_name: 'daily-report',
    };

    expect(vars.date).toBe('2026-04-10');
    expect(vars.task_name).toBe('daily-report');
  });
});
