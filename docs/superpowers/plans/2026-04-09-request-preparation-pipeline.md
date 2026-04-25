# Feature 79: Request Preparation Pipeline Extraction -- Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extract request construction into an explicit pipeline that builds provider-facing request payloads from normalized runtime inputs, replacing scattered assembly across runner.ts, prompt.ts, and requestPreparation.ts.

**Architecture:** This is a refactoring feature. The existing `prompt.ts` helpers (buildSystemPromptBundle, createPromptContext, discoverProjectInstructions) and `requestPreparation.ts` (prepareTurnRequest) are preserved as lower-level building blocks. A new `RequestPreparationPipeline` orchestrates them through a deterministic multi-stage pipeline: (1) gather context sources, (2) layer instructions, (3) shape tool payload from ToolSurface, (4) normalize modality, (5) apply budget constraints, (6) produce provider-facing request + diagnostics. The runner shrinks from ~300 lines of assembly to a thin call site.

**Tech Stack:** TypeScript strict mode, Jest for tests, existing PromptContext/LLMRequest/ToolSurface types.

**Spec:** `docs/specs/79.md`

---

## Context

The current request assembly is spread across:
- `src/runner.ts` lines 1041-1157: first-turn prompt context injection (project instructions, skills, repo map, plugin context, mode instructions, custom instructions)
- `src/runner.ts` lines 1213-1226: per-turn request preparation via `prepareTurnRequest()` (team messages, background notifications, modality filtering)
- `src/prompt.ts`: lower-level builders (buildSystemPromptBundle, buildAuthoritativeInstructions, buildAuxiliaryContextMessages, createPromptContext)
- `src/requestPreparation.ts`: per-turn team/background notification injection + modality filtering
- `src/toolSurface.ts`: tool surface building (Feature 77, already provides exposed tools)

The problem: no single boundary orchestrates ALL request ingredients. Context sources (project docs, skills, repo map, memory, plugin context) are gathered ad-hoc in runner.ts. Tool payload is constructed separately. Modality and budget constraints are applied in different places. Diagnostics are unavailable.

After this refactoring:
- `src/requestPipeline.ts` (NEW) -- the pipeline orchestrator with types, context collection, instruction layering, and diagnostics
- `src/requestPreparation.ts` -- retained for per-turn injection (team messages, background notifications)
- `src/prompt.ts` -- retained as lower-level prompt section builders
- `src/runner.ts` -- shrinks: first-turn setup delegates to pipeline, per-turn request delegates to prepareTurnRequest

---

## File Structure

| File | Action | Responsibility |
|------|--------|---------------|
| `src/requestPipeline.ts` | **Create** | Pipeline types, context collection, instruction layering, tool payload shaping, budget constraints, diagnostics (AC-79.1 through AC-79.8) |
| `src/__tests__/requestPipeline.test.ts` | **Create** | ~30 tests for pipeline |
| `src/requestPreparation.ts` | Retain | Per-turn team/background/modality injection (unchanged) |
| `src/prompt.ts` | Retain | Lower-level prompt builders (unchanged) |
| `src/runner.ts` | Modify | Replace ~120 lines of first-turn assembly with pipeline call |
| `src/index.ts` | Modify | Export new public API |

---

### Task 1: Create Request Pipeline Types and Context Collection (AC-79.1, AC-79.3)

Define the pipeline interface, input/output types, and context source collection boundary.

**Files:**
- Create: `src/requestPipeline.ts`
- Create: `src/__tests__/requestPipeline.test.ts`

- [ ] **Step 1: Write failing tests for context source collection**

```typescript
// src/__tests__/requestPipeline.test.ts
import {
  collectContextSources,
  type ContextSourceCollection,
  type ContextSourceInput,
} from '../requestPipeline';

describe('collectContextSources', () => {
  function makeInput(overrides: Partial<ContextSourceInput> = {}): ContextSourceInput {
    return {
      cwd: '/test/project',
      projectInstructions: null,
      skills: [],
      userMemory: null,
      repoMap: null,
      pluginContext: null,
      modeInstructions: null,
      ...overrides,
    };
  }

  test('empty input returns empty sources with correct counts', () => {
    const result = collectContextSources(makeInput());
    expect(result.sources).toEqual([]);
    expect(result.totalSources).toBe(0);
    expect(result.includedSources).toEqual([]);
    expect(result.omittedSources).toEqual([]);
  });

  test('includes project instructions when present', () => {
    const result = collectContextSources(makeInput({
      projectInstructions: 'Follow the coding guidelines.',
    }));
    expect(result.sources.length).toBe(1);
    expect(result.sources[0]!.kind).toBe('project_instructions');
    expect(result.sources[0]!.content).toBe('Follow the coding guidelines.');
    expect(result.includedSources).toContain('project_instructions');
  });

  test('includes all context sources in priority order', () => {
    const result = collectContextSources(makeInput({
      projectInstructions: 'project docs',
      repoMap: 'repo map text',
      userMemory: 'memory content',
      pluginContext: 'plugin context',
      modeInstructions: 'mode instructions',
    }));
    expect(result.totalSources).toBe(5);
    // Verify priority ordering: repo_map < project_instructions < user_memory < plugin_context
    const kinds = result.sources.map(s => s.kind);
    expect(kinds.indexOf('repo_map')).toBeLessThan(kinds.indexOf('project_instructions'));
    expect(kinds.indexOf('project_instructions')).toBeLessThan(kinds.indexOf('user_memory'));
  });

  test('omits blank/whitespace-only sources', () => {
    const result = collectContextSources(makeInput({
      projectInstructions: '   ',
      repoMap: 'actual content',
    }));
    expect(result.totalSources).toBe(1);
    expect(result.includedSources).toEqual(['repo_map']);
    expect(result.omittedSources).toContain('project_instructions');
  });

  test('skills are collected as a single source', () => {
    const result = collectContextSources(makeInput({
      skills: [
        { name: 'test-skill', description: 'A test skill', content: 'skill content' } as any,
      ],
    }));
    expect(result.sources.length).toBe(1);
    expect(result.sources[0]!.kind).toBe('skills');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/requestPipeline.test.ts --no-coverage`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement types and collectContextSources**

```typescript
// src/requestPipeline.ts
/**
 * Request Preparation Pipeline (Feature 79)
 *
 * Explicit boundary for building provider-facing request payloads from
 * normalized runtime inputs. Replaces ad-hoc assembly scattered across
 * runner.ts and prompt.ts.
 *
 * Pipeline stages:
 *   1. Collect context sources (project docs, skills, repo map, memory, plugins)
 *   2. Layer instructions (authoritative, user, agent, contextual)
 *   3. Shape tool payload from ToolSurface
 *   4. Normalize modality
 *   5. Apply budget constraints
 *   6. Produce provider-facing request + diagnostics
 */

import type { LLMMessage, LLMToolDefinition } from './llm/types';
import type { ToolDefinition } from './types';
import type { SkillDefinition } from './skills';
import { renderSkillsSection } from './skills';
import type { ToolSurface } from './toolSurface';
import { toLLMToolsFromSurface } from './toolSurface';
import {
  buildSystemPromptBundle,
  createPromptContext,
  type PromptContext,
  type SystemPromptBuildResult,
} from './prompt';
import { getLogger } from './logger';

function log() { return getLogger().child('RequestPipeline'); }

// ============================================================================
// Context Source Collection (AC-79.3)
// ============================================================================

/** Kind of context source, used for diagnostics and budget decisions. */
export type ContextSourceKind =
  | 'project_instructions'
  | 'skills'
  | 'user_memory'
  | 'repo_map'
  | 'plugin_context'
  | 'mode_instructions';

/** A single collected context source with its content and metadata. */
export interface ContextSource {
  kind: ContextSourceKind;
  content: string;
  /** Approximate byte size of content. */
  byteSize: number;
  /** Priority for ordering (lower = earlier in message list). */
  priority: number;
}

/** Input for context source collection. */
export interface ContextSourceInput {
  cwd: string;
  projectInstructions: string | null;
  skills: SkillDefinition[];
  userMemory: string | null;
  repoMap: string | null;
  pluginContext: string | null;
  modeInstructions: string | null;
}

/** Result of context source collection with diagnostics. */
export interface ContextSourceCollection {
  sources: ContextSource[];
  totalSources: number;
  includedSources: ContextSourceKind[];
  omittedSources: ContextSourceKind[];
}

/** Priority map for context sources (matches prompt.ts ordering). */
const SOURCE_PRIORITIES: Record<ContextSourceKind, number> = {
  repo_map: 15,
  skills: 28,
  project_instructions: 30,
  user_memory: 35,
  plugin_context: 40,
  mode_instructions: 5,
};

/**
 * Collect and normalize all context sources into a deterministic ordered list.
 * Sources with blank/empty content are omitted and tracked in diagnostics.
 */
export function collectContextSources(input: ContextSourceInput): ContextSourceCollection {
  const sources: ContextSource[] = [];
  const includedSources: ContextSourceKind[] = [];
  const omittedSources: ContextSourceKind[] = [];

  const candidates: Array<{ kind: ContextSourceKind; content: string | null }> = [
    { kind: 'mode_instructions', content: input.modeInstructions },
    { kind: 'repo_map', content: input.repoMap },
    { kind: 'project_instructions', content: input.projectInstructions },
    { kind: 'user_memory', content: input.userMemory },
    { kind: 'plugin_context', content: input.pluginContext },
  ];

  // Skills are special: rendered from SkillDefinition[]
  if (input.skills.length > 0) {
    const skillsContent = renderSkillsSection(input.skills);
    candidates.push({ kind: 'skills', content: skillsContent || null });
  } else {
    // Don't track skills as omitted if none were provided
  }

  for (const { kind, content } of candidates) {
    if (content && content.trim().length > 0) {
      sources.push({
        kind,
        content: content,
        byteSize: Buffer.byteLength(content, 'utf-8'),
        priority: SOURCE_PRIORITIES[kind],
      });
      includedSources.push(kind);
    } else if (content !== null || kind !== 'skills') {
      // Track as omitted only if explicitly provided but blank
      if (content !== undefined && content !== null) {
        omittedSources.push(kind);
      }
    }
  }

  // Sort by priority (lower = earlier)
  sources.sort((a, b) => a.priority - b.priority);

  return {
    sources,
    totalSources: sources.length,
    includedSources,
    omittedSources,
  };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/requestPipeline.test.ts --no-coverage`
Expected: All 5 tests PASS

- [ ] **Step 5: Run build**

Run: `npm run build`
Expected: 0 errors

- [ ] **Step 6: Commit**

```bash
git add src/requestPipeline.ts src/__tests__/requestPipeline.test.ts
git commit -m "feat(79): add context source collection for request pipeline"
```

---

### Task 2: Instruction Layering Model (AC-79.2)

Make instruction layering explicit and deterministic. Currently `buildAuthoritativeInstructions()` in prompt.ts does this, but the pipeline should represent it as a named model.

**Files:**
- Modify: `src/requestPipeline.ts`
- Modify: `src/__tests__/requestPipeline.test.ts`

- [ ] **Step 1: Write failing tests for instruction layering**

Append to `src/__tests__/requestPipeline.test.ts`:

```typescript
import {
  buildInstructionLayers,
  type InstructionLayerInput,
  type InstructionLayers,
} from '../requestPipeline';

describe('buildInstructionLayers', () => {
  function makeInput(overrides: Partial<InstructionLayerInput> = {}): InstructionLayerInput {
    return {
      baseInstructions: 'You are a helpful assistant.',
      customInstructions: null,
      agentInstructions: null,
      modeInstructions: null,
      tools: [],
      ...overrides,
    };
  }

  test('base instructions always present in authoritative layer', () => {
    const layers = buildInstructionLayers(makeInput());
    expect(layers.authoritative).toContain('You are a helpful assistant.');
    expect(layers.layerCount).toBeGreaterThanOrEqual(1);
  });

  test('custom instructions added to authoritative layer', () => {
    const layers = buildInstructionLayers(makeInput({
      customInstructions: 'Always respond in French.',
    }));
    expect(layers.authoritative).toContain('Always respond in French.');
    expect(layers.includedLayers).toContain('custom_instructions');
  });

  test('mode instructions added to authoritative layer', () => {
    const layers = buildInstructionLayers(makeInput({
      modeInstructions: 'You are in plan mode.',
    }));
    expect(layers.authoritative).toContain('You are in plan mode.');
    expect(layers.includedLayers).toContain('mode_instructions');
  });

  test('agent instructions added to authoritative layer', () => {
    const layers = buildInstructionLayers(makeInput({
      agentInstructions: 'Focus on TypeScript code.',
    }));
    expect(layers.authoritative).toContain('Focus on TypeScript code.');
    expect(layers.includedLayers).toContain('agent_instructions');
  });

  test('all layers tracked in diagnostics', () => {
    const layers = buildInstructionLayers(makeInput({
      customInstructions: 'custom',
      agentInstructions: 'agent',
      modeInstructions: 'mode',
    }));
    expect(layers.includedLayers).toContain('base');
    expect(layers.includedLayers).toContain('custom_instructions');
    expect(layers.includedLayers).toContain('agent_instructions');
    expect(layers.includedLayers).toContain('mode_instructions');
    expect(layers.layerCount).toBe(4);
  });

  test('planning guidelines included when update_plan tool present', () => {
    const layers = buildInstructionLayers(makeInput({
      tools: [{ name: 'update_plan', description: 'plan', parameters: {}, execute: async () => '' }],
    }));
    expect(layers.authoritative).toContain('planning');
    expect(layers.includedLayers).toContain('planning_guidelines');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/requestPipeline.test.ts --no-coverage`
Expected: FAIL (buildInstructionLayers not found)

- [ ] **Step 3: Implement instruction layering**

Add to `src/requestPipeline.ts`:

```typescript
// ============================================================================
// Instruction Layering (AC-79.2)
// ============================================================================

export type InstructionLayerName =
  | 'base'
  | 'mode_instructions'
  | 'behavioral_guidelines'
  | 'command_obedience'
  | 'workflow_protocol'
  | 'planning_guidelines'
  | 'memory_guidelines'
  | 'custom_instructions'
  | 'agent_instructions';

export interface InstructionLayerInput {
  baseInstructions: string;
  customInstructions: string | null;
  agentInstructions: string | null;
  modeInstructions: string | null;
  tools: ToolDefinition[];
}

export interface InstructionLayers {
  /** The fully assembled authoritative instructions string. */
  authoritative: string;
  /** Which layers were included. */
  includedLayers: InstructionLayerName[];
  /** Total number of layers included. */
  layerCount: number;
}

/**
 * Build the authoritative instruction string from explicit layers.
 * Delegates to prompt.ts buildAuthoritativeInstructions for actual assembly,
 * but wraps it with explicit layer tracking for diagnostics.
 */
export function buildInstructionLayers(input: InstructionLayerInput): InstructionLayers {
  const includedLayers: InstructionLayerName[] = ['base'];

  // Build a PromptContext to pass to existing buildAuthoritativeInstructions
  const mergedCustom = [
    input.customInstructions,
    input.agentInstructions,
  ].filter(Boolean).join('\n\n') || undefined;

  const ctx: PromptContext = createPromptContext(input.tools, {
    customInstructions: mergedCustom,
    modeInstructions: input.modeInstructions ?? undefined,
  });

  // Track what was included
  if (input.modeInstructions && input.modeInstructions.trim().length > 0) {
    includedLayers.push('mode_instructions');
  }

  // Behavioral guidelines and command obedience are always included
  includedLayers.push('behavioral_guidelines');
  includedLayers.push('command_obedience');
  includedLayers.push('workflow_protocol');

  if (input.tools.some(t => t.name === 'update_plan')) {
    includedLayers.push('planning_guidelines');
  }
  if (input.tools.some(t => t.name === 'save_memory')) {
    includedLayers.push('memory_guidelines');
  }
  if (input.customInstructions && input.customInstructions.trim().length > 0) {
    includedLayers.push('custom_instructions');
  }
  if (input.agentInstructions && input.agentInstructions.trim().length > 0) {
    includedLayers.push('agent_instructions');
  }

  const authoritative = buildSystemPromptBundle(input.baseInstructions, ctx).instructions;

  return {
    authoritative,
    includedLayers,
    layerCount: includedLayers.length,
  };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/requestPipeline.test.ts --no-coverage`
Expected: All tests PASS

- [ ] **Step 5: Run build**

Run: `npm run build`
Expected: 0 errors

- [ ] **Step 6: Commit**

```bash
git add src/requestPipeline.ts src/__tests__/requestPipeline.test.ts
git commit -m "feat(79): add explicit instruction layering model"
```

---

### Task 3: Tool Payload Shaping from ToolSurface (AC-79.4)

Tool payload construction should consume the ToolSurface (Feature 77) rather than rebuilding visibility logic.

**Files:**
- Modify: `src/requestPipeline.ts`
- Modify: `src/__tests__/requestPipeline.test.ts`

- [ ] **Step 1: Write failing tests for tool payload shaping**

Append to `src/__tests__/requestPipeline.test.ts`:

```typescript
import {
  shapeToolPayload,
  type ToolPayloadResult,
} from '../requestPipeline';
import type { ToolSurface } from '../toolSurface';
import { createEmptyToolSurface } from '../toolSurface';

describe('shapeToolPayload', () => {
  test('empty surface returns empty tools', () => {
    const surface = createEmptyToolSurface();
    const result = shapeToolPayload(surface);
    expect(result.llmTools).toEqual([]);
    expect(result.toolCount).toBe(0);
    expect(result.compressionApplied).toBe(false);
  });

  test('uses toLLMToolsFromSurface to get exposed tools', () => {
    const surface = createEmptyToolSurface();
    // Add a fake exposed tool
    surface.exposed = [{
      name: 'test_tool',
      source: 'builtin',
      definition: {
        name: 'test_tool',
        description: 'A test tool',
        parameters: { type: 'object', properties: {} },
        execute: async () => 'ok',
      },
      capabilityClass: 'read',
      mutating: false,
      parallelSafe: true,
      approvalRequired: false,
      exposureLevel: 'always',
      categories: ['file_core'],
      compressed: false,
      compressionSavedTokens: 0,
      tokenEstimate: 50,
    }];

    const result = shapeToolPayload(surface);
    expect(result.toolCount).toBe(1);
    expect(result.llmTools[0]!.function.name).toBe('test_tool');
  });

  test('tracks compression from surface', () => {
    const surface = createEmptyToolSurface();
    surface.compressionApplied = true;
    const result = shapeToolPayload(surface);
    expect(result.compressionApplied).toBe(true);
  });

  test('reports token estimate from surface', () => {
    const surface = createEmptyToolSurface();
    surface.tokenUsed = 1500;
    const result = shapeToolPayload(surface);
    expect(result.tokenEstimate).toBe(1500);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/requestPipeline.test.ts --no-coverage`
Expected: FAIL (shapeToolPayload not found)

- [ ] **Step 3: Implement tool payload shaping**

Add to `src/requestPipeline.ts`:

```typescript
// ============================================================================
// Tool Payload Shaping (AC-79.4)
// ============================================================================

export interface ToolPayloadResult {
  llmTools: LLMToolDefinition[];
  toolCount: number;
  compressionApplied: boolean;
  tokenEstimate: number;
  deferredCount: number;
}

/**
 * Shape the tool payload from the runtime-owned ToolSurface.
 * Consumes the surface's exposed tools directly rather than rebuilding
 * visibility logic ad hoc.
 */
export function shapeToolPayload(surface: ToolSurface): ToolPayloadResult {
  const llmTools = toLLMToolsFromSurface(surface);

  return {
    llmTools,
    toolCount: llmTools.length,
    compressionApplied: surface.compressionApplied,
    tokenEstimate: surface.tokenUsed,
    deferredCount: surface.deferred.length,
  };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/requestPipeline.test.ts --no-coverage`
Expected: All tests PASS

- [ ] **Step 5: Commit**

```bash
git add src/requestPipeline.ts src/__tests__/requestPipeline.test.ts
git commit -m "feat(79): add tool payload shaping from ToolSurface"
```

---

### Task 4: Pipeline Diagnostics (AC-79.8)

Structured diagnostics showing which context sources were included/omitted, instruction layers, tool counts, and budget.

**Files:**
- Modify: `src/requestPipeline.ts`
- Modify: `src/__tests__/requestPipeline.test.ts`

- [ ] **Step 1: Write failing tests for diagnostics**

Append to `src/__tests__/requestPipeline.test.ts`:

```typescript
import {
  buildPipelineDiagnostics,
  type PipelineDiagnostics,
  type PipelineDiagnosticsInput,
} from '../requestPipeline';

describe('buildPipelineDiagnostics', () => {
  function makeDiagInput(): PipelineDiagnosticsInput {
    return {
      contextCollection: {
        sources: [
          { kind: 'project_instructions' as const, content: 'docs', byteSize: 4, priority: 30 },
        ],
        totalSources: 1,
        includedSources: ['project_instructions' as const],
        omittedSources: ['repo_map' as const],
      },
      instructionLayers: {
        authoritative: 'instructions',
        includedLayers: ['base' as const, 'behavioral_guidelines' as const],
        layerCount: 2,
      },
      toolPayload: {
        llmTools: [],
        toolCount: 5,
        compressionApplied: false,
        tokenEstimate: 1000,
        deferredCount: 3,
      },
      isFirstTurn: true,
    };
  }

  test('produces complete diagnostics', () => {
    const diag = buildPipelineDiagnostics(makeDiagInput());
    expect(diag.contextSourcesIncluded).toEqual(['project_instructions']);
    expect(diag.contextSourcesOmitted).toEqual(['repo_map']);
    expect(diag.instructionLayersIncluded).toEqual(['base', 'behavioral_guidelines']);
    expect(diag.toolCount).toBe(5);
    expect(diag.toolCompressionApplied).toBe(false);
    expect(diag.toolTokenEstimate).toBe(1000);
    expect(diag.deferredToolCount).toBe(3);
    expect(diag.isFirstTurn).toBe(true);
  });

  test('diagnostics are serializable', () => {
    const diag = buildPipelineDiagnostics(makeDiagInput());
    const json = JSON.stringify(diag);
    expect(JSON.parse(json)).toEqual(diag);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/requestPipeline.test.ts --no-coverage`
Expected: FAIL (buildPipelineDiagnostics not found)

- [ ] **Step 3: Implement diagnostics**

Add to `src/requestPipeline.ts`:

```typescript
// ============================================================================
// Pipeline Diagnostics (AC-79.8)
// ============================================================================

export interface PipelineDiagnostics {
  contextSourcesIncluded: ContextSourceKind[];
  contextSourcesOmitted: ContextSourceKind[];
  instructionLayersIncluded: InstructionLayerName[];
  instructionLayerCount: number;
  toolCount: number;
  toolCompressionApplied: boolean;
  toolTokenEstimate: number;
  deferredToolCount: number;
  isFirstTurn: boolean;
  totalContextBytes: number;
}

export interface PipelineDiagnosticsInput {
  contextCollection: ContextSourceCollection;
  instructionLayers: InstructionLayers;
  toolPayload: ToolPayloadResult;
  isFirstTurn: boolean;
}

export function buildPipelineDiagnostics(input: PipelineDiagnosticsInput): PipelineDiagnostics {
  const totalContextBytes = input.contextCollection.sources.reduce(
    (sum, s) => sum + s.byteSize,
    0,
  );

  return {
    contextSourcesIncluded: [...input.contextCollection.includedSources],
    contextSourcesOmitted: [...input.contextCollection.omittedSources],
    instructionLayersIncluded: [...input.instructionLayers.includedLayers],
    instructionLayerCount: input.instructionLayers.layerCount,
    toolCount: input.toolPayload.toolCount,
    toolCompressionApplied: input.toolPayload.compressionApplied,
    toolTokenEstimate: input.toolPayload.tokenEstimate,
    deferredToolCount: input.toolPayload.deferredCount,
    isFirstTurn: input.isFirstTurn,
    totalContextBytes,
  };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/requestPipeline.test.ts --no-coverage`
Expected: All tests PASS

- [ ] **Step 5: Commit**

```bash
git add src/requestPipeline.ts src/__tests__/requestPipeline.test.ts
git commit -m "feat(79): add pipeline diagnostics"
```

---

### Task 5: The Full Pipeline Orchestrator (AC-79.1, AC-79.10)

Wire all stages together into a single `prepareFirstTurnContext()` function that replaces the scattered first-turn assembly in runner.ts.

**Files:**
- Modify: `src/requestPipeline.ts`
- Modify: `src/__tests__/requestPipeline.test.ts`

- [ ] **Step 1: Write failing tests for the pipeline orchestrator**

Append to `src/__tests__/requestPipeline.test.ts`:

```typescript
import {
  prepareFirstTurnContext,
  type FirstTurnPipelineInput,
  type FirstTurnPipelineResult,
} from '../requestPipeline';

describe('prepareFirstTurnContext', () => {
  function makeInput(overrides: Partial<FirstTurnPipelineInput> = {}): FirstTurnPipelineInput {
    return {
      agent: {
        name: 'test-agent',
        instructions: 'You are a helpful assistant.',
        model: 'test-model',
        tools: [],
      },
      effectiveTools: [],
      toolSurface: createEmptyToolSurface(),
      contextSources: {
        cwd: '/test',
        projectInstructions: null,
        skills: [],
        userMemory: null,
        repoMap: null,
        pluginContext: null,
        modeInstructions: null,
      },
      customInstructions: null,
      agentInstructions: null,
      effectiveModel: 'test-model',
      modeId: 'execute',
      ...overrides,
    };
  }

  test('returns instructions and context messages', () => {
    const result = prepareFirstTurnContext(makeInput());
    expect(typeof result.instructions).toBe('string');
    expect(result.instructions.length).toBeGreaterThan(0);
    expect(Array.isArray(result.contextMessages)).toBe(true);
    expect(result.diagnostics).toBeDefined();
  });

  test('context messages include environment context', () => {
    const result = prepareFirstTurnContext(makeInput());
    const hasEnv = result.contextMessages.some(m =>
      typeof m.content === 'string' && m.content.includes('environment_context'),
    );
    expect(hasEnv).toBe(true);
  });

  test('diagnostics reflect inputs', () => {
    const result = prepareFirstTurnContext(makeInput({
      contextSources: {
        cwd: '/test',
        projectInstructions: 'project docs',
        skills: [],
        userMemory: null,
        repoMap: 'repo map',
        pluginContext: null,
        modeInstructions: null,
      },
    }));
    expect(result.diagnostics.contextSourcesIncluded).toContain('project_instructions');
    expect(result.diagnostics.contextSourcesIncluded).toContain('repo_map');
    expect(result.diagnostics.isFirstTurn).toBe(true);
  });

  test('custom instructions flow through to authoritative instructions', () => {
    const result = prepareFirstTurnContext(makeInput({
      customInstructions: 'Always respond in French.',
    }));
    expect(result.instructions).toContain('Always respond in French.');
  });

  test('tool payload is shaped from surface', () => {
    const surface = createEmptyToolSurface();
    surface.exposed = [{
      name: 'read_file',
      source: 'builtin',
      definition: {
        name: 'read_file',
        description: 'Read a file',
        parameters: { type: 'object', properties: {} },
        execute: async () => '',
      },
      capabilityClass: 'read',
      mutating: false,
      parallelSafe: true,
      approvalRequired: false,
      exposureLevel: 'always',
      categories: ['file_core'],
      compressed: false,
      compressionSavedTokens: 0,
      tokenEstimate: 50,
    }];

    const result = prepareFirstTurnContext(makeInput({
      toolSurface: surface,
    }));
    expect(result.diagnostics.toolCount).toBe(1);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/requestPipeline.test.ts --no-coverage`
Expected: FAIL (prepareFirstTurnContext not found)

- [ ] **Step 3: Implement the pipeline orchestrator**

Add to `src/requestPipeline.ts`:

```typescript
// ============================================================================
// Pipeline Orchestrator (AC-79.1, AC-79.10)
// ============================================================================

export interface FirstTurnPipelineInput {
  agent: { name: string; instructions: string; model?: string; tools: ToolDefinition[] };
  effectiveTools: ToolDefinition[];
  toolSurface: ToolSurface;
  contextSources: ContextSourceInput;
  customInstructions: string | null;
  agentInstructions: string | null;
  effectiveModel: string;
  modeId: string;
}

export interface FirstTurnPipelineResult {
  /** Authoritative instructions string for LLMRequest.instructions. */
  instructions: string;
  /** Context messages to inject into session (environment, tools, project, etc.). */
  contextMessages: LLMMessage[];
  /** Structured diagnostics for observability. */
  diagnostics: PipelineDiagnostics;
  /** Tool payload shaped from the ToolSurface. */
  toolPayload: ToolPayloadResult;
}

/**
 * Prepare the first-turn context through the full pipeline.
 *
 * This is the single entry point that replaces ~120 lines of scattered
 * assembly in runner.ts. It is unit-testable independently from the
 * turn loop (AC-79.10).
 */
export function prepareFirstTurnContext(
  input: FirstTurnPipelineInput,
): FirstTurnPipelineResult {
  // Stage 1: Collect context sources (AC-79.3)
  const contextCollection = collectContextSources(input.contextSources);

  log().debug('Context sources collected', {
    included: contextCollection.includedSources,
    omitted: contextCollection.omittedSources,
  });

  // Stage 2: Layer instructions (AC-79.2)
  const mergedCustom = [
    input.customInstructions,
    input.agentInstructions,
  ].filter(Boolean).join('\n\n') || undefined;

  const instructionLayers = buildInstructionLayers({
    baseInstructions: input.agent.instructions,
    customInstructions: input.customInstructions,
    agentInstructions: input.agentInstructions,
    modeInstructions: input.contextSources.modeInstructions,
    tools: input.effectiveTools,
  });

  // Stage 3: Build prompt context and auxiliary messages
  // Uses existing prompt.ts helpers as building blocks
  const promptCtx = createPromptContext(input.effectiveTools, {
    projectInstructions: input.contextSources.projectInstructions ?? undefined,
    customInstructions: mergedCustom,
    skills: input.contextSources.skills.length > 0 ? input.contextSources.skills : undefined,
    modeInstructions: input.contextSources.modeInstructions ?? undefined,
    agentName: input.agent.name,
    model: input.effectiveModel,
    mode: input.modeId,
    pluginContext: input.contextSources.pluginContext ?? undefined,
    repoMap: input.contextSources.repoMap ?? undefined,
    userMemory: input.contextSources.userMemory ?? undefined,
  });

  const bundle = buildSystemPromptBundle(input.agent.instructions, promptCtx);

  // Stage 4: Shape tool payload from ToolSurface (AC-79.4)
  const toolPayload = shapeToolPayload(input.toolSurface);

  // Stage 5: Build diagnostics (AC-79.8)
  const diagnostics = buildPipelineDiagnostics({
    contextCollection,
    instructionLayers,
    toolPayload,
    isFirstTurn: true,
  });

  log().info('First-turn pipeline complete', {
    contextSources: diagnostics.contextSourcesIncluded.length,
    instructionLayers: diagnostics.instructionLayerCount,
    tools: diagnostics.toolCount,
    compressionApplied: diagnostics.toolCompressionApplied,
  });

  return {
    instructions: bundle.instructions,
    contextMessages: bundle.contextMessages,
    diagnostics,
    toolPayload,
  };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/requestPipeline.test.ts --no-coverage`
Expected: All tests PASS

- [ ] **Step 5: Run build**

Run: `npm run build`
Expected: 0 errors

- [ ] **Step 6: Commit**

```bash
git add src/requestPipeline.ts src/__tests__/requestPipeline.test.ts
git commit -m "feat(79): add first-turn pipeline orchestrator"
```

---

### Task 6: Wire Pipeline into Runner (AC-79.9)

Replace the ~120 lines of first-turn assembly in runner.ts (lines 1041-1157) with a call to `prepareFirstTurnContext()`. The existing per-turn `prepareTurnRequest()` stays unchanged.

**Files:**
- Modify: `src/runner.ts`

- [ ] **Step 1: Add import at top of runner.ts**

Add import after the existing `prepareTurnRequest` import (line 131):

```typescript
import {
  prepareFirstTurnContext,
  type FirstTurnPipelineResult,
} from './requestPipeline';
```

- [ ] **Step 2: Replace first-turn assembly block**

Replace the block at lines 1041-1154 (from `// --- System Prompt Builder (Feature 5) ---` through the closing `}` of `if (session.turnCount === 0)`) with:

```typescript
  // --- System Prompt Builder (Feature 5) + Request Pipeline (Feature 79) ---
  // On the first turn of a new session, use the request preparation pipeline
  // to collect context sources, layer instructions, and shape the tool payload.
  if (session.turnCount === 0) {
    // Gather context sources that were previously scattered across runner.ts
    const projectDocMaxBytes = appConfig?.projectDocMaxBytes;
    const projectInstructions = await discoverProjectInstructions(
      process.cwd(),
      projectDocMaxBytes,
    );

    // Discover skills (Feature 16 + 69)
    const skillsEnabled = appConfig?.skills?.enabled !== false;
    let skills = skillsEnabled
      ? await discoverSkills(process.cwd(), appConfig?.skills?.directories)
      : [];

    // Add plugin-bundled skills (Feature 48)
    if (loadedPlugins.length > 0) {
      const pluginSkillDirs = aggregatePluginSkillDirs(loadedPlugins);
      if (pluginSkillDirs.length > 0) {
        const pluginSkills = await discoverSkills(process.cwd(), pluginSkillDirs);
        skills = [...skills, ...pluginSkills];
        log().info(`Discovered ${pluginSkills.length} plugin-bundled skill(s)`);
      }
    }

    // Feature 69: filter skills by agent definition
    if (assembled.skillFilter && skills.length > 0) {
      const beforeCount = skills.length;
      skills = skills.filter((s) => assembled.skillFilter!.includes(s.name));
      log().info('Skills filtered by agent definition', {
        before: beforeCount,
        after: skills.length,
        filter: assembled.skillFilter,
      });
    }

    // Generate repository map (Feature 17 + 69)
    let repoMapText: string | undefined;
    const repoMapConfig = appConfig?.repoMap;
    const repoMapEnabled = typeof assembled.features.repoMap === 'boolean'
      ? assembled.features.repoMap
      : assembled.features.repoMap.enabled;
    if (repoMapEnabled) {
      try {
        const repoMapGenerator = new RepoMapGenerator(repoMapConfig);
        await repoMapGenerator.init();
        const userInputText = typeof input === 'string'
          ? input
          : input.filter(p => p.type === 'text').map(p => p.text).join('\n');
        const repoMapResult = await repoMapGenerator.generate(
          process.cwd(),
          userInputText,
        );
        if (repoMapResult.mapText.length > 0) {
          repoMapText = repoMapResult.mapText;
          log().info('Repository map generated', {
            filesScanned: repoMapResult.filesScanned,
            filesIncluded: repoMapResult.filesIncluded,
            estimatedTokens: repoMapResult.estimatedTokens,
            generationTimeMs: repoMapResult.generationTimeMs,
          });
        }
        repoMapGenerator.dispose();
      } catch (err) {
        log().warn('Repository map generation failed (continuing without)', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Feature 69: merge assembled instructions + agentInstructions
    const mergedCustomInstructions = [
      configInstructions || options?.customInstructions,
      assembled.agentInstructions,
    ].filter(Boolean).join('\n\n') || undefined;

    // --- Request Pipeline (Feature 79) ---
    const pipelineResult = prepareFirstTurnContext({
      agent,
      effectiveTools,
      toolSurface: toolSurfaceSnapshot,
      contextSources: {
        cwd: process.cwd(),
        projectInstructions: projectInstructions ?? null,
        skills,
        userMemory: null,
        repoMap: repoMapText ?? null,
        pluginContext: pluginResults?.contextContents.length
          ? pluginResults.contextContents.join('\n\n')
          : null,
        modeInstructions: activeMode.instructions || null,
      },
      customInstructions: mergedCustomInstructions ?? null,
      agentInstructions: assembled.agentInstructions ?? null,
      effectiveModel,
      modeId: activeMode.id,
    });

    // Inject context messages into session
    for (const msg of pipelineResult.contextMessages) {
      session.addMessage(msg);
    }

    configInstructions = pipelineResult.instructions;

    log().debug('Request pipeline complete', {
      sectionCount: pipelineResult.contextMessages.length,
      diagnostics: pipelineResult.diagnostics,
    });
  }
```

Note: The context source gathering (project instructions, skills, repo map) stays in runner.ts because it involves async I/O, plugin management, and agent definition filtering. The pipeline receives these as inputs, making it unit-testable (AC-79.10). The key win is that instruction layering, context assembly, and diagnostics are now centralized in the pipeline.

- [ ] **Step 3: Run build**

Run: `npm run build`
Expected: 0 errors

- [ ] **Step 4: Run existing tests to verify backward compatibility (AC-79.9)**

Run: `npx jest src/__tests__/runner.test.ts src/__tests__/requestPipeline.test.ts --no-coverage`
Expected: All tests PASS

- [ ] **Step 5: Run full regression**

Run: `npx jest --no-coverage`
Expected: No new failures

- [ ] **Step 6: Commit**

```bash
git add src/runner.ts
git commit -m "feat(79): wire request pipeline into runner, replace first-turn assembly"
```

---

### Task 7: Export Public API and Finalize

**Files:**
- Modify: `src/index.ts`

- [ ] **Step 1: Add requestPipeline exports to index.ts**

Add after the Session Views section:

```typescript
// Request Preparation Pipeline (Feature #79)
export {
  collectContextSources,
  buildInstructionLayers,
  shapeToolPayload,
  buildPipelineDiagnostics,
  prepareFirstTurnContext,
} from './requestPipeline';
export type {
  ContextSourceKind,
  ContextSource,
  ContextSourceInput,
  ContextSourceCollection,
  InstructionLayerName,
  InstructionLayerInput,
  InstructionLayers,
  ToolPayloadResult,
  PipelineDiagnostics,
  PipelineDiagnosticsInput,
  FirstTurnPipelineInput,
  FirstTurnPipelineResult,
} from './requestPipeline';
```

- [ ] **Step 2: Run build**

Run: `npm run build`
Expected: 0 errors

- [ ] **Step 3: Run full regression**

Run: `npx jest --no-coverage`
Expected: No new failures

- [ ] **Step 4: Commit**

```bash
git add src/index.ts
git commit -m "feat(79): export request pipeline public API"
```

---

### Task 8: Update feature_list.json and Progress

**Files:**
- Modify: `.codebuddy/feature_list.json`
- Modify: `.codebuddy/progress.md`

- [ ] **Step 1: Update feature_list.json**

Set feature 79 to passes: true and add test files:

```json
{
  "id": 79,
  "passes": true,
  "test_files": ["src/__tests__/requestPipeline.test.ts"]
}
```

- [ ] **Step 2: Update progress.md**

Append to `.codebuddy/progress.md`:

```
[2026-04-09 XX:XX] Task ID: 79 - Request Preparation Pipeline Extraction - Status: DONE
  - Created src/requestPipeline.ts: explicit pipeline boundary for request preparation
  - collectContextSources(): deterministic context source collection with diagnostics
  - buildInstructionLayers(): explicit instruction layering model with layer tracking
  - shapeToolPayload(): tool payload construction from ToolSurface (Feature 77)
  - buildPipelineDiagnostics(): structured diagnostics for observability
  - prepareFirstTurnContext(): full pipeline orchestrator replacing ~120 lines of runner.ts assembly
  - Backward compatible: prompt.ts and requestPreparation.ts retained as building blocks (AC-79.9)
  - Unit-testable independently from turn loop (AC-79.10)
  - No new singleton config reads (AC-79.11)
  - ~25 new tests in requestPipeline.test.ts
```

- [ ] **Step 3: Commit status files**

```bash
git add .codebuddy/feature_list.json .codebuddy/progress.md
git commit -m "status(79): mark request preparation pipeline as complete"
```

---

## Verification

After all tasks complete:

1. **Build**: `npm run build` -- 0 TypeScript errors
2. **Lint**: `npm run lint` -- 0 new lint errors
3. **Unit tests**: `npx jest src/__tests__/requestPipeline.test.ts --no-coverage` -- ~25 tests pass
4. **Regression**: `npx jest --no-coverage` -- no new failures
5. **Spot check**: Verify `prepareFirstTurnContext()` is called in runner.ts instead of inline assembly
6. **Spot check**: Verify `PipelineDiagnostics` is logged in runner.ts debug output
7. **Spot check**: Verify no new `getConfig()` calls in requestPipeline.ts (AC-79.11)

## AC Coverage Map

| AC | Covered By |
|----|------------|
| AC-79.1 | Task 5 (prepareFirstTurnContext as explicit boundary) |
| AC-79.2 | Task 2 (buildInstructionLayers) |
| AC-79.3 | Task 1 (collectContextSources) |
| AC-79.4 | Task 3 (shapeToolPayload from ToolSurface) |
| AC-79.5 | Existing requestPreparation.ts filterUnsupportedParts (retained) |
| AC-79.6 | Task 4 (diagnostics expose budget/token data) |
| AC-79.7 | Existing provider layer in LLMProvider (no change needed) |
| AC-79.8 | Task 4 (buildPipelineDiagnostics) |
| AC-79.9 | Task 6 (backward compatible wiring) |
| AC-79.10 | All tasks (pipeline is unit-testable without runner) |
| AC-79.11 | All tasks (no getConfig() calls in requestPipeline.ts) |
| AC-79.12 | Architecture (pipeline returns data, no adapter dependency) |
