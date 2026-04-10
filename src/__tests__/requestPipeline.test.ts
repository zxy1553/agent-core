import {
  collectContextSources,
  buildInstructionLayers,
  shapeToolPayload,
  type ContextSourceCollection,
  type ContextSourceInput,
  type InstructionLayerInput,
  type ToolPayloadResult,
} from '../requestPipeline';
import { createEmptyToolSurface } from '../toolSurface';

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
    expect(layers.layerCount).toBe(7); // base + mode + behavioral + command + workflow + custom + agent
  });

  test('planning guidelines included when update_plan tool present', () => {
    const layers = buildInstructionLayers(makeInput({
      tools: [{ name: 'update_plan', description: 'plan', parameters: {}, execute: async () => '' }],
    }));
    expect(layers.includedLayers).toContain('planning_guidelines');
  });
});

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
