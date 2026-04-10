import {
  collectContextSources,
  buildInstructionLayers,
  shapeToolPayload,
  buildPipelineDiagnostics,
  prepareFirstTurnContext,
  type ContextSourceCollection,
  type ContextSourceInput,
  type InstructionLayerInput,
  type ToolPayloadResult,
  type PipelineDiagnosticsInput,
  type FirstTurnPipelineInput,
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

  test('calculates total context bytes', () => {
    const input = makeDiagInput();
    input.contextCollection.sources = [
      { kind: 'project_instructions' as const, content: 'docs', byteSize: 100, priority: 30 },
      { kind: 'repo_map' as const, content: 'map', byteSize: 200, priority: 15 },
    ];
    const diag = buildPipelineDiagnostics(input);
    expect(diag.totalContextBytes).toBe(300);
  });

  test('diagnostics are serializable', () => {
    const diag = buildPipelineDiagnostics(makeDiagInput());
    const json = JSON.stringify(diag);
    expect(JSON.parse(json)).toEqual(diag);
  });
});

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
