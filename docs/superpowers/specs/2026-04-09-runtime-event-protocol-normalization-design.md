# Feature 81: Runtime Event Protocol Normalization -- Implementation Design

> Date: 2026-04-09
> Status: DESIGN
> Base Spec: docs/specs/81.md
> Dependencies: 10, 11, 12, 21, 22, 23, 43, 44, 74, 75

---

## 1. Summary

Replace the flat 26-type `CoreEvent` union with a hierarchical event family model. Add envelope-level correlation IDs (runId, turnId, taskId, agentId) so consumers can reconstruct runtime state deterministically. Unify subsystem event emission so background tasks, sub-agents, and team members emit first-class `RuntimeEvent` types instead of callbacks.

## 2. Design Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Correlation model | Envelope-level IDs | Every event carries full context. Consumers never need to track state. Matches Claude Code's approach. |
| Event hierarchy | Hierarchical families with `family` + `type` discrimination | Strongest TypeScript type safety. Consumers switch on `family` for broad filtering, then `type` for specific handling. |
| Migration strategy | Full replacement | Backward-compat aliases for gradual consumer migration, but the new hierarchy becomes authoritative immediately. |
| Sub-agent/team events | Included in Feature 81 | AC-81.4 explicitly requires it. No other feature plans these events. |
| Task unification | Session tasks + background tasks share one family with `kind` discriminant | Identical lifecycle, no reason for separate families. |

## 3. Event Family Hierarchy

Seven event families, each a discriminated sub-union. All events carry a `family` field for broad classification and a `type` field for specific identification.

### 3.1 RuntimeEvent (Top-Level Union)

```typescript
type RuntimeEvent =
  | RunEvent
  | TurnEvent
  | ToolEvent
  | TaskEvent
  | AgentEvent
  | ContentEvent
  | SystemEvent;
```

### 3.2 RunEvent

Run lifecycle: one complete user-message-to-agent-response cycle.

```typescript
interface RunStartEvent {
  family: 'run';
  type: 'start';
}

interface RunCompleteEvent {
  family: 'run';
  type: 'complete';
  result: AgentRunResult;
}

interface RunErrorEvent {
  family: 'run';
  type: 'error';
  error: Error;
  partial: boolean;
}

interface RunInterruptedEvent {
  family: 'run';
  type: 'interrupted';
}

type RunEvent = RunStartEvent | RunCompleteEvent | RunErrorEvent | RunInterruptedEvent;
```

### 3.3 TurnEvent

Turn lifecycle: one LLM API call within a run.

```typescript
interface TurnStartEvent {
  family: 'turn';
  type: 'start';
  turnIndex: number;
  model: string;
}

interface TurnCompleteEvent {
  family: 'turn';
  type: 'complete';
  turnIndex: number;
  output: string;
  usage: LLMUsage;
}

interface TurnFailedEvent {
  family: 'turn';
  type: 'failed';
  turnIndex: number;
  error: Error;
}

type TurnEvent = TurnStartEvent | TurnCompleteEvent | TurnFailedEvent;
```

### 3.4 ToolEvent

Tool call lifecycle: invocation, approval, execution, surface changes.

```typescript
interface ToolCallStartEvent {
  family: 'tool';
  type: 'call_start';
  toolName: string;
  args: Record<string, unknown>;
  callId: string;
}

interface ToolCallDoneEvent {
  family: 'tool';
  type: 'call_done';
  toolName: string;
  result: string;
  displayContent?: string;
  errorType?: string;
  duration: number;
}

interface ToolApprovalRequestEvent {
  family: 'tool';
  type: 'approval_request';
  toolName: string;
  args: Record<string, unknown>;
  requestId: string;
}

interface ToolApprovalResolvedEvent {
  family: 'tool';
  type: 'approval_resolved';
  requestId: string;
  approved: boolean;
  reason?: string;
}

interface ToolSurfaceChangedEvent {
  family: 'tool';
  type: 'surface_changed';
  diagnostics: ToolSurfaceDiagnostics;
  transition?: SurfaceTransition;
}

type ToolEvent =
  | ToolCallStartEvent
  | ToolCallDoneEvent
  | ToolApprovalRequestEvent
  | ToolApprovalResolvedEvent
  | ToolSurfaceChangedEvent;
```

### 3.5 TaskEvent

Unified lifecycle for session tasks and background tasks.

```typescript
type TaskKindLabel = 'session' | 'background';

interface TaskSpawnedEvent {
  family: 'task';
  type: 'spawned';
  taskId: string;
  label: string;
  kind: TaskKindLabel;
}

interface TaskProgressEvent {
  family: 'task';
  type: 'progress';
  taskId: string;
  message: string;
}

interface TaskCompletedEvent {
  family: 'task';
  type: 'completed';
  taskId: string;
  label: string;
  result: string;
  elapsedMs: number;
}

interface TaskFailedEvent {
  family: 'task';
  type: 'failed';
  taskId: string;
  label: string;
  error: string;
  elapsedMs: number;
}

interface TaskAbortedEvent {
  family: 'task';
  type: 'aborted';
  taskId: string;
  label: string;
  reason?: string;
}

type TaskEvent =
  | TaskSpawnedEvent
  | TaskProgressEvent
  | TaskCompletedEvent
  | TaskFailedEvent
  | TaskAbortedEvent;
```

### 3.6 AgentEvent

Sub-agent and team member lifecycle.

```typescript
interface AgentSpawnedEvent {
  family: 'agent';
  type: 'spawned';
  agentId: string;
  name: string;
  depth: number;
}

interface AgentCompletedEvent {
  family: 'agent';
  type: 'completed';
  agentId: string;
  result?: AgentRunResult;
}

interface AgentFailedEvent {
  family: 'agent';
  type: 'failed';
  agentId: string;
  error: Error;
}

interface AgentAbortedEvent {
  family: 'agent';
  type: 'aborted';
  agentId: string;
  reason?: string;
}

interface AgentMessageEvent {
  family: 'agent';
  type: 'message';
  fromAgentId: string;
  toAgentId: string;
  content: string;
}

type AgentEvent =
  | AgentSpawnedEvent
  | AgentCompletedEvent
  | AgentFailedEvent
  | AgentAbortedEvent
  | AgentMessageEvent;
```

### 3.7 ContentEvent

Streaming content from the LLM.

```typescript
interface ContentDeltaEvent {
  family: 'content';
  type: 'delta';
  text: string;
}

interface ContentDoneEvent {
  family: 'content';
  type: 'done';
}

interface ThinkingDeltaEvent {
  family: 'content';
  type: 'thinking';
  text: string;
}

type ContentEvent = ContentDeltaEvent | ContentDoneEvent | ThinkingDeltaEvent;
```

### 3.8 SystemEvent

Cross-cutting operational events.

```typescript
interface StatusEvent {
  family: 'system';
  type: 'status';
  message: string;
}

interface SystemErrorEvent {
  family: 'system';
  type: 'error';
  message: string;
  error?: Error;
}

interface CompactionStartEvent {
  family: 'system';
  type: 'compaction_start';
}

interface CompactionDoneEvent {
  family: 'system';
  type: 'compaction_done';
  freedTokens: number;
  method: 'prune' | 'summarize' | 'hybrid';
}

interface UsageEvent {
  family: 'system';
  type: 'usage';
  turn: TurnUsageRecord;
  cumulative: DetailedUsage;
  totalCost: number;
}

interface PlanUpdateEvent {
  family: 'system';
  type: 'plan_update';
  steps: PlanItem[];
}

interface TurnDiffEvent {
  family: 'system';
  type: 'turn_diff';
  changedFiles: string[];
  unifiedDiff?: string;
}

interface LintErrorEvent {
  family: 'system';
  type: 'lint_error';
  toolName: string;
  output: string;
}

interface CheckpointCreatedEvent {
  family: 'system';
  type: 'checkpoint_created';
  checkpointId: string;
  label: string;
  fileCount: number;
}

interface CheckpointRestoredEvent {
  family: 'system';
  type: 'checkpoint_restored';
  checkpointId: string;
  label: string;
  filesRestored: number;
}

interface RuntimeRecoveryEvent {
  family: 'system';
  type: 'runtime_recovery';
  result: RuntimeRecoveryResult;
  turnIndex: number;
}

type SystemEvent =
  | StatusEvent
  | SystemErrorEvent
  | CompactionStartEvent
  | CompactionDoneEvent
  | UsageEvent
  | PlanUpdateEvent
  | TurnDiffEvent
  | LintErrorEvent
  | CheckpointCreatedEvent
  | CheckpointRestoredEvent
  | RuntimeRecoveryEvent;
```

## 4. Envelope and Correlation Model

### 4.1 RuntimeEventEnvelope

```typescript
interface RuntimeEventEnvelope {
  /** Monotonically increasing event sequence number. */
  seq: number;
  /** Epoch milliseconds when the event was emitted. */
  timestamp: number;
  /** Links to the CoreSubmission that triggered this run. */
  correlationId: string;
  /** Stable across all turns within one run. */
  runId: string;
  /** Set during turn execution, absent for run-level or out-of-turn events. */
  turnId?: string;
  /** Set when event originates from a session task or background task. */
  taskId?: string;
  /** Set when event originates from a sub-agent or team member. */
  agentId?: string;
  /** The actual event payload. */
  event: RuntimeEvent;
}
```

### 4.2 Correlation Rules

1. **runId** -- generated at `run:start`, persists until `run:complete`/`run:error`/`run:interrupted`. Format: `run_${Date.now()}_${counter}`.
2. **turnId** -- set at `turn:start`, cleared at `turn:complete`/`turn:failed`. Format: `turn_${turnIndex}` (scoped to the run). Tool events, content events, and system events within a turn inherit this.
3. **taskId** -- set when the event originates from a TaskManager or BackgroundTaskManager context. It is the task's own ID.
4. **agentId** -- set when the event originates from a sub-agent or team member. The parent run's events do not carry agentId.
5. **correlationId** -- submission-level link, same as today.

### 4.3 RuntimeEventEmitter

Upgraded from `CoreEventEmitter`. Tracks mutable correlation context.

```typescript
class RuntimeEventEmitter {
  private context: RuntimeCorrelationContext;
  private seq: number;
  private handlers: Set<RuntimeEventHandler>;
  private typedHandlers: Map<string, Set<RuntimeEventHandler>>;

  // Context management
  setRunContext(runId: string, correlationId: string): void;
  clearRunContext(): void;
  setTurnContext(turnId: string): void;
  clearTurnContext(): void;
  setTaskContext(taskId: string): void;
  clearTaskContext(): void;
  setAgentContext(agentId: string): void;
  clearAgentContext(): void;

  // Emission
  emit(event: RuntimeEvent): void;

  // Subscription (same API as CoreEventEmitter)
  on(handler: RuntimeEventHandler): () => void;
  on<F extends RuntimeEvent['family']>(family: F, handler: FamilyEventHandler<F>): () => void;
  on<F extends RuntimeEvent['family'], T extends string>(
    family: F, type: T, handler: TypedEventHandler<F, T>
  ): () => void;
  once<F extends RuntimeEvent['family']>(family: F): Promise<RuntimeEventEnvelope>;

  removeAllListeners(): void;
  get listenerCount(): number;
}
```

The `on()` method gains family-level subscriptions: `emitter.on('tool', handler)` receives all tool events. The three-arg form `emitter.on('tool', 'call_start', handler)` filters by family AND type. The existing global subscription `emitter.on(handler)` remains. The old two-arg type-only form (`emitter.on('turn_start', handler)`) is removed since the flat type names no longer exist; consumers use family-level or family+type subscriptions instead.

## 5. Module Structure

| Module | Responsibility |
|--------|---------------|
| `src/runtimeProtocol.ts` (NEW) | Pure type definitions: all RuntimeEvent family types, RuntimeEventEnvelope, RuntimeCorrelationContext, outcome types, lifecycle helpers. Zero runtime logic. |
| `src/events.ts` (MODIFIED) | RuntimeEventEmitter class, EventBridge (updated to produce RuntimeEvent), backward-compat type aliases (`CoreEvent = RuntimeEvent`, `CoreEventEmitter = RuntimeEventEmitter`). |
| `src/runtimeController.ts` (MODIFIED) | Sets run context (`setRunContext`) at submission handling. Emits `run:start`, `run:complete`, `run:error`, `run:interrupted`. |
| `src/turnLoop.ts` (MODIFIED) | Sets turn context (`setTurnContext`) at turn boundaries. Emits `turn:start`, `turn:complete`, `turn:failed` as RuntimeEvent instead of AgentStreamEvent. |
| `src/backgroundTask.ts` (MODIFIED) | Accepts `RuntimeEventEmitter` reference. Emits `task:spawned/progress/completed/failed/aborted` directly instead of callbacks. Callback interface retained as deprecated adapter. |
| `src/subAgent.ts` (MODIFIED) | Accepts `RuntimeEventEmitter` reference. Emits `agent:spawned/completed/failed/aborted` at lifecycle boundaries. |
| `src/team.ts` (MODIFIED) | Emits `agent:message` for team mailbox sends. Emits `agent:spawned` when team members are activated. |
| `src/adapters/cli.ts` (MODIFIED) | Update event handlers to switch on `event.family` then `event.type`. |
| `src/adapters/http.ts` (MODIFIED) | Update SSE serialization to include new envelope fields. |
| `src/adapters/headless.ts` (MODIFIED) | Update output formatting for new event types. |

## 6. Migration Strategy

### Phase 1: Types and Emitter (no consumer changes)
1. Create `src/runtimeProtocol.ts` with all type definitions
2. Upgrade `CoreEventEmitter` to `RuntimeEventEmitter` with correlation context methods
3. Add backward-compat aliases in `events.ts`
4. All existing code continues working via aliases

### Phase 2: Event Bridge Update
5. Update `translateStreamEvent()` to produce `RuntimeEvent` with `family` fields
6. Update `createEventBridge()` to set run/turn context on the emitter
7. Existing consumers see events with the new shape through the bridge

### Phase 3: Subsystem Direct Emission
8. Update `BackgroundTaskManager` to accept emitter and emit `task:*` events directly
9. Update `SubAgentManager` to accept emitter and emit `agent:*` events directly
10. Update `TeamManager` to emit `agent:message` events
11. Deprecate callback-based event handlers in these subsystems

### Phase 4: Consumer Migration
12. Update CLI adapter event handlers
13. Update HTTP adapter SSE serialization
14. Update headless adapter output
15. Update hooks system to consume family-typed events

### Phase 5: Cleanup
16. Update all test files
17. Remove deprecated aliases after one release cycle (or mark for removal)

## 7. Testing Strategy

### New test file: `src/__tests__/runtimeProtocol.test.ts`

**Type correctness tests:**
- Switch on `event.family` narrows to the family sub-union
- Switch on `event.type` within a family narrows to the exact event
- Envelope fields carry correct correlation IDs

**Correlation tests:**
- `setRunContext()` propagates runId to all subsequent events
- `setTurnContext()` propagates turnId; `clearTurnContext()` removes it
- Nested contexts: run > turn > tool events carry all three IDs
- Task and agent contexts are independent of turn context
- Context clearing does not affect other context fields

**Lifecycle sequence tests:**
- Run: starts with `run:start`, ends with exactly one terminal event
- Turn: starts with `turn:start`, ends with `turn:complete` or `turn:failed`
- Tool: bracketed by `tool:call_start` and `tool:call_done`
- Task: `task:spawned` -> optional `task:progress` -> terminal
- Agent: `agent:spawned` -> terminal (`completed`/`failed`/`aborted`)

**Bridge compatibility tests:**
- Each legacy AgentStreamEvent translates to correct RuntimeEvent with `family`
- Correlation IDs propagate through the bridge

**Subsystem integration tests:**
- BackgroundTaskManager emits `task:*` events via emitter
- SubAgentManager emits `agent:*` events via emitter
- TeamManager emits `agent:message` events

**Family subscription tests:**
- `emitter.on('tool', handler)` receives all tool events
- `emitter.on('tool', 'call_start', handler)` receives only call_start
- Global `emitter.on(handler)` receives everything

### Existing test updates:
- `src/__tests__/events.test.ts` -- Verify backward-compat aliases, update assertions
- `src/__tests__/runtimeController.test.ts` -- Verify runId/turnId propagation
- `src/__tests__/backgroundTask.test.ts` -- Verify direct event emission
- `src/__tests__/subAgent.test.ts` -- Verify agent event emission
- `src/__tests__/team.test.ts` -- Verify message events
- Adapter tests -- Update event type assertions

## 8. Acceptance Criteria Mapping

| AC | Satisfied By |
|----|-------------|
| AC-81.1 (normalized vocabulary) | Hierarchical event families with `family` + `type` discrimination |
| AC-81.2 (correlation boundaries) | runId, turnId, taskId, agentId in envelope |
| AC-81.3 (outcome normalization) | Each family has consistent terminal events (complete/failed/aborted) |
| AC-81.4 (approval/task/agent integration) | ToolApprovalResolvedEvent, unified TaskEvent, AgentEvent family |
| AC-81.5 (adapter-independent consumption) | Consumers switch on `family`/`type`, no transport-specific heuristics |
| AC-81.6 (Feature 10 compatibility) | Backward-compat aliases, same emitter pattern |
| AC-81.7 (replay/export determinism) | Envelope seq + correlation IDs enable deterministic replay |
| AC-81.8 (backward compatibility) | Type aliases, phased migration, bridge preserved |
| AC-81.9 (unit-testable independently) | runtimeProtocol.ts is pure types, emitter testable without transport |
| AC-81.10 (hooks consume normalized events) | Hooks system updated to consume RuntimeEvent families |
| AC-81.11 (no hidden singletons) | Emitter passed explicitly, context set by caller |
| AC-81.12 (SDK/daemon/UI foundation) | Hierarchical families + correlation IDs ready for external consumers |

## 9. Non-Goals

- No wire-format break for HTTP/SSE (new fields are additive)
- No new frontend or UI
- No replacement of hooks/telemetry -- they consume better lifecycle facts
- No flattening of rich subtype data into a generic shape
- Legacy `AgentStreamEvent` deprecation is planned but not enforced in this feature
