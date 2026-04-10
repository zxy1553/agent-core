# Capability Assembly and Task Runtime Family Convergence Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Create a RuntimeCapabilityPlan that wraps assembly output with structured capability info, add shared task family types, and deprecate the team system.

**Architecture:** New `src/taskFamily.ts` defines shared lifecycle types across execution families. New `src/capabilityPlan.ts` wraps `AssembledRuntime` with task capabilities, child scope, and diagnostics. Runner consumes the plan. Team modules deprecated and disconnected.

**Tech Stack:** TypeScript strict mode, Jest for testing, no new dependencies.

**Design spec:** `docs/superpowers/specs/2026-04-10-capability-assembly-task-convergence-design.md`

---

### Task 1: Shared Task Family Types

**Files:**
- Create: `src/taskFamily.ts`
- Create: `src/__tests__/taskFamily.test.ts`

Pure types + conversion helpers. No side effects. This task is independent of all others.

- [ ] **Step 1: Write failing tests**

Create `src/__tests__/taskFamily.test.ts`:

```typescript
/**
 * Tests for Task Family types (Feature #82)
 *
 * Covers:
 * - TaskFamilyKind enum values
 * - toTaskFamilyState() mapping from each manager's state type
 * - toTaskFamilyResult() mapping from each manager's result type
 * - Edge cases: unknown states default to 'failed'
 */

import {
  toTaskFamilyState,
  toTaskFamilyResult,
  TASK_FAMILY_KINDS,
  TASK_FAMILY_TERMINAL_STATES,
  isTerminalTaskState,
  type TaskFamilyKind,
  type TaskFamilyState,
  type TaskFamilyResult,
} from '../taskFamily';

describe('TaskFamilyKind', () => {
  it('includes all three execution families', () => {
    expect(TASK_FAMILY_KINDS).toEqual(['foreground', 'background_shell', 'subagent']);
  });
});

describe('toTaskFamilyState', () => {
  it('maps TaskManager states (Feature 21)', () => {
    expect(toTaskFamilyState('pending')).toBe('pending');
    expect(toTaskFamilyState('running')).toBe('running');
    expect(toTaskFamilyState('completed')).toBe('completed');
    expect(toTaskFamilyState('failed')).toBe('failed');
    expect(toTaskFamilyState('aborted')).toBe('aborted');
    expect(toTaskFamilyState('aborting')).toBe('aborted');
  });

  it('maps BackgroundTaskManager states (Feature 22)', () => {
    expect(toTaskFamilyState('pending')).toBe('pending');
    expect(toTaskFamilyState('running')).toBe('running');
    expect(toTaskFamilyState('completed')).toBe('completed');
    expect(toTaskFamilyState('failed')).toBe('failed');
    expect(toTaskFamilyState('aborted')).toBe('aborted');
  });

  it('maps SubAgentManager states (Feature 18)', () => {
    expect(toTaskFamilyState('running')).toBe('running');
    expect(toTaskFamilyState('completed')).toBe('completed');
    expect(toTaskFamilyState('failed')).toBe('failed');
    expect(toTaskFamilyState('aborted')).toBe('aborted');
  });

  it('defaults unknown states to failed', () => {
    expect(toTaskFamilyState('unknown_state' as any)).toBe('failed');
  });
});

describe('toTaskFamilyResult', () => {
  it('maps a success result', () => {
    const result = toTaskFamilyResult({ success: true, output: 'done' });
    expect(result).toEqual({ success: true, output: 'done', error: undefined, elapsedMs: undefined });
  });

  it('maps a failure result', () => {
    const result = toTaskFamilyResult({ success: false, error: 'boom' });
    expect(result).toEqual({ success: false, output: undefined, error: 'boom', elapsedMs: undefined });
  });

  it('includes elapsedMs when provided', () => {
    const result = toTaskFamilyResult({ success: true, output: 'ok', elapsedMs: 1234 });
    expect(result.elapsedMs).toBe(1234);
  });

  it('handles minimal input (success only)', () => {
    const result = toTaskFamilyResult({ success: true });
    expect(result.success).toBe(true);
    expect(result.output).toBeUndefined();
  });
});

describe('isTerminalTaskState', () => {
  it('identifies terminal states', () => {
    expect(isTerminalTaskState('completed')).toBe(true);
    expect(isTerminalTaskState('failed')).toBe(true);
    expect(isTerminalTaskState('aborted')).toBe(true);
  });

  it('identifies non-terminal states', () => {
    expect(isTerminalTaskState('pending')).toBe(false);
    expect(isTerminalTaskState('running')).toBe(false);
  });
});

describe('TASK_FAMILY_TERMINAL_STATES', () => {
  it('contains exactly the 3 terminal states', () => {
    expect(TASK_FAMILY_TERMINAL_STATES).toEqual(new Set(['completed', 'failed', 'aborted']));
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/taskFamily.test.ts --no-coverage`
Expected: FAIL -- module `../taskFamily` does not exist.

- [ ] **Step 3: Implement taskFamily.ts**

Create `src/taskFamily.ts`:

```typescript
/**
 * Task Family Types (Feature #82)
 *
 * Shared lifecycle types across all task-like execution families:
 * - Foreground turns (TaskManager, Feature 21)
 * - Background shell tasks (BackgroundTaskManager, Feature 22)
 * - Sub-agent tasks (SubAgentManager, Feature 18)
 *
 * These are overlay types -- existing managers keep their internal types.
 * Use toTaskFamilyState() and toTaskFamilyResult() to convert.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The three execution families in agent-core. */
export type TaskFamilyKind = 'foreground' | 'background_shell' | 'subagent';

/** Normalized lifecycle state shared across all task families. */
export type TaskFamilyState = 'pending' | 'running' | 'completed' | 'failed' | 'aborted';

/** Normalized result shared across all task families. */
export interface TaskFamilyResult {
  success: boolean;
  output?: string;
  error?: string;
  elapsedMs?: number;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** All task family kinds. */
export const TASK_FAMILY_KINDS: readonly TaskFamilyKind[] = ['foreground', 'background_shell', 'subagent'];

/** Terminal states -- once reached, the task will not change state again. */
export const TASK_FAMILY_TERMINAL_STATES: ReadonlySet<TaskFamilyState> = new Set(['completed', 'failed', 'aborted']);

// ---------------------------------------------------------------------------
// Conversion helpers
// ---------------------------------------------------------------------------

/** Known state strings from all managers. */
const STATE_MAP: Record<string, TaskFamilyState> = {
  pending: 'pending',
  running: 'running',
  completed: 'completed',
  failed: 'failed',
  aborted: 'aborted',
  aborting: 'aborted',
};

/**
 * Convert any manager's state string to a normalized TaskFamilyState.
 * Unknown states map to 'failed' (safe default -- surfaces the problem).
 */
export function toTaskFamilyState(state: string): TaskFamilyState {
  return STATE_MAP[state] ?? 'failed';
}

/**
 * Convert a result-like object to a normalized TaskFamilyResult.
 * Accepts any object with { success, output?, error?, elapsedMs? }.
 */
export function toTaskFamilyResult(input: {
  success: boolean;
  output?: string;
  error?: string;
  elapsedMs?: number;
}): TaskFamilyResult {
  return {
    success: input.success,
    output: input.output,
    error: input.error,
    elapsedMs: input.elapsedMs,
  };
}

/**
 * Check if a state is terminal (task will not change state again).
 */
export function isTerminalTaskState(state: TaskFamilyState): boolean {
  return TASK_FAMILY_TERMINAL_STATES.has(state);
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/taskFamily.test.ts --no-coverage`
Expected: All PASS.

- [ ] **Step 5: Run build**

Run: `npm run build`
Expected: 0 errors.

- [ ] **Step 6: Commit**

```bash
git add src/taskFamily.ts src/__tests__/taskFamily.test.ts
git commit -m "feat(82): add shared task family types and conversion helpers"
```

---

### Task 2: Capability Plan Types and Builder

**Files:**
- Create: `src/capabilityPlan.ts`
- Create: `src/__tests__/capabilityPlan.test.ts`

Pure function that builds a RuntimeCapabilityPlan from AssembledRuntime + config.

- [ ] **Step 1: Write failing tests**

Create `src/__tests__/capabilityPlan.test.ts`:

```typescript
/**
 * Tests for RuntimeCapabilityPlan (Feature #82)
 *
 * Covers:
 * - buildCapabilityPlan() produces correct plan from assembly + config
 * - taskCapabilities reflect feature flags (subAgent enabled/disabled)
 * - childScope derived from config (maxDepth, nesting, checkpointing)
 * - diagnostics: enabled/disabled capabilities with sources
 * - diagnostics: taskFamilies list
 */

import {
  buildCapabilityPlan,
  type RuntimeCapabilityPlan,
  type ChildRuntimeScope,
  type CapabilityDiagnostics,
  type CapabilitySource,
} from '../capabilityPlan';
import type { AssembledRuntime, ResolvedFeatureFlags } from '../agentAssembly';
import type { AgentCoreConfig } from '../config';

function createMockAssembly(overrides?: Partial<AssembledRuntime>): AssembledRuntime {
  const defaultFeatures: ResolvedFeatureFlags = {
    subAgents: false,
    checkpointing: false,
    repoMap: true,
    telemetry: false,
    lint: false,
    formatter: true,
    toolSelector: false,
  };
  return {
    mode: { id: 'execute', name: 'Execute', description: '', instructions: '', permissionOverrides: [] },
    model: 'gpt-4o',
    permissionRules: [],
    instructions: 'test',
    mcpServerFilter: null,
    skillFilter: null,
    pluginFilter: null,
    toolRules: null,
    toolExclude: [],
    features: defaultFeatures,
    contextWindow: undefined,
    maxTurns: 10,
    temperature: undefined,
    agentDefinition: undefined,
    agentInstructions: undefined,
    ...overrides,
  } as AssembledRuntime;
}

function createMockConfig(overrides?: Partial<AgentCoreConfig>): AgentCoreConfig {
  return {
    ...overrides,
  } as AgentCoreConfig;
}

describe('buildCapabilityPlan', () => {
  it('wraps assembly in the plan', () => {
    const assembly = createMockAssembly();
    const plan = buildCapabilityPlan(assembly, createMockConfig());
    expect(plan.assembly).toBe(assembly);
  });

  it('taskCapabilities.subAgent reflects features.subAgents', () => {
    const plan1 = buildCapabilityPlan(
      createMockAssembly({ features: { subAgents: false, checkpointing: false, repoMap: true, telemetry: false, lint: false, formatter: true, toolSelector: false } }),
      createMockConfig(),
    );
    expect(plan1.taskCapabilities.subAgent).toBe(false);
    expect(plan1.taskCapabilities.foreground).toBe(true);
    expect(plan1.taskCapabilities.backgroundShell).toBe(true);

    const plan2 = buildCapabilityPlan(
      createMockAssembly({ features: { subAgents: true, checkpointing: false, repoMap: true, telemetry: false, lint: false, formatter: true, toolSelector: false } }),
      createMockConfig(),
    );
    expect(plan2.taskCapabilities.subAgent).toBe(true);
  });

  it('childScope defaults when no config', () => {
    const plan = buildCapabilityPlan(createMockAssembly(), createMockConfig());
    expect(plan.childScope.allowNesting).toBe(false);
    expect(plan.childScope.maxDepth).toBe(1);
    expect(plan.childScope.checkpointing).toBe(false);
    expect(plan.childScope.excludeTools).toEqual([]);
  });

  it('childScope reads maxDepth from config.subAgents', () => {
    const plan = buildCapabilityPlan(
      createMockAssembly({ features: { subAgents: true, checkpointing: true, repoMap: true, telemetry: false, lint: false, formatter: true, toolSelector: false } }),
      createMockConfig({ subAgents: { enabled: true, maxDepth: 3, maxConcurrent: 5 } } as any),
    );
    expect(plan.childScope.maxDepth).toBe(3);
    expect(plan.childScope.allowNesting).toBe(true);
    expect(plan.childScope.checkpointing).toBe(true);
  });

  it('diagnostics lists enabled features with sources', () => {
    const plan = buildCapabilityPlan(
      createMockAssembly({ features: { subAgents: true, checkpointing: false, repoMap: true, telemetry: true, lint: true, formatter: true, toolSelector: false } }),
      createMockConfig(),
    );
    const enabledNames = plan.diagnostics.enabled.map(e => e.name);
    expect(enabledNames).toContain('subAgents');
    expect(enabledNames).toContain('repoMap');
    expect(enabledNames).toContain('telemetry');
    expect(enabledNames).toContain('lint');
    expect(enabledNames).toContain('formatter');
  });

  it('diagnostics lists disabled features with reasons', () => {
    const plan = buildCapabilityPlan(
      createMockAssembly({ features: { subAgents: false, checkpointing: false, repoMap: false, telemetry: false, lint: false, formatter: false, toolSelector: false } }),
      createMockConfig(),
    );
    const disabledNames = plan.diagnostics.disabled.map(d => d.name);
    expect(disabledNames).toContain('subAgents');
    expect(disabledNames).toContain('checkpointing');
  });

  it('diagnostics.taskFamilies includes foreground and background_shell always, subagent conditionally', () => {
    const plan1 = buildCapabilityPlan(
      createMockAssembly({ features: { subAgents: false, checkpointing: false, repoMap: true, telemetry: false, lint: false, formatter: true, toolSelector: false } }),
      createMockConfig(),
    );
    expect(plan1.diagnostics.taskFamilies).toEqual(['foreground', 'background_shell']);

    const plan2 = buildCapabilityPlan(
      createMockAssembly({ features: { subAgents: true, checkpointing: false, repoMap: true, telemetry: false, lint: false, formatter: true, toolSelector: false } }),
      createMockConfig(),
    );
    expect(plan2.diagnostics.taskFamilies).toEqual(['foreground', 'background_shell', 'subagent']);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/capabilityPlan.test.ts --no-coverage`
Expected: FAIL -- module `../capabilityPlan` does not exist.

- [ ] **Step 3: Implement capabilityPlan.ts**

Create `src/capabilityPlan.ts`:

```typescript
/**
 * Runtime Capability Plan (Feature #82)
 *
 * Wraps AssembledRuntime (Feature 69) with structured capability info:
 * - Which task execution families are available
 * - What scope child runtimes (sub-agents) inherit
 * - Diagnostic report of what was enabled/disabled
 *
 * buildCapabilityPlan() is a pure function -- no I/O, no side effects.
 */

import type { AssembledRuntime } from './agentAssembly';
import type { AgentCoreConfig } from './config';
import type { TaskFamilyKind } from './taskFamily';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type CapabilitySource = 'config' | 'agent_def' | 'runtime' | 'default';

export interface ChildRuntimeScope {
  /** Tools excluded from child agents. */
  excludeTools: string[];
  /** Whether children can spawn their own sub-agents. */
  allowNesting: boolean;
  /** Max depth for nested spawning. */
  maxDepth: number;
  /** Whether children get checkpointing. */
  checkpointing: boolean;
}

export interface CapabilityDiagnostics {
  /** Which capabilities were enabled and from what source. */
  enabled: Array<{ name: string; source: CapabilitySource }>;
  /** Which capabilities were disabled and why. */
  disabled: Array<{ name: string; reason: string }>;
  /** Task families available for this run. */
  taskFamilies: TaskFamilyKind[];
}

export interface RuntimeCapabilityPlan {
  /** The resolved runtime assembly (Feature 69). */
  assembly: AssembledRuntime;
  /** Which task execution families are enabled. */
  taskCapabilities: {
    foreground: true;
    backgroundShell: true;
    subAgent: boolean;
  };
  /** Capability scope for child runtimes (sub-agents). */
  childScope: ChildRuntimeScope;
  /** Structured diagnostics about capability resolution. */
  diagnostics: CapabilityDiagnostics;
}

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

const DEFAULT_MAX_DEPTH = 1;

/**
 * Build a RuntimeCapabilityPlan from resolved assembly and config.
 * Pure function -- no I/O, no side effects, no singletons.
 */
export function buildCapabilityPlan(
  assembly: AssembledRuntime,
  config: AgentCoreConfig,
): RuntimeCapabilityPlan {
  const features = assembly.features;

  // --- Task capabilities ---
  const taskCapabilities = {
    foreground: true as const,
    backgroundShell: true as const,
    subAgent: features.subAgents,
  };

  // --- Child scope ---
  const subAgentConfig = (config as Record<string, unknown>).subAgents as
    | { maxDepth?: number; maxConcurrent?: number }
    | undefined;
  const maxDepth = subAgentConfig?.maxDepth ?? DEFAULT_MAX_DEPTH;

  const childScope: ChildRuntimeScope = {
    excludeTools: [],
    allowNesting: maxDepth > 1,
    maxDepth,
    checkpointing: features.checkpointing,
  };

  // --- Diagnostics ---
  const enabled: CapabilityDiagnostics['enabled'] = [];
  const disabled: CapabilityDiagnostics['disabled'] = [];

  const featureEntries: Array<{ name: string; value: boolean | object }> = [
    { name: 'subAgents', value: features.subAgents },
    { name: 'checkpointing', value: features.checkpointing },
    { name: 'repoMap', value: typeof features.repoMap === 'object' ? features.repoMap.enabled : features.repoMap },
    { name: 'telemetry', value: features.telemetry },
    { name: 'lint', value: features.lint },
    { name: 'formatter', value: features.formatter },
    { name: 'toolSelector', value: features.toolSelector },
  ];

  for (const entry of featureEntries) {
    const isEnabled = typeof entry.value === 'boolean' ? entry.value : !!entry.value;
    if (isEnabled) {
      enabled.push({ name: entry.name, source: 'config' });
    } else {
      disabled.push({ name: entry.name, reason: 'disabled in resolved config' });
    }
  }

  const taskFamilies: TaskFamilyKind[] = ['foreground', 'background_shell'];
  if (features.subAgents) {
    taskFamilies.push('subagent');
  }

  return {
    assembly,
    taskCapabilities,
    childScope,
    diagnostics: { enabled, disabled, taskFamilies },
  };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/capabilityPlan.test.ts --no-coverage`
Expected: All PASS.

- [ ] **Step 5: Run build**

Run: `npm run build`
Expected: 0 errors.

- [ ] **Step 6: Commit**

```bash
git add src/capabilityPlan.ts src/__tests__/capabilityPlan.test.ts
git commit -m "feat(82): add RuntimeCapabilityPlan builder and types"
```

---

### Task 3: Deprecate Team System

**Files:**
- Modify: `src/team.ts` (add @deprecated JSDoc to class and exports)
- Modify: `src/teamMailbox.ts` (add @deprecated JSDoc)
- Modify: `src/teamTasks.ts` (add @deprecated JSDoc)
- Modify: `src/tools/teamTools.ts` (add @deprecated JSDoc)

This is a documentation-only change. No behavioral changes, no deletions.

- [ ] **Step 1: Add @deprecated to team.ts**

Add `@deprecated` JSDoc to the `TeamManager` class and the file-level comment in `src/team.ts`:

At the top of the file, update the module comment to include:
```typescript
/**
 * Team System (Feature #23)
 *
 * @deprecated Feature 82 deprecates the team system. Sub-agents (Feature 18)
 * provide equivalent capabilities. Team tools are no longer injected into
 * the runner. This module is retained for backward compatibility.
 *
 * ...existing description...
 */
```

Add `@deprecated` to the `TeamManager` class:
```typescript
/**
 * @deprecated Use SubAgentManager directly instead. See Feature 82.
 */
export class TeamManager {
```

- [ ] **Step 2: Add @deprecated to teamMailbox.ts, teamTasks.ts, teamTools.ts**

Same pattern for each file. Add `@deprecated` to the file-level comment and main exports:

`src/teamMailbox.ts`:
```typescript
/**
 * Team Mailbox System
 *
 * @deprecated Part of the deprecated team system (Feature 82).
 */
```

`src/teamTasks.ts`:
```typescript
/**
 * Team Shared Tasks
 *
 * @deprecated Part of the deprecated team system (Feature 82).
 */
```

`src/tools/teamTools.ts`:
```typescript
/**
 * Team Tools
 *
 * @deprecated Part of the deprecated team system (Feature 82).
 * Team tools are no longer injected into the runner.
 */
```

- [ ] **Step 3: Run build to verify no breakage**

Run: `npm run build`
Expected: 0 errors. JSDoc-only changes cannot break compilation.

- [ ] **Step 4: Commit**

```bash
git add src/team.ts src/teamMailbox.ts src/teamTasks.ts src/tools/teamTools.ts
git commit -m "deprecate(82): mark team system as deprecated in favor of sub-agents"
```

---

### Task 4: Runner Integration -- Remove Teams, Use Capability Plan

**Files:**
- Modify: `src/runner.ts` (remove team init, call buildCapabilityPlan, emit diagnostic)
- Modify: `src/requestPreparation.ts` (remove team mailbox injection)
- Modify: `src/__tests__/runner.test.ts` (add capability plan test, verify no team tools)

This is the integration task. It removes team wiring from the runner and adds capability plan construction.

- [ ] **Step 1: Read runner.ts to identify all team-related code blocks**

The implementer must read `src/runner.ts` and identify these team-related blocks:
1. **Imports** (lines ~96-97): `TeamManager` from `./team`, `createTeamTools` from `./tools/teamTools`
2. **Team init** (lines ~675-704): `TeamManager` creation, `createTeamTools()`, tool merging
3. **SubAgent teamManager reference** (line ~728): `teamManager` passed to SubAgentManager, `createSubAgentTools(subAgentManager, { teamManager })`
4. **Turn preparation** (lines ~1236-1238): `activeTeamName`, `currentTeamAgentName`, `teamManager` passed to `prepareTurnRequest`
5. **create_team handler** (lines ~1532-1549): `onCreateTeamResult` callback in tool execution
6. **Finally block** (lines ~1789-1810): team member activity cleanup, `teamManager.cleanupAll()`

Also read `src/requestPreparation.ts` for team mailbox injection (lines ~29-31, 54-77).

- [ ] **Step 2: Remove team imports from runner.ts**

Remove or comment out:
```typescript
// import { TeamManager } from './team';
// import { createTeamTools } from './tools/teamTools';
```

- [ ] **Step 3: Remove team initialization block from runner.ts**

Remove the entire Team System block (lines ~675-704):
```typescript
// DELETE: const currentTeamAgentName = ...
// DELETE: const activeTeamNameRef = ...
// DELETE: const teamManager = new TeamManager({ ... })
// DELETE: const baseTeamTools = createTeamTools(teamManager, { ... })
// DELETE: effectiveTools = [...effectiveTools, ...baseTeamTools];
// DELETE: log().info(`Team tools registered ...`);
```

Also remove `teamManager` from the SubAgentManager config and `createSubAgentTools` call:
```typescript
// Change from:
//   teamManager,
// in SubAgentManager config, and:
//   createSubAgentTools(subAgentManager, { teamManager })
// to:
//   createSubAgentTools(subAgentManager)
```

- [ ] **Step 4: Remove team references from turn preparation**

Remove `activeTeamName`, `currentTeamAgentName`, `teamManager` from the `prepareTurnRequest()` call.

- [ ] **Step 5: Remove create_team handler from tool execution**

Remove the `onCreateTeamResult` callback.

- [ ] **Step 6: Remove team cleanup from finally block**

Remove the `teamManager.setMemberActive(...)` and `teamManager.cleanupAll()` blocks.

- [ ] **Step 7: Remove team parameters from requestPreparation.ts**

In `src/requestPreparation.ts`:
- Remove `TeamMailboxMessage` and `TeamMailboxReader` interfaces
- Remove `activeTeamName`, `currentTeamAgentName`, `teamManager` from `PrepareTurnRequestParams`
- Remove the mailbox injection block (the `if (activeTeamName && teamManager)` block)
- Remove `injectedTeamMessages` from `PrepareTurnRequestResult`

- [ ] **Step 8: Add buildCapabilityPlan call to runner.ts**

After `assembleRuntime()` in runner.ts, add:
```typescript
import { buildCapabilityPlan } from './capabilityPlan';

// After assembled = assembleRuntime(...)
const capabilityPlan = buildCapabilityPlan(assembled, appConfig);
log().info('Capability plan resolved', {
  taskFamilies: capabilityPlan.diagnostics.taskFamilies,
  enabledCount: capabilityPlan.diagnostics.enabled.length,
  disabledCount: capabilityPlan.diagnostics.disabled.length,
});
```

- [ ] **Step 9: Add tests**

Add to `src/__tests__/runner.test.ts`:

```typescript
describe('Feature 82: Capability plan and team deprecation', () => {
  it('team tools are not present in effective tools', async () => {
    // Use existing mock patterns to run a minimal agent
    // After run, check that no tool named 'create_team', 'send_message',
    // 'team_create_task' etc. was in the tool calls or tool list
    // The key assertion: team tools should NOT be available
  });
});
```

The implementer should adapt this to the existing runner test mock patterns.

- [ ] **Step 10: Run build and tests**

Run: `npm run build && npx jest src/__tests__/runner.test.ts src/__tests__/capabilityPlan.test.ts src/__tests__/taskFamily.test.ts --no-coverage`
Expected: All PASS. Build clean.

- [ ] **Step 11: Commit**

```bash
git add src/runner.ts src/requestPreparation.ts src/__tests__/runner.test.ts
git commit -m "feat(82): integrate capability plan, remove team wiring from runner"
```

---

### Task 5: Export Public API and Update Feature Tracking

**Files:**
- Modify: `src/index.ts` (export new types)
- Modify: `.codebuddy/feature_list.json` (update passes, test_files)
- Modify: `.codebuddy/progress.md` (append status entry)
- Modify: `docs/specs/82.md` (update status to DONE)

- [ ] **Step 1: Export from index.ts**

Add to `src/index.ts`:

```typescript
// Task Family (Feature 82)
export {
  toTaskFamilyState,
  toTaskFamilyResult,
  isTerminalTaskState,
  TASK_FAMILY_KINDS,
  TASK_FAMILY_TERMINAL_STATES,
} from './taskFamily';
export type {
  TaskFamilyKind,
  TaskFamilyState,
  TaskFamilyResult,
} from './taskFamily';

// Capability Plan (Feature 82)
export {
  buildCapabilityPlan,
} from './capabilityPlan';
export type {
  RuntimeCapabilityPlan,
  ChildRuntimeScope,
  CapabilityDiagnostics,
  CapabilitySource,
} from './capabilityPlan';
```

- [ ] **Step 2: Update feature_list.json**

Set `passes: true` for feature 82, add test_files:

```json
{
  "id": 82,
  "passes": true,
  "test_files": ["src/__tests__/capabilityPlan.test.ts", "src/__tests__/taskFamily.test.ts", "src/__tests__/runner.test.ts"]
}
```

- [ ] **Step 3: Append progress entry to progress.md**

- [ ] **Step 4: Update spec status**

Change status in `docs/specs/82.md` from `SPEC` to `DONE`.

- [ ] **Step 5: Run full build and lint**

Run: `npm run build && npm run lint`
Expected: 0 new errors.

- [ ] **Step 6: Run all affected tests**

Run: `npx jest src/__tests__/capabilityPlan.test.ts src/__tests__/taskFamily.test.ts src/__tests__/runner.test.ts --no-coverage`
Expected: All PASS.

- [ ] **Step 7: Commit**

```bash
git add src/index.ts .codebuddy/feature_list.json .codebuddy/progress.md docs/specs/82.md
git commit -m "docs(82): export API, mark capability assembly convergence as complete"
```
