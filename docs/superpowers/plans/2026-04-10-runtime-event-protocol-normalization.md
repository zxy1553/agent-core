# Runtime Event Protocol Normalization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Normalize the runtime event protocol with enriched envelope correlation, event family grouping, shared outcome types, and new lifecycle events so that all consumers (CLI, HTTP, headless, SDK) get deterministic, structured runtime lifecycle facts.

**Architecture:** New `src/runtimeProtocol.ts` defines the authoritative protocol model (families, outcomes, helpers). `src/events.ts` gains a scope API on CoreEventEmitter for auto-populating correlation fields. Runner, turn loop, task, and agent subsystems set scope context. New events (run_interrupted, tool_approval_resolved, subagent_spawned/completed) fill lifecycle gaps. AgentStreamEvent is deprecated.

**Tech Stack:** TypeScript strict mode, Jest for testing, no new dependencies.

**Design spec:** `docs/superpowers/specs/2026-04-10-runtime-event-protocol-normalization-design.md`

---

### Task 1: Runtime Protocol Types and Family Helpers

**Files:**
- Create: `src/runtimeProtocol.ts`
- Create: `src/__tests__/runtimeProtocol.test.ts`

This task creates the pure-types module that defines event families, outcome types, and classification helpers. Zero behavioral changes -- just types and pure functions.

- [ ] **Step 1: Write failing tests for event family classification**

In `src/__tests__/runtimeProtocol.test.ts`:

```typescript
/**
 * Tests for Runtime Event Protocol (Feature #81)
 *
 * Covers:
 * - Event family type aliases and classification helpers
 * - Outcome type definitions
 * - isTerminalEvent, getEventFamily, getEventOutcome helpers
 * - Every CoreEvent type maps to exactly one family
 */

import {
  getEventFamily,
  getEventOutcome,
  isRunEvent,
  isTurnEvent,
  isContentEvent,
  isToolEvent,
  isTaskEvent,
  isAgentEvent,
  isDiagnosticEvent,
  isTerminalEvent,
  ALL_EVENT_TYPES,
  type EventFamily,
} from '../runtimeProtocol';
import type { CoreEvent } from '../events';

// ---------------------------------------------------------------------------
// Family classification
// ---------------------------------------------------------------------------

describe('Event family classification', () => {
  it('classifies run lifecycle events', () => {
    expect(isRunEvent({ type: 'run_start' } as CoreEvent)).toBe(true);
    expect(isRunEvent({ type: 'run_complete', result: {} as any, outcome: 'completed' } as CoreEvent)).toBe(true);
    expect(isRunEvent({ type: 'run_error', error: new Error('x'), partial: false, outcome: 'failed' } as CoreEvent)).toBe(true);
    expect(isRunEvent({ type: 'run_interrupted', outcome: 'interrupted', turnIndex: 0 } as CoreEvent)).toBe(true);
    expect(isRunEvent({ type: 'content_delta', text: '' } as CoreEvent)).toBe(false);
  });

  it('classifies turn lifecycle events', () => {
    expect(isTurnEvent({ type: 'turn_start', turnIndex: 0, model: 'gpt-4o' } as CoreEvent)).toBe(true);
    expect(isTurnEvent({ type: 'turn_complete', turnIndex: 0, output: '', usage: {} as any, outcome: 'completed' } as CoreEvent)).toBe(true);
    expect(isTurnEvent({ type: 'run_start' } as CoreEvent)).toBe(false);
  });

  it('classifies content stream events', () => {
    expect(isContentEvent({ type: 'content_delta', text: 'hi' } as CoreEvent)).toBe(true);
    expect(isContentEvent({ type: 'content_done' } as CoreEvent)).toBe(true);
    expect(isContentEvent({ type: 'thinking_delta', text: 'hmm' } as CoreEvent)).toBe(true);
    expect(isContentEvent({ type: 'tool_call_start', toolName: 'x', args: {}, callId: '' } as CoreEvent)).toBe(false);
  });

  it('classifies tool lifecycle events', () => {
    expect(isToolEvent({ type: 'tool_call_start', toolName: 'x', args: {}, callId: '' } as CoreEvent)).toBe(true);
    expect(isToolEvent({ type: 'tool_call_done', toolName: 'x', result: '', duration: 0 } as CoreEvent)).toBe(true);
    expect(isToolEvent({ type: 'tool_approval_request', toolName: 'x', args: {}, requestId: '' } as CoreEvent)).toBe(true);
    expect(isToolEvent({ type: 'tool_approval_resolved', outcome: 'approved', requestId: '', toolName: '' } as CoreEvent)).toBe(true);
  });

  it('classifies task lifecycle events', () => {
    expect(isTaskEvent({ type: 'background_task_spawned', taskId: 'x', label: 'y' } as CoreEvent)).toBe(true);
    expect(isTaskEvent({ type: 'background_task_completed', taskId: 'x', label: 'y', result: '', elapsedMs: 0, outcome: 'completed' } as CoreEvent)).toBe(true);
    expect(isTaskEvent({ type: 'background_task_failed', taskId: 'x', label: 'y', error: '', elapsedMs: 0, outcome: 'failed' } as CoreEvent)).toBe(true);
    expect(isTaskEvent({ type: 'background_task_aborted', taskId: 'x', label: 'y', outcome: 'aborted' } as CoreEvent)).toBe(true);
    expect(isTaskEvent({ type: 'background_task_progress', taskId: 'x', message: '' } as CoreEvent)).toBe(true);
  });

  it('classifies agent lifecycle events', () => {
    expect(isAgentEvent({ type: 'subagent_spawned', agentId: 'x' } as CoreEvent)).toBe(true);
    expect(isAgentEvent({ type: 'subagent_completed', agentId: 'x', outcome: 'completed' } as CoreEvent)).toBe(true);
    expect(isAgentEvent({ type: 'run_start' } as CoreEvent)).toBe(false);
  });

  it('classifies diagnostic events', () => {
    expect(isDiagnosticEvent({ type: 'usage', turn: {} as any, cumulative: {} as any, totalCost: 0 } as CoreEvent)).toBe(true);
    expect(isDiagnosticEvent({ type: 'status', message: '' } as CoreEvent)).toBe(true);
    expect(isDiagnosticEvent({ type: 'lint_error', toolName: '', output: '' } as CoreEvent)).toBe(true);
    expect(isDiagnosticEvent({ type: 'checkpoint_created', checkpointId: '', label: '', fileCount: 0 } as CoreEvent)).toBe(true);
    expect(isDiagnosticEvent({ type: 'tool_surface_changed', diagnostics: {} as any } as CoreEvent)).toBe(true);
    expect(isDiagnosticEvent({ type: 'runtime_recovery', result: {} as any, turnIndex: 0 } as CoreEvent)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// getEventFamily
// ---------------------------------------------------------------------------

describe('getEventFamily', () => {
  it('returns correct family for every known event type', () => {
    const expectedFamilies: Record<string, EventFamily> = {
      run_start: 'run',
      run_complete: 'run',
      run_error: 'run',
      run_interrupted: 'run',
      turn_start: 'turn',
      turn_complete: 'turn',
      content_delta: 'content',
      content_done: 'content',
      thinking_delta: 'content',
      tool_call_start: 'tool',
      tool_call_done: 'tool',
      tool_approval_request: 'tool',
      tool_approval_resolved: 'tool',
      background_task_spawned: 'task',
      background_task_progress: 'task',
      background_task_completed: 'task',
      background_task_failed: 'task',
      background_task_aborted: 'task',
      subagent_spawned: 'agent',
      subagent_completed: 'agent',
      usage: 'diagnostic',
      turn_diff: 'diagnostic',
      lint_error: 'diagnostic',
      compaction_start: 'diagnostic',
      compaction_done: 'diagnostic',
      plan_update: 'diagnostic',
      checkpoint_created: 'diagnostic',
      checkpoint_restored: 'diagnostic',
      status: 'diagnostic',
      error: 'diagnostic',
      runtime_recovery: 'diagnostic',
      tool_surface_changed: 'diagnostic',
    };

    for (const [type, family] of Object.entries(expectedFamilies)) {
      expect(getEventFamily({ type } as CoreEvent)).toBe(family);
    }
  });

  it('every ALL_EVENT_TYPES member has a family', () => {
    for (const type of ALL_EVENT_TYPES) {
      expect(getEventFamily({ type } as CoreEvent)).toBeDefined();
    }
  });
});

// ---------------------------------------------------------------------------
// Terminal events
// ---------------------------------------------------------------------------

describe('isTerminalEvent', () => {
  it('identifies run terminal events', () => {
    expect(isTerminalEvent({ type: 'run_complete', result: {} as any, outcome: 'completed' } as CoreEvent)).toBe(true);
    expect(isTerminalEvent({ type: 'run_error', error: new Error('x'), partial: false, outcome: 'failed' } as CoreEvent)).toBe(true);
    expect(isTerminalEvent({ type: 'run_interrupted', outcome: 'interrupted', turnIndex: 0 } as CoreEvent)).toBe(true);
  });

  it('identifies task terminal events', () => {
    expect(isTerminalEvent({ type: 'background_task_completed', taskId: '', label: '', result: '', elapsedMs: 0, outcome: 'completed' } as CoreEvent)).toBe(true);
    expect(isTerminalEvent({ type: 'background_task_failed', taskId: '', label: '', error: '', elapsedMs: 0, outcome: 'failed' } as CoreEvent)).toBe(true);
    expect(isTerminalEvent({ type: 'background_task_aborted', taskId: '', label: '', outcome: 'aborted' } as CoreEvent)).toBe(true);
  });

  it('identifies agent terminal events', () => {
    expect(isTerminalEvent({ type: 'subagent_completed', agentId: '', outcome: 'completed' } as CoreEvent)).toBe(true);
  });

  it('does NOT mark non-terminal events', () => {
    expect(isTerminalEvent({ type: 'run_start' } as CoreEvent)).toBe(false);
    expect(isTerminalEvent({ type: 'content_delta', text: '' } as CoreEvent)).toBe(false);
    expect(isTerminalEvent({ type: 'tool_call_start', toolName: '', args: {}, callId: '' } as CoreEvent)).toBe(false);
    expect(isTerminalEvent({ type: 'background_task_spawned', taskId: '', label: '' } as CoreEvent)).toBe(false);
    expect(isTerminalEvent({ type: 'subagent_spawned', agentId: '' } as CoreEvent)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// getEventOutcome
// ---------------------------------------------------------------------------

describe('getEventOutcome', () => {
  it('extracts outcome from terminal events', () => {
    expect(getEventOutcome({ type: 'run_complete', result: {} as any, outcome: 'completed' } as CoreEvent)).toBe('completed');
    expect(getEventOutcome({ type: 'run_error', error: new Error('x'), partial: false, outcome: 'failed' } as CoreEvent)).toBe('failed');
    expect(getEventOutcome({ type: 'run_interrupted', outcome: 'interrupted', turnIndex: 0 } as CoreEvent)).toBe('interrupted');
    expect(getEventOutcome({ type: 'background_task_completed', taskId: '', label: '', result: '', elapsedMs: 0, outcome: 'completed' } as CoreEvent)).toBe('completed');
    expect(getEventOutcome({ type: 'tool_approval_resolved', outcome: 'approved', requestId: '', toolName: '' } as CoreEvent)).toBe('approved');
  });

  it('returns undefined for non-terminal events', () => {
    expect(getEventOutcome({ type: 'run_start' } as CoreEvent)).toBeUndefined();
    expect(getEventOutcome({ type: 'content_delta', text: '' } as CoreEvent)).toBeUndefined();
    expect(getEventOutcome({ type: 'status', message: '' } as CoreEvent)).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/runtimeProtocol.test.ts --no-coverage`
Expected: FAIL -- module `../runtimeProtocol` does not exist.

- [ ] **Step 3: Implement runtimeProtocol.ts**

Create `src/runtimeProtocol.ts`:

```typescript
/**
 * Runtime Event Protocol (Feature #81)
 *
 * Authoritative protocol definitions for runtime lifecycle events:
 * - Event family groupings (run, turn, content, tool, task, agent, diagnostic)
 * - Shared outcome types (RunOutcome, TurnOutcome, TaskOutcome, ApprovalOutcome)
 * - Classification helpers (isRunEvent, isTerminalEvent, getEventFamily, etc.)
 *
 * This module is pure types + pure functions. No side effects, no singletons.
 * It does NOT re-export event interfaces -- those remain in events.ts.
 */

import type { CoreEvent } from './events';
import type {
  RunStartEvent,
  RunCompleteEvent,
  RunErrorEvent,
  RunInterruptedEvent,
  TurnStartEvent,
  TurnCompleteEvent,
  ContentDeltaEvent,
  ContentDoneEvent,
  ThinkingDeltaEvent,
  ToolCallStartEvent,
  ToolCallDoneEvent,
  ToolApprovalRequestEvent,
  ToolApprovalResolvedEvent,
  BackgroundTaskSpawnedEvent,
  BackgroundTaskProgressEvent,
  BackgroundTaskCompletedEvent,
  BackgroundTaskFailedEvent,
  BackgroundTaskAbortedEvent,
  SubagentSpawnedEvent,
  SubagentCompletedEvent,
  UsageEvent,
  TurnDiffEvent,
  LintErrorEvent,
  CompactionStartEvent,
  CompactionDoneEvent,
  PlanUpdateEvent,
  CheckpointCreatedEvent,
  CheckpointRestoredEvent,
  StatusEvent,
  ErrorEvent,
  RuntimeRecoveryEvent,
  ToolSurfaceChangedEvent,
} from './events';

// ---------------------------------------------------------------------------
// Outcome types
// ---------------------------------------------------------------------------

/** How a run ended. */
export type RunOutcome = 'completed' | 'failed' | 'interrupted' | 'partial';

/** How a turn ended. */
export type TurnOutcome = 'completed' | 'tool_followup' | 'recovery';

/** How a task ended. */
export type TaskOutcome = 'completed' | 'failed' | 'aborted' | 'timed_out';

/** How an approval resolved. */
export type ApprovalOutcome = 'approved' | 'denied' | 'expired' | 'auto_approved';

// ---------------------------------------------------------------------------
// Event families
// ---------------------------------------------------------------------------

export type EventFamily = 'run' | 'turn' | 'content' | 'tool' | 'task' | 'agent' | 'diagnostic';

export type RunLifecycleEvent = RunStartEvent | RunCompleteEvent | RunErrorEvent | RunInterruptedEvent;
export type TurnLifecycleEvent = TurnStartEvent | TurnCompleteEvent;
export type ContentStreamEvent = ContentDeltaEvent | ContentDoneEvent | ThinkingDeltaEvent;
export type ToolLifecycleEvent = ToolCallStartEvent | ToolCallDoneEvent | ToolApprovalRequestEvent | ToolApprovalResolvedEvent;
export type TaskLifecycleEvent = BackgroundTaskSpawnedEvent | BackgroundTaskProgressEvent | BackgroundTaskCompletedEvent | BackgroundTaskFailedEvent | BackgroundTaskAbortedEvent;
export type AgentLifecycleEvent = SubagentSpawnedEvent | SubagentCompletedEvent;
export type DiagnosticEvent = UsageEvent | TurnDiffEvent | LintErrorEvent | CompactionStartEvent | CompactionDoneEvent | PlanUpdateEvent | CheckpointCreatedEvent | CheckpointRestoredEvent | StatusEvent | ErrorEvent | RuntimeRecoveryEvent | ToolSurfaceChangedEvent;

// ---------------------------------------------------------------------------
// Complete event type registry
// ---------------------------------------------------------------------------

const RUN_TYPES = new Set(['run_start', 'run_complete', 'run_error', 'run_interrupted']);
const TURN_TYPES = new Set(['turn_start', 'turn_complete']);
const CONTENT_TYPES = new Set(['content_delta', 'content_done', 'thinking_delta']);
const TOOL_TYPES = new Set(['tool_call_start', 'tool_call_done', 'tool_approval_request', 'tool_approval_resolved']);
const TASK_TYPES = new Set(['background_task_spawned', 'background_task_progress', 'background_task_completed', 'background_task_failed', 'background_task_aborted']);
const AGENT_TYPES = new Set(['subagent_spawned', 'subagent_completed']);
const DIAGNOSTIC_TYPES = new Set([
  'usage', 'turn_diff', 'lint_error', 'compaction_start', 'compaction_done',
  'plan_update', 'checkpoint_created', 'checkpoint_restored', 'status', 'error',
  'runtime_recovery', 'tool_surface_changed',
]);

const TERMINAL_TYPES = new Set([
  'run_complete', 'run_error', 'run_interrupted',
  'background_task_completed', 'background_task_failed', 'background_task_aborted',
  'subagent_completed',
]);

/** All known event type strings. */
export const ALL_EVENT_TYPES: ReadonlyArray<string> = [
  ...RUN_TYPES, ...TURN_TYPES, ...CONTENT_TYPES, ...TOOL_TYPES,
  ...TASK_TYPES, ...AGENT_TYPES, ...DIAGNOSTIC_TYPES,
];

// ---------------------------------------------------------------------------
// Family classification helpers
// ---------------------------------------------------------------------------

export function isRunEvent(e: CoreEvent): e is RunLifecycleEvent {
  return RUN_TYPES.has(e.type);
}

export function isTurnEvent(e: CoreEvent): e is TurnLifecycleEvent {
  return TURN_TYPES.has(e.type);
}

export function isContentEvent(e: CoreEvent): e is ContentStreamEvent {
  return CONTENT_TYPES.has(e.type);
}

export function isToolEvent(e: CoreEvent): e is ToolLifecycleEvent {
  return TOOL_TYPES.has(e.type);
}

export function isTaskEvent(e: CoreEvent): e is TaskLifecycleEvent {
  return TASK_TYPES.has(e.type);
}

export function isAgentEvent(e: CoreEvent): e is AgentLifecycleEvent {
  return AGENT_TYPES.has(e.type);
}

export function isDiagnosticEvent(e: CoreEvent): e is DiagnosticEvent {
  return DIAGNOSTIC_TYPES.has(e.type);
}

export function isTerminalEvent(e: CoreEvent): boolean {
  return TERMINAL_TYPES.has(e.type);
}

export function getEventFamily(e: CoreEvent): EventFamily {
  if (RUN_TYPES.has(e.type)) return 'run';
  if (TURN_TYPES.has(e.type)) return 'turn';
  if (CONTENT_TYPES.has(e.type)) return 'content';
  if (TOOL_TYPES.has(e.type)) return 'tool';
  if (TASK_TYPES.has(e.type)) return 'task';
  if (AGENT_TYPES.has(e.type)) return 'agent';
  return 'diagnostic';
}

// ---------------------------------------------------------------------------
// Outcome extraction
// ---------------------------------------------------------------------------

/**
 * Extract the outcome from a terminal event.
 * Returns undefined for non-terminal / non-outcome events.
 */
export function getEventOutcome(e: CoreEvent): string | undefined {
  if ('outcome' in e && typeof (e as Record<string, unknown>).outcome === 'string') {
    return (e as Record<string, unknown>).outcome as string;
  }
  return undefined;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/runtimeProtocol.test.ts --no-coverage`
Expected: All tests PASS. (Tests will fail at this point because events.ts doesn't export the new event interfaces yet -- that's Task 2. We need to add the new event interfaces first.)

**Note:** This step will actually fail because `events.ts` doesn't export `RunInterruptedEvent`, `ToolApprovalResolvedEvent`, `SubagentSpawnedEvent`, `SubagentCompletedEvent` yet. That's fine -- Task 2 adds those. Run the test to confirm the failure is specifically about missing types, not logic errors.

- [ ] **Step 5: Commit the protocol module (will have compile errors until Task 2)**

Hold commit until Task 2 completes -- the two tasks form one atomic unit.

---

### Task 2: New Event Interfaces and Updated CoreEvent Union

**Files:**
- Modify: `src/events.ts` (add new event interfaces, update CoreEvent union, add outcome fields)

This task adds the 4 new event interfaces and adds `outcome` fields to existing terminal events.

- [ ] **Step 1: Add outcome fields to existing terminal events and add new event interfaces**

In `src/events.ts`, add the outcome import and modify existing interfaces:

After the existing imports at the top of `src/events.ts`, add:

```typescript
import type { RunOutcome, TurnOutcome, TaskOutcome, ApprovalOutcome } from './runtimeProtocol';
```

Then modify the following existing interfaces (add `outcome` field):

For `RunCompleteEvent` -- add `outcome?: RunOutcome;` field:

```typescript
/** Run lifecycle: an agent run has completed successfully. */
export interface RunCompleteEvent {
  type: 'run_complete';
  result: AgentRunResult;
  outcome?: RunOutcome;
}
```

For `RunErrorEvent` -- add `outcome?: RunOutcome;` field:

```typescript
/** Run lifecycle: an agent run ended with an error. */
export interface RunErrorEvent {
  type: 'run_error';
  error: Error;
  partial: boolean;
  outcome?: RunOutcome;
}
```

For `TurnCompleteEvent` -- add `outcome?: TurnOutcome;` field:

```typescript
/** Turn lifecycle: a turn has completed. */
export interface TurnCompleteEvent {
  type: 'turn_complete';
  turnIndex: number;
  output: string;
  usage: LLMUsage;
  outcome?: TurnOutcome;
}
```

For `BackgroundTaskCompletedEvent` -- add `outcome?: TaskOutcome;` field:

```typescript
export interface BackgroundTaskCompletedEvent {
  type: 'background_task_completed';
  taskId: string;
  label: string;
  result: string;
  elapsedMs: number;
  outcome?: TaskOutcome;
}
```

For `BackgroundTaskFailedEvent` -- add `outcome?: TaskOutcome;` field:

```typescript
export interface BackgroundTaskFailedEvent {
  type: 'background_task_failed';
  taskId: string;
  label: string;
  error: string;
  elapsedMs: number;
  outcome?: TaskOutcome;
}
```

For `BackgroundTaskAbortedEvent` -- add `outcome?: TaskOutcome;` field:

```typescript
export interface BackgroundTaskAbortedEvent {
  type: 'background_task_aborted';
  taskId: string;
  label: string;
  reason?: string;
  outcome?: TaskOutcome;
}
```

Now add the 4 new event interfaces. Place them after the existing `BackgroundTaskAbortedEvent` interface:

```typescript
// ---------------------------------------------------------------------------
// New Lifecycle Events (Feature 81)
// ---------------------------------------------------------------------------

/** Run lifecycle: an agent run was interrupted (abort/Ctrl+C). */
export interface RunInterruptedEvent {
  type: 'run_interrupted';
  outcome: 'interrupted';
  reason?: string;
  turnIndex: number;
}

/** Tool lifecycle: an approval decision was made. */
export interface ToolApprovalResolvedEvent {
  type: 'tool_approval_resolved';
  outcome: ApprovalOutcome;
  requestId: string;
  toolName: string;
  reason?: string;
}

/** Agent lifecycle: a sub-agent was spawned. */
export interface SubagentSpawnedEvent {
  type: 'subagent_spawned';
  agentId: string;
  agentType?: string;
  parentAgentId?: string;
}

/** Agent lifecycle: a sub-agent completed its work. */
export interface SubagentCompletedEvent {
  type: 'subagent_completed';
  agentId: string;
  outcome: import('./runtimeProtocol').TaskOutcome;
  result?: string;
}
```

- [ ] **Step 2: Update the CoreEvent union type**

In `src/events.ts`, update the `CoreEvent` type to include the 4 new events:

```typescript
export type CoreEvent =
  | TurnStartEvent
  | TurnCompleteEvent
  | ContentDeltaEvent
  | ContentDoneEvent
  | ThinkingDeltaEvent
  | ToolCallStartEvent
  | ToolCallDoneEvent
  | ToolApprovalRequestEvent
  | ToolApprovalResolvedEvent       // NEW
  | PlanUpdateEvent
  | CompactionStartEvent
  | CompactionDoneEvent
  | UsageEvent
  | TurnDiffEvent
  | LintErrorEvent
  | RunStartEvent
  | RunCompleteEvent
  | RunErrorEvent
  | RunInterruptedEvent              // NEW
  | StatusEvent
  | ErrorEvent
  | CheckpointCreatedEvent
  | CheckpointRestoredEvent
  | BackgroundTaskSpawnedEvent
  | BackgroundTaskProgressEvent
  | BackgroundTaskCompletedEvent
  | BackgroundTaskFailedEvent
  | BackgroundTaskAbortedEvent
  | RuntimeRecoveryEvent
  | ToolSurfaceChangedEvent
  | SubagentSpawnedEvent             // NEW
  | SubagentCompletedEvent;          // NEW
```

- [ ] **Step 3: Run build to verify no compile errors**

Run: `npm run build`
Expected: 0 errors.

- [ ] **Step 4: Run Task 1 tests to verify they pass now**

Run: `npx jest src/__tests__/runtimeProtocol.test.ts --no-coverage`
Expected: All tests PASS.

- [ ] **Step 5: Run existing events tests to verify no regressions**

Run: `npx jest src/__tests__/events.test.ts --no-coverage`
Expected: All existing tests still PASS (outcome fields are optional, new events don't break anything).

- [ ] **Step 6: Commit**

```bash
git add src/runtimeProtocol.ts src/__tests__/runtimeProtocol.test.ts src/events.ts
git commit -m "feat(81): add runtime protocol types, event families, outcome types, and new event interfaces"
```

---

### Task 3: Emitter Scope API

**Files:**
- Modify: `src/events.ts` (add scope methods to CoreEventEmitter, update emit)
- Modify: `src/__tests__/events.test.ts` (add scope API tests)

- [ ] **Step 1: Write failing tests for scope API**

Add to the end of `src/__tests__/events.test.ts`:

```typescript
// ---------------------------------------------------------------------------
// Scope API (Feature #81)
// ---------------------------------------------------------------------------

describe('CoreEventEmitter scope API', () => {
  let emitter: CoreEventEmitter;
  let received: CoreEventEnvelope[];

  beforeEach(() => {
    emitter = new CoreEventEmitter();
    received = [];
    emitter.on((env) => received.push(env));
  });

  it('setScope merges fields into envelope', () => {
    emitter.setScope({ runId: 'run_1', turnIndex: 0 });
    emitter.emit({ type: 'content_delta', text: 'hi' });

    expect(received[0].runId).toBe('run_1');
    expect(received[0].turnIndex).toBe(0);
    expect(received[0].taskId).toBeUndefined();
    expect(received[0].childAgentId).toBeUndefined();
  });

  it('setScope merges incrementally (does not clear unset fields)', () => {
    emitter.setScope({ runId: 'run_1' });
    emitter.setScope({ turnIndex: 2 });
    emitter.emit({ type: 'content_done' });

    expect(received[0].runId).toBe('run_1');
    expect(received[0].turnIndex).toBe(2);
  });

  it('clearScope resets all scope fields', () => {
    emitter.setScope({ runId: 'run_1', turnIndex: 3, taskId: 'task_1' });
    emitter.clearScope();
    emitter.emit({ type: 'status', message: 'test' });

    expect(received[0].runId).toBeUndefined();
    expect(received[0].turnIndex).toBeUndefined();
    expect(received[0].taskId).toBeUndefined();
  });

  it('getScope returns current scope as readonly', () => {
    emitter.setScope({ runId: 'run_x', childAgentId: 'agent_1' });
    const scope = emitter.getScope();

    expect(scope.runId).toBe('run_x');
    expect(scope.childAgentId).toBe('agent_1');
    expect(scope.turnIndex).toBeUndefined();
  });

  it('emit scopeOverride takes precedence over scope', () => {
    emitter.setScope({ runId: 'run_1', turnIndex: 0 });
    emitter.emit({ type: 'content_delta', text: '' }, { turnIndex: 5 });

    expect(received[0].runId).toBe('run_1');    // from scope
    expect(received[0].turnIndex).toBe(5);       // from override
  });

  it('emit scopeOverride with taskId for background task events', () => {
    emitter.setScope({ runId: 'run_1' });
    emitter.emit(
      { type: 'background_task_spawned', taskId: 't1', label: 'test' },
      { taskId: 't1' },
    );

    expect(received[0].runId).toBe('run_1');
    expect(received[0].taskId).toBe('t1');
  });

  it('scope does not affect correlationId (separate mechanism)', () => {
    emitter.setCorrelationId('req_abc');
    emitter.setScope({ runId: 'run_1' });
    emitter.emit({ type: 'run_start' });

    expect(received[0].correlationId).toBe('req_abc');
    expect(received[0].runId).toBe('run_1');
  });

  it('backward compat: emit without scope works as before', () => {
    emitter.emit({ type: 'status', message: 'hello' });

    expect(received[0].runId).toBeUndefined();
    expect(received[0].turnIndex).toBeUndefined();
    expect(received[0].event.type).toBe('status');
    expect(received[0].seq).toBe(0);
    expect(received[0].timestamp).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/events.test.ts --no-coverage`
Expected: FAIL -- `setScope`, `clearScope`, `getScope` do not exist; `emit` does not accept second argument; envelope has no `runId`/`turnIndex`/`taskId`/`childAgentId` fields.

- [ ] **Step 3: Add EventScope type and scope methods to CoreEventEmitter**

In `src/events.ts`, add the `EventScope` type right before the `CoreEventEmitter` class:

```typescript
/**
 * Scope context for auto-populating envelope correlation fields.
 * Set via CoreEventEmitter.setScope(), merged into every emitted envelope.
 */
export interface EventScope {
  runId?: string;
  turnIndex?: number;
  taskId?: string;
  childAgentId?: string;
}
```

Then update the `CoreEventEnvelope` interface to add the new optional fields:

```typescript
export interface CoreEventEnvelope {
  seq: number;
  timestamp: number;
  correlationId: string;
  event: CoreEvent;
  /** Unique ID for this runAgent() invocation. */
  runId?: string;
  /** 0-based turn index within the run. */
  turnIndex?: number;
  /** Background task or session task ID. */
  taskId?: string;
  /** Sub-agent or team member ID. */
  childAgentId?: string;
}
```

Then update the `CoreEventEmitter` class. Add these fields and methods:

Add a private scope field:

```typescript
private scope: EventScope = {};
```

Add scope methods after the `setCorrelationId` method:

```typescript
/**
 * Merge scope fields. Unset fields in the argument are left unchanged.
 */
setScope(scope: Partial<EventScope>): void {
  if (scope.runId !== undefined) this.scope.runId = scope.runId;
  if (scope.turnIndex !== undefined) this.scope.turnIndex = scope.turnIndex;
  if (scope.taskId !== undefined) this.scope.taskId = scope.taskId;
  if (scope.childAgentId !== undefined) this.scope.childAgentId = scope.childAgentId;
}

/**
 * Reset all scope fields to undefined.
 */
clearScope(): void {
  this.scope = {};
}

/**
 * Return a read-only snapshot of the current scope.
 */
getScope(): Readonly<EventScope> {
  return { ...this.scope };
}
```

Update the `emit` method signature to accept an optional scope override, and merge scope into envelope:

```typescript
emit(event: CoreEvent, scopeOverride?: Partial<EventScope>): void {
  const mergedScope = scopeOverride
    ? { ...this.scope, ...scopeOverride }
    : this.scope;

  const envelope: CoreEventEnvelope = {
    seq: this.seq++,
    timestamp: Date.now(),
    correlationId: this.correlationId,
    event,
    runId: mergedScope.runId,
    turnIndex: mergedScope.turnIndex,
    taskId: mergedScope.taskId,
    childAgentId: mergedScope.childAgentId,
  };

  // Deliver to global handlers
  for (const handler of this.handlers) {
    try {
      handler(envelope);
    } catch (err) {
      this.log().error('Error in global CoreEvent handler', {
        eventType: event.type,
        error: String(err),
      });
    }
  }

  // Deliver to type-specific handlers
  const typed = this.typedHandlers.get(event.type);
  if (typed) {
    for (const handler of typed) {
      try {
        handler(envelope);
      } catch (err) {
        this.log().error('Error in typed CoreEvent handler', {
          eventType: event.type,
          error: String(err),
        });
      }
    }
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/events.test.ts --no-coverage`
Expected: All tests PASS (old + new).

- [ ] **Step 5: Run build to verify no compile errors**

Run: `npm run build`
Expected: 0 errors.

- [ ] **Step 6: Commit**

```bash
git add src/events.ts src/__tests__/events.test.ts
git commit -m "feat(81): add scope API to CoreEventEmitter for envelope correlation"
```

---

### Task 4: Runner and Turn Loop Scope Integration

**Files:**
- Modify: `src/runner.ts` (generate runId, set scope, emit new events)
- Modify: `src/runtimeController.ts` (emit run_interrupted on abort)
- Modify: `src/__tests__/runner.test.ts` (add correlation tests)

This task wires the scope context into the runner and controller so all events within a run carry `runId` and `turnIndex`.

- [ ] **Step 1: Write failing tests for runId and turnIndex correlation**

Add to `src/__tests__/runner.test.ts`. Adapt the test setup to match the existing mock patterns already in that file (mock provider, mock agent). The key assertions:

```typescript
describe('Event correlation (Feature #81)', () => {
  it('emitter scope has runId set during a run', async () => {
    const { CoreEventEmitter } = await import('../events');
    const emitter = new CoreEventEmitter();
    const envelopes: any[] = [];
    emitter.on((env) => envelopes.push(env));

    // Construct a minimal agent + mock provider using the existing
    // test helpers in this file. Pass `emitter` in RunOptions.
    // Run a single-turn agent that returns text (no tool calls).
    //
    // After the run:
    // 1. Every envelope has a non-empty `runId` matching /^run_/
    // 2. All envelopes share the same runId value
    // 3. After the run completes, emitter.getScope() is empty (cleared)
    const runIds = envelopes.map((e) => e.runId).filter(Boolean);
    expect(runIds.length).toBeGreaterThan(0);
    expect(new Set(runIds).size).toBe(1); // all same runId
    expect(runIds[0]).toMatch(/^run_/);
    expect(emitter.getScope().runId).toBeUndefined(); // cleared after run
  });
});
```

**Implementer:** Use the existing mock provider/agent pattern in `runner.test.ts`. The critical piece is passing `emitter` in RunOptions so the runner can call `setScope`/`clearScope`.

- [ ] **Step 2: Add runId generation and scope setting to runner.ts**

In `src/runner.ts`, locate the `runAgent()` function. Near the top of the function body (after the `emitEvent` helper is defined), add:

```typescript
// Generate a unique run ID for event correlation (Feature 81)
const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
```

Find where `emitEvent` is defined and used. After the emitEvent function definition, if the function receives a `CoreEventEmitter` (via options or hooks), set the scope:

```typescript
// If we have access to a CoreEventEmitter (via event bridge), set scope
// The emitter is accessed via the event bridge's internal reference.
// For now, we inject runId into emitEvent wrapper.
```

The simplest integration: wherever `emitEvent` calls `options.onEvent?.(event)`, also set the scope on the emitter if available. Since `runner.ts` currently uses `AgentStreamEvent`, the cleanest approach is:

1. Accept an optional `CoreEventEmitter` in `RunOptions` (or detect it from the event bridge)
2. If present, call `emitter.setScope({ runId })` at run start
3. Update `emitter.setScope({ turnIndex })` at each turn start
4. Call `emitter.clearScope()` at run end

Look for the existing pattern where `emitEvent` is constructed (around line 829-842 based on the grep). The emitter instance flows through the event bridge. The runner needs to accept it as a new optional field on `RunOptions`:

In `src/types.ts`, add to `RunOptions`:

```typescript
/**
 * Optional CoreEventEmitter for enriched event correlation (Feature 81).
 * When provided, the runner sets scope (runId, turnIndex) on the emitter.
 */
emitter?: import('./events').CoreEventEmitter;
```

Then in `runner.ts` `runAgent()`:

```typescript
// At run start, after emitEvent is ready:
const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
if (options.emitter) {
  options.emitter.setScope({ runId });
}

// At each turn start (in the turn loop, where turnIndex is incremented):
if (options.emitter) {
  options.emitter.setScope({ turnIndex });
}

// In the finally block at run end:
if (options.emitter) {
  options.emitter.clearScope();
}
```

- [ ] **Step 3: Emit run_interrupted in runtimeController.ts**

In `src/runtimeController.ts`, in the `_interrupt()` method, add the new `run_interrupted` event after the existing `runtime_recovery` emit:

```typescript
this._emitter.emit({
  type: 'run_interrupted',
  outcome: 'interrupted',
  reason: 'user_abort',
  turnIndex: -1,  // unknown at interrupt time
});
```

- [ ] **Step 4: Wire emitter from RuntimeController to RunOptions**

In `src/runtimeController.ts`, in `_startRun()`, add the emitter to runOptions:

```typescript
const runOptions: RunOptions = {
  maxTurns: this._maxTurns,
  stream: true,
  session: this._session,
  hooks: bridge.hooks,
  onEvent: bridge.onEvent,
  signal: abortController.signal,
  emitter: this._emitter,   // NEW: for scope correlation
  ...options,
};
```

- [ ] **Step 5: Add outcome fields to existing emit sites in runtimeController.ts**

In `_startRun()`, update the existing `run_complete` and `run_error` emissions:

```typescript
// In the .then() handler:
if (result.error) {
  this._emitter.emit({
    type: 'run_error',
    error: result.error,
    partial: result.success,
    outcome: result.success ? 'partial' : 'failed',
  });
} else {
  this._emitter.emit({
    type: 'run_complete',
    result,
    outcome: 'completed',
  });
}

// In the .catch() handler:
this._emitter.emit({ type: 'run_error', error, partial: false, outcome: 'failed' });
```

- [ ] **Step 6: Run build and tests**

Run: `npm run build && npx jest src/__tests__/runner.test.ts src/__tests__/events.test.ts src/__tests__/runtimeProtocol.test.ts src/__tests__/runtimeController.test.ts --no-coverage`
Expected: All PASS.

- [ ] **Step 7: Commit**

```bash
git add src/runner.ts src/runtimeController.ts src/types.ts src/__tests__/runner.test.ts
git commit -m "feat(81): wire runId and turnIndex scope into runner and controller"
```

---

### Task 5: Deprecate AgentStreamEvent and Export Public API

**Files:**
- Modify: `src/types.ts` (add @deprecated JSDoc)
- Modify: `src/index.ts` (export runtimeProtocol public API)

- [ ] **Step 1: Add @deprecated to AgentStreamEvent and AgentStreamEventType**

In `src/types.ts`, add deprecation notices:

```typescript
/**
 * Agent stream event types
 *
 * @deprecated Use CoreEvent from events.ts instead.
 * Retained for backward compatibility with the event bridge.
 */
export enum AgentStreamEventType {
```

```typescript
/**
 * Agent stream event
 *
 * @deprecated Use CoreEvent from events.ts instead.
 * The event bridge in events.ts translates these to typed CoreEvent.
 */
export interface AgentStreamEvent {
```

- [ ] **Step 2: Export runtimeProtocol from index.ts**

In `src/index.ts`, add the runtimeProtocol exports. Find the events export section and add nearby:

```typescript
// Runtime protocol (Feature 81)
export {
  getEventFamily,
  getEventOutcome,
  isRunEvent,
  isTurnEvent,
  isContentEvent,
  isToolEvent,
  isTaskEvent,
  isAgentEvent,
  isDiagnosticEvent,
  isTerminalEvent,
  ALL_EVENT_TYPES,
} from './runtimeProtocol';
export type {
  EventFamily,
  RunOutcome,
  TurnOutcome,
  TaskOutcome,
  ApprovalOutcome,
  RunLifecycleEvent,
  TurnLifecycleEvent,
  ContentStreamEvent,
  ToolLifecycleEvent,
  TaskLifecycleEvent,
  AgentLifecycleEvent,
  DiagnosticEvent,
} from './runtimeProtocol';
```

Also export the new event interfaces and EventScope from events.ts:

```typescript
export type {
  RunInterruptedEvent,
  ToolApprovalResolvedEvent,
  SubagentSpawnedEvent,
  SubagentCompletedEvent,
  EventScope,
} from './events';
```

- [ ] **Step 3: Run build and lint**

Run: `npm run build && npm run lint`
Expected: 0 errors.

- [ ] **Step 4: Commit**

```bash
git add src/types.ts src/index.ts
git commit -m "feat(81): deprecate AgentStreamEvent, export runtime protocol API"
```

---

### Task 6: Update Feature Tracking and Spec

**Files:**
- Modify: `.codebuddy/feature_list.json` (update passes, test_files)
- Modify: `.codebuddy/progress.md` (append status entry)
- Modify: `docs/specs/81.md` (update status to DONE)

- [ ] **Step 1: Update feature_list.json**

Set `passes: true` for feature 81, add test_files:

```json
{
  "id": 81,
  "passes": true,
  "test_files": ["src/__tests__/runtimeProtocol.test.ts", "src/__tests__/events.test.ts", "src/__tests__/runner.test.ts"]
}
```

- [ ] **Step 2: Append progress entry**

Append to `.codebuddy/progress.md`:

```
[2026-04-10 XX:XX] Task ID: 81 - Runtime Event Protocol Normalization - Status: DONE
  - Created src/runtimeProtocol.ts: event families, outcome types, classification helpers
  - Enriched CoreEventEnvelope with runId, turnIndex, taskId, childAgentId
  - Added scope API to CoreEventEmitter (setScope/clearScope/getScope)
  - New events: RunInterruptedEvent, ToolApprovalResolvedEvent, SubagentSpawnedEvent, SubagentCompletedEvent
  - Outcome fields added to existing terminal events
  - Runner/controller wired with runId and turnIndex scope
  - AgentStreamEvent and AgentStreamEventType marked @deprecated
  - Exported full protocol API from index.ts
```

- [ ] **Step 3: Update spec status**

Change status line in `docs/specs/81.md` from `SPEC` to `DONE`.

- [ ] **Step 4: Run full affected test suite**

Run: `npx jest src/__tests__/runtimeProtocol.test.ts src/__tests__/events.test.ts src/__tests__/runner.test.ts src/__tests__/runtimeController.test.ts --no-coverage`
Expected: All PASS.

- [ ] **Step 5: Commit**

```bash
git add .codebuddy/feature_list.json .codebuddy/progress.md docs/specs/81.md
git commit -m "docs(81): mark runtime event protocol normalization as complete"
```
