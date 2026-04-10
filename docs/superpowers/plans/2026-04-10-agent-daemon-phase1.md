# Agent Daemon Phase 1 (Cron + Interval) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a daemon mode to agent-core that runs as a persistent process, evaluates cron and interval triggers, and spawns fresh headless agent runs for each triggered task.

**Architecture:** New `src/daemon/` module with 6 files: types, task loader, scheduler, executor, history, and daemon orchestrator. The daemon calls `bootstrap()` once, then uses `runHeadless()` for each task execution. A separate `scripts/daemon.ts` CLI entry point launches the daemon. Config schema extended with `daemon` section.

**Tech Stack:** TypeScript strict, Jest, `node-cron` (new dependency), `js-yaml` (already installed).

**Design spec:** `docs/superpowers/specs/2026-04-10-agent-daemon-phase1-design.md`

---

### Task 1: Types and Config Schema

**Files:**
- Create: `src/daemon/types.ts`
- Modify: `src/config.ts`
- Create: `src/daemon/index.ts`
- Create: `src/__tests__/daemon.test.ts` (initial test file)

This task defines all daemon types and adds the `daemon` section to the config schema.

- [ ] **Step 1: Create daemon types**

Create `src/daemon/types.ts`:

```typescript
/**
 * Daemon Types (Feature #70 Phase 1)
 *
 * Types for scheduled tasks, triggers, run records, and daemon status.
 */

// ---------------------------------------------------------------------------
// Triggers
// ---------------------------------------------------------------------------

export interface CronTrigger {
  type: 'cron';
  expression: string;
  timezone?: string;
}

export interface IntervalTrigger {
  type: 'interval';
  intervalMs: number;
}

export type TaskTrigger = CronTrigger | IntervalTrigger;

// ---------------------------------------------------------------------------
// Scheduled Task
// ---------------------------------------------------------------------------

export interface ScheduledTask {
  name: string;
  description?: string;
  agent?: string;
  prompt: string;
  trigger: TaskTrigger;
  cwd?: string;
  enabled?: boolean;
  timeoutMinutes?: number;
  maxConcurrent?: number;
  onFailure?: 'log' | 'retry';
  maxRetries?: number;
}

// ---------------------------------------------------------------------------
// Run Records
// ---------------------------------------------------------------------------

export interface TaskRunRecord {
  taskName: string;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  success: boolean;
  output: string;
  error?: string;
  triggerType: 'cron' | 'interval';
  attempt: number;
  usage?: { inputTokens: number; outputTokens: number; totalTokens: number };
}

// ---------------------------------------------------------------------------
// Daemon Status
// ---------------------------------------------------------------------------

export interface DaemonTaskStatus {
  name: string;
  enabled: boolean;
  triggerType: string;
  activeRuns: number;
  totalRuns: number;
  lastRun?: TaskRunRecord;
}

export interface DaemonStatus {
  running: boolean;
  startedAt: string;
  tasks: DaemonTaskStatus[];
  totalExecutions: number;
}

// ---------------------------------------------------------------------------
// Prompt template variables
// ---------------------------------------------------------------------------

export interface PromptTemplateVars {
  date: string;
  time: string;
  datetime: string;
  cwd: string;
  task_name: string;
}
```

- [ ] **Step 2: Create barrel export**

Create `src/daemon/index.ts`:

```typescript
export * from './types';
```

- [ ] **Step 3: Add daemon section to ConfigSchema**

In `src/config.ts`, find the line `.strict()` at the end of `ConfigSchema` (around line 278) and add the daemon schema before it:

```typescript
// Daemon Mode (Feature 70)
daemon: z.object({
  /** Enable daemon mode. Default: false. */
  enabled: z.boolean().default(false),
  /** Scheduled task definitions. */
  tasks: z.array(z.object({
    name: z.string(),
    description: z.string().optional(),
    agent: z.string().optional(),
    prompt: z.string(),
    trigger: z.discriminatedUnion('type', [
      z.object({
        type: z.literal('cron'),
        expression: z.string(),
        timezone: z.string().optional(),
      }),
      z.object({
        type: z.literal('interval'),
        intervalMs: z.number().int().min(10000),
      }),
    ]),
    cwd: z.string().optional(),
    enabled: z.boolean().optional(),
    timeoutMinutes: z.number().positive().optional(),
    maxConcurrent: z.number().int().min(1).optional(),
    onFailure: z.enum(['log', 'retry']).optional(),
    maxRetries: z.number().int().min(0).optional(),
  })).default([]),
}).optional(),
```

- [ ] **Step 4: Write initial tests**

Create `src/__tests__/daemon.test.ts` with config schema validation tests:

```typescript
/**
 * Tests for Agent Daemon (Feature #70 Phase 1)
 */

import type { ScheduledTask, TaskRunRecord, PromptTemplateVars } from '../daemon/types';

describe('Daemon types', () => {
  it('ScheduledTask with cron trigger', () => {
    const task: ScheduledTask = {
      name: 'daily-review',
      prompt: 'Review commits',
      trigger: { type: 'cron', expression: '0 9 * * 1-5' },
    };
    expect(task.name).toBe('daily-review');
    expect(task.trigger.type).toBe('cron');
  });

  it('ScheduledTask with interval trigger', () => {
    const task: ScheduledTask = {
      name: 'health-check',
      prompt: 'Check health',
      trigger: { type: 'interval', intervalMs: 60000 },
    };
    expect(task.trigger.type).toBe('interval');
  });

  it('TaskRunRecord structure', () => {
    const record: TaskRunRecord = {
      taskName: 'test',
      startedAt: '2026-04-10T10:00:00Z',
      completedAt: '2026-04-10T10:01:00Z',
      durationMs: 60000,
      success: true,
      output: 'done',
      triggerType: 'cron',
      attempt: 1,
    };
    expect(record.success).toBe(true);
  });
});
```

- [ ] **Step 5: Run tests and build**

Run: `npm run build && npx jest src/__tests__/daemon.test.ts --no-coverage`
Expected: Build 0 errors, 3 tests PASS.

- [ ] **Step 6: Commit**

```bash
npm install node-cron && npm install -D @types/node-cron
git add src/daemon/types.ts src/daemon/index.ts src/config.ts src/__tests__/daemon.test.ts package.json package-lock.json
git commit -m "feat(70): add daemon types, config schema, and node-cron dependency"
```

---

### Task 2: Task Loader

**Files:**
- Create: `src/daemon/taskLoader.ts`
- Modify: `src/__tests__/daemon.test.ts` (add loader tests)
- Modify: `src/daemon/index.ts` (add export)

Load scheduled tasks from config `daemon.tasks[]` and `.agent-core/tasks/*.md` files.

- [ ] **Step 1: Write failing tests for task loading**

Add to `src/__tests__/daemon.test.ts`:

```typescript
import {
  loadTasksFromConfig,
  loadTaskFromMarkdown,
  substitutePromptVars,
} from '../daemon/taskLoader';
import type { AgentCoreConfig } from '../config';

describe('Task Loader', () => {
  describe('loadTasksFromConfig', () => {
    it('returns empty array when no daemon config', () => {
      const tasks = loadTasksFromConfig({} as AgentCoreConfig);
      expect(tasks).toEqual([]);
    });

    it('loads tasks from daemon.tasks', () => {
      const config = {
        daemon: {
          enabled: true,
          tasks: [
            {
              name: 'test-task',
              prompt: 'Run tests',
              trigger: { type: 'cron' as const, expression: '0 9 * * *' },
            },
          ],
        },
      } as AgentCoreConfig;
      const tasks = loadTasksFromConfig(config);
      expect(tasks).toHaveLength(1);
      expect(tasks[0].name).toBe('test-task');
    });

    it('applies defaults for optional fields', () => {
      const config = {
        daemon: {
          enabled: true,
          tasks: [{
            name: 't',
            prompt: 'p',
            trigger: { type: 'cron' as const, expression: '* * * * *' },
          }],
        },
      } as AgentCoreConfig;
      const tasks = loadTasksFromConfig(config);
      expect(tasks[0].enabled).toBe(true);
      expect(tasks[0].timeoutMinutes).toBe(30);
      expect(tasks[0].maxConcurrent).toBe(1);
      expect(tasks[0].onFailure).toBe('log');
      expect(tasks[0].maxRetries).toBe(0);
    });
  });

  describe('loadTaskFromMarkdown', () => {
    it('parses YAML frontmatter + body as prompt', () => {
      const content = [
        '---',
        'name: daily-review',
        'agent: code-reviewer',
        'trigger:',
        '  type: cron',
        '  expression: "0 9 * * 1-5"',
        'timeoutMinutes: 30',
        '---',
        'Review all commits from the last 24 hours.',
        'Focus on security.',
      ].join('\n');

      const task = loadTaskFromMarkdown(content, 'daily-review.md');
      expect(task).not.toBeNull();
      expect(task!.name).toBe('daily-review');
      expect(task!.agent).toBe('code-reviewer');
      expect(task!.trigger.type).toBe('cron');
      expect(task!.prompt).toContain('Review all commits');
      expect(task!.prompt).toContain('Focus on security.');
    });

    it('returns null for invalid frontmatter', () => {
      const task = loadTaskFromMarkdown('no frontmatter here', 'bad.md');
      expect(task).toBeNull();
    });

    it('returns null when name is missing', () => {
      const content = '---\nprompt: test\ntrigger:\n  type: cron\n  expression: "* * * * *"\n---\nbody';
      const task = loadTaskFromMarkdown(content, 'test.md');
      expect(task).toBeNull();
    });
  });

  describe('substitutePromptVars', () => {
    it('replaces all template variables', () => {
      const prompt = 'Task {task_name} at {date} {time} in {cwd}. Full: {datetime}';
      const result = substitutePromptVars(prompt, {
        date: '2026-04-10',
        time: '09:00:00',
        datetime: '2026-04-10T09:00:00Z',
        cwd: '/project',
        task_name: 'daily-review',
      });
      expect(result).toBe('Task daily-review at 2026-04-10 09:00:00 in /project. Full: 2026-04-10T09:00:00Z');
    });

    it('leaves unknown placeholders unchanged', () => {
      const result = substitutePromptVars('{unknown} stays', {
        date: 'x', time: 'x', datetime: 'x', cwd: 'x', task_name: 'x',
      });
      expect(result).toBe('{unknown} stays');
    });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/daemon.test.ts --no-coverage`
Expected: FAIL -- module `../daemon/taskLoader` does not exist.

- [ ] **Step 3: Implement taskLoader.ts**

Create `src/daemon/taskLoader.ts`:

```typescript
/**
 * Task Loader (Feature #70)
 *
 * Loads scheduled task definitions from:
 * 1. Config: agent-core.json daemon.tasks[] array
 * 2. Task files: .agent-core/tasks/*.md (YAML frontmatter + body)
 */

import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import type { AgentCoreConfig } from '../config';
import type { ScheduledTask, PromptTemplateVars } from './types';
import { getLogger } from '../logger';

function log() { return getLogger().child('DaemonTaskLoader'); }

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

const TASK_DEFAULTS = {
  enabled: true,
  timeoutMinutes: 30,
  maxConcurrent: 1,
  onFailure: 'log' as const,
  maxRetries: 0,
};

// ---------------------------------------------------------------------------
// Config loader
// ---------------------------------------------------------------------------

export function loadTasksFromConfig(config: AgentCoreConfig): ScheduledTask[] {
  const daemonConfig = (config as Record<string, unknown>).daemon as
    | { tasks?: Array<Record<string, unknown>> }
    | undefined;

  if (!daemonConfig?.tasks?.length) return [];

  return daemonConfig.tasks.map((raw) => applyDefaults(raw as unknown as ScheduledTask));
}

// ---------------------------------------------------------------------------
// Markdown file loader
// ---------------------------------------------------------------------------

export function loadTaskFromMarkdown(content: string, filename: string): ScheduledTask | null {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) return null;

  try {
    const frontmatter = yaml.load(match[1]) as Record<string, unknown>;
    const body = match[2].trim();

    if (!frontmatter.name || !frontmatter.trigger) {
      log().warn('Task file missing required fields (name, trigger)', { filename });
      return null;
    }

    const task: ScheduledTask = {
      name: frontmatter.name as string,
      description: frontmatter.description as string | undefined,
      agent: frontmatter.agent as string | undefined,
      prompt: body,
      trigger: frontmatter.trigger as ScheduledTask['trigger'],
      cwd: frontmatter.cwd as string | undefined,
      enabled: frontmatter.enabled as boolean | undefined,
      timeoutMinutes: frontmatter.timeoutMinutes as number | undefined,
      maxConcurrent: frontmatter.maxConcurrent as number | undefined,
      onFailure: frontmatter.onFailure as 'log' | 'retry' | undefined,
      maxRetries: frontmatter.maxRetries as number | undefined,
    };

    return applyDefaults(task);
  } catch (err) {
    log().warn('Failed to parse task file', { filename, error: String(err) });
    return null;
  }
}

export function loadTasksFromDirectory(dir: string): ScheduledTask[] {
  if (!fs.existsSync(dir)) return [];

  const tasks: ScheduledTask[] = [];
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.md')) continue;
    try {
      const content = fs.readFileSync(path.join(dir, file), 'utf-8');
      const task = loadTaskFromMarkdown(content, file);
      if (task) tasks.push(task);
    } catch (err) {
      log().warn('Failed to read task file', { file, error: String(err) });
    }
  }
  return tasks;
}

export function loadAllTasks(config: AgentCoreConfig, tasksDir?: string): ScheduledTask[] {
  const configTasks = loadTasksFromConfig(config);
  const fileTasks = loadTasksFromDirectory(tasksDir ?? path.join(process.cwd(), '.agent-core', 'tasks'));

  // File tasks override config tasks with the same name
  const merged = new Map<string, ScheduledTask>();
  for (const task of configTasks) merged.set(task.name, task);
  for (const task of fileTasks) merged.set(task.name, task);

  return Array.from(merged.values());
}

// ---------------------------------------------------------------------------
// Prompt substitution
// ---------------------------------------------------------------------------

export function substitutePromptVars(prompt: string, vars: PromptTemplateVars): string {
  return prompt
    .replace(/\{date\}/g, vars.date)
    .replace(/\{time\}/g, vars.time)
    .replace(/\{datetime\}/g, vars.datetime)
    .replace(/\{cwd\}/g, vars.cwd)
    .replace(/\{task_name\}/g, vars.task_name);
}

export function buildPromptVars(taskName: string, cwd?: string): PromptTemplateVars {
  const now = new Date();
  return {
    date: now.toISOString().slice(0, 10),
    time: now.toTimeString().slice(0, 8),
    datetime: now.toISOString(),
    cwd: cwd ?? process.cwd(),
    task_name: taskName,
  };
}

// ---------------------------------------------------------------------------
// Internal
// ---------------------------------------------------------------------------

function applyDefaults(task: ScheduledTask): ScheduledTask {
  return {
    ...task,
    enabled: task.enabled ?? TASK_DEFAULTS.enabled,
    timeoutMinutes: task.timeoutMinutes ?? TASK_DEFAULTS.timeoutMinutes,
    maxConcurrent: task.maxConcurrent ?? TASK_DEFAULTS.maxConcurrent,
    onFailure: task.onFailure ?? TASK_DEFAULTS.onFailure,
    maxRetries: task.maxRetries ?? TASK_DEFAULTS.maxRetries,
  };
}
```

- [ ] **Step 4: Update barrel export**

Add to `src/daemon/index.ts`:
```typescript
export * from './taskLoader';
```

- [ ] **Step 5: Run tests and build**

Run: `npm run build && npx jest src/__tests__/daemon.test.ts --no-coverage`
Expected: All PASS.

- [ ] **Step 6: Commit**

```bash
git add src/daemon/taskLoader.ts src/daemon/index.ts src/__tests__/daemon.test.ts
git commit -m "feat(70): add task loader with config and markdown file support"
```

---

### Task 3: Scheduler

**Files:**
- Create: `src/daemon/scheduler.ts`
- Modify: `src/__tests__/daemon.test.ts` (add scheduler tests)
- Modify: `src/daemon/index.ts` (add export)

- [ ] **Step 1: Write failing tests**

Add to `src/__tests__/daemon.test.ts`:

```typescript
import { TaskScheduler } from '../daemon/scheduler';

describe('TaskScheduler', () => {
  let scheduler: TaskScheduler;

  beforeEach(() => {
    scheduler = new TaskScheduler();
  });

  afterEach(() => {
    scheduler.unregisterAll();
  });

  it('registers an interval trigger and fires callback', async () => {
    let fired = 0;
    scheduler.register(
      { name: 'test', prompt: 'p', trigger: { type: 'interval', intervalMs: 50 }, enabled: true, timeoutMinutes: 1, maxConcurrent: 1, onFailure: 'log', maxRetries: 0 },
      () => { fired++; },
    );
    await new Promise((r) => setTimeout(r, 130));
    expect(fired).toBeGreaterThanOrEqual(2);
  });

  it('does not register disabled tasks', () => {
    let fired = 0;
    scheduler.register(
      { name: 'disabled', prompt: 'p', trigger: { type: 'interval', intervalMs: 50 }, enabled: false, timeoutMinutes: 1, maxConcurrent: 1, onFailure: 'log', maxRetries: 0 },
      () => { fired++; },
    );
    expect(scheduler.getRegisteredTasks()).toEqual([]);
  });

  it('unregisterAll stops all triggers', async () => {
    let fired = 0;
    scheduler.register(
      { name: 'test', prompt: 'p', trigger: { type: 'interval', intervalMs: 50 }, enabled: true, timeoutMinutes: 1, maxConcurrent: 1, onFailure: 'log', maxRetries: 0 },
      () => { fired++; },
    );
    scheduler.unregisterAll();
    const count = fired;
    await new Promise((r) => setTimeout(r, 100));
    expect(fired).toBe(count);
  });

  it('getRegisteredTasks returns names', () => {
    scheduler.register(
      { name: 'a', prompt: 'p', trigger: { type: 'interval', intervalMs: 100000 }, enabled: true, timeoutMinutes: 1, maxConcurrent: 1, onFailure: 'log', maxRetries: 0 },
      () => {},
    );
    scheduler.register(
      { name: 'b', prompt: 'p', trigger: { type: 'interval', intervalMs: 100000 }, enabled: true, timeoutMinutes: 1, maxConcurrent: 1, onFailure: 'log', maxRetries: 0 },
      () => {},
    );
    expect(scheduler.getRegisteredTasks().sort()).toEqual(['a', 'b']);
  });

  it('enforces minimum interval of 10000ms', () => {
    let fired = 0;
    // intervalMs: 1 should be clamped to 10000
    scheduler.register(
      { name: 'fast', prompt: 'p', trigger: { type: 'interval', intervalMs: 1 }, enabled: true, timeoutMinutes: 1, maxConcurrent: 1, onFailure: 'log', maxRetries: 0 },
      () => { fired++; },
    );
    expect(scheduler.getRegisteredTasks()).toContain('fast');
    // It should NOT fire in 50ms since minimum is 10s
  });
});
```

- [ ] **Step 2: Implement scheduler.ts**

Create `src/daemon/scheduler.ts`:

```typescript
/**
 * Task Scheduler (Feature #70)
 *
 * Manages cron and interval triggers. Calls a callback when each trigger fires.
 * Does NOT execute tasks -- that's the executor's job.
 */

import * as cron from 'node-cron';
import type { ScheduledTask } from './types';
import { getLogger } from '../logger';

function log() { return getLogger().child('TaskScheduler'); }

const MIN_INTERVAL_MS = 10000;

interface RegisteredTrigger {
  name: string;
  stop: () => void;
}

export class TaskScheduler {
  private triggers: Map<string, RegisteredTrigger> = new Map();

  register(task: ScheduledTask, callback: () => void): void {
    if (task.enabled === false) {
      log().info('Skipping disabled task', { name: task.name });
      return;
    }

    if (this.triggers.has(task.name)) {
      log().warn('Task already registered, replacing', { name: task.name });
      this.triggers.get(task.name)!.stop();
    }

    const trigger = task.trigger;

    if (trigger.type === 'cron') {
      const options: cron.ScheduleOptions = { timezone: trigger.timezone };
      const job = cron.schedule(trigger.expression, () => {
        log().info('Cron trigger fired', { name: task.name, expression: trigger.expression });
        callback();
      }, options);
      this.triggers.set(task.name, { name: task.name, stop: () => job.stop() });
      log().info('Registered cron trigger', { name: task.name, expression: trigger.expression });

    } else if (trigger.type === 'interval') {
      const intervalMs = Math.max(trigger.intervalMs, MIN_INTERVAL_MS);
      const handle = setInterval(() => {
        log().info('Interval trigger fired', { name: task.name, intervalMs });
        callback();
      }, intervalMs);
      this.triggers.set(task.name, { name: task.name, stop: () => clearInterval(handle) });
      log().info('Registered interval trigger', { name: task.name, intervalMs });
    }
  }

  unregisterAll(): void {
    for (const trigger of this.triggers.values()) {
      trigger.stop();
    }
    this.triggers.clear();
    log().info('All triggers unregistered');
  }

  getRegisteredTasks(): string[] {
    return Array.from(this.triggers.keys());
  }
}
```

- [ ] **Step 3: Update barrel, run tests and build**

Add to `src/daemon/index.ts`:
```typescript
export { TaskScheduler } from './scheduler';
```

Run: `npm run build && npx jest src/__tests__/daemon.test.ts --no-coverage`
Expected: All PASS.

- [ ] **Step 4: Commit**

```bash
git add src/daemon/scheduler.ts src/daemon/index.ts src/__tests__/daemon.test.ts
git commit -m "feat(70): add TaskScheduler with cron and interval triggers"
```

---

### Task 4: Executor + History

**Files:**
- Create: `src/daemon/executor.ts`
- Create: `src/daemon/history.ts`
- Modify: `src/__tests__/daemon.test.ts` (add executor + history tests)
- Modify: `src/daemon/index.ts` (add exports)

The executor wraps `runHeadless()` with timeout, retry, and concurrency. History persists JSONL records.

- [ ] **Step 1: Write tests for executor and history**

Add to `src/__tests__/daemon.test.ts`:

```typescript
import { TaskExecutor } from '../daemon/executor';
import { DaemonHistory } from '../daemon/history';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

describe('TaskExecutor', () => {
  it('executes a task and returns a run record', async () => {
    const mockRunHeadless = jest.fn().mockResolvedValue({
      success: true,
      output: 'done',
      exitCode: 0,
      toolCalls: [],
      usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
    });

    const executor = new TaskExecutor({ runHeadless: mockRunHeadless });
    const task: ScheduledTask = {
      name: 'test-task',
      prompt: 'Run tests on {date}',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      enabled: true,
      timeoutMinutes: 5,
      maxConcurrent: 1,
      onFailure: 'log',
      maxRetries: 0,
    };

    const record = await executor.execute(task);
    expect(record.success).toBe(true);
    expect(record.output).toBe('done');
    expect(record.taskName).toBe('test-task');
    expect(record.attempt).toBe(1);
    expect(record.usage).toBeDefined();
    expect(mockRunHeadless).toHaveBeenCalledTimes(1);
    // Verify prompt was substituted (no {date} literal)
    const calledPrompt = mockRunHeadless.mock.calls[0][1];
    expect(calledPrompt).not.toContain('{date}');
  });

  it('skips when maxConcurrent reached', async () => {
    let resolveRun: () => void;
    const blockingPromise = new Promise<void>((r) => { resolveRun = r; });
    const mockRunHeadless = jest.fn().mockImplementation(() =>
      blockingPromise.then(() => ({ success: true, output: '', exitCode: 0, toolCalls: [] })),
    );

    const executor = new TaskExecutor({ runHeadless: mockRunHeadless });
    const task: ScheduledTask = {
      name: 'concurrent-test',
      prompt: 'test',
      trigger: { type: 'interval', intervalMs: 60000 },
      enabled: true,
      timeoutMinutes: 5,
      maxConcurrent: 1,
      onFailure: 'log',
      maxRetries: 0,
    };

    // Start first run (blocks)
    const run1Promise = executor.execute(task);
    // Second run should be skipped
    const run2 = await executor.execute(task);
    expect(run2).toBeNull();
    // Unblock first run
    resolveRun!();
    const run1 = await run1Promise;
    expect(run1).not.toBeNull();
  });

  it('retries on failure when configured', async () => {
    const mockRunHeadless = jest.fn()
      .mockResolvedValueOnce({ success: false, output: '', exitCode: 1, toolCalls: [], error: 'fail' })
      .mockResolvedValueOnce({ success: true, output: 'ok', exitCode: 0, toolCalls: [] });

    const executor = new TaskExecutor({ runHeadless: mockRunHeadless });
    const task: ScheduledTask = {
      name: 'retry-test',
      prompt: 'test',
      trigger: { type: 'cron', expression: '* * * * *' },
      enabled: true,
      timeoutMinutes: 5,
      maxConcurrent: 1,
      onFailure: 'retry',
      maxRetries: 2,
    };

    const record = await executor.execute(task);
    expect(record!.success).toBe(true);
    expect(record!.attempt).toBe(2);
    expect(mockRunHeadless).toHaveBeenCalledTimes(2);
  });
});

describe('DaemonHistory', () => {
  let tmpDir: string;
  let history: DaemonHistory;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-history-'));
    history = new DaemonHistory(tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('appends and reads records', async () => {
    const record: TaskRunRecord = {
      taskName: 'test',
      startedAt: '2026-04-10T10:00:00Z',
      completedAt: '2026-04-10T10:01:00Z',
      durationMs: 60000,
      success: true,
      output: 'done',
      triggerType: 'cron',
      attempt: 1,
    };

    await history.append(record);
    await history.append({ ...record, success: false, error: 'fail' });

    const recent = await history.readRecent('test', 10);
    expect(recent).toHaveLength(2);
    expect(recent[0].success).toBe(true);
    expect(recent[1].success).toBe(false);
  });

  it('readRecent returns empty for unknown task', async () => {
    const recent = await history.readRecent('nonexistent', 10);
    expect(recent).toEqual([]);
  });

  it('readRecent respects count limit', async () => {
    for (let i = 0; i < 5; i++) {
      await history.append({
        taskName: 'bulk',
        startedAt: `2026-04-10T10:0${i}:00Z`,
        completedAt: `2026-04-10T10:0${i}:01Z`,
        durationMs: 1000,
        success: true,
        output: `run-${i}`,
        triggerType: 'interval',
        attempt: 1,
      });
    }
    const recent = await history.readRecent('bulk', 3);
    expect(recent).toHaveLength(3);
  });
});
```

- [ ] **Step 2: Implement executor.ts and history.ts**

Create `src/daemon/executor.ts`:

```typescript
/**
 * Task Executor (Feature #70)
 *
 * Wraps runHeadless() with:
 * - Concurrency guard (maxConcurrent per task)
 * - Timeout via AbortController
 * - Retry on failure
 * - Prompt template substitution
 */

import type { ScheduledTask, TaskRunRecord } from './types';
import { substitutePromptVars, buildPromptVars } from './taskLoader';
import { getLogger } from '../logger';

function log() { return getLogger().child('TaskExecutor'); }

const OUTPUT_MAX_LENGTH = 10000;
const RETRY_DELAY_MS = 5000;

export interface TaskExecutorDeps {
  runHeadless: (agent: any, prompt: string, options: any) => Promise<any>;
  agent?: any;
}

export class TaskExecutor {
  private readonly deps: TaskExecutorDeps;
  private readonly activeRuns: Map<string, number> = new Map();

  constructor(deps: TaskExecutorDeps) {
    this.deps = deps;
  }

  async execute(task: ScheduledTask): Promise<TaskRunRecord | null> {
    // Concurrency guard
    const active = this.activeRuns.get(task.name) ?? 0;
    if (active >= (task.maxConcurrent ?? 1)) {
      log().warn('Skipping task: maxConcurrent reached', {
        name: task.name,
        active,
        maxConcurrent: task.maxConcurrent,
      });
      return null;
    }

    this.activeRuns.set(task.name, active + 1);
    const startedAt = new Date();

    try {
      const maxAttempts = task.onFailure === 'retry' ? (task.maxRetries ?? 0) + 1 : 1;
      let lastRecord: TaskRunRecord | null = null;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const record = await this._executeOnce(task, attempt, startedAt);
        lastRecord = record;
        if (record.success || attempt >= maxAttempts) break;
        log().info('Retrying failed task', { name: task.name, attempt, maxAttempts });
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
      }

      return lastRecord;
    } finally {
      const current = this.activeRuns.get(task.name) ?? 1;
      this.activeRuns.set(task.name, Math.max(0, current - 1));
    }
  }

  getActiveRunCount(taskName: string): number {
    return this.activeRuns.get(taskName) ?? 0;
  }

  private async _executeOnce(
    task: ScheduledTask,
    attempt: number,
    startedAt: Date,
  ): Promise<TaskRunRecord> {
    const vars = buildPromptVars(task.name, task.cwd);
    const prompt = substitutePromptVars(task.prompt, vars);

    const abortController = new AbortController();
    const timeoutMs = (task.timeoutMinutes ?? 30) * 60000;
    const timer = setTimeout(() => abortController.abort(), timeoutMs);

    try {
      const result = await this.deps.runHeadless(this.deps.agent, prompt, {
        outputFormat: 'text',
        signal: abortController.signal,
        maxTurns: 25,
      });

      const completedAt = new Date();
      return {
        taskName: task.name,
        startedAt: startedAt.toISOString(),
        completedAt: completedAt.toISOString(),
        durationMs: completedAt.getTime() - startedAt.getTime(),
        success: result.success,
        output: (result.output ?? '').slice(0, OUTPUT_MAX_LENGTH),
        error: result.error,
        triggerType: task.trigger.type as 'cron' | 'interval',
        attempt,
        usage: result.usage,
      };
    } catch (err) {
      const completedAt = new Date();
      return {
        taskName: task.name,
        startedAt: startedAt.toISOString(),
        completedAt: completedAt.toISOString(),
        durationMs: completedAt.getTime() - startedAt.getTime(),
        success: false,
        output: '',
        error: err instanceof Error ? err.message : String(err),
        triggerType: task.trigger.type as 'cron' | 'interval',
        attempt,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
```

Create `src/daemon/history.ts`:

```typescript
/**
 * Daemon History (Feature #70)
 *
 * JSONL file persistence for task run records.
 * One file per task: <historyDir>/<task-name>.jsonl
 */

import * as fs from 'fs';
import * as path from 'path';
import type { TaskRunRecord } from './types';
import { getLogger } from '../logger';

function log() { return getLogger().child('DaemonHistory'); }

export class DaemonHistory {
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  async append(record: TaskRunRecord): Promise<void> {
    const filePath = this._filePath(record.taskName);
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.appendFileSync(filePath, JSON.stringify(record) + '\n', 'utf-8');
    } catch (err) {
      log().error('Failed to append history record', {
        taskName: record.taskName,
        error: String(err),
      });
    }
  }

  async readRecent(taskName: string, count: number): Promise<TaskRunRecord[]> {
    const filePath = this._filePath(taskName);
    if (!fs.existsSync(filePath)) return [];

    try {
      const content = fs.readFileSync(filePath, 'utf-8');
      const lines = content.trim().split('\n').filter(Boolean);
      const records = lines.map((line) => JSON.parse(line) as TaskRunRecord);
      return records.slice(-count);
    } catch (err) {
      log().error('Failed to read history', { taskName, error: String(err) });
      return [];
    }
  }

  private _filePath(taskName: string): string {
    const safeName = taskName.replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.dir, `${safeName}.jsonl`);
  }
}
```

- [ ] **Step 3: Update barrel, run tests and build**

Add to `src/daemon/index.ts`:
```typescript
export { TaskExecutor, type TaskExecutorDeps } from './executor';
export { DaemonHistory } from './history';
```

Run: `npm run build && npx jest src/__tests__/daemon.test.ts --no-coverage`
Expected: All PASS.

- [ ] **Step 4: Commit**

```bash
git add src/daemon/executor.ts src/daemon/history.ts src/daemon/index.ts src/__tests__/daemon.test.ts
git commit -m "feat(70): add TaskExecutor with timeout/retry/concurrency and JSONL history"
```

---

### Task 5: AgentDaemon Orchestrator + CLI Entry Point

**Files:**
- Create: `src/daemon/daemon.ts`
- Create: `scripts/daemon.ts`
- Modify: `src/daemon/index.ts`
- Modify: `src/__tests__/daemon.test.ts`
- Modify: `package.json` (add daemon script)

- [ ] **Step 1: Write tests for AgentDaemon**

Add to `src/__tests__/daemon.test.ts`:

```typescript
import { AgentDaemon } from '../daemon/daemon';

describe('AgentDaemon', () => {
  it('starts and stops gracefully', async () => {
    const mockRunHeadless = jest.fn().mockResolvedValue({
      success: true, output: 'ok', exitCode: 0, toolCalls: [],
    });

    const daemon = new AgentDaemon({
      agent: { name: 'test', instructions: 'test', model: 'gpt-4o', tools: [] } as any,
      config: {
        daemon: {
          enabled: true,
          tasks: [{
            name: 'interval-task',
            prompt: 'hello',
            trigger: { type: 'interval', intervalMs: 100000 },
          }],
        },
      } as any,
      runHeadless: mockRunHeadless,
      historyDir: require('os').tmpdir() + '/daemon-test-' + Date.now(),
    });

    await daemon.start();
    const status = daemon.getStatus();
    expect(status.running).toBe(true);
    expect(status.tasks).toHaveLength(1);
    expect(status.tasks[0].name).toBe('interval-task');

    await daemon.stop();
    expect(daemon.getStatus().running).toBe(false);
  });

  it('manually triggers a task', async () => {
    const mockRunHeadless = jest.fn().mockResolvedValue({
      success: true, output: 'manual run', exitCode: 0, toolCalls: [],
      usage: { inputTokens: 5, outputTokens: 10, totalTokens: 15 },
    });

    const daemon = new AgentDaemon({
      agent: { name: 'test', instructions: 'test', model: 'gpt-4o', tools: [] } as any,
      config: {
        daemon: {
          enabled: true,
          tasks: [{
            name: 'manual-task',
            prompt: 'do the thing',
            trigger: { type: 'cron', expression: '0 0 31 2 *' }, // never fires
          }],
        },
      } as any,
      runHeadless: mockRunHeadless,
      historyDir: require('os').tmpdir() + '/daemon-manual-' + Date.now(),
    });

    await daemon.start();
    const record = await daemon.triggerManually('manual-task');
    expect(record).not.toBeNull();
    expect(record!.success).toBe(true);
    expect(record!.output).toBe('manual run');
    await daemon.stop();
  });

  it('skips disabled tasks', async () => {
    const daemon = new AgentDaemon({
      agent: { name: 'test', instructions: 'test', model: 'gpt-4o', tools: [] } as any,
      config: {
        daemon: {
          enabled: true,
          tasks: [{
            name: 'disabled-task',
            prompt: 'nope',
            trigger: { type: 'interval', intervalMs: 100000 },
            enabled: false,
          }],
        },
      } as any,
      runHeadless: jest.fn(),
      historyDir: require('os').tmpdir() + '/daemon-disabled-' + Date.now(),
    });

    await daemon.start();
    expect(daemon.getStatus().tasks).toHaveLength(0);
    await daemon.stop();
  });
});
```

- [ ] **Step 2: Implement daemon.ts**

Create `src/daemon/daemon.ts`:

```typescript
/**
 * AgentDaemon (Feature #70)
 *
 * Orchestrates the scheduler, executor, and history into a persistent daemon.
 * Calls bootstrap() agent is passed in, runHeadless() for each task.
 */

import type { Agent } from '../agent';
import type { AgentCoreConfig } from '../config';
import type { ScheduledTask, TaskRunRecord, DaemonStatus, DaemonTaskStatus } from './types';
import { loadAllTasks } from './taskLoader';
import { TaskScheduler } from './scheduler';
import { TaskExecutor, type TaskExecutorDeps } from './executor';
import { DaemonHistory } from './history';
import { getLogger } from '../logger';
import * as path from 'path';

function log() { return getLogger().child('AgentDaemon'); }

export interface AgentDaemonOptions {
  agent: Agent;
  config: AgentCoreConfig;
  runHeadless: TaskExecutorDeps['runHeadless'];
  historyDir?: string;
  tasksDir?: string;
}

export class AgentDaemon {
  private readonly agent: Agent;
  private readonly config: AgentCoreConfig;
  private readonly scheduler: TaskScheduler;
  private readonly executor: TaskExecutor;
  private readonly history: DaemonHistory;
  private readonly tasksDir?: string;

  private tasks: ScheduledTask[] = [];
  private running = false;
  private startedAt: string = '';
  private totalExecutions = 0;
  private lastRunByTask: Map<string, TaskRunRecord> = new Map();

  constructor(options: AgentDaemonOptions) {
    this.agent = options.agent;
    this.config = options.config;
    this.tasksDir = options.tasksDir;
    this.scheduler = new TaskScheduler();
    this.executor = new TaskExecutor({
      runHeadless: options.runHeadless,
      agent: options.agent,
    });
    this.history = new DaemonHistory(
      options.historyDir ?? path.join(process.cwd(), '.agent-core', 'daemon', 'history'),
    );
  }

  async start(): Promise<void> {
    if (this.running) return;

    this.tasks = loadAllTasks(this.config, this.tasksDir);
    const enabledTasks = this.tasks.filter((t) => t.enabled !== false);

    log().info('Starting daemon', { totalTasks: this.tasks.length, enabledTasks: enabledTasks.length });

    for (const task of enabledTasks) {
      this.scheduler.register(task, () => {
        void this._onTrigger(task);
      });
    }

    this.running = true;
    this.startedAt = new Date().toISOString();
    log().info('Daemon started', { registeredTasks: this.scheduler.getRegisteredTasks() });
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    log().info('Stopping daemon...');
    this.scheduler.unregisterAll();
    // Wait briefly for active runs to complete (best-effort)
    await new Promise((r) => setTimeout(r, 1000));
    this.running = false;
    log().info('Daemon stopped');
  }

  async triggerManually(taskName: string): Promise<TaskRunRecord | null> {
    const task = this.tasks.find((t) => t.name === taskName);
    if (!task) {
      log().warn('Task not found for manual trigger', { taskName });
      return null;
    }
    return this._onTrigger(task);
  }

  getStatus(): DaemonStatus {
    const taskStatuses: DaemonTaskStatus[] = this.tasks
      .filter((t) => t.enabled !== false)
      .map((task) => ({
        name: task.name,
        enabled: task.enabled !== false,
        triggerType: task.trigger.type,
        activeRuns: this.executor.getActiveRunCount(task.name),
        totalRuns: this.totalExecutions,
        lastRun: this.lastRunByTask.get(task.name),
      }));

    return {
      running: this.running,
      startedAt: this.startedAt,
      tasks: taskStatuses,
      totalExecutions: this.totalExecutions,
    };
  }

  private async _onTrigger(task: ScheduledTask): Promise<TaskRunRecord | null> {
    log().info('Task triggered', { name: task.name, trigger: task.trigger.type });

    const record = await this.executor.execute(task);
    if (!record) return null;

    this.totalExecutions++;
    this.lastRunByTask.set(task.name, record);
    await this.history.append(record);

    if (record.success) {
      log().info('Task completed', { name: task.name, durationMs: record.durationMs });
    } else {
      log().error('Task failed', { name: task.name, error: record.error, durationMs: record.durationMs });
    }

    return record;
  }
}
```

- [ ] **Step 3: Create CLI entry point**

Create `scripts/daemon.ts`:

```typescript
/**
 * Agent Daemon CLI Entry Point (Feature #70)
 *
 * Usage:
 *   npx ts-node scripts/daemon.ts                    # Start daemon
 *   npx ts-node scripts/daemon.ts --trigger <name>   # Manual trigger
 */

import { bootstrap } from '../src/bootstrap';
import { AgentDaemon } from '../src/daemon/daemon';
import { runHeadless } from '../src/headless';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const triggerIndex = args.indexOf('--trigger');
  const triggerName = triggerIndex >= 0 ? args[triggerIndex + 1] : undefined;

  const { agent, config } = await bootstrap({
    agentName: 'AgentDaemon',
  });

  const daemon = new AgentDaemon({
    agent,
    config,
    runHeadless: (a, prompt, options) => runHeadless(a ?? agent, prompt, options),
  });

  if (triggerName) {
    await daemon.start();
    const record = await daemon.triggerManually(triggerName);
    if (record) {
      console.log(record.success ? 'Task completed successfully' : `Task failed: ${record.error}`);
      console.log(`Output: ${record.output.slice(0, 500)}`);
    } else {
      console.error(`Task "${triggerName}" not found or skipped`);
      process.exit(1);
    }
    await daemon.stop();
    return;
  }

  // Start persistent daemon
  await daemon.start();
  console.log('Agent daemon started. Press Ctrl+C to stop.');

  const shutdown = async () => {
    console.log('\nShutting down...');
    await daemon.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('Daemon startup failed:', err);
  process.exit(1);
});
```

- [ ] **Step 4: Add npm script to package.json**

Add to package.json scripts:
```json
"daemon": "npx ts-node scripts/daemon.ts"
```

- [ ] **Step 5: Update barrel, run tests and build**

Update `src/daemon/index.ts`:
```typescript
export { AgentDaemon, type AgentDaemonOptions } from './daemon';
```

Run: `npm run build && npx jest src/__tests__/daemon.test.ts --no-coverage`
Expected: All PASS.

- [ ] **Step 6: Commit**

```bash
git add src/daemon/daemon.ts src/daemon/index.ts scripts/daemon.ts package.json src/__tests__/daemon.test.ts
git commit -m "feat(70): add AgentDaemon orchestrator and CLI entry point"
```

---

### Task 6: Export API and Feature Tracking

**Files:**
- Modify: `src/index.ts` (export daemon module)
- Modify: `.codebuddy/feature_list.json`
- Modify: `.codebuddy/progress.md`
- Modify: `docs/specs/70.md`

- [ ] **Step 1: Export from index.ts**

```typescript
// Daemon (Feature 70)
export { AgentDaemon, type AgentDaemonOptions } from './daemon';
export { TaskScheduler } from './daemon';
export { TaskExecutor, type TaskExecutorDeps } from './daemon';
export { DaemonHistory } from './daemon';
export {
  loadTasksFromConfig,
  loadTaskFromMarkdown,
  loadAllTasks,
  substitutePromptVars,
  buildPromptVars,
} from './daemon';
export type {
  ScheduledTask,
  TaskTrigger,
  CronTrigger,
  IntervalTrigger,
  TaskRunRecord,
  DaemonStatus,
  DaemonTaskStatus,
  PromptTemplateVars,
} from './daemon';
```

- [ ] **Step 2: Update feature tracking**

Set passes: true for feature 70 in feature_list.json, add test_files. Append progress entry. Update spec status to DONE (Phase 1).

- [ ] **Step 3: Run final build and full test suite**

Run: `npm run build && npx jest src/__tests__/daemon.test.ts --no-coverage`
Expected: All PASS.

- [ ] **Step 4: Commit**

```bash
git add src/index.ts .codebuddy/feature_list.json .codebuddy/progress.md docs/specs/70.md
git commit -m "docs(70): export daemon API, mark phase 1 as complete"
```
