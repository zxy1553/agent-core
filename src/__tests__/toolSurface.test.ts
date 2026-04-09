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
