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
