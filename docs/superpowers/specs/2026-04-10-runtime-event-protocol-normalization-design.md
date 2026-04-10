# Feature 81: Runtime Event Protocol Normalization -- Design

> Status: DESIGN
> Feature: 81
> Dependencies: 10, 11, 12, 21, 22, 23, 43, 44, 74, 75
> Priority: 2 (Architectural hardening)

---

## 1. Problem

agent-core has 27+ typed CoreEvent types in a flat discriminated union. This was the right first step (Feature 10), but as runtime subsystems grew (tasks, background work, teams, sub-agents, resilience, tool surface), the protocol lacks:

1. **Lifecycle correlation** -- the envelope carries only a single `correlationId` (submission-scoped). There is no run ID, turn index, task ID, or child-agent ID on the envelope, so consumers cannot reconstruct runtime state without internal knowledge.
2. **Semantic grouping** -- all 27 event types live in one flat union. Adapters and SDK consumers cannot switch on lifecycle families (run, turn, tool, task, agent) without manual type-string matching.
3. **Outcome normalization** -- terminal events have inconsistent shapes. `run_complete` vs `run_error` carry different fields. Background tasks, approvals, and sub-agents each invent slightly different completion semantics.
4. **Missing lifecycle signals** -- no explicit `run_interrupted` event (abort/Ctrl+C is silent), no explicit `tool_approval_resolved` event (approval outcome is inferred by adapters).
5. **Dual event systems** -- `AgentStreamEvent` (untyped bag) and `CoreEvent` (typed union) coexist with a bridge layer. New code should target CoreEvent directly.

## 2. Objective

Normalize the runtime event protocol so that consumers (CLI, HTTP/SSE, headless, daemon, SDK, React/TUI) get:

- Deterministic lifecycle correlation via enriched envelopes
- Semantic event families with runtime discriminant helpers
- Shared outcome types across all runtime families
- Explicit lifecycle signals for all terminal states
- A clear deprecation path for AgentStreamEvent

## 3. Design

### 3.1 Enriched Envelope

`CoreEventEnvelope` gains optional flat fields for lifecycle correlation:

```typescript
interface CoreEventEnvelope {
  // Existing fields (unchanged)
  seq: number;
  timestamp: number;
  correlationId: string;       // submission ID
  event: CoreEvent;

  // New correlation fields
  runId?: string;              // unique per runAgent() invocation
  turnIndex?: number;          // 0-based turn within a run
  taskId?: string;             // background task or session task ID
  childAgentId?: string;       // sub-agent or team member ID
}
```

**Rules:**
- `runId`: generated at runAgent() entry (e.g., `run_${Date.now()}_${randomSuffix}`), carried by all events within that run.
- `turnIndex`: set/incremented by the turn loop, carried by turn-scoped events (turn_start, content_delta, tool_call_start, etc.).
- `taskId`: set by BackgroundTaskManager and TaskManager, carried by task lifecycle events.
- `childAgentId`: set by SubAgentManager and TeamManager, carried by child-agent events.
- All fields are optional. Unsolicited events (background task completing after run ends) may have no runId.

### 3.2 Emitter Scope API

`CoreEventEmitter` gains a scope context that auto-populates envelope fields:

```typescript
interface EventScope {
  runId?: string;
  turnIndex?: number;
  taskId?: string;
  childAgentId?: string;
}

class CoreEventEmitter {
  setScope(scope: Partial<EventScope>): void;
  clearScope(): void;
  getScope(): Readonly<EventScope>;
  
  // emit() merges current scope into envelope
  emit(event: CoreEvent, scopeOverride?: Partial<EventScope>): void;
}
```

- `setScope()` merges fields (does not replace the entire scope).
- `clearScope()` resets all scope fields.
- `emit()` merges scope into envelope. Per-emit `scopeOverride` takes precedence over scope.
- This is backward compatible: existing `emit(event)` calls work unchanged (scope fields default to undefined).

### 3.3 Event Families

Group events into 7 semantic families. Each family is a TypeScript union type. The existing `CoreEvent` union remains as the super-union.

| Family | Type Alias | Event Types |
|--------|-----------|-------------|
| Run | `RunLifecycleEvent` | `run_start`, `run_complete`, `run_error`, `run_interrupted` (new) |
| Turn | `TurnLifecycleEvent` | `turn_start`, `turn_complete` |
| Content | `ContentStreamEvent` | `content_delta`, `content_done`, `thinking_delta` |
| Tool | `ToolLifecycleEvent` | `tool_call_start`, `tool_call_done`, `tool_approval_request`, `tool_approval_resolved` (new) |
| Task | `TaskLifecycleEvent` | `background_task_spawned`, `background_task_progress`, `background_task_completed`, `background_task_failed`, `background_task_aborted` |
| Agent | `AgentLifecycleEvent` | Two new CoreEvent types promoted from AgentStreamEventType: `subagent_spawned`, `subagent_completed` |
| Diagnostic | `DiagnosticEvent` | `usage`, `turn_diff`, `lint_error`, `compaction_start`, `compaction_done`, `plan_update`, `checkpoint_created`, `checkpoint_restored`, `status`, `error`, `runtime_recovery`, `tool_surface_changed` |

**Runtime discriminant helpers:**

```typescript
function isRunEvent(e: CoreEvent): e is RunLifecycleEvent;
function isTurnEvent(e: CoreEvent): e is TurnLifecycleEvent;
function isContentEvent(e: CoreEvent): e is ContentStreamEvent;
function isToolEvent(e: CoreEvent): e is ToolLifecycleEvent;
function isTaskEvent(e: CoreEvent): e is TaskLifecycleEvent;
function isAgentEvent(e: CoreEvent): e is AgentLifecycleEvent;
function isDiagnosticEvent(e: CoreEvent): e is DiagnosticEvent;
function isTerminalEvent(e: CoreEvent): boolean;
function getEventFamily(e: CoreEvent): EventFamily;
```

`EventFamily` is a string union: `'run' | 'turn' | 'content' | 'tool' | 'task' | 'agent' | 'diagnostic'`.

### 3.4 Shared Outcome Types

Normalize terminal states across all runtime families:

```typescript
type RunOutcome = 'completed' | 'failed' | 'interrupted' | 'partial';
type TurnOutcome = 'completed' | 'tool_followup' | 'recovery';
type TaskOutcome = 'completed' | 'failed' | 'aborted' | 'timed_out';
type ApprovalOutcome = 'approved' | 'denied' | 'expired' | 'auto_approved';
```

**Integration into events:**

- `RunCompleteEvent` gains `outcome: RunOutcome` (value: `'completed'` or `'partial'`)
- `RunErrorEvent` gains `outcome: RunOutcome` (value: `'failed'`)
- New `RunInterruptedEvent` has `outcome: 'interrupted'`, `reason?: string`
- `TurnCompleteEvent` gains `outcome: TurnOutcome`
- `BackgroundTaskCompletedEvent` gains `outcome: 'completed'`
- `BackgroundTaskFailedEvent` gains `outcome: 'failed'`
- `BackgroundTaskAbortedEvent` gains `outcome: 'aborted'`
- New `ToolApprovalResolvedEvent` has `outcome: ApprovalOutcome`, `requestId: string`, `toolName: string`

**Outcome helper:**

```typescript
function getEventOutcome(e: CoreEvent): string | undefined;
```

Returns the outcome field if the event is terminal, undefined otherwise.

### 3.5 New Events

Two new CoreEvent types fill lifecycle gaps:

**`RunInterruptedEvent`:**
```typescript
interface RunInterruptedEvent {
  type: 'run_interrupted';
  outcome: 'interrupted';
  reason?: string;      // 'user_abort' | 'signal' | 'timeout'
  turnIndex: number;    // which turn was interrupted
}
```

Emitted when AbortSignal fires during a run. Currently there is no distinct event for this -- the run just ends with `run_error` or silently.

**`ToolApprovalResolvedEvent`:**
```typescript
interface ToolApprovalResolvedEvent {
  type: 'tool_approval_resolved';
  outcome: ApprovalOutcome;
  requestId: string;
  toolName: string;
  reason?: string;
}
```

Emitted when an approval decision is made. Currently adapters track this internally. This makes it a first-class protocol fact.

**`SubagentSpawnedEvent` and `SubagentCompletedEvent`:**

Currently these exist only as `AgentStreamEventType` enum values (`subagent_spawn`, `subagent_complete`). They need promotion to full CoreEvent interfaces. The type strings use past-tense to match the pattern of other lifecycle events (e.g., `background_task_spawned`, `background_task_completed`):

```typescript
interface SubagentSpawnedEvent {
  type: 'subagent_spawned';    // maps from old subagent_spawn
  agentId: string;
  agentType?: string;
  parentAgentId?: string;
}

interface SubagentCompletedEvent {
  type: 'subagent_completed';  // maps from old subagent_complete
  agentId: string;
  outcome: TaskOutcome;        // reuses task outcome semantics
  result?: string;
}
```

The event bridge translates old `subagent_spawn` / `subagent_complete` AgentStreamEvents to these new CoreEvent types.

### 3.6 Module Structure

```
src/runtimeProtocol.ts     -- NEW: authoritative protocol definitions
                              - EventScope type
                              - EventFamily type  
                              - family union types (RunLifecycleEvent, etc.)
                              - outcome types (RunOutcome, TurnOutcome, etc.)
                              - family helpers (isRunEvent, isTerminalEvent, etc.)
                              - getEventFamily(), getEventOutcome()

src/events.ts              -- MODIFIED:
                              - CoreEventEmitter gains setScope/clearScope/getScope
                              - emit() auto-merges scope into envelope
                              - new event interfaces added (RunInterruptedEvent, etc.)
                              - SubagentSpawnedEvent, SubagentCompletedEvent added
                              - CoreEvent union updated with new types
                              - re-exports from runtimeProtocol.ts

src/runner.ts              -- MODIFIED: generates runId, sets scope at run start
src/turnLoop.ts            -- MODIFIED: updates scope.turnIndex per turn
src/backgroundTask.ts      -- MODIFIED: sets scope.taskId, uses TaskOutcome
src/subAgent.ts            -- MODIFIED: sets scope.childAgentId, emits CoreEvent
src/team.ts                -- MODIFIED: sets scope.childAgentId
src/runtimeController.ts   -- MODIFIED: sets scope on submission processing
src/adapters/cli.ts        -- MODIFIED: uses family helpers for render grouping
src/adapters/http.ts       -- MODIFIED: enriched envelopes flow to SSE (no logic change)
src/types.ts               -- MODIFIED: AgentStreamEvent marked @deprecated
src/index.ts               -- MODIFIED: exports runtimeProtocol public API
```

### 3.7 Backward Compatibility

- All existing `CoreEvent` type strings unchanged
- Existing envelope consumers see new optional fields (harmless addition)
- `AgentStreamEvent` + event bridge still functional (marked `@deprecated`)
- No adapter breaks -- new capabilities are strictly additive
- Adapters can adopt family helpers incrementally
- Outcome fields on existing events are optional (set to undefined by default, populated when emitters are updated)

### 3.8 AgentStreamEvent Deprecation

`AgentStreamEvent` and `AgentStreamEventType` in `types.ts` are marked `@deprecated` with JSDoc:

```typescript
/**
 * @deprecated Use CoreEvent from events.ts instead.
 * This untyped event system is retained for backward compatibility.
 * The event bridge in events.ts translates these to typed CoreEvent.
 */
```

The `translateStreamEvent()` bridge function in `events.ts` continues to work. No removal in this feature.

## 4. Testing Strategy

- `src/__tests__/runtimeProtocol.test.ts` -- NEW:
  - Family helpers correctly classify all event types
  - Outcome helpers extract outcomes from terminal events
  - getEventFamily() returns correct family for every event type
  - isTerminalEvent() identifies all terminal events
  - No event type is orphaned (every type belongs to exactly one family)

- `src/__tests__/events.test.ts` -- UPDATED:
  - Scope API: setScope, clearScope, getScope, scope merging
  - emit() populates envelope with current scope
  - scopeOverride takes precedence over scope
  - Backward compat: emit without scope works as before

- `src/__tests__/runner.test.ts` -- UPDATED:
  - runId populated on all events within a run
  - turnIndex populated on turn-scoped events
  - run_interrupted emitted on abort

## 5. Non-Goals

- No public wire-format break (envelope additions are optional fields)
- No removal of AgentStreamEvent (deprecation only)
- No new frontend or transport
- No replacement of hooks or telemetry -- they get cleaner lifecycle facts
- No flattening of rich subtype data into generic shapes
