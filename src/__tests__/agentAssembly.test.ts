/**
 * @fileoverview Tests for Agent Assembly (Feature 69)
 *
 * Tests the pure assembleRuntime() function that resolves runtime
 * configuration from the 4-layer priority chain:
 *   runtime > agentDef > globalConfig > builtinDefaults
 */

import { describe, it, expect } from '@jest/globals';
import {
  assembleRuntime,
  resolveAgentDefinition,
  getDefaultAgentName,
  type AssembledRuntime,
} from '../agentAssembly';
import type { AgentDefinition } from '../agents';
import type { AgentCoreConfig } from '../config';
import type { Agent } from '../agent';
import type { RunOptions } from '../types';

// ============================================================================
// Test helpers
// ============================================================================

function makeAgent(overrides?: Partial<Agent>): Agent {
  return Object.freeze({
    name: 'test-agent',
    instructions: 'Default agent instructions',
    model: 'default-model',
    tools: [],
    ...overrides,
  });
}

function makeConfig(overrides?: Partial<AgentCoreConfig>): AgentCoreConfig {
  return { ...overrides } as AgentCoreConfig;
}

function makeAgentDef(overrides?: Partial<AgentDefinition>): AgentDefinition {
  return {
    name: 'test-def',
    description: 'Test agent definition',
    ...overrides,
  };
}

function makeRunOptions(overrides?: Partial<RunOptions>): RunOptions {
  return { ...overrides };
}

// ============================================================================
// Tests
// ============================================================================

describe('assembleRuntime', () => {
  describe('model resolution', () => {
    it('should use runtime model when provided (highest priority)', () => {
      const result = assembleRuntime(
        makeAgent({ model: 'agent-model' }),
        makeConfig({ model: 'config-model' }),
        makeAgentDef({ model: 'def-model' }),
        makeRunOptions({ model: 'runtime-model' }),
      );
      expect(result.model).toBe('runtime-model');
    });

    it('should use agentDef model when runtime is not provided', () => {
      const result = assembleRuntime(
        makeAgent({ model: 'agent-model' }),
        makeConfig({ model: 'config-model' }),
        makeAgentDef({ model: 'def-model' }),
        makeRunOptions(),
      );
      expect(result.model).toBe('def-model');
    });

    it('should use config model when agentDef has no model', () => {
      const result = assembleRuntime(
        makeAgent({ model: 'agent-model' }),
        makeConfig({ model: 'config-model' }),
        makeAgentDef(),
        makeRunOptions(),
      );
      expect(result.model).toBe('config-model');
    });

    it('should use agent default model as last resort', () => {
      const result = assembleRuntime(
        makeAgent({ model: 'agent-model' }),
        makeConfig(),
        undefined,
        makeRunOptions(),
      );
      expect(result.model).toBe('agent-model');
    });

    it('should resolve provider-specific model from config', () => {
      const result = assembleRuntime(
        makeAgent({ model: 'agent-model' }),
        makeConfig({
          provider: 'venus',
          providers: { venus: { model: 'venus-model' } },
        }),
        undefined,
        makeRunOptions(),
      );
      expect(result.model).toBe('venus-model');
    });

    it('should prefer top-level config model over provider model', () => {
      const result = assembleRuntime(
        makeAgent({ model: 'agent-model' }),
        makeConfig({
          model: 'top-level-model',
          provider: 'venus',
          providers: { venus: { model: 'venus-model' } },
        }),
        undefined,
        makeRunOptions(),
      );
      expect(result.model).toBe('top-level-model');
    });
  });

  describe('collaboration mode resolution', () => {
    it('should use runtime mode when provided (highest priority)', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig({ mode: 'plan' }),
        makeAgentDef({ collaborationMode: 'code' }),
        makeRunOptions({ mode: 'execute' }),
      );
      expect(result.mode.id).toBe('execute');
    });

    it('should use agentDef collaborationMode when runtime is not provided', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig({ mode: 'plan' }),
        makeAgentDef({ collaborationMode: 'code' }),
        makeRunOptions(),
      );
      expect(result.mode.id).toBe('code');
    });

    it('should use config mode when agentDef has no collaborationMode', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig({ mode: 'plan' }),
        makeAgentDef(),
        makeRunOptions(),
      );
      expect(result.mode.id).toBe('plan');
    });

    it('should default to execute when nothing is specified', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig(),
        undefined,
        makeRunOptions(),
      );
      expect(result.mode.id).toBe('execute');
    });
  });

  describe('permission rules', () => {
    it('should prepend agent rules before global rules', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig({
          tools: {
            rules: [
              { toolName: '*', decision: 'allow' },
            ],
          },
        }),
        makeAgentDef({
          permissions: [
            { toolName: 'write_file', decision: 'deny' },
          ],
        }),
        makeRunOptions(),
      );
      expect(result.permissionRules).toHaveLength(2);
      expect(result.permissionRules[0]).toEqual({ toolName: 'write_file', decision: 'deny' });
      expect(result.permissionRules[1]).toEqual({ toolName: '*', decision: 'allow' });
    });

    it('should return only global rules when no agent permissions', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig({
          tools: {
            rules: [{ toolName: '*', decision: 'ask' }],
          },
        }),
        makeAgentDef(),
        makeRunOptions(),
      );
      expect(result.permissionRules).toHaveLength(1);
      expect(result.permissionRules[0].decision).toBe('ask');
    });

    it('should return empty array when no rules anywhere', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig(),
        undefined,
        makeRunOptions(),
      );
      expect(result.permissionRules).toEqual([]);
    });
  });

  describe('MCP server filter', () => {
    it('should return null when agentDef has no mcpServers (all servers)', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig({ mcpServers: { a: { command: 'a' }, b: { command: 'b' } } }),
        makeAgentDef(),
        makeRunOptions(),
      );
      expect(result.mcpServerFilter).toBeNull();
    });

    it('should return agent mcpServers subset when specified', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig({ mcpServers: { a: { command: 'a' }, b: { command: 'b' }, c: { command: 'c' } } }),
        makeAgentDef({ mcpServers: ['a', 'c'] }),
        makeRunOptions(),
      );
      expect(result.mcpServerFilter).toEqual(['a', 'c']);
    });
  });

  describe('skill filter', () => {
    it('should return null when no skill filter (all skills)', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig(),
        makeAgentDef(),
        makeRunOptions(),
      );
      expect(result.skillFilter).toBeNull();
    });

    it('should return agent skills subset when specified', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig(),
        makeAgentDef({ skills: ['code-review', 'testing'] }),
        makeRunOptions(),
      );
      expect(result.skillFilter).toEqual(['code-review', 'testing']);
    });
  });

  describe('plugin filter', () => {
    it('should return null when no plugin filter (all plugins)', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig(),
        makeAgentDef(),
        makeRunOptions(),
      );
      expect(result.pluginFilter).toBeNull();
    });

    it('should return agent plugins subset when specified', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig(),
        makeAgentDef({ plugins: ['codebuddy-mem'] }),
        makeRunOptions(),
      );
      expect(result.pluginFilter).toEqual(['codebuddy-mem']);
    });
  });

  describe('feature flags', () => {
    it('should resolve subAgents from runtime > agentDef > config > default', () => {
      // Runtime override
      let result = assembleRuntime(
        makeAgent(),
        makeConfig({ subAgents: { enabled: false } }),
        makeAgentDef({ enableSubAgents: false }),
        makeRunOptions({ enableSubAgents: true }),
      );
      expect(result.features.subAgents).toBe(true);

      // AgentDef override
      result = assembleRuntime(
        makeAgent(),
        makeConfig({ subAgents: { enabled: false } }),
        makeAgentDef({ enableSubAgents: true }),
        makeRunOptions(),
      );
      expect(result.features.subAgents).toBe(true);

      // Config
      result = assembleRuntime(
        makeAgent(),
        makeConfig({ subAgents: { enabled: true } }),
        makeAgentDef(),
        makeRunOptions(),
      );
      expect(result.features.subAgents).toBe(true);

      // Default
      result = assembleRuntime(
        makeAgent(),
        makeConfig(),
        undefined,
        makeRunOptions(),
      );
      expect(result.features.subAgents).toBe(false);
    });

    it('should resolve checkpointing from agentDef > config > default', () => {
      let result = assembleRuntime(
        makeAgent(),
        makeConfig({ checkpointing: { enabled: false } }),
        makeAgentDef({ enableCheckpointing: true }),
        makeRunOptions(),
      );
      expect(result.features.checkpointing).toBe(true);

      result = assembleRuntime(
        makeAgent(),
        makeConfig({ checkpointing: { enabled: true } }),
        makeAgentDef(),
        makeRunOptions(),
      );
      expect(result.features.checkpointing).toBe(true);

      result = assembleRuntime(
        makeAgent(),
        makeConfig(),
        undefined,
        makeRunOptions(),
      );
      expect(result.features.checkpointing).toBe(false);
    });

    it('should resolve repoMap from agentDef > config > default', () => {
      // Agent boolean override
      let result = assembleRuntime(
        makeAgent(),
        makeConfig({ repoMap: { enabled: true, maxTokens: 4096 } }),
        makeAgentDef({ repoMap: false }),
        makeRunOptions(),
      );
      expect(result.features.repoMap).toBe(false);

      // Agent object override
      result = assembleRuntime(
        makeAgent(),
        makeConfig(),
        makeAgentDef({ repoMap: { enabled: true, maxTokens: 2048 } }),
        makeRunOptions(),
      );
      expect(result.features.repoMap).toEqual({ enabled: true, maxTokens: 2048 });

      // Config
      result = assembleRuntime(
        makeAgent(),
        makeConfig({ repoMap: { enabled: true, maxTokens: 1024 } }),
        makeAgentDef(),
        makeRunOptions(),
      );
      expect(result.features.repoMap).toEqual({ enabled: true, maxTokens: 1024 });

      // Default
      result = assembleRuntime(
        makeAgent(),
        makeConfig(),
        undefined,
        makeRunOptions(),
      );
      expect(result.features.repoMap).toBe(true);
    });
  });

  describe('tool rules', () => {
    it('should return null when agentDef has no tools map', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig(),
        makeAgentDef(),
        makeRunOptions(),
      );
      expect(result.toolRules).toBeNull();
    });

    it('should return agent tools map when specified', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig(),
        makeAgentDef({ tools: { read_file: true, write_file: false } }),
        makeRunOptions(),
      );
      expect(result.toolRules).toEqual({ read_file: true, write_file: false });
    });
  });

  describe('tool exclude', () => {
    it('should return empty array when no excludes', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig(),
        undefined,
        makeRunOptions(),
      );
      expect(result.toolExclude).toEqual([]);
    });

    it('should return global exclude list', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig({ tools: { exclude: ['dangerous_tool'] } }),
        undefined,
        makeRunOptions(),
      );
      expect(result.toolExclude).toEqual(['dangerous_tool']);
    });
  });

  describe('instructions resolution', () => {
    it('should use agentDef systemPrompt when present', () => {
      const result = assembleRuntime(
        makeAgent({ instructions: 'agent instructions' }),
        makeConfig({ instructions: 'config instructions' }),
        makeAgentDef({ systemPrompt: 'agent def prompt' }),
        makeRunOptions(),
      );
      expect(result.instructions).toBe('agent def prompt');
    });

    it('should use config instructions when no agentDef systemPrompt', () => {
      const result = assembleRuntime(
        makeAgent({ instructions: 'agent instructions' }),
        makeConfig({ instructions: 'config instructions' }),
        makeAgentDef(),
        makeRunOptions(),
      );
      expect(result.instructions).toBe('config instructions');
    });

    it('should use agent instructions as last resort', () => {
      const result = assembleRuntime(
        makeAgent({ instructions: 'agent instructions' }),
        makeConfig(),
        undefined,
        makeRunOptions(),
      );
      expect(result.instructions).toBe('agent instructions');
    });

    it('should resolve agentInstructions from agentDef.instructions', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig(),
        makeAgentDef({ instructions: 'extra agent instructions' }),
        makeRunOptions(),
      );
      expect(result.agentInstructions).toBe('extra agent instructions');
    });
  });

  describe('context window resolution', () => {
    it('should use runtime contextWindow when provided', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig({ context: { contextWindow: 100000 } }),
        makeAgentDef({ contextWindow: 50000 }),
        makeRunOptions({ contextWindow: 200000 }),
      );
      expect(result.contextWindow).toBe(200000);
    });

    it('should use agentDef contextWindow when runtime is not provided', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig({ context: { contextWindow: 100000 } }),
        makeAgentDef({ contextWindow: 50000 }),
        makeRunOptions(),
      );
      expect(result.contextWindow).toBe(50000);
    });

    it('should use config contextWindow when agentDef has none', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig({ context: { contextWindow: 100000 } }),
        makeAgentDef(),
        makeRunOptions(),
      );
      expect(result.contextWindow).toBe(100000);
    });

    it('should return undefined when nothing is specified', () => {
      const result = assembleRuntime(
        makeAgent(),
        makeConfig(),
        undefined,
        makeRunOptions(),
      );
      expect(result.contextWindow).toBeUndefined();
    });
  });

  describe('backward compatibility', () => {
    it('should produce identical behavior when no agentDef is provided', () => {
      const result = assembleRuntime(
        makeAgent({ model: 'my-model', instructions: 'my instructions' }),
        makeConfig(),
        undefined,
        makeRunOptions(),
      );

      expect(result.model).toBe('my-model');
      expect(result.instructions).toBe('my instructions');
      expect(result.mode.id).toBe('execute');
      expect(result.permissionRules).toEqual([]);
      expect(result.mcpServerFilter).toBeNull();
      expect(result.skillFilter).toBeNull();
      expect(result.pluginFilter).toBeNull();
      expect(result.toolRules).toBeNull();
      expect(result.toolExclude).toEqual([]);
      expect(result.features.subAgents).toBe(false);
      expect(result.features.checkpointing).toBe(false);
      expect(result.features.repoMap).toBe(true);
      expect(result.agentDefinition).toBeUndefined();
    });

    it('should preserve agentDefinition reference in result', () => {
      const def = makeAgentDef({ name: 'my-agent' });
      const result = assembleRuntime(
        makeAgent(),
        makeConfig(),
        def,
        makeRunOptions(),
      );
      expect(result.agentDefinition).toBe(def);
    });
  });
});

describe('resolveAgentDefinition', () => {
  it('should find agent from config agents record', () => {
    const config = makeConfig({
      agents: {
        'code-reviewer': {
          name: 'code-reviewer',
          description: 'Reviews code',
          collaborationMode: 'plan',
        },
      },
    });
    const result = resolveAgentDefinition('code-reviewer', config, []);
    expect(result).toBeDefined();
    expect(result?.name).toBe('code-reviewer');
  });

  it('should find agent from loaded agents when not in config', () => {
    const loaded: AgentDefinition[] = [
      makeAgentDef({ name: 'deployer', description: 'Deploys things' }),
    ];
    const result = resolveAgentDefinition('deployer', makeConfig(), loaded);
    expect(result).toBeDefined();
    expect(result?.name).toBe('deployer');
  });

  it('should prefer config agents over loaded agents', () => {
    const config = makeConfig({
      agents: {
        'reviewer': {
          name: 'reviewer',
          description: 'Config reviewer',
          model: 'config-model',
        },
      },
    });
    const loaded: AgentDefinition[] = [
      makeAgentDef({ name: 'reviewer', description: 'Loaded reviewer', model: 'loaded-model' }),
    ];
    const result = resolveAgentDefinition('reviewer', config, loaded);
    expect(result?.description).toBe('Config reviewer');
    expect(result?.model).toBe('config-model');
  });

  it('should return undefined when agent not found', () => {
    const result = resolveAgentDefinition('nonexistent', makeConfig(), []);
    expect(result).toBeUndefined();
  });
});

describe('getDefaultAgentName', () => {
  it('should return defaultAgent from config', () => {
    const config = makeConfig({ defaultAgent: 'code-reviewer' });
    expect(getDefaultAgentName(config)).toBe('code-reviewer');
  });

  it('should return undefined when not set', () => {
    expect(getDefaultAgentName(makeConfig())).toBeUndefined();
  });
});
