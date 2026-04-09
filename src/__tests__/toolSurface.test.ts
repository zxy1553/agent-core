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
  classifyToolDescriptor,
  buildToolSurface,
  evolveToolSurface,
  getToolSurfaceDiagnostics,
  toLLMToolsFromSurface,
  type EvolveSurfaceRequest,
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

describe('toolSurface types', () => {
  test('DEFAULT_EXPOSURE_POLICY has expected defaults', () => {
    expect(DEFAULT_EXPOSURE_POLICY.maxTools).toBe(128);
    expect(DEFAULT_EXPOSURE_POLICY.tokenBudget).toBe(50000);
    expect(DEFAULT_EXPOSURE_POLICY.alwaysExposeCategories).toEqual(['file_core']);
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
    const exposedNames = surface.exposed.map(t => t.name);
    expect(exposedNames).toContain('read_file');
    expect(exposedNames).toContain('list_dir');
  });

  test('always-expose tools are in exposed even under tight budget', () => {
    const surface = buildToolSurface(allTestTools, makePolicy({ maxTools: 2 }));
    const exposedNames = surface.exposed.map(t => t.name);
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
    const surface = buildToolSurface(allTestTools, makePolicy({ excludeCategories: ['shell'] }));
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
    const surface = buildToolSurface(allTestTools, makePolicy({
      excludeTools: ['execute_command'],
      toolRules: { 'execute_command': true },
    }));
    const exposedNames = surface.exposed.map(t => t.name);
    expect(exposedNames).toContain('execute_command');
  });

  test('hidden tools are non-excluded tools that did not fit in exposed', () => {
    const surface = buildToolSurface(allTestTools, makePolicy({ maxTools: 3 }));
    expect(surface.hidden.length + surface.deferred.length).toBeGreaterThan(0);
    expect(surface.exposed.length + surface.hidden.length + surface.deferred.length + surface.excluded.length)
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
    if (deferredNames.length === 0) return;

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
    if (surface.deferred.length === 0) return;
    const evolved = evolveToolSurface(surface, {
      kind: 'tools_requested',
      toolNames: [surface.deferred[0]!.name],
    });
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

    const hasShort = llmTools.some(t => t.function.description.length <= 203);
    expect(hasShort).toBe(true);
  });

  test('empty surface returns empty array', () => {
    const surface = buildToolSurface([], makePolicy());
    const llmTools = toLLMToolsFromSurface(surface);
    expect(llmTools).toEqual([]);
  });
});

describe('buildToolSurface policy composition (AC-77.8)', () => {
  test('agent toolRules override global exclusions', () => {
    const tools = [
      makeTool({ name: 'read_file', description: 'Read' }),
      makeTool({ name: 'execute_command', description: 'Run cmd', supportsParallel: false }),
    ];
    const surface = buildToolSurface(tools, makePolicy({
      excludeTools: ['execute_command'],
      toolRules: { 'execute_command': true },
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

  test('descriptor preserves original ToolDefinition reference', () => {
    const tool = makeTool({ name: 'read_file', description: 'Read' });
    const desc = classifyToolDescriptor(tool);
    expect(desc.definition).toBe(tool);
  });

  test('categories come from toolSelector', () => {
    const tool = makeTool({ name: 'grep_search', description: 'Search' });
    const desc = classifyToolDescriptor(tool);
    expect(desc.categories.length).toBeGreaterThan(0);
    expect(desc.categories.some(c => c.includes('search'))).toBe(true);
  });
});
