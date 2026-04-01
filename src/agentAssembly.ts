/**
 * Agent Assembly -- Configuration-Driven Runtime Resolution (Feature 69)
 *
 * Pure function that resolves the runtime configuration for an agent run.
 * No side effects, no global state, no I/O -- only resolves WHAT should
 * be loaded, not HOW.
 *
 * Resolution priority (highest to lowest):
 *   1. RunOptions overrides (runtime)
 *   2. AgentDefinition fields (per-agent config)
 *   3. Global config (agent-core.json)
 *   4. Built-in defaults
 *
 * Reference:
 *   - OpenCode: per-agent Permission objects + tool wildcards
 *   - Gemini CLI: Extension manifest per-agent bundling (MCP, skills, hooks)
 *   - Codex: CollaborationMode per role + AgentRole scoped tool sets
 */

import type { AgentDefinition } from './agents';
import type { AgentCoreConfig } from './config';
import type { RunOptions } from './types';
import type { Agent } from './agent';
import type { PermissionRule } from './permissions';
import type { CollaborationMode } from './modes';
import { getMode } from './modes';

// ============================================================================
// Types
// ============================================================================

/**
 * Feature flags resolved from agent definition + global config.
 */
export interface ResolvedFeatureFlags {
  subAgents: boolean;
  checkpointing: boolean;
  repoMap: boolean | { enabled: boolean; maxTokens?: number };
  telemetry: boolean;
  lint: boolean;
  formatter: boolean;
  toolSelector: boolean;
}

/**
 * The fully resolved runtime configuration for an agent run.
 *
 * This is a pure data object -- it describes WHAT should be loaded,
 * not HOW. The runner uses this to drive actual MCP connections,
 * plugin loading, etc.
 */
export interface AssembledRuntime {
  /** Resolved collaboration mode. */
  mode: CollaborationMode;

  /** Effective model string. */
  model: string;

  /** Combined permission rules (agent + global). Agent rules prepended. */
  permissionRules: PermissionRule[];

  /** System instructions (agent systemPrompt merged with global instructions). */
  instructions: string;

  /** MCP server names to connect (null = all global servers). */
  mcpServerFilter: string[] | null;

  /** Skill filter (null = all skills, string[] = named subset). */
  skillFilter: string[] | null;

  /** Plugin filter (null = all plugins, string[] = named subset). */
  pluginFilter: string[] | null;

  /** Tool enable/disable map from agent definition (null = no filtering). */
  toolRules: Record<string, boolean> | null;

  /** Tool exclude list from global config. */
  toolExclude: string[];

  /** Feature flags resolved from agent def + global config. */
  features: ResolvedFeatureFlags;

  /** Context window for auto-compact. */
  contextWindow: number | undefined;

  /** Max turns for this agent. */
  maxTurns: number;

  /** Temperature override (undefined = use provider default). */
  temperature: number | undefined;

  /** The active agent definition (if any). */
  agentDefinition: AgentDefinition | undefined;

  /** Custom instructions from agent definition (separate from systemPrompt). */
  agentInstructions: string | undefined;
}

// ============================================================================
// Built-in defaults
// ============================================================================

const BUILTIN_DEFAULTS = {
  mode: 'execute' as const,
  maxTurns: 10,
  subAgents: false,
  checkpointing: false,
  repoMapEnabled: true,
  telemetry: false,
  lint: false,
  formatter: true,
  toolSelector: false,
};

// ============================================================================
// assembleRuntime()
// ============================================================================

/**
 * Assemble the runtime configuration for an agent run.
 *
 * This is a **pure function** with no side effects -- it does not
 * connect MCP servers, load plugins, or modify global state.
 * It only resolves WHAT should be loaded, not HOW.
 *
 * @param agent - The base Agent object (name, model, instructions, tools).
 * @param globalConfig - The resolved global config (agent-core.json).
 * @param agentDef - The active agent definition (if any).
 * @param runOptions - Runtime overrides from the caller.
 * @returns The fully resolved runtime configuration.
 */
export function assembleRuntime(
  agent: Agent,
  globalConfig: AgentCoreConfig,
  agentDef: AgentDefinition | undefined,
  runOptions: RunOptions,
): AssembledRuntime {
  // --- Model resolution ---
  // Priority: runtime > agentDef > config > agent default
  const configModel = resolveConfigModel(globalConfig);
  const model = runOptions.model
    || agentDef?.model
    || configModel
    || agent.model;

  // --- Collaboration mode ---
  // Priority: runtime > agentDef > config > builtin default
  const modeId = runOptions.mode
    || agentDef?.collaborationMode
    || globalConfig.mode
    || BUILTIN_DEFAULTS.mode;
  const mode = getMode(modeId);

  // --- Max turns ---
  const maxTurns = runOptions.maxTurns
    ?? agentDef?.maxTurns
    ?? BUILTIN_DEFAULTS.maxTurns;

  // --- Temperature ---
  const temperature = agentDef?.temperature;

  // --- Context window ---
  // Priority: runtime > agentDef > config > undefined (let runner resolve from model registry)
  const contextWindow = runOptions.contextWindow
    ?? agentDef?.contextWindow
    ?? globalConfig.context?.contextWindow
    ?? undefined;

  // --- Instructions ---
  // Agent systemPrompt overrides global instructions when present.
  const instructions = agentDef?.systemPrompt
    || globalConfig.instructions
    || agent.instructions;

  // Agent-level custom instructions (separate from systemPrompt)
  const agentInstructions = agentDef?.instructions;

  // --- Permission rules ---
  // Agent rules are prepended before global rules (first-match-wins).
  const globalRules = globalConfig.tools?.rules ?? [];
  const agentRules = agentDef?.permissions ?? [];
  const permissionRules = [...agentRules, ...globalRules];

  // --- Tool filtering ---
  const toolRules = agentDef?.tools ?? null;
  const toolExclude = globalConfig.tools?.exclude ?? [];

  // --- MCP server filter ---
  // When agentDef.mcpServers is set, only those servers are connected.
  const mcpServerFilter = agentDef?.mcpServers ?? null;

  // --- Skill filter ---
  const skillFilter = agentDef?.skills ?? null;

  // --- Plugin filter ---
  const pluginFilter = agentDef?.plugins ?? null;

  // --- Feature flags ---
  // Priority: agentDef > globalConfig > builtin default
  const features: ResolvedFeatureFlags = {
    subAgents: runOptions.enableSubAgents
      ?? agentDef?.enableSubAgents
      ?? globalConfig.subAgents?.enabled
      ?? BUILTIN_DEFAULTS.subAgents,

    checkpointing: agentDef?.enableCheckpointing
      ?? globalConfig.checkpointing?.enabled
      ?? BUILTIN_DEFAULTS.checkpointing,

    repoMap: resolveRepoMap(agentDef, globalConfig),

    telemetry: globalConfig.telemetry?.enabled
      ?? BUILTIN_DEFAULTS.telemetry,

    lint: globalConfig.lint?.enabled
      ?? BUILTIN_DEFAULTS.lint,

    formatter: globalConfig.formatter?.enabled !== false,

    toolSelector: globalConfig.toolSelector?.enabled
      ?? BUILTIN_DEFAULTS.toolSelector,
  };

  return {
    mode,
    model,
    permissionRules,
    instructions,
    mcpServerFilter,
    skillFilter,
    pluginFilter,
    toolRules,
    toolExclude,
    features,
    contextWindow,
    maxTurns,
    temperature,
    agentDefinition: agentDef,
    agentInstructions,
  };
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Resolve the model from global config (top-level model > provider-specific model).
 */
function resolveConfigModel(config: AgentCoreConfig): string | undefined {
  if (config.model) return config.model;
  const providerName = config.provider;
  if (providerName) {
    const providerConf = config.providers?.[providerName];
    return providerConf?.model;
  }
  return undefined;
}

/**
 * Resolve repoMap feature flag from agent definition and global config.
 */
function resolveRepoMap(
  agentDef: AgentDefinition | undefined,
  globalConfig: AgentCoreConfig,
): boolean | { enabled: boolean; maxTokens?: number } {
  // Agent-level override takes priority
  if (agentDef?.repoMap !== undefined) {
    if (typeof agentDef.repoMap === 'boolean') {
      return agentDef.repoMap;
    }
    return {
      enabled: agentDef.repoMap.enabled ?? true,
      maxTokens: agentDef.repoMap.maxTokens,
    };
  }

  // Global config
  if (globalConfig.repoMap) {
    return {
      enabled: globalConfig.repoMap.enabled !== false,
      maxTokens: globalConfig.repoMap.maxTokens,
    };
  }

  // Builtin default
  return BUILTIN_DEFAULTS.repoMapEnabled;
}

/**
 * Resolve an agent definition by name from all available sources.
 *
 * Lookup order:
 *   1. Config file agents record (globalConfig.agents)
 *   2. Loaded agent definitions (from directories)
 *
 * @param name - Agent name to look up.
 * @param globalConfig - Global config (may contain agents record).
 * @param loadedAgents - Agent definitions loaded from directories.
 * @returns The agent definition, or undefined if not found.
 */
export function resolveAgentDefinition(
  name: string,
  globalConfig: AgentCoreConfig,
  loadedAgents: AgentDefinition[],
): AgentDefinition | undefined {
  // Config agents have highest priority
  const configAgents = globalConfig.agents;
  if (configAgents && configAgents[name]) {
    return configAgents[name] as AgentDefinition;
  }

  // Then loaded agents from directories
  return loadedAgents.find((a) => a.name === name);
}

/**
 * Get the default agent name from config.
 */
export function getDefaultAgentName(
  globalConfig: AgentCoreConfig,
): string | undefined {
  return globalConfig.defaultAgent;
}
