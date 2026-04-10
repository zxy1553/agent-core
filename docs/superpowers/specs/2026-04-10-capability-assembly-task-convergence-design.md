# Feature 82: Capability Assembly and Task Runtime Family Convergence -- Design

> Status: DESIGN
> Feature: 82
> Dependencies: 18, 21, 22, 23, 69, 74, 75, 77
> Priority: 2 (Architectural hardening -- last Phase 12 item)

---

## 1. Problem

agent-core assembles runtime capabilities through append-style wiring: MCP tools, plugin tools, background task tools, sub-agent tools, team tools are all added sequentially in runner.ts. There is no single "what does this run have?" answer -- downstream code re-derives capability truth from scattered state.

Additionally, four separate task-like execution families (TaskManager, BackgroundTaskManager, SubAgentManager, TeamManager) each invented independent lifecycle types. They share conceptual patterns (spawn, running, completed, failed, aborted) but not actual types.

TeamManager is redundant -- it wraps SubAgentManager with persistence and mailboxes, but these capabilities can be achieved through sub-agents directly. It adds complexity without proportional value.

## 2. Objective

1. Create an explicit RuntimeCapabilityPlan that represents resolved runtime truth after assembly
2. Introduce shared task family types across foreground, background-shell, and sub-agent execution
3. Deprecate TeamManager and remove team tool injection from the runner
4. Have the runner consume the capability plan instead of ad-hoc assembly state

## 3. Design

### 3.1 RuntimeCapabilityPlan

New `src/capabilityPlan.ts` with a pure function `buildCapabilityPlan()`:

```typescript
interface RuntimeCapabilityPlan {
  assembly: AssembledRuntime;
  taskCapabilities: {
    foreground: true;
    backgroundShell: true;
    subAgent: boolean;
  };
  childScope: ChildRuntimeScope;
  diagnostics: CapabilityDiagnostics;
}

interface ChildRuntimeScope {
  excludeTools: string[];
  allowNesting: boolean;
  maxDepth: number;
  checkpointing: boolean;
}

interface CapabilityDiagnostics {
  enabled: Array<{ name: string; source: 'config' | 'agent_def' | 'runtime' | 'default' }>;
  disabled: Array<{ name: string; reason: string }>;
  taskFamilies: TaskFamilyKind[];
}
```

`buildCapabilityPlan(assembly, config)` is a pure function -- no I/O, no side effects. It reads the assembly and config to produce the plan.

The runner calls this once after `assembleRuntime()` and passes the plan to downstream code.

### 3.2 Shared Task Family Types

New `src/taskFamily.ts`:

```typescript
type TaskFamilyKind = 'foreground' | 'background_shell' | 'subagent';

type TaskFamilyState = 'pending' | 'running' | 'completed' | 'failed' | 'aborted';

interface TaskFamilyResult {
  success: boolean;
  output?: string;
  error?: string;
  elapsedMs?: number;
}
```

Conversion helpers:
- `toTaskFamilyState(state)` -- maps TaskState, BackgroundTaskState, SubAgentState to TaskFamilyState
- `toTaskFamilyResult(result)` -- maps TaskResult, BackgroundTaskInfo, SubAgentResult to TaskFamilyResult

Existing managers keep their internal types. The shared types are an overlay, not a replacement.

### 3.3 Team Deprecation

Mark all team modules with `@deprecated` JSDoc:
- `src/team.ts`
- `src/teamMailbox.ts`
- `src/teamTasks.ts`
- `src/tools/teamTools.ts`

Remove team initialization from `src/runner.ts`:
- Remove TeamManager creation (~10 lines)
- Remove team tool merging (~10 lines)
- Remove team mailbox injection into turn loop (~5 lines)
- Remove team cleanup from finally block (~3 lines)

Keep all files and tests intact -- just deprecated and disconnected from the runner.

### 3.4 Runner Integration

In `src/runner.ts`:
1. After `assembleRuntime()`, call `buildCapabilityPlan(assembled, appConfig)`
2. Use `plan.taskCapabilities.subAgent` to conditionally create SubAgentManager
3. Pass `plan.childScope` to SubAgentManager for scoped child assembly
4. Emit diagnostic event with `plan.diagnostics` after assembly
5. Remove team-related code blocks

### 3.5 Module Structure

```
src/capabilityPlan.ts               -- NEW: types + buildCapabilityPlan()
src/taskFamily.ts                    -- NEW: shared types + conversion helpers
src/runner.ts                        -- MODIFIED: use plan, remove teams
src/team.ts                          -- MODIFIED: @deprecated
src/teamMailbox.ts                   -- MODIFIED: @deprecated
src/teamTasks.ts                     -- MODIFIED: @deprecated
src/tools/teamTools.ts               -- MODIFIED: @deprecated
src/index.ts                         -- MODIFIED: export new types
src/__tests__/capabilityPlan.test.ts -- NEW
src/__tests__/taskFamily.test.ts     -- NEW
```

## 4. Testing

- `capabilityPlan.test.ts`: buildCapabilityPlan produces correct plan from assembly+config, diagnostics populated, childScope derived correctly, taskCapabilities reflect feature flags
- `taskFamily.test.ts`: state/result conversion from each manager's types, edge cases (unknown states)
- Updated `runner.test.ts`: verify team tools no longer injected, capability plan built

## 5. Backward Compatibility

- AssembledRuntime unchanged (plan wraps it)
- All existing tool/feature behavior preserved (minus team tools -- deprecated)
- No API breaks for external consumers of the index.ts barrel
- Team types still exported (deprecated) for any external code using them

## 6. Non-Goals

- No daemon mode or worktree isolation (those are separate features)
- No deletion of team files (deprecation only)
- No rewrite of BackgroundTaskManager or SubAgentManager internals
- No new LLM-facing tools
