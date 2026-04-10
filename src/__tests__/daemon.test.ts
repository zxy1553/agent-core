/**
 * Daemon -- Feature 70 (Agent Daemon Phase 1) Tests
 *
 * Tests for daemon types, task loader, and prompt variable substitution.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import type {
  CronTrigger,
  IntervalTrigger,
  ScheduledTask,
  TaskRunRecord,
  DaemonTaskStatus,
  DaemonStatus,
  PromptTemplateVars,
} from '../daemon';
import {
  loadTasksFromConfig,
  loadTaskFromMarkdown,
  loadTasksFromDirectory,
  loadAllTasks,
  substitutePromptVars,
  buildPromptVars,
  TaskScheduler,
  TaskExecutor,
  DaemonHistory,
  AgentDaemon,
} from '../daemon';
import type { TaskExecutorDeps } from '../daemon';
import type { AgentCoreConfig } from '../config';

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

// ============================================================================
// loadTasksFromConfig
// ============================================================================

describe('loadTasksFromConfig', () => {
  it('returns empty array when config has no daemon section', () => {
    const config = {} as AgentCoreConfig;
    expect(loadTasksFromConfig(config)).toEqual([]);
  });

  it('returns empty array when daemon.tasks is empty', () => {
    const config = { daemon: { enabled: true, tasks: [] } } as AgentCoreConfig;
    expect(loadTasksFromConfig(config)).toEqual([]);
  });

  it('loads tasks and applies defaults', () => {
    const config = {
      daemon: {
        enabled: true,
        tasks: [
          {
            name: 'daily-report',
            prompt: 'Generate a daily report',
            trigger: { type: 'cron' as const, expression: '0 9 * * *' },
          },
        ],
      },
    } as AgentCoreConfig;

    const tasks = loadTasksFromConfig(config);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].name).toBe('daily-report');
    expect(tasks[0].prompt).toBe('Generate a daily report');
    expect(tasks[0].trigger).toEqual({ type: 'cron', expression: '0 9 * * *' });
    // Defaults
    expect(tasks[0].enabled).toBe(true);
    expect(tasks[0].timeoutMinutes).toBe(30);
    expect(tasks[0].maxConcurrent).toBe(1);
    expect(tasks[0].onFailure).toBe('log');
    expect(tasks[0].maxRetries).toBe(0);
  });

  it('preserves explicit values over defaults', () => {
    const config = {
      daemon: {
        enabled: true,
        tasks: [
          {
            name: 'custom-task',
            prompt: 'Do something',
            trigger: { type: 'interval' as const, intervalMs: 60000 },
            enabled: false,
            timeoutMinutes: 60,
            maxConcurrent: 3,
            onFailure: 'retry' as const,
            maxRetries: 5,
          },
        ],
      },
    } as AgentCoreConfig;

    const tasks = loadTasksFromConfig(config);
    expect(tasks[0].enabled).toBe(false);
    expect(tasks[0].timeoutMinutes).toBe(60);
    expect(tasks[0].maxConcurrent).toBe(3);
    expect(tasks[0].onFailure).toBe('retry');
    expect(tasks[0].maxRetries).toBe(5);
  });
});

// ============================================================================
// loadTaskFromMarkdown
// ============================================================================

describe('loadTaskFromMarkdown', () => {
  it('parses frontmatter and body into a task', () => {
    const content = `---
name: cleanup
description: Clean temp files
trigger:
  type: cron
  expression: "0 0 * * *"
---
Remove all temporary files older than 7 days.`;

    const task = loadTaskFromMarkdown(content, 'cleanup.md');
    expect(task).not.toBeNull();
    expect(task!.name).toBe('cleanup');
    expect(task!.description).toBe('Clean temp files');
    expect(task!.prompt).toBe('Remove all temporary files older than 7 days.');
    expect(task!.trigger).toEqual({ type: 'cron', expression: '0 0 * * *' });
    // Defaults applied
    expect(task!.enabled).toBe(true);
    expect(task!.timeoutMinutes).toBe(30);
  });

  it('derives name from filename when frontmatter has no name', () => {
    const content = `---
trigger:
  type: interval
  intervalMs: 60000
---
Do the thing.`;

    const task = loadTaskFromMarkdown(content, 'my-task.md');
    expect(task).not.toBeNull();
    expect(task!.name).toBe('my-task');
  });

  it('returns null for content without frontmatter', () => {
    const result = loadTaskFromMarkdown('Just some text', 'test.md');
    expect(result).toBeNull();
  });

  it('returns null for missing trigger', () => {
    const content = `---
name: no-trigger
---
Some prompt.`;

    expect(loadTaskFromMarkdown(content, 'no-trigger.md')).toBeNull();
  });

  it('returns null for empty body', () => {
    const content = `---
name: empty-body
trigger:
  type: cron
  expression: "0 0 * * *"
---
`;

    expect(loadTaskFromMarkdown(content, 'empty-body.md')).toBeNull();
  });

  it('returns null for invalid YAML', () => {
    const content = `---
: : invalid: [yaml
---
Some prompt.`;

    expect(loadTaskFromMarkdown(content, 'bad.md')).toBeNull();
  });

  it('parses cron trigger with timezone', () => {
    const content = `---
name: tz-task
trigger:
  type: cron
  expression: "0 9 * * *"
  timezone: America/New_York
---
Run in EST.`;

    const task = loadTaskFromMarkdown(content, 'tz-task.md');
    expect(task).not.toBeNull();
    expect(task!.trigger).toEqual({
      type: 'cron',
      expression: '0 9 * * *',
      timezone: 'America/New_York',
    });
  });

  it('rejects interval trigger with too-small intervalMs', () => {
    const content = `---
name: fast-task
trigger:
  type: interval
  intervalMs: 100
---
Too fast.`;

    expect(loadTaskFromMarkdown(content, 'fast.md')).toBeNull();
  });
});

// ============================================================================
// loadTasksFromDirectory
// ============================================================================

describe('loadTasksFromDirectory', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('returns empty array for non-existent directory', () => {
    expect(loadTasksFromDirectory('/nonexistent/path/daemon-xyz')).toEqual([]);
  });

  it('returns empty array for directory with no .md files', () => {
    fs.writeFileSync(path.join(tmpDir, 'readme.txt'), 'not a task');
    expect(loadTasksFromDirectory(tmpDir)).toEqual([]);
  });

  it('loads valid .md files and skips invalid ones', () => {
    const valid = `---
name: valid-task
trigger:
  type: interval
  intervalMs: 30000
---
Do valid work.`;

    const invalid = 'No frontmatter here.';

    fs.writeFileSync(path.join(tmpDir, 'valid.md'), valid);
    fs.writeFileSync(path.join(tmpDir, 'invalid.md'), invalid);

    const tasks = loadTasksFromDirectory(tmpDir);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].name).toBe('valid-task');
  });
});

// ============================================================================
// loadAllTasks
// ============================================================================

describe('loadAllTasks', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-merge-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('merges config and file tasks, file tasks override by name', () => {
    const config = {
      daemon: {
        enabled: true,
        tasks: [
          {
            name: 'shared-task',
            prompt: 'Config version',
            trigger: { type: 'cron' as const, expression: '0 0 * * *' },
          },
          {
            name: 'config-only',
            prompt: 'Only in config',
            trigger: { type: 'interval' as const, intervalMs: 60000 },
          },
        ],
      },
    } as AgentCoreConfig;

    const fileContent = `---
name: shared-task
trigger:
  type: cron
  expression: "0 12 * * *"
---
File version of shared task.`;

    fs.writeFileSync(path.join(tmpDir, 'shared-task.md'), fileContent);

    const tasks = loadAllTasks(config, tmpDir);
    expect(tasks).toHaveLength(2);

    const shared = tasks.find((t) => t.name === 'shared-task');
    expect(shared).toBeDefined();
    expect(shared!.prompt).toBe('File version of shared task.');
    expect(shared!.trigger).toEqual({ type: 'cron', expression: '0 12 * * *' });

    const configOnly = tasks.find((t) => t.name === 'config-only');
    expect(configOnly).toBeDefined();
  });

  it('works with no tasksDir', () => {
    const config = {
      daemon: {
        enabled: true,
        tasks: [
          {
            name: 'solo',
            prompt: 'Alone',
            trigger: { type: 'interval' as const, intervalMs: 30000 },
          },
        ],
      },
    } as AgentCoreConfig;

    const tasks = loadAllTasks(config);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].name).toBe('solo');
  });
});

// ============================================================================
// substitutePromptVars
// ============================================================================

describe('substitutePromptVars', () => {
  const vars: PromptTemplateVars = {
    date: '2026-04-10',
    time: '14:30:00',
    datetime: '2026-04-10T14:30:00.000Z',
    cwd: '/home/user/project',
    task_name: 'daily-report',
  };

  it('replaces all known variables', () => {
    const prompt = 'Date: {date}, Time: {time}, Task: {task_name}, Dir: {cwd}, Full: {datetime}';
    const result = substitutePromptVars(prompt, vars);
    expect(result).toBe(
      'Date: 2026-04-10, Time: 14:30:00, Task: daily-report, Dir: /home/user/project, Full: 2026-04-10T14:30:00.000Z',
    );
  });

  it('leaves unknown placeholders as-is', () => {
    const prompt = 'Known: {date}, Unknown: {foo}, Also: {bar}';
    const result = substitutePromptVars(prompt, vars);
    expect(result).toBe('Known: 2026-04-10, Unknown: {foo}, Also: {bar}');
  });

  it('handles prompts with no placeholders', () => {
    const prompt = 'Just a plain prompt.';
    expect(substitutePromptVars(prompt, vars)).toBe('Just a plain prompt.');
  });

  it('replaces multiple occurrences of the same variable', () => {
    const prompt = '{date} is today. Today is {date}.';
    expect(substitutePromptVars(prompt, vars)).toBe('2026-04-10 is today. Today is 2026-04-10.');
  });
});

// ============================================================================
// buildPromptVars
// ============================================================================

describe('buildPromptVars', () => {
  it('builds vars with task name and cwd', () => {
    const vars = buildPromptVars('test-task', '/some/dir');
    expect(vars.task_name).toBe('test-task');
    expect(vars.cwd).toBe('/some/dir');
    expect(vars.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(vars.time).toMatch(/^\d{2}:\d{2}:\d{2}$/);
    expect(vars.datetime).toBeTruthy();
  });

  it('defaults cwd to process.cwd()', () => {
    const vars = buildPromptVars('test-task');
    expect(vars.cwd).toBe(process.cwd());
  });
});

// ============================================================================
// TaskScheduler
// ============================================================================

describe('TaskScheduler', () => {
  let scheduler: TaskScheduler;

  beforeEach(() => {
    scheduler = new TaskScheduler();
  });

  afterEach(() => {
    scheduler.unregisterAll();
  });

  it('registers an interval trigger and fires the callback', async () => {
    let called = 0;
    const task: ScheduledTask = {
      name: 'interval-test',
      prompt: 'test',
      trigger: { type: 'interval', intervalMs: 50 },
      enabled: true,
    };

    // intervalMs < MIN_INTERVAL_MS so it will be clamped, but callback should still fire
    // For fast test feedback we need a truly short interval -- but the scheduler clamps
    // to 10000ms. Instead, we verify registration and that getRegisteredTasks works.
    // To actually test firing, we mock setInterval.
    const origSetInterval = global.setInterval;
    const calls: number[] = [];
    global.setInterval = ((cb: () => void, ms: number) => {
      calls.push(ms);
      // Fire immediately for testing
      cb();
      return origSetInterval(() => {}, 100000) as unknown as ReturnType<typeof setInterval>;
    }) as unknown as typeof global.setInterval;

    try {
      scheduler.register(task, () => { called++; });
      expect(called).toBe(1);
      expect(calls[0]).toBe(10000); // clamped
      expect(scheduler.getRegisteredTasks()).toContain('interval-test');
    } finally {
      global.setInterval = origSetInterval;
    }
  });

  it('does not register disabled tasks', () => {
    const task: ScheduledTask = {
      name: 'disabled-task',
      prompt: 'test',
      trigger: { type: 'interval', intervalMs: 60000 },
      enabled: false,
    };

    scheduler.register(task, () => {});
    expect(scheduler.getRegisteredTasks()).not.toContain('disabled-task');
    expect(scheduler.getRegisteredTasks()).toHaveLength(0);
  });

  it('unregisterAll stops all triggers', () => {
    const cleared: ReturnType<typeof setInterval>[] = [];
    const origClearInterval = global.clearInterval;
    global.clearInterval = ((handle: ReturnType<typeof setInterval>) => {
      cleared.push(handle);
      origClearInterval(handle);
    }) as typeof global.clearInterval;

    try {
      const task1: ScheduledTask = {
        name: 'task-a',
        prompt: 'a',
        trigger: { type: 'interval', intervalMs: 60000 },
        enabled: true,
      };
      const task2: ScheduledTask = {
        name: 'task-b',
        prompt: 'b',
        trigger: { type: 'interval', intervalMs: 60000 },
        enabled: true,
      };

      scheduler.register(task1, () => {});
      scheduler.register(task2, () => {});
      expect(scheduler.getRegisteredTasks()).toHaveLength(2);

      scheduler.unregisterAll();
      expect(scheduler.getRegisteredTasks()).toHaveLength(0);
      expect(cleared.length).toBe(2);
    } finally {
      global.clearInterval = origClearInterval;
    }
  });

  it('getRegisteredTasks returns names of all registered tasks', () => {
    const makeTask = (name: string): ScheduledTask => ({
      name,
      prompt: 'test',
      trigger: { type: 'interval', intervalMs: 30000 },
      enabled: true,
    });

    scheduler.register(makeTask('alpha'), () => {});
    scheduler.register(makeTask('beta'), () => {});
    scheduler.register(makeTask('gamma'), () => {});

    const names = scheduler.getRegisteredTasks();
    expect(names).toEqual(['alpha', 'beta', 'gamma']);
  });

  it('enforces minimum interval of 10000ms', () => {
    const intervals: number[] = [];
    const origSetInterval = global.setInterval;
    global.setInterval = ((cb: () => void, ms: number) => {
      intervals.push(ms);
      return origSetInterval(() => {}, 100000) as unknown as ReturnType<typeof setInterval>;
    }) as unknown as typeof global.setInterval;

    try {
      const task: ScheduledTask = {
        name: 'fast-task',
        prompt: 'test',
        trigger: { type: 'interval', intervalMs: 500 },
        enabled: true,
      };

      scheduler.register(task, () => {});
      // Task is registered (not rejected)
      expect(scheduler.getRegisteredTasks()).toContain('fast-task');
      // But the actual interval was clamped to 10000ms
      expect(intervals[0]).toBe(10000);
    } finally {
      global.setInterval = origSetInterval;
    }
  });

  it('re-registers a task by stopping the old trigger first', () => {
    let callCountA = 0;
    let callCountB = 0;

    const origSetInterval = global.setInterval;
    global.setInterval = ((cb: () => void, ms: number) => {
      cb(); // fire immediately
      return origSetInterval(() => {}, 100000) as unknown as ReturnType<typeof setInterval>;
    }) as unknown as typeof global.setInterval;

    try {
      const task: ScheduledTask = {
        name: 'reregister',
        prompt: 'test',
        trigger: { type: 'interval', intervalMs: 60000 },
        enabled: true,
      };

      scheduler.register(task, () => { callCountA++; });
      expect(callCountA).toBe(1);

      scheduler.register(task, () => { callCountB++; });
      expect(callCountB).toBe(1);
      expect(scheduler.getRegisteredTasks()).toEqual(['reregister']);
    } finally {
      global.setInterval = origSetInterval;
    }
  });
});

// ============================================================================
// TaskExecutor
// ============================================================================

describe('TaskExecutor', () => {
  function makeTask(overrides: Partial<ScheduledTask> = {}): ScheduledTask {
    return {
      name: 'test-task',
      prompt: 'Run report for {date}',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      enabled: true,
      timeoutMinutes: 30,
      maxConcurrent: 1,
      onFailure: 'log',
      maxRetries: 0,
      ...overrides,
    };
  }

  it('executes a task and returns a success record', async () => {
    const capturedPrompts: string[] = [];
    const deps: TaskExecutorDeps = {
      runHeadless: async (_agent, prompt, _opts) => {
        capturedPrompts.push(prompt as string);
        return 'done';
      },
    };

    const executor = new TaskExecutor(deps);
    const record = await executor.execute(makeTask());

    expect(record).not.toBeNull();
    expect(record!.success).toBe(true);
    expect(record!.taskName).toBe('test-task');
    expect(record!.output).toBe('done');
    expect(record!.attempt).toBe(1);
    expect(record!.triggerType).toBe('cron');
    expect(record!.durationMs).toBeGreaterThanOrEqual(0);
    expect(record!.startedAt).toBeTruthy();
    expect(record!.completedAt).toBeTruthy();
    expect(record!.error).toBeUndefined();
  });

  it('substitutes prompt variables (no literal {date})', async () => {
    const capturedPrompts: string[] = [];
    const deps: TaskExecutorDeps = {
      runHeadless: async (_agent, prompt, _opts) => {
        capturedPrompts.push(prompt as string);
        return 'ok';
      },
    };

    const executor = new TaskExecutor(deps);
    await executor.execute(makeTask({ prompt: 'Report for {date} at {time}' }));

    expect(capturedPrompts).toHaveLength(1);
    expect(capturedPrompts[0]).not.toContain('{date}');
    expect(capturedPrompts[0]).not.toContain('{time}');
    expect(capturedPrompts[0]).toMatch(/Report for \d{4}-\d{2}-\d{2} at \d{2}:\d{2}:\d{2}/);
  });

  it('returns null when maxConcurrent is reached', async () => {
    let resolveFirst!: (value: string) => void;
    const blockingPromise = new Promise<string>((resolve) => {
      resolveFirst = resolve;
    });

    const deps: TaskExecutorDeps = {
      runHeadless: async () => blockingPromise,
    };

    const executor = new TaskExecutor(deps);
    const task = makeTask({ maxConcurrent: 1 });

    // Start first run (will block)
    const firstPromise = executor.execute(task);
    // Yield to let the first run register in activeRuns
    await new Promise((r) => setTimeout(r, 10));

    expect(executor.getActiveRunCount('test-task')).toBe(1);

    // Second run should be rejected
    const secondResult = await executor.execute(task);
    expect(secondResult).toBeNull();

    // Clean up
    resolveFirst('done');
    await firstPromise;
    expect(executor.getActiveRunCount('test-task')).toBe(0);
  });

  it('retries on failure when onFailure is retry', async () => {
    let callCount = 0;
    const deps: TaskExecutorDeps = {
      runHeadless: async () => {
        callCount++;
        if (callCount === 1) {
          throw new Error('transient failure');
        }
        return 'recovered';
      },
    };

    const executor = new TaskExecutor(deps);
    executor.retryDelayMs = 1; // fast retries for testing

    const task = makeTask({ onFailure: 'retry', maxRetries: 3 });
    const record = await executor.execute(task);

    expect(record).not.toBeNull();
    expect(record!.success).toBe(true);
    expect(record!.attempt).toBe(2);
    expect(record!.output).toBe('recovered');
    expect(callCount).toBe(2);
  });

  it('returns failure record when all retries exhausted', async () => {
    const deps: TaskExecutorDeps = {
      runHeadless: async () => {
        throw new Error('permanent failure');
      },
    };

    const executor = new TaskExecutor(deps);
    executor.retryDelayMs = 1;

    const task = makeTask({ onFailure: 'retry', maxRetries: 2 });
    const record = await executor.execute(task);

    expect(record).not.toBeNull();
    expect(record!.success).toBe(false);
    expect(record!.attempt).toBe(3); // 1 initial + 2 retries
    expect(record!.error).toBe('permanent failure');
  });

  it('returns failure record on exception with onFailure=log (no retry)', async () => {
    const deps: TaskExecutorDeps = {
      runHeadless: async () => {
        throw new Error('boom');
      },
    };

    const executor = new TaskExecutor(deps);
    const record = await executor.execute(makeTask({ onFailure: 'log' }));

    expect(record).not.toBeNull();
    expect(record!.success).toBe(false);
    expect(record!.attempt).toBe(1);
    expect(record!.error).toBe('boom');
  });

  it('decrements active run count even after failure', async () => {
    const deps: TaskExecutorDeps = {
      runHeadless: async () => {
        throw new Error('fail');
      },
    };

    const executor = new TaskExecutor(deps);
    await executor.execute(makeTask());

    expect(executor.getActiveRunCount('test-task')).toBe(0);
  });
});

// ============================================================================
// DaemonHistory
// ============================================================================

describe('DaemonHistory', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-history-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function makeRecord(overrides: Partial<TaskRunRecord> = {}): TaskRunRecord {
    return {
      taskName: 'test-task',
      startedAt: '2026-04-10T09:00:00.000Z',
      completedAt: '2026-04-10T09:01:00.000Z',
      durationMs: 60000,
      success: true,
      output: 'ok',
      triggerType: 'cron',
      attempt: 1,
      ...overrides,
    };
  }

  it('appends and reads records', async () => {
    const history = new DaemonHistory(tmpDir);

    await history.append(makeRecord({ output: 'first' }));
    await history.append(makeRecord({ output: 'second' }));

    const records = await history.readRecent('test-task', 10);
    expect(records).toHaveLength(2);
    expect(records[0].output).toBe('first');
    expect(records[1].output).toBe('second');
  });

  it('returns empty array for unknown task', async () => {
    const history = new DaemonHistory(tmpDir);
    const records = await history.readRecent('nonexistent', 10);
    expect(records).toEqual([]);
  });

  it('readRecent respects count limit', async () => {
    const history = new DaemonHistory(tmpDir);

    await history.append(makeRecord({ output: 'a' }));
    await history.append(makeRecord({ output: 'b' }));
    await history.append(makeRecord({ output: 'c' }));

    const records = await history.readRecent('test-task', 2);
    expect(records).toHaveLength(2);
    expect(records[0].output).toBe('b');
    expect(records[1].output).toBe('c');
  });

  it('creates directory if it does not exist', async () => {
    const nestedDir = path.join(tmpDir, 'sub', 'dir');
    const history = new DaemonHistory(nestedDir);

    await history.append(makeRecord());
    const records = await history.readRecent('test-task', 10);
    expect(records).toHaveLength(1);
  });

  it('sanitizes task name for filename', async () => {
    const history = new DaemonHistory(tmpDir);
    await history.append(makeRecord({ taskName: 'my-task/v2' }));

    // File should exist with sanitized name
    const files = fs.readdirSync(tmpDir);
    expect(files).toContain('my_task_v2.jsonl');

    const records = await history.readRecent('my-task/v2', 10);
    expect(records).toHaveLength(1);
  });
});

// ============================================================================
// AgentDaemon
// ============================================================================

describe('AgentDaemon', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-orchestrator-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function makeDaemon(
    tasks: ScheduledTask[],
    runHeadlessFn: TaskExecutorDeps['runHeadless'] = async () => 'mock output',
  ) {
    const config = {
      daemon: {
        enabled: true,
        tasks,
      },
    } as AgentCoreConfig;

    const agent = Object.freeze({
      name: 'TestAgent',
      instructions: 'test',
      model: 'test-model',
      tools: [],
    });

    return new AgentDaemon({
      agent,
      config,
      runHeadless: runHeadlessFn,
      historyDir: path.join(tmpDir, 'history'),
      tasksDir: path.join(tmpDir, 'tasks-dir-nonexistent'), // no file tasks
    });
  }

  it('starts and stops gracefully', async () => {
    const daemon = makeDaemon([
      {
        name: 'long-interval',
        prompt: 'Do something',
        trigger: { type: 'interval', intervalMs: 100000 },
        enabled: true,
        timeoutMinutes: 30,
        maxConcurrent: 1,
        onFailure: 'log',
        maxRetries: 0,
      },
    ]);

    await daemon.start();
    const status = daemon.getStatus();
    expect(status.running).toBe(true);
    expect(status.tasks).toHaveLength(1);
    expect(status.tasks[0].name).toBe('long-interval');
    expect(status.startedAt).toBeTruthy();

    await daemon.stop();
    const stoppedStatus = daemon.getStatus();
    expect(stoppedStatus.running).toBe(false);
  });

  it('manually triggers a task', async () => {
    const daemon = makeDaemon(
      [
        {
          name: 'manual-task',
          prompt: 'Run this',
          trigger: { type: 'interval', intervalMs: 100000 },
          enabled: true,
          timeoutMinutes: 30,
          maxConcurrent: 1,
          onFailure: 'log',
          maxRetries: 0,
        },
      ],
      async () => 'manual result',
    );

    await daemon.start();

    const record = await daemon.triggerManually('manual-task');
    expect(record).not.toBeNull();
    expect(record!.success).toBe(true);
    expect(record!.taskName).toBe('manual-task');
    expect(record!.output).toBe('manual result');

    const status = daemon.getStatus();
    expect(status.totalExecutions).toBe(1);
    expect(status.tasks[0].totalRuns).toBe(1);
    expect(status.tasks[0].lastRun).toBeDefined();
    expect(status.tasks[0].lastRun!.success).toBe(true);

    await daemon.stop();
  });

  it('returns null when triggering unknown task', async () => {
    const daemon = makeDaemon([
      {
        name: 'known',
        prompt: 'test',
        trigger: { type: 'interval', intervalMs: 100000 },
        enabled: true,
        timeoutMinutes: 30,
        maxConcurrent: 1,
        onFailure: 'log',
        maxRetries: 0,
      },
    ]);

    await daemon.start();
    const record = await daemon.triggerManually('unknown-task');
    expect(record).toBeNull();
    await daemon.stop();
  });

  it('skips disabled tasks', async () => {
    const daemon = makeDaemon([
      {
        name: 'disabled-task',
        prompt: 'Should not appear',
        trigger: { type: 'interval', intervalMs: 100000 },
        enabled: false,
        timeoutMinutes: 30,
        maxConcurrent: 1,
        onFailure: 'log',
        maxRetries: 0,
      },
    ]);

    await daemon.start();
    const status = daemon.getStatus();
    expect(status.tasks).toHaveLength(0);
    await daemon.stop();
  });

  it('records failure in status when task execution fails', async () => {
    const daemon = makeDaemon(
      [
        {
          name: 'failing-task',
          prompt: 'Fail please',
          trigger: { type: 'interval', intervalMs: 100000 },
          enabled: true,
          timeoutMinutes: 30,
          maxConcurrent: 1,
          onFailure: 'log',
          maxRetries: 0,
        },
      ],
      async () => { throw new Error('task failed'); },
    );

    await daemon.start();
    const record = await daemon.triggerManually('failing-task');

    expect(record).not.toBeNull();
    expect(record!.success).toBe(false);
    expect(record!.error).toBe('task failed');

    const status = daemon.getStatus();
    expect(status.tasks[0].lastRun!.success).toBe(false);

    await daemon.stop();
  });
});
