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
      createMockConfig({ subAgents: { enabled: true, maxDepth: 3, maxConcurrent: 5 } }),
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
