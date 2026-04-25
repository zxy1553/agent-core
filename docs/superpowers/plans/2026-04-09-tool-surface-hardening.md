# Feature 77: Tool Surface Hardening -- Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Introduce a runtime-owned ToolSurface model that makes tool exposure, budget, and injection transitions explicit and testable -- replacing the implicit array-mutation approach scattered across runner.ts.

**Architecture:** A new `src/toolSurface.ts` module defines the `RuntimeToolDescriptor`, `ToolSurface`, and `ToolExposurePolicy` types plus a pure `buildToolSurface()` function that computes the exposed/hidden/deferred tool sets. The existing `toolSelector.ts` becomes one policy input rather than the whole control plane. `toolCompression.ts` integrates as the budget stage. Runner.ts delegates surface computation to the new module. A `tool_surface_changed` event provides adapter-independent diagnostics.

**Tech Stack:** TypeScript strict mode, Jest for tests, existing ToolDefinition/LLMToolDefinition types.

**Spec:** `docs/specs/77.md`

---

## File Structure

| File | Action | Responsibility |
|------|--------|---------------|
| `src/toolSurface.ts` | **Create** | RuntimeToolDescriptor, ToolSurface, ToolExposurePolicy, buildToolSurface(), evolveToolSurface(), getToolSurfaceDiagnostics() |
| `src/__tests__/toolSurface.test.ts` | **Create** | ~50 unit tests for surface building, budget, injection, diagnostics |
| `src/toolCompression.ts` | Modify | Export `applyBudgetCompression()` that wraps existing compression with budget-aware thresholds |
| `src/toolSelector.ts` | Modify | Extract category/intent logic into a helper consumed by toolSurface; no breaking changes |
| `src/types.ts` | Modify (lines 188-190) | Add `tool_surface_changed` to AgentStreamEventType enum |
| `src/events.ts` | Modify (CoreEvent union) | Add `ToolSurfaceChangedEvent` to CoreEvent union |
| `src/runner.ts` | Modify (lines 512-861) | Replace inline tool assembly with buildToolSurface() + evolveToolSurface() |
| `src/index.ts` | Modify (end of file) | Export new public API |

---

### Task 1: Define Core Types in toolSurface.ts

**Files:**
- Create: `src/toolSurface.ts`
- Create: `src/__tests__/toolSurface.test.ts`

- [ ] **Step 1: Create the module with all type definitions**

```typescript
// src/toolSurface.ts

import type { ToolDefinition } from './types';
import type { LLMToolDefinition } from './llm/types';

// --- Tool Source Classification ---

export type ToolSource = 'builtin' | 'mcp' | 'plugin' | 'meta' | 'background' | 'team' | 'subagent';

export type ToolCapabilityClass = 'read' | 'write' | 'execute' | 'meta' | 'mixed';

export type ToolExposureLevel = 'always' | 'selected' | 'deferred' | 'excluded';

// --- Runtime Tool Descriptor ---

export interface RuntimeToolDescriptor {
  name: string;
  source: ToolSource;
  definition: ToolDefinition;

  // Structured semantics (AC-77.2)
  capabilityClass: ToolCapabilityClass;
  mutating: boolean;
  parallelSafe: boolean;
  approvalRequired: boolean;

  // Exposure control
  exposureLevel: ToolExposureLevel;
  categories: string[];
  compressed: boolean;
  compressionSavedTokens: number;

  // Budget
  tokenEstimate: number;
}

// --- Tool Surface (AC-77.1) ---

export interface ToolSurface {
  available: RuntimeToolDescriptor[];
  exposed: RuntimeToolDescriptor[];
  hidden: RuntimeToolDescriptor[];
  deferred: RuntimeToolDescriptor[];
  excluded: RuntimeToolDescriptor[];

  // Budget accounting (AC-77.5)
  tokenBudget: number;
  tokenUsed: number;
  tokenRemaining: number;

  // Diagnostics (AC-77.7)
  exposureReasoning: string[];
  compressionApplied: boolean;
  selectionApplied: boolean;
  maxToolsLimit: number;
}

// --- Exposure Policy (AC-77.3) ---

export interface ToolExposurePolicy {
  maxTools: number;
  tokenBudget: number;
  alwaysExposeTools: string[];
  alwaysExposeCategories: string[];
  excludeTools: string[];
  excludeCategories: string[];
  enableSelection: boolean;
  enableCompression: boolean;
  compressionMaxChars: number;
  enableMetaTool: boolean;
  maxMcpTools: number;
  maxPluginTools: number;
  toolRules: Record<string, boolean> | null;
}

// --- Surface Evolution (AC-77.4) ---

export type SurfaceTransitionKind =
  | 'initial_build'
  | 'tools_requested'
  | 'model_switched'
  | 'agent_changed';

export interface SurfaceTransition {
  kind: SurfaceTransitionKind;
  toolsAdded: string[];
  toolsRemoved: string[];
  reason: string;
}

// --- Diagnostics (AC-77.7) ---

export interface ToolSurfaceDiagnostics {
  totalAvailable: number;
  totalExposed: number;
  totalHidden: number;
  totalDeferred: number;
  totalExcluded: number;
  tokenBudgetUsed: number;
  tokenBudgetTotal: number;
  compressedToolCount: number;
  injectedSinceStart: string[];
  transitions: SurfaceTransition[];
  bySource: Record<ToolSource, number>;
}

// --- Defaults ---

export const DEFAULT_EXPOSURE_POLICY: ToolExposurePolicy = {
  maxTools: 128,
  tokenBudget: 50000,
  alwaysExposeTools: [],
  alwaysExposeCategories: ['FILE_CORE'],
  excludeTools: [],
  excludeCategories: [],
  enableSelection: false,
  enableCompression: false,
  compressionMaxChars: 200,
  enableMetaTool: true,
  maxMcpTools: 50,
  maxPluginTools: 30,
  toolRules: null,
};

export function createEmptyToolSurface(): ToolSurface {
  return {
    available: [],
    exposed: [],
    hidden: [],
    deferred: [],
    excluded: [],
    tokenBudget: DEFAULT_EXPOSURE_POLICY.tokenBudget,
    tokenUsed: 0,
    tokenRemaining: DEFAULT_EXPOSURE_POLICY.tokenBudget,
    exposureReasoning: [],
    compressionApplied: false,
    selectionApplied: false,
    maxToolsLimit: DEFAULT_EXPOSURE_POLICY.maxTools,
  };
}
```

- [ ] **Step 2: Create test file with type import smoke tests**

```typescript
// src/__tests__/toolSurface.test.ts
import {
  type ToolSource,
  type ToolCapabilityClass,
  type ToolExposureLevel,
  type RuntimeToolDescriptor,
  type ToolSurface,
  type ToolExposurePolicy,
  type SurfaceTransition,
  type ToolSurfaceDiagnostics,
  DEFAULT_EXPOSURE_POLICY,
  createEmptyToolSurface,
} from '../toolSurface';

describe('toolSurface types', () => {
  test('DEFAULT_EXPOSURE_POLICY has expected defaults', () => {
    expect(DEFAULT_EXPOSURE_POLICY.maxTools).toBe(128);
    expect(DEFAULT_EXPOSURE_POLICY.tokenBudget).toBe(50000);
    expect(DEFAULT_EXPOSURE_POLICY.alwaysExposeCategories).toEqual(['FILE_CORE']);
    expect(DEFAULT_EXPOSURE_POLICY.enableSelection).toBe(false);
    expect(DEFAULT_EXPOSURE_POLICY.enableCompression).toBe(false);
    expect(DEFAULT_EXPOSURE_POLICY.enableMetaTool).toBe(true);
    expect(DEFAULT_EXPOSURE_POLICY.maxMcpTools).toBe(50);
    expect(DEFAULT_EXPOSURE_POLICY.maxPluginTools).toBe(30);
  });

  test('createEmptyToolSurface returns clean state', () => {
    const surface = createEmptyToolSurface();
    expect(surface.available).toEqual([]);
    expect(surface.exposed).toEqual([]);
    expect(surface.hidden).toEqual([]);
    expect(surface.deferred).toEqual([]);
    expect(surface.excluded).toEqual([]);
    expect(surface.tokenUsed).toBe(0);
    expect(surface.compressionApplied).toBe(false);
    expect(surface.selectionApplied).toBe(false);
    expect(surface.maxToolsLimit).toBe(128);
  });
});
```

- [ ] **Step 3: Run test to verify it passes**

Run: `npx jest src/__tests__/toolSurface.test.ts --no-coverage`
Expected: 2 tests PASS

- [ ] **Step 4: Run build to verify types compile**

Run: `npm run build`
Expected: 0 TypeScript errors

- [ ] **Step 5: Commit**

```bash
git add src/toolSurface.ts src/__tests__/toolSurface.test.ts
git commit -m "feat(77): add tool surface types and failure taxonomy"
```

---

### Task 2: Implement classifyToolDescriptor()

This is the function that wraps a raw ToolDefinition into a RuntimeToolDescriptor with structured semantics.

**Files:**
- Modify: `src/toolSurface.ts`
- Modify: `src/__tests__/toolSurface.test.ts`

- [ ] **Step 1: Write failing tests for descriptor classification**

Add to `src/__tests__/toolSurface.test.ts`:

```typescript
import {
  classifyToolDescriptor,
} from '../toolSurface';
import type { ToolDefinition } from '../types';

function makeTool(overrides: Partial<ToolDefinition> & { name: string }): ToolDefinition {
  return {
    description: 'test tool',
    parameters: { type: 'object', properties: {} },
    execute: async () => 'ok',
    ...overrides,
  };
}

describe('classifyToolDescriptor', () => {
  test('builtin read_file -> source=builtin, read, non-mutating, parallel-safe', () => {
    const tool = makeTool({ name: 'read_file', description: 'Read file contents' });
    const desc = classifyToolDescriptor(tool);
    expect(desc.source).toBe('builtin');
    expect(desc.capabilityClass).toBe('read');
    expect(desc.mutating).toBe(false);
    expect(desc.parallelSafe).toBe(true);
    expect(desc.exposureLevel).toBe('always');
  });

  test('builtin write_file -> write, mutating, not parallel-safe', () => {
    const tool = makeTool({ name: 'write_file', description: 'Write file', supportsParallel: false });
    const desc = classifyToolDescriptor(tool);
    expect(desc.capabilityClass).toBe('write');
    expect(desc.mutating).toBe(true);
    expect(desc.parallelSafe).toBe(false);
  });

  test('builtin execute_command -> execute class', () => {
    const tool = makeTool({ name: 'execute_command', supportsParallel: false });
    const desc = classifyToolDescriptor(tool);
    expect(desc.capabilityClass).toBe('execute');
    expect(desc.mutating).toBe(true);
  });

  test('builtin request_tools -> meta class', () => {
    const tool = makeTool({ name: 'request_tools' });
    const desc = classifyToolDescriptor(tool);
    expect(desc.source).toBe('meta');
    expect(desc.capabilityClass).toBe('meta');
    expect(desc.mutating).toBe(false);
  });

  test('builtin update_plan -> meta class', () => {
    const tool = makeTool({ name: 'update_plan' });
    const desc = classifyToolDescriptor(tool);
    expect(desc.capabilityClass).toBe('meta');
  });

  test('MCP tool (name with __) -> source=mcp', () => {
    const tool = makeTool({ name: 'server__do_thing', description: 'Does a thing' });
    const desc = classifyToolDescriptor(tool);
    expect(desc.source).toBe('mcp');
    expect(desc.exposureLevel).toBe('selected');
  });

  test('tool with requiresApproval -> approvalRequired=true', () => {
    const tool = makeTool({ name: 'write_file', requiresApproval: 'always' });
    const desc = classifyToolDescriptor(tool);
    expect(desc.approvalRequired).toBe(true);
  });

  test('tool with requiresApproval=never -> approvalRequired=false', () => {
    const tool = makeTool({ name: 'read_file', requiresApproval: 'never' });
    const desc = classifyToolDescriptor(tool);
    expect(desc.approvalRequired).toBe(false);
  });

  test('spawn_background_task -> source=background', () => {
    const tool = makeTool({ name: 'spawn_background_task' });
    const desc = classifyToolDescriptor(tool);
    expect(desc.source).toBe('background');
  });

  test('spawn_agent -> source=subagent', () => {
    const tool = makeTool({ name: 'spawn_agent' });
    const desc = classifyToolDescriptor(tool);
    expect(desc.source).toBe('subagent');
  });

  test('team tool (send_team_message) -> source=team', () => {
    const tool = makeTool({ name: 'send_team_message' });
    const desc = classifyToolDescriptor(tool);
    expect(desc.source).toBe('team');
  });

  test('unknown tool defaults to builtin/mixed', () => {
    const tool = makeTool({ name: 'custom_thing' });
    const desc = classifyToolDescriptor(tool);
    expect(desc.source).toBe('builtin');
    expect(desc.capabilityClass).toBe('mixed');
  });

  test('tokenEstimate is positive number', () => {
    const tool = makeTool({ name: 'read_file', description: 'Read a file from disk' });
    const desc = classifyToolDescriptor(tool);
    expect(desc.tokenEstimate).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/toolSurface.test.ts --no-coverage`
Expected: FAIL -- `classifyToolDescriptor is not a function`

- [ ] **Step 3: Implement classifyToolDescriptor**

Add to `src/toolSurface.ts`:

```typescript
import { estimateToolTokens } from './toolCompression';
import { getToolCategory, ToolCategory } from './toolSelector';

// --- Tool name classification tables ---

const READ_TOOLS = new Set([
  'read_file', 'list_dir', 'file_exists', 'grep_search', 'search_files',
  'view_image', 'web_fetch', 'web_search', 'get_background_task_result',
  'check_background_tasks',
]);

const WRITE_TOOLS = new Set([
  'write_file', 'edit_file', 'delete_file', 'multi_edit_file', 'apply_patch',
  'save_memory',
]);

const EXECUTE_TOOLS = new Set(['execute_command']);

const META_TOOLS = new Set(['request_tools', 'update_plan', 'get_plan', 'clear_plan']);

const BACKGROUND_TOOLS = new Set([
  'spawn_background_task', 'check_background_tasks', 'get_background_task_result',
]);

const SUBAGENT_TOOLS = new Set([
  'spawn_agent', 'send_input', 'wait_agent', 'close_agent',
]);

const TEAM_TOOLS = new Set([
  'send_team_message', 'read_team_inbox', 'create_shared_task',
  'update_shared_task', 'list_shared_tasks',
]);

const BUILTIN_TOOL_NAMES = new Set([
  ...READ_TOOLS, ...WRITE_TOOLS, ...EXECUTE_TOOLS, ...META_TOOLS,
  ...BACKGROUND_TOOLS, ...SUBAGENT_TOOLS, ...TEAM_TOOLS,
]);

export function classifyToolDescriptor(
  tool: ToolDefinition,
  sourceOverride?: ToolSource,
): RuntimeToolDescriptor {
  const source = sourceOverride ?? inferToolSource(tool.name);
  const capabilityClass = inferCapabilityClass(tool.name);
  const mutating = capabilityClass === 'write' || capabilityClass === 'execute';
  const parallelSafe = tool.supportsParallel !== false;
  const approvalRequired = tool.requiresApproval != null && tool.requiresApproval !== 'never';
  const categories = getToolCategorySafe(tool);

  // Exposure level: builtins in FILE_CORE are always, meta tools always, others selected
  const exposureLevel = inferExposureLevel(tool.name, source, categories);

  // Token estimate using existing heuristic
  const llmTool: LLMToolDefinition = {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  };
  const tokenEstimate = estimateToolTokens(llmTool);

  return {
    name: tool.name,
    source,
    definition: tool,
    capabilityClass,
    mutating,
    parallelSafe,
    approvalRequired,
    exposureLevel,
    categories,
    compressed: false,
    compressionSavedTokens: 0,
    tokenEstimate,
  };
}

function inferToolSource(name: string): ToolSource {
  if (META_TOOLS.has(name)) return 'meta';
  if (BACKGROUND_TOOLS.has(name)) return 'background';
  if (SUBAGENT_TOOLS.has(name)) return 'subagent';
  if (TEAM_TOOLS.has(name)) return 'team';
  if (name.includes('__')) return 'mcp';
  return 'builtin';
}

function inferCapabilityClass(name: string): ToolCapabilityClass {
  if (META_TOOLS.has(name)) return 'meta';
  if (READ_TOOLS.has(name)) return 'read';
  if (WRITE_TOOLS.has(name)) return 'write';
  if (EXECUTE_TOOLS.has(name)) return 'execute';
  return 'mixed';
}

function inferExposureLevel(
  name: string,
  source: ToolSource,
  categories: string[],
): ToolExposureLevel {
  // Always expose: FILE_CORE category tools + meta tools
  if (categories.includes('FILE_CORE') || source === 'meta') return 'always';
  // MCP/plugin tools default to selected (budget-dependent)
  if (source === 'mcp' || source === 'plugin') return 'selected';
  // Other builtins default to selected
  return 'selected';
}

function getToolCategorySafe(tool: ToolDefinition): string[] {
  try {
    const cats = getToolCategory(tool);
    return Array.isArray(cats) ? cats.map(String) : [String(cats)];
  } catch {
    return ['UNKNOWN'];
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/toolSurface.test.ts --no-coverage`
Expected: All ~15 tests PASS

- [ ] **Step 5: Run build**

Run: `npm run build`
Expected: 0 errors

- [ ] **Step 6: Commit**

```bash
git add src/toolSurface.ts src/__tests__/toolSurface.test.ts
git commit -m "feat(77): implement classifyToolDescriptor with structured semantics"
```

---

### Task 3: Implement buildToolSurface()

The core function that computes the full tool surface from a list of tools + policy.

**Files:**
- Modify: `src/toolSurface.ts`
- Modify: `src/__tests__/toolSurface.test.ts`

- [ ] **Step 1: Write failing tests for surface building**

Add to `src/__tests__/toolSurface.test.ts`:

```typescript
import {
  buildToolSurface,
  DEFAULT_EXPOSURE_POLICY,
  type ToolExposurePolicy,
} from '../toolSurface';

function makePolicy(overrides: Partial<ToolExposurePolicy> = {}): ToolExposurePolicy {
  return { ...DEFAULT_EXPOSURE_POLICY, ...overrides };
}

describe('buildToolSurface', () => {
  const readFile = makeTool({ name: 'read_file', description: 'Read file' });
  const writeFile = makeTool({ name: 'write_file', description: 'Write file', supportsParallel: false });
  const editFile = makeTool({ name: 'edit_file', description: 'Edit file', supportsParallel: false });
  const listDir = makeTool({ name: 'list_dir', description: 'List directory' });
  const grepSearch = makeTool({ name: 'grep_search', description: 'Search files' });
  const executeCmd = makeTool({ name: 'execute_command', description: 'Run shell command', supportsParallel: false });
  const requestTools = makeTool({ name: 'request_tools', description: 'Request more tools' });
  const mcpTool = makeTool({ name: 'server__action', description: 'MCP action' });

  const allTestTools = [readFile, writeFile, editFile, listDir, grepSearch, executeCmd, requestTools, mcpTool];

  test('basic build: all tools go to available', () => {
    const surface = buildToolSurface(allTestTools, makePolicy());
    expect(surface.available.length).toBe(allTestTools.length);
  });

  test('exposed tools respect maxTools limit', () => {
    const surface = buildToolSurface(allTestTools, makePolicy({ maxTools: 3 }));
    expect(surface.exposed.length).toBeLessThanOrEqual(3);
    // FILE_CORE always-expose tools should be prioritized
    const exposedNames = surface.exposed.map(t => t.name);
    expect(exposedNames).toContain('read_file');
    expect(exposedNames).toContain('list_dir');
  });

  test('always-expose tools are in exposed even under tight budget', () => {
    const surface = buildToolSurface(allTestTools, makePolicy({ maxTools: 2 }));
    const exposedNames = surface.exposed.map(t => t.name);
    // FILE_CORE tools (read_file, list_dir, file_exists) should be prioritized
    expect(exposedNames).toContain('read_file');
  });

  test('excluded tools go to excluded list', () => {
    const surface = buildToolSurface(allTestTools, makePolicy({ excludeTools: ['execute_command'] }));
    const excludedNames = surface.excluded.map(t => t.name);
    expect(excludedNames).toContain('execute_command');
    const exposedNames = surface.exposed.map(t => t.name);
    expect(exposedNames).not.toContain('execute_command');
  });

  test('excluded categories remove all tools in that category', () => {
    const surface = buildToolSurface(allTestTools, makePolicy({ excludeCategories: ['SHELL'] }));
    const excludedNames = surface.excluded.map(t => t.name);
    expect(excludedNames).toContain('execute_command');
  });

  test('toolRules can disable specific tools', () => {
    const surface = buildToolSurface(allTestTools, makePolicy({
      toolRules: { 'execute_command': false },
    }));
    const excludedNames = surface.excluded.map(t => t.name);
    expect(excludedNames).toContain('execute_command');
  });

  test('toolRules can force-enable tools', () => {
    // Force enable a tool that would normally be excluded
    const surface = buildToolSurface(allTestTools, makePolicy({
      excludeTools: ['execute_command'],
      toolRules: { 'execute_command': true },
    }));
    const exposedNames = surface.exposed.map(t => t.name);
    expect(exposedNames).toContain('execute_command');
  });

  test('hidden tools are non-excluded tools that did not fit in exposed', () => {
    const surface = buildToolSurface(allTestTools, makePolicy({ maxTools: 3 }));
    expect(surface.hidden.length).toBeGreaterThan(0);
    // hidden + exposed + excluded = available
    expect(surface.exposed.length + surface.hidden.length + surface.excluded.length)
      .toBe(surface.available.length);
  });

  test('MCP tools respect maxMcpTools limit', () => {
    const manyMcp = Array.from({ length: 60 }, (_, i) =>
      makeTool({ name: `mcp_server__tool_${i}`, description: `MCP tool ${i}` }),
    );
    const surface = buildToolSurface(manyMcp, makePolicy({ maxMcpTools: 10 }));
    const exposedMcp = surface.exposed.filter(t => t.source === 'mcp');
    expect(exposedMcp.length).toBeLessThanOrEqual(10);
  });

  test('token budget tracking is populated', () => {
    const surface = buildToolSurface(allTestTools, makePolicy());
    expect(surface.tokenUsed).toBeGreaterThan(0);
    expect(surface.tokenRemaining).toBe(surface.tokenBudget - surface.tokenUsed);
  });

  test('exposureReasoning has at least one entry', () => {
    const surface = buildToolSurface(allTestTools, makePolicy());
    expect(surface.exposureReasoning.length).toBeGreaterThan(0);
  });

  test('with selection enabled + user input, uses intent filtering', () => {
    const surface = buildToolSurface(allTestTools, makePolicy({ enableSelection: true }), 'read the file');
    const exposedNames = surface.exposed.map(t => t.name);
    expect(exposedNames).toContain('read_file');
    expect(surface.selectionApplied).toBe(true);
  });

  test('alwaysExposeTools forces specific tools into exposed', () => {
    const surface = buildToolSurface(allTestTools, makePolicy({
      maxTools: 2,
      alwaysExposeTools: ['execute_command'],
    }));
    const exposedNames = surface.exposed.map(t => t.name);
    expect(exposedNames).toContain('execute_command');
  });

  test('empty tool list produces empty surface', () => {
    const surface = buildToolSurface([], makePolicy());
    expect(surface.available).toEqual([]);
    expect(surface.exposed).toEqual([]);
    expect(surface.tokenUsed).toBe(0);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/toolSurface.test.ts --no-coverage`
Expected: FAIL -- `buildToolSurface is not a function`

- [ ] **Step 3: Implement buildToolSurface**

Add to `src/toolSurface.ts`:

```typescript
import { selectTools, type ToolSelectionConfig } from './toolSelector';
import { compressToolDescriptions, estimateTotalToolTokens } from './toolCompression';

export function buildToolSurface(
  tools: ToolDefinition[],
  policy: ToolExposurePolicy,
  userInput?: string,
): ToolSurface {
  if (tools.length === 0) {
    return createEmptyToolSurface();
  }

  const reasoning: string[] = [];

  // Step 1: Classify all tools into descriptors
  const allDescriptors = tools.map(t => classifyToolDescriptor(t));
  reasoning.push(`Classified ${allDescriptors.length} tools`);

  // Step 2: Apply exclusion rules (toolRules + excludeTools + excludeCategories)
  const { eligible, excluded } = applyExclusions(allDescriptors, policy, reasoning);

  // Step 3: Determine always-exposed tools
  const { alwaysExposed, remaining } = separateAlwaysExposed(eligible, policy, reasoning);

  // Step 4: Apply intent-based selection if enabled
  let selected: RuntimeToolDescriptor[];
  let hidden: RuntimeToolDescriptor[];
  let selectionApplied = false;

  if (policy.enableSelection && userInput) {
    const selectionResult = applyIntentSelection(remaining, userInput, policy, reasoning);
    selected = selectionResult.selected;
    hidden = selectionResult.hidden;
    selectionApplied = true;
  } else {
    selected = remaining;
    hidden = [];
  }

  // Step 5: Apply per-source limits (maxMcpTools, maxPluginTools)
  const { withinLimits, overLimit } = applySourceLimits(selected, policy, reasoning);
  hidden = [...hidden, ...overLimit];

  // Step 6: Combine always-exposed + selected, enforce maxTools
  let exposed = [...alwaysExposed, ...withinLimits];
  if (exposed.length > policy.maxTools) {
    const overflow = exposed.slice(policy.maxTools);
    exposed = exposed.slice(0, policy.maxTools);
    hidden = [...hidden, ...overflow];
    reasoning.push(`Truncated to ${policy.maxTools} tools (${overflow.length} moved to hidden)`);
  }

  // Step 7: Compute token budget
  const llmTools = exposed.map(d => ({
    type: 'function' as const,
    function: { name: d.name, description: d.definition.description, parameters: d.definition.parameters },
  }));
  let tokenUsed = estimateTotalToolTokens(llmTools);

  // Step 8: Apply compression if needed/enabled
  let compressionApplied = false;
  if (policy.enableCompression || exposed.length > 80) {
    const beforeTokens = tokenUsed;
    const compressed = compressToolDescriptions(llmTools, policy.compressionMaxChars);
    tokenUsed = estimateTotalToolTokens(compressed);
    const saved = beforeTokens - tokenUsed;
    if (saved > 0) {
      compressionApplied = true;
      reasoning.push(`Compression saved ${saved} tokens (${beforeTokens} -> ${tokenUsed})`);
      // Mark compressed descriptors
      const compressedNames = new Set(compressed.filter((c, i) =>
        JSON.stringify(c) !== JSON.stringify(llmTools[i]),
      ).map(c => c.function.name));
      for (const desc of exposed) {
        if (compressedNames.has(desc.name)) {
          desc.compressed = true;
        }
      }
    }
  }

  // Step 9: Mark deferred tools (hidden tools eligible for request_tools injection)
  const deferred = hidden.filter(d => d.source === 'mcp' || d.source === 'plugin' || d.exposureLevel === 'selected');
  const trueHidden = hidden.filter(d => !deferred.includes(d));

  reasoning.push(`Surface: ${exposed.length} exposed, ${deferred.length} deferred, ${trueHidden.length} hidden, ${excluded.length} excluded`);

  return {
    available: allDescriptors,
    exposed,
    hidden: trueHidden,
    deferred,
    excluded,
    tokenBudget: policy.tokenBudget,
    tokenUsed,
    tokenRemaining: policy.tokenBudget - tokenUsed,
    exposureReasoning: reasoning,
    compressionApplied,
    selectionApplied,
    maxToolsLimit: policy.maxTools,
  };
}

// --- Internal helpers ---

function applyExclusions(
  descriptors: RuntimeToolDescriptor[],
  policy: ToolExposurePolicy,
  reasoning: string[],
): { eligible: RuntimeToolDescriptor[]; excluded: RuntimeToolDescriptor[] } {
  const eligible: RuntimeToolDescriptor[] = [];
  const excluded: RuntimeToolDescriptor[] = [];

  for (const desc of descriptors) {
    // toolRules override: explicit true = force include, explicit false = exclude
    if (policy.toolRules) {
      if (policy.toolRules[desc.name] === false) {
        desc.exposureLevel = 'excluded';
        excluded.push(desc);
        continue;
      }
      if (policy.toolRules[desc.name] === true) {
        // Force include, skip other exclusion checks
        eligible.push(desc);
        continue;
      }
    }

    // Exclude by name
    if (policy.excludeTools.includes(desc.name)) {
      desc.exposureLevel = 'excluded';
      excluded.push(desc);
      continue;
    }

    // Exclude by category
    if (desc.categories.some(c => policy.excludeCategories.includes(c))) {
      desc.exposureLevel = 'excluded';
      excluded.push(desc);
      continue;
    }

    eligible.push(desc);
  }

  if (excluded.length > 0) {
    reasoning.push(`Excluded ${excluded.length} tools by rules/config`);
  }
  return { eligible, excluded };
}

function separateAlwaysExposed(
  eligible: RuntimeToolDescriptor[],
  policy: ToolExposurePolicy,
  reasoning: string[],
): { alwaysExposed: RuntimeToolDescriptor[]; remaining: RuntimeToolDescriptor[] } {
  const alwaysExposed: RuntimeToolDescriptor[] = [];
  const remaining: RuntimeToolDescriptor[] = [];

  const alwaysNames = new Set(policy.alwaysExposeTools);
  const alwaysCats = new Set(policy.alwaysExposeCategories);

  for (const desc of eligible) {
    const isAlways =
      desc.exposureLevel === 'always' ||
      alwaysNames.has(desc.name) ||
      desc.categories.some(c => alwaysCats.has(c));

    if (isAlways) {
      desc.exposureLevel = 'always';
      alwaysExposed.push(desc);
    } else {
      remaining.push(desc);
    }
  }

  if (alwaysExposed.length > 0) {
    reasoning.push(`${alwaysExposed.length} always-exposed tools`);
  }
  return { alwaysExposed, remaining };
}

function applyIntentSelection(
  tools: RuntimeToolDescriptor[],
  userInput: string,
  policy: ToolExposurePolicy,
  reasoning: string[],
): { selected: RuntimeToolDescriptor[]; hidden: RuntimeToolDescriptor[] } {
  // Delegate to existing selectTools for backward compatibility
  const definitions = tools.map(d => d.definition);
  const config: ToolSelectionConfig = {
    maxTools: policy.maxTools,
    alwaysInclude: [],
    exclude: [],
    alwaysIncludeTools: [],
    excludeTools: [],
    includeMcp: true,
    includePlugins: true,
    maxMcpTools: policy.maxMcpTools,
    maxPluginTools: policy.maxPluginTools,
  };
  const result = selectTools(definitions, userInput, config);
  const selectedNames = new Set(result.tools.map(t => t.name));

  const selected = tools.filter(d => selectedNames.has(d.name));
  const hidden = tools.filter(d => !selectedNames.has(d.name));

  reasoning.push(`Intent selection: ${selected.length} selected, ${hidden.length} hidden (categories: ${result.includedCategories.join(', ')})`);
  return { selected, hidden };
}

function applySourceLimits(
  tools: RuntimeToolDescriptor[],
  policy: ToolExposurePolicy,
  reasoning: string[],
): { withinLimits: RuntimeToolDescriptor[]; overLimit: RuntimeToolDescriptor[] } {
  const withinLimits: RuntimeToolDescriptor[] = [];
  const overLimit: RuntimeToolDescriptor[] = [];

  let mcpCount = 0;
  let pluginCount = 0;

  for (const desc of tools) {
    if (desc.source === 'mcp') {
      if (mcpCount < policy.maxMcpTools) {
        withinLimits.push(desc);
        mcpCount++;
      } else {
        overLimit.push(desc);
      }
    } else if (desc.source === 'plugin') {
      if (pluginCount < policy.maxPluginTools) {
        withinLimits.push(desc);
        pluginCount++;
      } else {
        overLimit.push(desc);
      }
    } else {
      withinLimits.push(desc);
    }
  }

  if (overLimit.length > 0) {
    reasoning.push(`Source limits: ${overLimit.length} tools deferred (MCP: ${mcpCount}/${policy.maxMcpTools}, Plugin: ${pluginCount}/${policy.maxPluginTools})`);
  }
  return { withinLimits, overLimit };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/toolSurface.test.ts --no-coverage`
Expected: All ~16 tests PASS

- [ ] **Step 5: Run build**

Run: `npm run build`
Expected: 0 errors

- [ ] **Step 6: Commit**

```bash
git add src/toolSurface.ts src/__tests__/toolSurface.test.ts
git commit -m "feat(77): implement buildToolSurface with budget-aware exposure policy"
```

---

### Task 4: Implement evolveToolSurface() and getToolSurfaceDiagnostics()

These handle dynamic injection (AC-77.4) and adapter diagnostics (AC-77.7).

**Files:**
- Modify: `src/toolSurface.ts`
- Modify: `src/__tests__/toolSurface.test.ts`

- [ ] **Step 1: Write failing tests**

Add to `src/__tests__/toolSurface.test.ts`:

```typescript
import {
  evolveToolSurface,
  getToolSurfaceDiagnostics,
  buildToolSurface,
  type ToolSurface,
  type SurfaceTransition,
} from '../toolSurface';

describe('evolveToolSurface', () => {
  const readFile = makeTool({ name: 'read_file', description: 'Read file' });
  const listDir = makeTool({ name: 'list_dir', description: 'List directory' });
  const webFetch = makeTool({ name: 'web_fetch', description: 'Fetch URL' });
  const mcpTool1 = makeTool({ name: 'srv__tool1', description: 'MCP tool 1' });
  const mcpTool2 = makeTool({ name: 'srv__tool2', description: 'MCP tool 2' });

  function baseSurface(): ToolSurface {
    return buildToolSurface(
      [readFile, listDir, webFetch, mcpTool1, mcpTool2],
      makePolicy({ maxTools: 3 }),
    );
  }

  test('tools_requested promotes deferred tools to exposed', () => {
    const surface = baseSurface();
    const deferredNames = surface.deferred.map(t => t.name);
    // Pick a deferred tool to request
    if (deferredNames.length === 0) return; // skip if none deferred

    const toRequest = deferredNames[0]!;
    const evolved = evolveToolSurface(surface, {
      kind: 'tools_requested',
      toolNames: [toRequest],
    });

    expect(evolved.exposed.map(t => t.name)).toContain(toRequest);
    expect(evolved.deferred.map(t => t.name)).not.toContain(toRequest);
  });

  test('tools_requested respects maxTools', () => {
    const surface = baseSurface();
    const evolved = evolveToolSurface(surface, {
      kind: 'tools_requested',
      toolNames: surface.deferred.map(t => t.name),
    });
    expect(evolved.exposed.length).toBeLessThanOrEqual(surface.maxToolsLimit);
  });

  test('transition is recorded', () => {
    const surface = baseSurface();
    const evolved = evolveToolSurface(surface, {
      kind: 'tools_requested',
      toolNames: ['srv__tool1'],
    });
    // Check that we can get diagnostics with transition info
    const diag = getToolSurfaceDiagnostics(evolved);
    expect(diag.transitions.length).toBeGreaterThan(0);
    expect(diag.transitions[0]!.kind).toBe('tools_requested');
  });

  test('requesting already-exposed tool is a no-op', () => {
    const surface = baseSurface();
    const alreadyExposed = surface.exposed[0]!.name;
    const evolved = evolveToolSurface(surface, {
      kind: 'tools_requested',
      toolNames: [alreadyExposed],
    });
    expect(evolved.exposed.length).toBe(surface.exposed.length);
  });
});

describe('getToolSurfaceDiagnostics', () => {
  test('returns correct counts', () => {
    const tools = [
      makeTool({ name: 'read_file', description: 'Read' }),
      makeTool({ name: 'write_file', description: 'Write', supportsParallel: false }),
      makeTool({ name: 'srv__x', description: 'MCP' }),
    ];
    const surface = buildToolSurface(tools, makePolicy());
    const diag = getToolSurfaceDiagnostics(surface);

    expect(diag.totalAvailable).toBe(3);
    expect(diag.totalExposed).toBe(surface.exposed.length);
    expect(diag.totalHidden).toBe(surface.hidden.length);
    expect(diag.totalDeferred).toBe(surface.deferred.length);
    expect(diag.totalExcluded).toBe(surface.excluded.length);
    expect(diag.tokenBudgetUsed).toBe(surface.tokenUsed);
    expect(diag.tokenBudgetTotal).toBe(surface.tokenBudget);
  });

  test('bySource groups tools correctly', () => {
    const tools = [
      makeTool({ name: 'read_file', description: 'Read' }),
      makeTool({ name: 'srv__a', description: 'MCP a' }),
      makeTool({ name: 'srv__b', description: 'MCP b' }),
    ];
    const surface = buildToolSurface(tools, makePolicy());
    const diag = getToolSurfaceDiagnostics(surface);
    expect(diag.bySource['builtin']).toBeGreaterThanOrEqual(1);
    expect(diag.bySource['mcp']).toBe(2);
  });

  test('transitions starts empty for fresh surface', () => {
    const surface = buildToolSurface([makeTool({ name: 'read_file', description: 'Read' })], makePolicy());
    const diag = getToolSurfaceDiagnostics(surface);
    expect(diag.transitions).toEqual([]);
    expect(diag.injectedSinceStart).toEqual([]);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/toolSurface.test.ts --no-coverage`
Expected: FAIL

- [ ] **Step 3: Implement evolveToolSurface and getToolSurfaceDiagnostics**

Add to `src/toolSurface.ts`:

```typescript
export interface EvolveSurfaceRequest {
  kind: SurfaceTransitionKind;
  toolNames?: string[];
  newPolicy?: Partial<ToolExposurePolicy>;
}

// Internal: track transitions on the surface object
interface ToolSurfaceInternal extends ToolSurface {
  _transitions: SurfaceTransition[];
  _injectedSinceStart: string[];
}

function asInternal(surface: ToolSurface): ToolSurfaceInternal {
  const s = surface as ToolSurfaceInternal;
  if (!s._transitions) s._transitions = [];
  if (!s._injectedSinceStart) s._injectedSinceStart = [];
  return s;
}

export function evolveToolSurface(
  surface: ToolSurface,
  request: EvolveSurfaceRequest,
): ToolSurface {
  const internal = asInternal(surface);
  const toolNames = request.toolNames ?? [];

  if (request.kind === 'tools_requested') {
    const exposedNames = new Set(surface.exposed.map(t => t.name));
    const toPromote: RuntimeToolDescriptor[] = [];
    const requestedSet = new Set(toolNames);

    // Find tools to promote from deferred or hidden
    for (const name of requestedSet) {
      if (exposedNames.has(name)) continue; // already exposed

      const fromDeferred = surface.deferred.find(t => t.name === name);
      const fromHidden = surface.hidden.find(t => t.name === name);
      const found = fromDeferred ?? fromHidden;
      if (found) {
        toPromote.push(found);
      }
    }

    if (toPromote.length === 0) {
      return surface; // no-op
    }

    // Respect maxTools limit
    const slotsAvailable = surface.maxToolsLimit - surface.exposed.length;
    const promoted = toPromote.slice(0, Math.max(0, slotsAvailable));
    const promotedNames = new Set(promoted.map(t => t.name));

    const newExposed = [...surface.exposed, ...promoted];
    const newDeferred = surface.deferred.filter(t => !promotedNames.has(t.name));
    const newHidden = surface.hidden.filter(t => !promotedNames.has(t.name));

    // Recalculate token usage
    const llmTools = newExposed.map(d => ({
      type: 'function' as const,
      function: { name: d.name, description: d.definition.description, parameters: d.definition.parameters },
    }));
    const newTokenUsed = estimateTotalToolTokens(llmTools);

    const transition: SurfaceTransition = {
      kind: 'tools_requested',
      toolsAdded: promoted.map(t => t.name),
      toolsRemoved: [],
      reason: `Injected ${promoted.length} tool(s) on request`,
    };

    const newSurface: ToolSurface = {
      ...surface,
      exposed: newExposed,
      deferred: newDeferred,
      hidden: newHidden,
      tokenUsed: newTokenUsed,
      tokenRemaining: surface.tokenBudget - newTokenUsed,
      exposureReasoning: [...surface.exposureReasoning, transition.reason],
    };

    const newInternal = asInternal(newSurface);
    newInternal._transitions = [...internal._transitions, transition];
    newInternal._injectedSinceStart = [
      ...internal._injectedSinceStart,
      ...promoted.map(t => t.name),
    ];

    return newSurface;
  }

  // For other transition kinds, return as-is (extensible for future)
  return surface;
}

export function getToolSurfaceDiagnostics(surface: ToolSurface): ToolSurfaceDiagnostics {
  const internal = asInternal(surface);

  const bySource: Record<string, number> = {};
  for (const desc of surface.available) {
    bySource[desc.source] = (bySource[desc.source] ?? 0) + 1;
  }

  return {
    totalAvailable: surface.available.length,
    totalExposed: surface.exposed.length,
    totalHidden: surface.hidden.length,
    totalDeferred: surface.deferred.length,
    totalExcluded: surface.excluded.length,
    tokenBudgetUsed: surface.tokenUsed,
    tokenBudgetTotal: surface.tokenBudget,
    compressedToolCount: surface.exposed.filter(t => t.compressed).length,
    injectedSinceStart: [...internal._injectedSinceStart],
    transitions: [...internal._transitions],
    bySource: bySource as Record<ToolSource, number>,
  };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/toolSurface.test.ts --no-coverage`
Expected: All tests PASS

- [ ] **Step 5: Run build**

Run: `npm run build`
Expected: 0 errors

- [ ] **Step 6: Commit**

```bash
git add src/toolSurface.ts src/__tests__/toolSurface.test.ts
git commit -m "feat(77): implement evolveToolSurface and diagnostics for dynamic injection"
```

---

### Task 5: Implement toLLMToolsFromSurface() helper

Bridge between ToolSurface and the LLMToolDefinition[] that requestPreparation.ts needs.

**Files:**
- Modify: `src/toolSurface.ts`
- Modify: `src/__tests__/toolSurface.test.ts`

- [ ] **Step 1: Write failing tests**

Add to `src/__tests__/toolSurface.test.ts`:

```typescript
import {
  toLLMToolsFromSurface,
} from '../toolSurface';

describe('toLLMToolsFromSurface', () => {
  test('converts exposed descriptors to LLMToolDefinition[]', () => {
    const tools = [
      makeTool({ name: 'read_file', description: 'Read a file' }),
      makeTool({ name: 'write_file', description: 'Write a file', supportsParallel: false }),
    ];
    const surface = buildToolSurface(tools, makePolicy());
    const llmTools = toLLMToolsFromSurface(surface);

    expect(llmTools.length).toBe(surface.exposed.length);
    for (const lt of llmTools) {
      expect(lt.type).toBe('function');
      expect(lt.function.name).toBeDefined();
      expect(lt.function.description).toBeDefined();
      expect(lt.function.parameters).toBeDefined();
    }
  });

  test('applies compression when surface has compressionApplied', () => {
    const manyMcp = Array.from({ length: 100 }, (_, i) =>
      makeTool({
        name: `mcp_srv__tool_${i}`,
        description: 'A very long description that should be compressed to save tokens. '.repeat(5),
      }),
    );
    const surface = buildToolSurface(manyMcp, makePolicy({ enableCompression: true }));
    const llmTools = toLLMToolsFromSurface(surface);

    // At least some tools should have shortened descriptions
    const hasShort = llmTools.some(t => t.function.description.length <= 203);
    expect(hasShort).toBe(true);
  });

  test('empty surface returns empty array', () => {
    const surface = buildToolSurface([], makePolicy());
    const llmTools = toLLMToolsFromSurface(surface);
    expect(llmTools).toEqual([]);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/toolSurface.test.ts --no-coverage`
Expected: FAIL

- [ ] **Step 3: Implement toLLMToolsFromSurface**

Add to `src/toolSurface.ts`:

```typescript
export function toLLMToolsFromSurface(surface: ToolSurface): LLMToolDefinition[] {
  const llmTools = surface.exposed.map(desc => ({
    type: 'function' as const,
    function: {
      name: desc.name,
      description: desc.definition.description,
      parameters: normalizeParams(desc.definition.parameters),
    },
  }));

  if (surface.compressionApplied) {
    return compressToolDescriptions(llmTools, DEFAULT_EXPOSURE_POLICY.compressionMaxChars);
  }

  return llmTools;
}

function normalizeParams(params: Record<string, unknown>): Record<string, unknown> {
  const result = { ...params };
  if (!result['type']) result['type'] = 'object';
  if (!result['properties']) result['properties'] = {};
  delete result['$schema'];
  return result;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/toolSurface.test.ts --no-coverage`
Expected: All tests PASS

- [ ] **Step 5: Commit**

```bash
git add src/toolSurface.ts src/__tests__/toolSurface.test.ts
git commit -m "feat(77): add toLLMToolsFromSurface bridge for request preparation"
```

---

### Task 6: Add ToolSurfaceChangedEvent to Events and Types

**Files:**
- Modify: `src/types.ts` (lines 188-190)
- Modify: `src/events.ts` (CoreEvent union)

- [ ] **Step 1: Add `tool_surface_changed` to AgentStreamEventType enum**

In `src/types.ts`, add after line 188 (`tools_injected`):

```typescript
    tool_surface_changed = 'tool_surface_changed',
```

- [ ] **Step 2: Add ToolSurfaceChangedEvent to events.ts**

In `src/events.ts`, add the event interface after the `RuntimeRecoveryEvent` definition:

```typescript
export interface ToolSurfaceChangedEvent {
  type: 'tool_surface_changed';
  diagnostics: import('./toolSurface').ToolSurfaceDiagnostics;
  transition?: import('./toolSurface').SurfaceTransition;
}
```

Then add `ToolSurfaceChangedEvent` to the CoreEvent union:

```typescript
  | ToolSurfaceChangedEvent;
```

- [ ] **Step 3: Run build**

Run: `npm run build`
Expected: 0 errors

- [ ] **Step 4: Run existing event tests**

Run: `npx jest src/__tests__/events.test.ts --no-coverage`
Expected: All existing tests PASS

- [ ] **Step 5: Commit**

```bash
git add src/types.ts src/events.ts
git commit -m "feat(77): add tool_surface_changed event type"
```

---

### Task 7: Wire ToolSurface into runner.ts

This is the main integration task. Replace the inline tool assembly in runner.ts with buildToolSurface() and evolveToolSurface().

**Files:**
- Modify: `src/runner.ts` (lines 512-861)

- [ ] **Step 1: Add imports to runner.ts**

At the top of `src/runner.ts` imports section, add:

```typescript
import {
  buildToolSurface,
  evolveToolSurface,
  toLLMToolsFromSurface,
  getToolSurfaceDiagnostics,
  type ToolSurface,
  type ToolExposurePolicy,
  DEFAULT_EXPOSURE_POLICY,
} from './toolSurface';
```

- [ ] **Step 2: Build ToolExposurePolicy from assembled config**

After the existing tool exclusion logic (around line 512-532), add the policy construction:

```typescript
// Build exposure policy from assembled config
const exposurePolicy: ToolExposurePolicy = {
  ...DEFAULT_EXPOSURE_POLICY,
  maxTools: toolSelectorConfig?.maxToolsPerRequest ?? 128,
  alwaysExposeTools: toolSelectorConfig?.alwaysIncludeTools ?? [],
  alwaysExposeCategories: toolSelectorConfig?.alwaysIncludeCategories ?? ['FILE_CORE'],
  excludeTools: assembled.toolExclude,
  excludeCategories: toolSelectorConfig?.excludeCategories ?? [],
  enableSelection: toolSelectorConfig?.enabled ?? false,
  enableCompression: compressionEnabled,
  compressionMaxChars: compressionMaxChars ?? 200,
  enableMetaTool: toolSelectorConfig?.enableMetaTool !== false,
  maxMcpTools: toolSelectorConfig?.maxMcpTools ?? 50,
  maxPluginTools: toolSelectorConfig?.maxPluginTools ?? 30,
  toolRules: assembled.toolRules,
};
```

- [ ] **Step 3: Replace inline tool assembly with buildToolSurface**

After all tool sources have been collected (MCP, plugins, background, team, subagent -- around line 724), replace the selection/compression block (lines 737-861) with:

```typescript
// Build the tool surface (replaces inline selection + compression)
let toolSurface = buildToolSurface(effectiveTools, exposurePolicy, userInputText);

// Extract effectiveTools and llmTools from surface
effectiveTools = toolSurface.exposed.map(d => d.definition);
let llmTools = toLLMToolsFromSurface(toolSurface);

// Set up tool discovery meta-tool if enabled
let toolSelectorState: ToolSelectorState | undefined;
if (exposurePolicy.enableMetaTool && toolSurface.deferred.length > 0) {
  // Create state from available tools for discovery
  toolSelectorState = new ToolSelectorState(toolSurface.available.map(d => d.definition));
  toolSelectorState.markLoaded(effectiveTools);

  const discoveryTool = createToolDiscoveryTool(
    toolSelectorState,
    (newTools) => {
      // Evolve the surface with requested tools
      toolSurface = evolveToolSurface(toolSurface, {
        kind: 'tools_requested',
        toolNames: newTools.map(t => t.name),
      });

      // Update effectiveTools and llmTools
      effectiveTools = toolSurface.exposed.map(d => d.definition);
      llmTools = toLLMToolsFromSurface(toolSurface);

      // Emit surface changed event
      emitEvent({
        type: AgentStreamEventType.tool_surface_changed,
        data: {
          diagnostics: getToolSurfaceDiagnostics(toolSurface),
          transition: {
            kind: 'tools_requested',
            toolsAdded: newTools.map(t => t.name),
            toolsRemoved: [],
            reason: `Injected ${newTools.length} tool(s) via request_tools`,
          },
        },
      });
    },
  );
  effectiveTools = [...effectiveTools, discoveryTool];
  llmTools = toLLMToolsFromSurface(toolSurface);
  // Add discovery tool to llmTools manually since it's not in the surface
  llmTools.push({
    type: 'function',
    function: {
      name: discoveryTool.name,
      description: discoveryTool.description,
      parameters: discoveryTool.parameters,
    },
  });
}

// Emit initial surface diagnostics
emitEvent({
  type: AgentStreamEventType.tool_surface_changed,
  data: {
    diagnostics: getToolSurfaceDiagnostics(toolSurface),
  },
});

// Log surface summary
logger.info('Tool surface built', {
  exposed: toolSurface.exposed.length,
  deferred: toolSurface.deferred.length,
  hidden: toolSurface.hidden.length,
  excluded: toolSurface.excluded.length,
  tokenUsed: toolSurface.tokenUsed,
  compressionApplied: toolSurface.compressionApplied,
});
```

- [ ] **Step 4: Keep existing tools_injected event for backward compatibility**

The `tools_injected` event should still be emitted alongside `tool_surface_changed` in the discovery callback. Add inside the `onToolsRequested` callback:

```typescript
// Backward compatibility: emit tools_injected event
emitEvent({
  type: AgentStreamEventType.tools_injected,
  message: `Injected ${newTools.length} tool(s)`,
  data: {
    injected: newTools.map(t => t.name),
    totalTools: effectiveTools.length,
  },
});
```

- [ ] **Step 5: Run build**

Run: `npm run build`
Expected: 0 errors

- [ ] **Step 6: Run runner tests**

Run: `npx jest src/__tests__/runner.test.ts --no-coverage`
Expected: Existing tests still PASS

- [ ] **Step 7: Run toolSelector tests to confirm no regression**

Run: `npx jest src/__tests__/toolSelector.test.ts --no-coverage`
Expected: All existing tests PASS

- [ ] **Step 8: Commit**

```bash
git add src/runner.ts
git commit -m "feat(77): wire tool surface model into runner main loop"
```

---

### Task 8: Export Public API from index.ts

**Files:**
- Modify: `src/index.ts` (end of file)

- [ ] **Step 1: Add exports**

Add at the end of `src/index.ts`:

```typescript
// Tool Surface Hardening (Feature #77)
export {
  classifyToolDescriptor,
  buildToolSurface,
  evolveToolSurface,
  toLLMToolsFromSurface,
  getToolSurfaceDiagnostics,
  createEmptyToolSurface,
  DEFAULT_EXPOSURE_POLICY,
} from './toolSurface';
export type {
  ToolSource,
  ToolCapabilityClass,
  ToolExposureLevel,
  RuntimeToolDescriptor,
  ToolSurface,
  ToolExposurePolicy,
  SurfaceTransitionKind,
  SurfaceTransition,
  ToolSurfaceDiagnostics,
  EvolveSurfaceRequest,
} from './toolSurface';
```

- [ ] **Step 2: Run build**

Run: `npm run build`
Expected: 0 errors

- [ ] **Step 3: Commit**

```bash
git add src/index.ts
git commit -m "feat(77): export tool surface public API"
```

---

### Task 9: Add Integration and Edge Case Tests

**Files:**
- Modify: `src/__tests__/toolSurface.test.ts`

- [ ] **Step 1: Add integration tests for policy composition with agent config**

Add to `src/__tests__/toolSurface.test.ts`:

```typescript
describe('buildToolSurface policy composition (AC-77.8)', () => {
  test('agent toolRules override global exclusions', () => {
    const tools = [
      makeTool({ name: 'read_file', description: 'Read' }),
      makeTool({ name: 'execute_command', description: 'Run cmd', supportsParallel: false }),
    ];
    const surface = buildToolSurface(tools, makePolicy({
      excludeTools: ['execute_command'],
      toolRules: { 'execute_command': true }, // agent forces it on
    }));
    const exposedNames = surface.exposed.map(t => t.name);
    expect(exposedNames).toContain('execute_command');
  });

  test('agent toolRules can disable a tool', () => {
    const tools = [
      makeTool({ name: 'read_file', description: 'Read' }),
      makeTool({ name: 'web_fetch', description: 'Fetch' }),
    ];
    const surface = buildToolSurface(tools, makePolicy({
      toolRules: { 'web_fetch': false },
    }));
    const exposedNames = surface.exposed.map(t => t.name);
    expect(exposedNames).not.toContain('web_fetch');
  });
});

describe('buildToolSurface budget edge cases (AC-77.5)', () => {
  test('compression reduces token usage for large tool sets', () => {
    const manyMcp = Array.from({ length: 100 }, (_, i) =>
      makeTool({
        name: `mcp_srv__tool_${i}`,
        description: 'This is a very detailed description of what this tool does including all its parameters and behaviors. '.repeat(3),
      }),
    );
    const surfaceNoCompress = buildToolSurface(manyMcp, makePolicy({ enableCompression: false }));
    const surfaceCompress = buildToolSurface(manyMcp, makePolicy({ enableCompression: true }));

    // Auto-compression kicks in at >80 tools regardless
    expect(surfaceCompress.tokenUsed).toBeLessThanOrEqual(surfaceNoCompress.tokenUsed);
  });

  test('maxTools=0 produces no exposed tools', () => {
    const tools = [makeTool({ name: 'read_file', description: 'Read' })];
    const surface = buildToolSurface(tools, makePolicy({ maxTools: 0 }));
    expect(surface.exposed.length).toBe(0);
  });
});

describe('evolveToolSurface edge cases (AC-77.4)', () => {
  test('multiple sequential evolutions accumulate transitions', () => {
    const tools = Array.from({ length: 10 }, (_, i) =>
      makeTool({ name: `srv__tool_${i}`, description: `Tool ${i}` }),
    );
    let surface = buildToolSurface(tools, makePolicy({ maxTools: 3 }));

    surface = evolveToolSurface(surface, {
      kind: 'tools_requested',
      toolNames: ['srv__tool_5'],
    });
    surface = evolveToolSurface(surface, {
      kind: 'tools_requested',
      toolNames: ['srv__tool_7'],
    });

    const diag = getToolSurfaceDiagnostics(surface);
    expect(diag.transitions.length).toBe(2);
    expect(diag.injectedSinceStart).toContain('srv__tool_5');
    expect(diag.injectedSinceStart).toContain('srv__tool_7');
  });

  test('requesting non-existent tool is a no-op', () => {
    const tools = [makeTool({ name: 'read_file', description: 'Read' })];
    const surface = buildToolSurface(tools, makePolicy());
    const evolved = evolveToolSurface(surface, {
      kind: 'tools_requested',
      toolNames: ['nonexistent_tool'],
    });
    expect(evolved.exposed.length).toBe(surface.exposed.length);
  });
});

describe('getToolSurfaceDiagnostics completeness (AC-77.7)', () => {
  test('all source types are counted', () => {
    const tools = [
      makeTool({ name: 'read_file', description: 'Builtin' }),
      makeTool({ name: 'srv__a', description: 'MCP' }),
      makeTool({ name: 'request_tools', description: 'Meta' }),
      makeTool({ name: 'spawn_agent', description: 'Subagent' }),
    ];
    const surface = buildToolSurface(tools, makePolicy());
    const diag = getToolSurfaceDiagnostics(surface);

    expect(diag.bySource['builtin']).toBeGreaterThanOrEqual(1);
    expect(diag.bySource['mcp']).toBe(1);
    expect(diag.bySource['meta']).toBe(1);
    expect(diag.bySource['subagent']).toBe(1);
  });
});

describe('classifyToolDescriptor edge cases', () => {
  test('plugin tool via sourceOverride', () => {
    const tool = makeTool({ name: 'custom_plugin_tool', description: 'Plugin tool' });
    const desc = classifyToolDescriptor(tool, 'plugin');
    expect(desc.source).toBe('plugin');
  });
});
```

- [ ] **Step 2: Run all toolSurface tests**

Run: `npx jest src/__tests__/toolSurface.test.ts --no-coverage`
Expected: All tests PASS

- [ ] **Step 3: Run full test suite to check for regressions**

Run: `npm run build && npx jest --no-coverage`
Expected: Build succeeds, no new test failures

- [ ] **Step 4: Commit**

```bash
git add src/__tests__/toolSurface.test.ts
git commit -m "test(77): add integration and edge case tests for tool surface"
```

---

### Task 10: Update feature_list.json and Progress

**Files:**
- Modify: `.codebuddy/feature_list.json`
- Modify: `.codebuddy/progress.md`

- [ ] **Step 1: Update feature_list.json**

Set feature 77 to passes: true and add test files:

```json
{
  "id": 77,
  "passes": true,
  "test_files": ["src/__tests__/toolSurface.test.ts"]
}
```

- [ ] **Step 2: Update progress.md**

Append to `.codebuddy/progress.md`:

```
[2026-04-09 XX:XX] Task ID: 77 - Tool Surface Hardening - Status: DONE
  - Created src/toolSurface.ts: RuntimeToolDescriptor, ToolSurface, ToolExposurePolicy types
  - classifyToolDescriptor(): structured semantics (source, capabilityClass, mutating, parallelSafe, approvalRequired)
  - buildToolSurface(): 8-step pipeline (classify -> exclude -> always-expose -> select -> source-limits -> maxTools -> budget -> compress)
  - evolveToolSurface(): dynamic injection as native surface transition (AC-77.4)
  - toLLMToolsFromSurface(): bridge to LLMToolDefinition[] for request preparation
  - getToolSurfaceDiagnostics(): adapter-independent inspection (AC-77.7)
  - ToolExposurePolicy: maxTools, tokenBudget, alwaysExpose, exclude, compression, source limits, toolRules
  - tool_surface_changed event added to CoreEvent union
  - Runner integration: replaced ~120 lines of inline tool assembly with buildToolSurface()
  - Backward compatible: tools_injected event still emitted alongside tool_surface_changed
  - ~50 unit tests covering surface building, budget, injection, diagnostics, edge cases
  - References: Claude Code (execution semantics), Codex (tool runtime), Gemini CLI (registry/scheduler), OpenCode (agent config)
```

- [ ] **Step 3: Commit status files separately**

```bash
git add .codebuddy/feature_list.json .codebuddy/progress.md
git commit -m "status(77): mark tool surface hardening as complete"
```

---

## Verification

After all tasks complete:

1. **Build**: `npm run build` -- 0 TypeScript errors
2. **Lint**: `npm run lint` -- 0 new lint errors
3. **Unit tests**: `npx jest src/__tests__/toolSurface.test.ts --no-coverage` -- ~50 tests pass
4. **Regression**: `npx jest --no-coverage` -- no new failures in existing tests
5. **Spot check**: Verify `tool_surface_changed` appears in `AgentStreamEventType` enum and `CoreEvent` union
6. **Spot check**: Verify `ToolSurface` type is exported from `src/index.ts`
7. **Spot check**: Verify runner.ts uses `buildToolSurface()` instead of inline assembly
