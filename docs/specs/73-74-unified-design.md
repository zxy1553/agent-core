# Features 73+74 Unified Design: Context Runtime Hardening + Shared Runtime Controller

> Status: DESIGN
> Features: 73 (Context Runtime Hardening), 74 (Shared Runtime Controller Extraction)
> Date: 2026-04-09
> Approach: Unified design, full migration in one pass

---

## 1. Problem Statement

Two foundational layers in agent-core are not yet settled:

1. **Context management is a feature, not a runtime subsystem.** Compaction logic is embedded
   inline in runner.ts (lines 1254-1286) and session.ts autoCompact(). There are no explicit
   thresholds, no circuit breaker, no post-compaction invariants, and no pluggable policy.

2. **Runtime orchestration is duplicated across adapters.** Both CLI and HTTP adapters own
   run state, abort controllers, and approval coordination independently. SharedRuntimeController
   exists but only handles approval/interrupt gating (407 lines) -- it is not a general
   runtime controller despite its name.

If more features are added before these two layers are tightened, complexity will grow faster
than capability. Every new tool, every new adapter, every background task will amplify both problems.

---

## 2. Reference Architecture Summary

| Project | Key Pattern Adopted |
|---|---|
| **Claude Code** (primary) | Explicit token budgeting with reserved output budget; three-tier thresholds (warning/autocompact/blocking); circuit breaker for compaction failures; post-compaction cleanup hooks; architecturally explicit state |
| **Codex** | SQ/EQ pattern (Submission Queue in, Event Queue out); core owns session truth, UI is external driver |
| **OpenCode** | 2-stage compaction (prune + summarize); SessionProcessor per turn with AbortSignal; typed bus events |
| **Gemini CLI** | packages/core vs packages/cli separation; compaction lives in core, never in cli |
| **Aider** (cautionary) | UI/runtime coupling makes evolution expensive; no multi-surface design |

---

## 3. Design

### 3.1 New Module Map

**New files:**

| File | Purpose |
|---|---|
| `src/contextRuntime.ts` | ContextRuntime class, CompactionPolicy interface, DefaultCompactionPolicy, ContextRuntimeState |
| `src/approvalController.ts` | Extracted from current SharedRuntimeController -- approval/interrupt gating only |
| `src/runtimeController.ts` | **Rewritten** -- new RuntimeController composing ApprovalController + ContextRuntime + run state + event distribution |

**Modified files:**

| File | Change |
|---|---|
| `src/runner.ts` | Remove inline compaction (lines 1254-1286), call contextRuntime.evaluateAndCompact() |
| `src/session.ts` | Remove autoCompact() method, keep prune() as internal helper |
| `src/bootstrap.ts` | Assemble ContextRuntime + ApprovalController + RuntimeController |
| `src/adapters/cli.ts` | Swap SharedRuntimeController for RuntimeController, remove run state ownership |
| `src/adapters/http.ts` | Same -- use RuntimeController, remove duplicated orchestration |

**Unchanged:** `src/events.ts` (CoreEvent/CoreSubmission protocol stays as-is)

### 3.2 ContextRuntime (#73)

#### 3.2.1 State Model

```typescript
interface ContextRuntimeState {
  // Token accounting (Claude Code: explicit budgeting)
  estimatedTokens: number;
  contextWindow: number;
  reservedOutputTokens: number;
  effectiveWindow: number;              // = contextWindow - reservedOutputTokens

  // Three-tier thresholds (Claude Code pattern)
  warningThreshold: number;             // e.g., 70% of effectiveWindow
  compactThreshold: number;             // e.g., 85% of effectiveWindow
  blockingThreshold: number;            // e.g., 95% of effectiveWindow

  // Stage (derived from tokens vs thresholds)
  stage: 'healthy' | 'warning' | 'compact_required' | 'compacting';

  // Circuit breaker (Claude Code pattern)
  consecutiveFailures: number;
  circuitBreakerOpen: boolean;          // true = skip summarization, prune-only

  // Last compaction record
  lastCompaction?: {
    method: 'prune' | 'summarize' | 'hybrid' | 'none';
    beforeTokens: number;
    afterTokens: number;
    freedTokens: number;
    turnIndex: number;
    timestamp: string;
  };
}
```

#### 3.2.2 CompactionPolicy Interface

```typescript
interface CompactionPolicy {
  evaluate(state: ContextRuntimeState): CompactionDecision;
  execute(
    session: ConversationSession,
    provider: LLMProvider,
    options: CompactionOptions
  ): Promise<CompactionResult>;
}

type CompactionDecision =
  | { action: 'none' }
  | { action: 'prune' }
  | { action: 'summarize' }
  | { action: 'hybrid' }
  | { action: 'blocked'; reason: string };

interface CompactionOptions {
  pruneKeepTokens?: number;       // tokens to protect from pruning (default: 40000)
  keepRecentCount?: number;       // recent messages to preserve in summarization (default: 4)
  summaryModel?: string;          // model override for summarization LLM call
  turnIndex?: number;             // current turn index for compaction record
}

interface CompactionResult {
  method: 'prune' | 'summarize' | 'hybrid' | 'none';
  beforeTokens: number;
  afterTokens: number;
  freedTokens: number;
  summaryInserted: boolean;
  warnings: string[];
}
```

#### 3.2.3 ContextRuntime Class

```typescript
class ContextRuntime {
  private state: ContextRuntimeState;
  private policy: CompactionPolicy;

  constructor(config: ContextRuntimeConfig, policy?: CompactionPolicy);

  // Called by runner after each turn
  async evaluateAndCompact(
    session: ConversationSession,
    provider: LLMProvider
  ): Promise<CompactionResult>;

  // Post-compaction invariant validation
  validateInvariants(messages: Message[]): InvariantViolation[];

  // State queries
  getState(): Readonly<ContextRuntimeState>;
  getStage(): ContextRuntimeState['stage'];

  // Token refresh (called when messages change)
  refreshTokenEstimate(messages: Message[]): void;
}
```

#### 3.2.4 DefaultCompactionPolicy

Implements the existing two-stage strategy with Claude Code enhancements:

1. **evaluate()**: Check estimatedTokens against thresholds.
   - Below warningThreshold -> `{ action: 'none' }`
   - Between warning and compact -> `{ action: 'none' }` (but stage = 'warning')
   - Above compactThreshold -> `{ action: 'hybrid' }` (prune first, summarize if needed)
   - Above blockingThreshold -> `{ action: 'blocked' }`
   - If circuitBreakerOpen -> `{ action: 'prune' }` (skip summarization)

2. **execute()**: Run the decided action.
   - 'prune': call session.prune() (existing method)
   - 'summarize': call LLM summarization (logic from current session.autoCompact())
   - 'hybrid': prune first, check if still over threshold, summarize if needed
   - Circuit breaker: if summarization fails, increment consecutiveFailures.
     After 3 consecutive failures, set circuitBreakerOpen = true.
     Reset on next successful summarization.

#### 3.2.5 Six Post-Compaction Invariants

After any compaction, validateInvariants() checks:

1. **System instructions present** -- system messages never removed
2. **User goal recoverable** -- at least one user message or summary containing goal
3. **Pending approvals preserved** -- unresolved tool approval state not lost
4. **Plan/todo state preserved** -- active plan steps survive or are re-encoded in summary
5. **File references represented** -- recently edited files still referenced
6. **Usage continuity** -- token accounting consistent (no negative freed, no exceeding window)

Each returns an InvariantViolation or passes silently. Violations are logged as warnings,
not hard errors (to avoid blocking the run).

#### 3.2.6 Where Existing Code Goes

- `session.ts` prune() -- stays in session.ts, called by DefaultCompactionPolicy
- `session.ts` autoCompact() -- logic moves to DefaultCompactionPolicy.execute()
- `runner.ts` lines 1254-1286 -- replaced by contextRuntime.evaluateAndCompact()
- `sessionRuntimeState.ts` recordCompaction() -- ContextRuntime owns compaction recording

### 3.3 RuntimeController + ApprovalController (#74)

#### 3.3.1 ApprovalController (Renamed from SharedRuntimeController)

Same code, narrower name matching actual scope:

```typescript
class ApprovalController {
  // Existing approval logic
  requestApproval(toolCall: ToolCallInfo): Promise<ApprovalResult>;
  resolveApproval(requestId: string, decision: ApprovalDecision): void;

  // Existing interrupt logic
  interrupt(): Promise<boolean>;

  // State queries
  getPendingApprovals(): PendingApproval[];
  hasPendingApprovals(): boolean;
}
```

No behavior change. Extraction + rename only. All existing tests migrate.

#### 3.3.2 RuntimeController (New)

```typescript
class RuntimeController {
  // Composed dependencies
  private approvalController: ApprovalController;
  private contextRuntime: ContextRuntime;
  private eventEmitter: CoreEventEmitter;

  // Session-scoped run state (moved FROM adapters)
  private activeRun: RunHandle | null;
  private abortController: AbortController | null;
  private session: ConversationSession;

  // Event buffer (from old SharedRuntimeController)
  private eventBuffer: CircularBuffer<CoreEventEnvelope>;
  private sequenceCounter: number;

  constructor(deps: RuntimeControllerDeps);

  // --- SQ: Submissions in (Codex pattern) ---

  submit(input: CoreSubmission): Promise<ControllerSubmissionResult>;
  // Routes to:
  //   user_message     -> start run via runAgent()
  //   approval_response -> approvalController.resolveApproval()
  //   interrupt         -> abort active run + resolve pending approvals
  //   session_configure -> update runtime config

  // --- EQ: Events out (Codex pattern) ---

  subscribe(handler: (event: CoreEventEnvelope) => void): () => void;
  getEventsSince(afterSeq: number): CoreEventEnvelope[];  // HTTP replay

  // --- State queries ---

  getSessionInfo(): SessionInfo;
  getMessageHistory(): SessionMessageView[];
  isRunning(): boolean;
  getContextState(): Readonly<ContextRuntimeState>;
}
```

#### 3.3.3 What Moves Out of Adapters

| Concern | Currently in | Moves to |
|---|---|---|
| Active run tracking | CLI + HTTP (both) | RuntimeController.activeRun |
| AbortController ownership | CLI + HTTP (both) | RuntimeController.abortController |
| Pending approval registry | old SharedRuntimeController | ApprovalController (unchanged logic) |
| Event buffering + replay | old SharedRuntimeController | RuntimeController.eventBuffer |
| Sequence counter | old SharedRuntimeController | RuntimeController.sequenceCounter |
| Context state queries | runner.ts inline | RuntimeController -> ContextRuntime |
| Run-active guard | CLI + HTTP (both) | RuntimeController.isRunning() |
| Submission routing | old SharedRuntimeController | RuntimeController.submit() (expanded) |

#### 3.3.4 Thin Adapter Goal

**CLI adapter after migration:**
- Readline / terminal rendering
- Slash command parsing and dispatch
- Render CoreEvents to terminal
- Forward user input -> controller.submit()
- Forward Ctrl+C -> controller.submit({ type: 'interrupt' })

**HTTP adapter after migration:**
- Express routes / JSON serialization
- SSE connection management
- Forward POST requests -> controller.submit()
- Forward SSE subscriptions -> controller.subscribe()
- Reconnection via controller.getEventsSince(lastSeq)

Neither adapter owns run lifecycle, approval truth, or context decisions.

#### 3.3.5 Bootstrap Assembly

```typescript
function createRuntimeController(deps: {
  session: ConversationSession;
  agent: Agent;
  config: ResolvedConfig;
  provider: LLMProvider;
  eventEmitter: CoreEventEmitter;
}): RuntimeController {
  const contextRuntime = new ContextRuntime(
    deps.config.context,
    new DefaultCompactionPolicy()
  );

  const approvalController = new ApprovalController(
    deps.config.permissions,
    deps.eventEmitter
  );

  return new RuntimeController({
    session: deps.session,
    contextRuntime,
    approvalController,
    eventEmitter: deps.eventEmitter,
    agent: deps.agent,
    config: deps.config,
  });
}
```

---

## 4. Data Flow (End-to-End)

```
User Input
  |
  v
Adapter (CLI or HTTP)              -- transport only
  |  translates to CoreSubmission
  v
RuntimeController.submit()         -- routes submission
  |  type === 'user_message'
  v
runAgent() in runner.ts            -- LLM turn loop
  |  each turn:
  |    1. build request (system prompt, tools, messages)
  |    2. call LLM provider (streaming)
  |    3. execute tool calls (approval via ApprovalController)
  |    4. contextRuntime.evaluateAndCompact()
  |    5. emit events via CoreEventEmitter
  v
RuntimeController                  -- wraps events in envelopes, buffers
  |
  v
Adapter.subscribe()                -- renders to terminal or SSE stream
```

---

## 5. Migration Order

Single pass, but internally ordered:

1. Create `src/approvalController.ts` -- extract from current runtimeController.ts
2. Create `src/contextRuntime.ts` -- new module with DefaultCompactionPolicy
3. Rewrite `src/runtimeController.ts` -- new RuntimeController composing both
4. Update `src/runner.ts` -- swap inline compaction for contextRuntime call
5. Update `src/session.ts` -- remove autoCompact, keep prune as internal helper
6. Update `src/bootstrap.ts` -- assemble the new pieces
7. Update `src/adapters/cli.ts` -- swap to RuntimeController
8. Update `src/adapters/http.ts` -- swap to RuntimeController
9. Create/update all tests

---

## 6. File Inventory

| File | Action | Lines (est.) |
|---|---|---|
| `src/contextRuntime.ts` | **New** | ~250-300 |
| `src/approvalController.ts` | **New** (extracted) | ~200 |
| `src/runtimeController.ts` | **Rewritten** | ~300-350 |
| `src/runner.ts` | **Modified** (remove ~40, add ~10) | -30 net |
| `src/session.ts` | **Modified** (remove autoCompact ~80) | -60 net |
| `src/bootstrap.ts` | **Modified** (add assembly) | +20 |
| `src/adapters/cli.ts` | **Modified** (swap controller) | -50 net |
| `src/adapters/http.ts` | **Modified** (swap controller) | -80 net |
| `src/events.ts` | **Unchanged** | 0 |

---

## 7. Testing Strategy

### 7.1 New Test Files

| File | Tests | Key Cases |
|---|---|---|
| `src/__tests__/contextRuntime.test.ts` | ContextRuntime + CompactionPolicy | Below/warning/compact/blocking thresholds; prune-only; hybrid; circuit breaker (3 failures -> prune-only); invariant validation (all 6); config explicit passing |
| `src/__tests__/runtimeController.test.ts` | RuntimeController orchestration | Submit user_message starts run; submit while running rejects; interrupt cancels + resolves approvals; event subscription + replay; session info; no transport dependency |
| `src/__tests__/approvalController.test.ts` | ApprovalController (extracted) | Migrated from existing SharedRuntimeController tests; approval timeout; concurrent approvals; interrupt resolves all |

### 7.2 Modified Test Files

| File | Change |
|---|---|
| `src/__tests__/runner.test.ts` | Verify runner calls contextRuntime.evaluateAndCompact(); verify no inline compaction |
| `src/__tests__/cli-adapter.test.ts` | Verify CLI delegates to RuntimeController; no run state ownership |
| `src/__tests__/http-adapter.test.ts` | Verify HTTP delegates to RuntimeController |

### 7.3 Backward Compatibility

- User-facing compaction behavior unchanged (prune first, summarize if needed)
- Slash command /compact still works (routes through RuntimeController)
- HTTP endpoints unchanged (same request/response shapes)
- SSE reconnection via Last-Event-ID still works

---

## 8. Acceptance Criteria Coverage

### Feature 73 (Context Runtime Hardening)

| AC | Design Element |
|---|---|
| AC-73.1: Explicit runtime-owned state | ContextRuntimeState struct |
| AC-73.2: Dedicated compaction boundary | CompactionPolicy.evaluate() + execute() |
| AC-73.3: Deterministic trigger logic | Three-tier thresholds with stage derivation |
| AC-73.4: Post-compaction invariants tested | validateInvariants() with 6 checks |
| AC-73.5: Instructions never lost | Invariant 1: system messages protected |
| AC-73.6: Plan state survives | Invariant 4: plan/todo preserved |
| AC-73.7: Failed summarization safe | Circuit breaker: 3 failures -> prune-only |
| AC-73.8: Structured compaction results | CompactionResult with method + token deltas |
| AC-73.9: Adapters consume, not re-implement | RuntimeController delegates to ContextRuntime |
| AC-73.10: Config explicit, no singletons | ContextRuntime receives config at construction |
| AC-73.11: Backward compatible | Same user-facing behavior |
| AC-73.12: New tests cover policy + invariants | contextRuntime.test.ts |

### Feature 74 (Shared Runtime Controller Extraction)

| AC | Design Element |
|---|---|
| AC-74.1: Shared controller exists | RuntimeController class |
| AC-74.2: Submission/approval/interrupt in controller | submit() routes all three |
| AC-74.3: Run state in controller | activeRun, abortController owned by controller |
| AC-74.4: CoreEvent compatible | subscribe() emits CoreEventEnvelope |
| AC-74.5: HTTP consumes controller | HTTP adapter uses controller.subscribe() |
| AC-74.6: CLI submits through controller | CLI calls controller.submit() |
| AC-74.7: Event buffering controller-owned | CircularBuffer in RuntimeController |
| AC-74.8: Unit-testable without transports | No CLI/HTTP dependency in controller |
| AC-74.9: Backward compatible | Same external behavior |
| AC-74.10: No new singleton reads | Config passed explicitly via constructor |
| AC-74.11: Adapter files shrink | Run state, approval truth, context queries removed |
| AC-74.12: Foundation for future surfaces | Controller reusable by React/TUI/daemon/SDK |

---

## 9. Non-Goals

- Does NOT redesign the prompt format
- Does NOT introduce a new frontend
- Does NOT change the public HTTP API surface
- Does NOT replace the CoreEvent/CoreSubmission protocol
- Does NOT expand compaction into long-term memory or RAG
- Does NOT introduce multi-process daemonization
