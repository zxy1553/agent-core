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
  const maxDepth = config.subAgents?.maxDepth ?? DEFAULT_MAX_DEPTH;

  const childScope: ChildRuntimeScope = {
    excludeTools: [],
    allowNesting: maxDepth > 1,
    maxDepth,
    checkpointing: features.checkpointing,
  };

  // --- Diagnostics ---
  const enabled: CapabilityDiagnostics['enabled'] = [];
  const disabled: CapabilityDiagnostics['disabled'] = [];

  const featureEntries: Array<{ name: string; value: boolean }> = [
    { name: 'subAgents', value: features.subAgents },
    { name: 'checkpointing', value: features.checkpointing },
    { name: 'repoMap', value: typeof features.repoMap === 'object' ? features.repoMap.enabled : features.repoMap },
    { name: 'telemetry', value: features.telemetry },
    { name: 'lint', value: features.lint },
    { name: 'formatter', value: features.formatter },
    { name: 'toolSelector', value: features.toolSelector },
  ];

  for (const entry of featureEntries) {
    if (entry.value) {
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
