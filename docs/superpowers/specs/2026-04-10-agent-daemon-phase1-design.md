# Feature 70 Phase 1: Agent Daemon -- Core with Cron + Interval Triggers

> Status: DESIGN
> Feature: 70 (Phase 1 of 2)
> Dependencies: 44 (Headless Mode), 69 (Composable Agent), 22 (Background Tasks), 21 (Task System)
> Priority: 3

---

## 1. Problem

agent-core is request-response only. Users who want proactive behavior (daily code review, test on change, periodic TAPD polling) must build external scheduling infrastructure. This is a high barrier for "an agent that watches my repo and does things."

## 2. Objective (Phase 1)

Add a daemon mode with cron and interval triggers. Each triggered task spawns a fresh headless agent run. File watch and webhook triggers are deferred to Phase 2.

## 3. Design

### 3.1 Scheduled Task Definition

```typescript
interface ScheduledTask {
  name: string;
  description?: string;
  agent?: string;              // Feature 69 agent definition name
  prompt: string;              // prompt template with {date}, {task_name}, etc.
  trigger: CronTrigger | IntervalTrigger;
  cwd?: string;                // working directory (default: process.cwd())
  enabled?: boolean;           // default: true
  timeoutMinutes?: number;     // kill after this (default: 30)
  maxConcurrent?: number;      // default: 1
  onFailure?: 'log' | 'retry'; // default: 'log'
  maxRetries?: number;         // default: 0 (when onFailure is 'retry')
}

interface CronTrigger {
  type: 'cron';
  expression: string;          // node-cron compatible: "0 9 * * 1-5"
  timezone?: string;           // default: system timezone
}

interface IntervalTrigger {
  type: 'interval';
  intervalMs: number;          // minimum: 10000 (10s)
}
```

### 3.2 Task Loading

Tasks are loaded from two sources (merged, name-unique):

1. **Config**: `agent-core.json` `daemon.tasks[]` array
2. **Task files**: `.agent-core/tasks/*.md` with YAML frontmatter + markdown body as prompt

Task file format (same pattern as agent definitions and skills):
```yaml
---
name: daily-review
agent: code-reviewer
trigger:
  type: cron
  expression: "0 9 * * 1-5"
timeoutMinutes: 30
---
Review all commits from the last 24 hours.
Focus on security and correctness.
```

Priority: task files override config tasks with the same name.

### 3.3 Task Scheduler

`TaskScheduler` manages trigger registration and teardown:

- `register(task: ScheduledTask, callback: () => void)`: sets up cron job or interval timer
- `unregisterAll()`: stops all triggers (for graceful shutdown)
- `getRegisteredTasks()`: returns list of active task names

Cron triggers use `node-cron`. Interval triggers use `setInterval` with minimum 10s guard.

### 3.4 Task Executor

`TaskExecutor` wraps `runHeadless()` with:

- **Concurrency guard**: tracks active runs per task name. If `activeRuns >= maxConcurrent`, skip with warning.
- **Timeout**: `AbortController` with `setTimeout` at `timeoutMinutes * 60000`. Aborts the headless run.
- **Retry**: on failure, if `onFailure === 'retry'`, re-run up to `maxRetries` times with 5s delay between retries.
- **Prompt substitution**: replace `{date}`, `{time}`, `{datetime}`, `{cwd}`, `{task_name}` before each run.
- **Result collection**: captures `HeadlessResult` and produces `TaskRunRecord`.

```typescript
interface TaskRunRecord {
  taskName: string;
  startedAt: string;           // ISO 8601
  completedAt: string;         // ISO 8601
  durationMs: number;
  success: boolean;
  output: string;              // truncated to 10000 chars
  error?: string;
  triggerType: 'cron' | 'interval';
  attempt: number;             // 1-based (1 = first try)
  usage?: { inputTokens: number; outputTokens: number; totalTokens: number };
}
```

### 3.5 History Persistence

`DaemonHistory` writes JSONL to `.agent-core/daemon/history/<task-name>.jsonl`:

- `append(record: TaskRunRecord)`: append one JSON line
- `readRecent(taskName: string, count: number)`: read last N records
- Auto-creates directories on first write
- File-per-task keeps history manageable

### 3.6 AgentDaemon Orchestrator

`AgentDaemon` is the main class:

```typescript
class AgentDaemon {
  constructor(agent: Agent, config: AgentCoreConfig);
  async start(): Promise<void>;   // load tasks, register triggers, begin
  async stop(): Promise<void>;    // unregister triggers, wait for active runs, exit
  async triggerManually(taskName: string): Promise<TaskRunRecord>;
  getStatus(): DaemonStatus;
}
```

Lifecycle:
1. `start()`: load tasks from config + files, validate, register with scheduler
2. On trigger: executor runs the task, writes history
3. `stop()`: unregister all triggers, wait for active runs (30s timeout), return

### 3.7 CLI Entry Point

New `scripts/daemon.ts`:

```bash
npx ts-node scripts/daemon.ts                    # start daemon (foreground)
npx ts-node scripts/daemon.ts --trigger <name>   # manual one-shot trigger
```

New `npm run daemon` script in package.json.

SIGINT/SIGTERM triggers `daemon.stop()`.

### 3.8 Config Schema

Add to `agent-core.json` schema:

```typescript
daemon: z.object({
  enabled: z.boolean().default(false),
  tasks: z.array(ScheduledTaskSchema).default([]),
}).optional()
```

### 3.9 Prompt Template Variables

| Variable | Value |
|----------|-------|
| `{date}` | YYYY-MM-DD |
| `{time}` | HH:MM:SS |
| `{datetime}` | ISO 8601 |
| `{cwd}` | Working directory |
| `{task_name}` | Task name |

## 4. Module Structure

```
src/daemon/types.ts          -- ScheduledTask, TaskTrigger, TaskRunRecord, DaemonConfig, DaemonStatus
src/daemon/taskLoader.ts     -- loadTasksFromConfig(), loadTasksFromFiles(), mergeTasks()
src/daemon/scheduler.ts      -- TaskScheduler: register/unregister cron + interval
src/daemon/executor.ts       -- TaskExecutor: runHeadless wrapper + timeout + retry + concurrency
src/daemon/history.ts        -- DaemonHistory: JSONL append + read
src/daemon/daemon.ts         -- AgentDaemon: orchestrates everything
src/daemon/index.ts          -- Barrel export
src/__tests__/daemon.test.ts -- Unit tests
scripts/daemon.ts            -- CLI entry point
```

## 5. Dependencies

- `node-cron` -- cron expression parsing and scheduling (new dependency)
- No `chokidar` in Phase 1 (file watch deferred to Phase 2)

## 6. Testing

- `daemon.test.ts`:
  - Task loading from config + markdown files
  - Prompt template variable substitution
  - Cron trigger registration (mock node-cron)
  - Interval trigger with minimum guard
  - Concurrency guard (skip when maxConcurrent reached)
  - Timeout abort
  - Retry on failure
  - History JSONL append + read
  - Graceful shutdown (unregister + wait for active)
  - Manual trigger via triggerManually()
  - Disabled tasks skipped

## 7. Backward Compatibility

- Fully additive. No existing behavior changes.
- `daemon` config section is optional (default: not present).
- No changes to existing entry points (chat.ts, start-server.ts).

## 8. Non-Goals (Phase 1)

- File watch trigger (Phase 2)
- Webhook trigger (Phase 2)
- HTTP status endpoints (Phase 2)
- Detached/background daemon process
- Dashboard or UI
- Task dependency DAG
- Missed-trigger catch-up on restart
