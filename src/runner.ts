/**
 * Runner module -- the agent execution loop.
 *
 * This is the heart of agent-core.  It drives an Agent through a multi-turn
 * loop using the LLMProvider abstraction, with no dependency on any SDK.
 *
 * The unified `runAgent` function supports both streaming and non-streaming
 * modes via the `stream` flag in RunOptions.
 *
 * Extension points for harness / test / UI integration:
 *   - RunHooks.onBeforeTurn / onAfterTurn  -- observe every LLM call
 *   - RunHooks.onBeforeToolExec / onAfterToolExec -- intercept tool execution
 *   - RunHooks.onToolApproval  -- gate dangerous tools
 *   - RunHooks.onRunComplete   -- cleanup / metrics
 *   - ConversationSession      -- persistent multi-turn state
 *
 * Flow:
 *   1. Convert agent.tools -> LLMToolDefinition[]
 *   2. Build an LLMRequest (system prompt + conversation history)
 *   3. Call provider.complete() or provider.stream() based on options.stream
 *   4. If the response contains tool_calls -> check approval -> execute -> loop
 *   5. If finishReason is 'stop' -> return the text output
 *   6. Handle abort, maxTurns, retries, structured errors
 */

import type {
  LLMProvider,
  LLMMessage,
  LLMContentPart,
  LLMToolDefinition,
  LLMToolCall,
} from './llm';
import type {
  AgentRunResult,
  AgentStreamEvent,
  ToolCallRecord,
  ToolDefinition,
  RunOptions,
  RunHooks,
  TurnContext,
  TurnResult,
} from './types';
import { AgentStreamEventType } from './types';
import type { Agent } from './agent';
import { getProvider, ensureClientInitialized, getModelContextWindow } from './client';
import { initModelsDev } from './models-dev';
import { ConversationSession } from './session';
import {
  classifyError,
  LLMError,
  AbortError,
  MaxTurnsExceededError,
} from './errors';
import { getLogger } from './logger';
import { discoverProjectInstructions } from './prompt';
import {
  classifyWorkflow,
  updateWorkflowStateFromTool,
} from './workflow';
import { discoverSkills } from './skills';
import { getConfig, type AgentCoreConfig } from './config';
import { getMcpProjectManager, type McpProjectManager } from './mcp';
import { TurnDiffTracker } from './diffTracker';
import { CheckpointManager } from './checkpoint';
import type { DetailedUsage } from './usage';
import { retryWithBackoff, ToolFailureTracker, DEFAULT_RETRY_OPTIONS } from './retry';
import { initIgnoreManager } from './ignore';
import {
  ModelAvailabilityService,
  createFallbackHandler,
  type ModelFallbackEvent,
} from './fallback';
import {
  loadPlugins,
  aggregatePlugins,
  aggregatePluginSkillDirs,
  type PluginInstance,
  type AggregatedPluginResults,
} from './plugins';
import {
  loadAllAgents,
  type AgentDefinition,
} from './agents';
import {
  getTelemetry,
  initTelemetry,
  createTelemetryHooks,
  type TelemetryConfig,
  type TelemetryHooksResult,
} from './telemetry';
import { mergeRunHooks } from './plugins/aggregator';
import { createConfigHooks, type HooksConfig, type HooksSystemConfig } from './hooks';
import { BackgroundTaskManager, buildNotificationMessage } from './backgroundTask';
import { createBackgroundTaskTools } from './tools/backgroundTaskTools';
import { SubAgentManager, createSubAgentTools } from './subAgent';
import { TeamManager } from './team';
import { createTeamTools } from './tools/teamTools';
import {
  applyToolSelection,
  ToolSelectorState,
  createToolDiscoveryTool,
  type ToolSelectionResult,
} from './toolSelector';
import {
  compressToolDescriptions,
  estimateTotalToolTokens,
} from './toolCompression';
import { RepoMapGenerator } from './repoMap';
import {
  assembleRuntime,
  resolveAgentDefinition,
  getDefaultAgentName,
} from './agentAssembly';
import {
  buildRuntimeFailure,
  evaluateRecovery,
  deriveCompletionStatus,
  createEmptyPartialTurnState,
  DEFAULT_RECOVERY_OPTIONS,
  type RuntimeRecoveryResult,
  type RecoveryPolicyOptions,
  type PartialTurnState,
} from './runtimeResilience';
import {
  buildToolSurface,
  evolveToolSurface,
  getToolSurfaceDiagnostics,
  type ToolSurface as ToolSurfaceModel,
  type ToolExposurePolicy,
  DEFAULT_EXPOSURE_POLICY,
} from './toolSurface';
import { prepareTurnRequest } from './requestPreparation';
import { prepareFirstTurnContext } from './requestPipeline';
import {
  createInitialTurnRuntimeState,
  advanceTurnRuntimeState,
  executeProviderTurn,
  finalizeLLMSpan,
  failLLMSpan,
  evaluateCompletion,
} from './turnLoop';
import { executeToolBatch } from './toolExecutionRuntime';

// ============================================================================
// Constants
// ============================================================================

export const DEFAULT_RUN_OPTIONS = {
  maxTurns: 10,
};

/** Lazy logger -- always resolves the current (configured) singleton. */
function log() { return getLogger().child('Runner'); }

// ============================================================================
// Internal helpers
// ============================================================================

/**
 * Convert our ToolDefinition[] into the LLM wire format.
 *
 * OpenAI / Chat Completions API requires every function's `parameters`
 * to be a JSON Schema with `"type": "object"` and a `"properties"` map.
 *
 * Since ToolDefinition.parameters is already a JSON Schema object,
 * we only need to normalise it via `normalizeToolParams()`.
 */
function toLLMTools(tools: ToolDefinition[]): LLMToolDefinition[] {
  return tools.map((t) => {
    const params = normalizeToolParams(t.parameters as Record<string, unknown>);

    return {
      type: 'function' as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: params,
      },
    };
  });
}

/**
 * Ensure a JSON Schema object conforms to the Chat Completions API
 * requirements:
 *
 * 1. `type` must be `"object"`
 * 2. `properties` must exist (at least `{}`)
 * 3. `$schema` must be removed (OpenAI rejects it)
 * 4. Nested `null` types or other non-conformant patterns are sanitised
 *
 * If the schema is already well-formed it is returned as-is (no copy).
 */
function normalizeToolParams(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const hasSchema = '$schema' in schema;
  const needsType = !schema.type;
  const needsProperties = !schema.properties;

  if (!hasSchema && !needsType && !needsProperties) return schema;

  const result: Record<string, unknown> = {};

  // Copy all fields except $schema
  for (const [key, value] of Object.entries(schema)) {
    if (key === '$schema') continue;
    result[key] = value;
  }

  // Ensure required fields
  if (!result.type) {
    result.type = 'object';
  }
  if (!result.properties) {
    result.properties = {};
  }

  return result;
}

/**
 * Parse tool call arguments from JSON string.
 */
function parseToolArgs(argsStr: string): Record<string, unknown> {
  try {
    return JSON.parse(argsStr);
  } catch {
    return {};
  }
}

function createFallbackToolCallId(
  toolName: string,
  index: number,
  responseId?: string,
): string {
  const safeToolName = (toolName || 'tool').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeResponseId = (responseId || 'stream').replace(/[^a-zA-Z0-9_-]/g, '_');
  return `call_${safeResponseId}_${safeToolName}_${index}`;
}

function ensureUniqueToolCallId(
  preferredId: string,
  fallbackBaseId: string,
  usedIds: Set<string>,
): string {
  let candidate = preferredId.trim();

  if (!candidate || usedIds.has(candidate)) {
    candidate = fallbackBaseId;
  }

  let suffix = 1;
  while (usedIds.has(candidate)) {
    candidate = `${fallbackBaseId}_${suffix}`;
    suffix += 1;
  }

  usedIds.add(candidate);
  return candidate;
}

function ensureToolCallId(
  toolCall: LLMToolCall,
  index: number,
  usedIds: Set<string>,
  responseId?: string,
): LLMToolCall {
  const rawId = toolCall.id?.trim() ?? '';
  const fallbackId = createFallbackToolCallId(
    toolCall.function.name,
    index,
    responseId,
  );

  if (!rawId) {
    log().warn('Tool call missing id; generated fallback id', {
      toolName: toolCall.function.name,
      fallbackId,
      responseId,
    });
  } else if (usedIds.has(rawId)) {
    log().warn('Tool call id duplicated within turn; generated unique fallback id', {
      toolName: toolCall.function.name,
      duplicatedId: rawId,
      fallbackId,
      responseId,
    });
  }

  const normalizedId = ensureUniqueToolCallId(rawId, fallbackId, usedIds);

  if (normalizedId === rawId) {
    return toolCall;
  }

  return {
    ...toolCall,
    id: normalizedId,
  };
}



// ============================================================================
// Streaming turn execution
// ============================================================================

// ============================================================================
// runAgent -- unified agent loop (streaming + non-streaming)
// ============================================================================

/**
 * Run an agent to completion.
 *
 * Supports both streaming and non-streaming modes via `options.stream`.
 * When `stream` is true, text deltas are emitted through `options.onEvent`.
 *
 * Features:
 * - Multi-turn tool use
 * - ConversationSession for persistent history
 * - Tool approval policy
 * - RunHooks for harness/test integration
 * - Structured error types
 * - Retry on transient errors (non-streaming only)
 * - Abort signals
 */
export async function runAgent(
  agent: Agent,
  input: string | LLMContentPart[],
  options?: RunOptions,
): Promise<AgentRunResult> {
  // --- Read config early so we can pass it to ensureClientInitialized ---
  let appConfig: AgentCoreConfig | undefined;
  try {
    appConfig = getConfig();
  } catch {
    // Config not loaded -- will use defaults
  }

  ensureClientInitialized(appConfig);
  const provider: LLMProvider = getProvider();

  // Start models.dev background refresh (non-blocking, idempotent)
  initModelsDev();

  // --- Read config for model, instructions, and excluded tools ---
  // (Feature 69: resolution delegated to assembleRuntime())
  let configInstructions: string | undefined;

  const {
    maxTurns: _runtimeMaxTurns,
    model: _runtimeModel,
    signal,
    stream = false,
    onEvent,
    onProgress,
    session: externalSession,
    hooks: initialHooks,
    truncation,
    contextWindow: _runtimeContextWindow,
    mode: runtimeMode,
    agentDefinition: agentDefinitionName,
    enableSubAgents: _runtimeEnableSubAgents,
    teamName: runtimeTeamName,
    teamAgentName: runtimeTeamAgentName,
  } = options || {};

  // --- Agent Definitions Integration (Feature 38 + 69) ---
  // Load declarative agent definitions from directories and resolve by name.
  // Feature 69: also check config.agents record and config.defaultAgent.
  let activeAgentDef: AgentDefinition | undefined;
  const effectiveAgentName = agentDefinitionName
    || (appConfig ? getDefaultAgentName(appConfig) : undefined);

  if (effectiveAgentName) {
    try {
      const homedir = (await import('os')).homedir();
      const pathMod = await import('path');
      const agentResult = await loadAllAgents({
        userAgentsDir: pathMod.join(homedir, '.agent-core', 'agents'),
        projectAgentsDir: pathMod.join(process.cwd(), '.agent-core', 'agents'),
      });

      // Feature 69: resolve from config.agents first, then loaded agents
      activeAgentDef = appConfig
        ? resolveAgentDefinition(effectiveAgentName, appConfig, agentResult.agents)
        : agentResult.agents.find((a) => a.name === effectiveAgentName);

      if (activeAgentDef) {
        log().info('Loaded declarative agent definition', {
          name: activeAgentDef.name,
          model: activeAgentDef.model,
          hasSystemPrompt: !!activeAgentDef.systemPrompt,
          toolOverrides: activeAgentDef.tools ? Object.keys(activeAgentDef.tools).length : 0,
          collaborationMode: activeAgentDef.collaborationMode,
          mcpServers: activeAgentDef.mcpServers,
          skills: activeAgentDef.skills,
          plugins: activeAgentDef.plugins,
        });
      } else {
        log().warn('Agent definition not found', { name: effectiveAgentName });
      }
    } catch (err) {
      log().warn('Failed to load agent definitions (continuing with defaults)', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // --- Feature 69: Assemble Runtime ---
  // Pure resolution of all capabilities from the 4-layer priority chain:
  //   runtime > agentDef > globalConfig > builtinDefaults
  const assembled = assembleRuntime(
    agent,
    appConfig || {},
    activeAgentDef,
    options || {},
  );

  log().info('Runtime assembled (Feature 69)', {
    model: assembled.model,
    mode: assembled.mode.id,
    maxTurns: assembled.maxTurns,
    mcpServerFilter: assembled.mcpServerFilter,
    skillFilter: assembled.skillFilter,
    pluginFilter: assembled.pluginFilter,
    features: assembled.features,
  });
  
  // --- Telemetry Integration (Feature 39) ---
  // Initialize telemetry from config. Merge telemetry hooks with user hooks.
  const telemetryConfig = appConfig?.telemetry;
  let telemetryInitialized = false;
  if (assembled.features.telemetry && telemetryConfig?.enabled) {
    try {
      const telConfig: TelemetryConfig = {
        enabled: true,
        serviceName: telemetryConfig.serviceName ?? 'agent-core',
        otlpEndpoint: telemetryConfig.otlpEndpoint,
        otlpProtocol: telemetryConfig.otlpProtocol ?? 'http',
        attributes: telemetryConfig.attributes,
        exportInterval: telemetryConfig.exportInterval ?? 5000,
      };
      await initTelemetry(telConfig);
      telemetryInitialized = true;
      log().info('Telemetry initialized', {
        serviceName: telConfig.serviceName,
        otlpEndpoint: telConfig.otlpEndpoint ?? '(in-memory)',
      });
    } catch (err) {
      log().warn('Telemetry initialization failed (continuing without telemetry)', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Build effective hooks by merging telemetry hooks (if active) with user hooks.
  // Telemetry hooks run first so they can start spans before user hooks execute.
  let hooks: RunHooks | undefined = initialHooks;
  // Deferred: telemetry hooks are created after session is available (see below).

  // --- Standalone Config Hooks (Feature 72) ---
  // Create RunHooks from declarative config-based hook definitions.
  // These are merged with programmatic hooks (initialHooks) so both work together.
  if (appConfig?.hooks) {
    const configHooks = createConfigHooks({
      hooks: appConfig.hooks as HooksConfig,
      hooksConfig: appConfig.hooksConfig as HooksSystemConfig | undefined,
      cwd: process.cwd(),
      sessionId: options?.session?.id,
    });
    if (configHooks) {
      if (hooks) {
        // Merge: programmatic hooks run first, then config hooks
        const merged = mergeRunHooks([
          { runHooks: hooks },
          { runHooks: configHooks },
        ]);
        hooks = merged.runHooks;
      } else {
        hooks = configHooks;
      }
      log().info('Config-based hooks merged into run hooks');
    }
  }

  // --- Collaboration Mode (Feature 47 + 69) ---
  // Resolved by assembleRuntime() from the 4-layer priority chain.
  const activeMode = assembled.mode;
  log().info('Collaboration mode', { mode: activeMode.id, name: activeMode.name });

  // Model resolved by assembleRuntime()
  const effectiveModel = assembled.model;

  // Max turns resolved by assembleRuntime()
  const maxTurns = assembled.maxTurns;

  // ---------------------------------------------------------------------------
  // Context window resolution (Feature 69: delegated to assembleRuntime)
  // assembledRuntime.contextWindow may be undefined -- fall back to model registry.
  // ---------------------------------------------------------------------------
  const registryWindow = getModelContextWindow(effectiveModel);
  const effectiveContextWindow = assembled.contextWindow ?? registryWindow;
  const compactThreshold = appConfig?.context?.compactThreshold ?? 0.9;
  const pruneKeepTokens = appConfig?.context?.pruneKeepTokens ?? 40000;
  const autoCompactLimit = Math.floor(effectiveContextWindow * compactThreshold);

  log().debug('Context window resolved', {
    model: effectiveModel,
    registryWindow,
    assembledContextWindow: assembled.contextWindow ?? '(not set)',
    effectiveContextWindow,
    compactThreshold,
    pruneKeepTokens,
    autoCompactLimit,
  });

  // Filter out excluded tools (Feature 69: from assembled runtime)
  let effectiveTools: ToolDefinition[] = assembled.toolExclude.length > 0
    ? agent.tools.filter((t) => !assembled.toolExclude.includes(t.name))
    : [...agent.tools];

  // --- Agent Definition tool filtering (Feature 38 + 69) ---
  // Uses assembled.toolRules from the agent definition.
  if (assembled.toolRules) {
    const toolRules = assembled.toolRules;
    const hasExplicitEnables = Object.values(toolRules).some((v) => v === true);
    if (hasExplicitEnables) {
      // Whitelist mode: only keep tools explicitly enabled
      effectiveTools = effectiveTools.filter((t) => toolRules[t.name] === true);
    } else {
      // Blacklist mode: remove tools explicitly disabled
      effectiveTools = effectiveTools.filter((t) => toolRules[t.name] !== false);
    }
    log().info('Agent definition tool filtering applied', {
      agent: assembled.agentDefinition?.name ?? 'unknown',
      remaining: effectiveTools.length,
    });
  }

  // --- MCP Tool Discovery (Feature 9 + Feature 63 + Feature 69) ---
  // Feature 69: When assembled.mcpServerFilter is set, only connect to those servers.
  let mcpProjectManager: McpProjectManager | undefined;
  if (appConfig?.mcpServers && Object.keys(appConfig.mcpServers).length > 0) {
    try {
      // Feature 69: filter MCP servers by agent definition
      let mcpServersToConnect = appConfig.mcpServers;
      if (assembled.mcpServerFilter) {
        const filtered: Record<string, typeof mcpServersToConnect[string]> = {};
        for (const name of assembled.mcpServerFilter) {
          if (appConfig.mcpServers[name]) {
            filtered[name] = appConfig.mcpServers[name];
          } else {
            log().warn('Agent definition references unknown MCP server', { server: name });
          }
        }
        mcpServersToConnect = filtered;
        log().info('MCP servers filtered by agent definition', {
          requested: assembled.mcpServerFilter,
          available: Object.keys(mcpServersToConnect),
        });
      }

      if (Object.keys(mcpServersToConnect).length > 0) {
        mcpProjectManager = getMcpProjectManager(process.cwd(), mcpServersToConnect);
        const mcpTools = await mcpProjectManager.getTools();

        // Attach config-driven categories to MCP tools for semantic tool selection
        if (mcpTools.length > 0) {
          for (const tool of mcpTools) {
            const parsed = tool.name.includes('__') ? tool.name.split('__')[0] : null;
            if (parsed && appConfig.mcpServers[parsed]) {
              const serverConfig = appConfig.mcpServers[parsed] as Record<string, unknown>;
              if (Array.isArray(serverConfig.categories)) {
                (tool as unknown as Record<string, unknown>)._serverCategories = serverConfig.categories;
              }
            }
          }
          log().info(`Merged ${mcpTools.length} MCP tool(s) with ${effectiveTools.length} built-in tool(s)`);
          effectiveTools = [...effectiveTools, ...mcpTools];
        }
      }
    } catch (err) {
      log().error('MCP initialization failed (continuing without MCP tools)', {
        error: err instanceof Error ? err.message : String(err),
      });
      // MCP failure is non-fatal -- agent continues with built-in tools only
    }
  }

  // --- Plugin System (Feature 48 + 69) ---
  // Load plugins and aggregate their capabilities (hooks, tools, MCP servers, env).
  // Feature 69: when assembled.pluginFilter is set, only load those plugins.
  let pluginResults: AggregatedPluginResults | undefined;
  let loadedPlugins: PluginInstance[] = [];
  try {
    loadedPlugins = await loadPlugins(process.cwd(), appConfig?.plugins);

    // Feature 69: filter plugins by agent definition
    if (assembled.pluginFilter && loadedPlugins.length > 0) {
      const beforeCount = loadedPlugins.length;
      loadedPlugins = loadedPlugins.filter((p) => assembled.pluginFilter!.includes(p.name));
      log().info('Plugins filtered by agent definition', {
        before: beforeCount,
        after: loadedPlugins.length,
        filter: assembled.pluginFilter,
      });
    }

    if (loadedPlugins.length > 0) {
      pluginResults = await aggregatePlugins(loadedPlugins, process.cwd());

      // Merge plugin tools
      if (pluginResults.tools.length > 0) {
        log().info(`Merged ${pluginResults.tools.length} plugin tool(s)`);
        effectiveTools = [...effectiveTools, ...pluginResults.tools];
      }

      // Merge plugin MCP servers (via project-level manager)
      if (Object.keys(pluginResults.mcpServers).length > 0) {
        if (mcpProjectManager) {
          // Merge into existing project manager
          const pluginMcpTools = await mcpProjectManager.mergeServers(pluginResults.mcpServers);
          if (pluginMcpTools.length > effectiveTools.filter(t => t.name.includes('__')).length) {
            // New tools were added
            const newToolCount = pluginMcpTools.length - effectiveTools.filter(t => t.name.includes('__')).length;
            log().info(`Merged ${newToolCount} plugin MCP tool(s)`);
          }
          // Replace MCP tools in effectiveTools with the merged set
          effectiveTools = [
            ...effectiveTools.filter(t => !t.name.includes('__')), // Keep non-MCP tools
            ...pluginMcpTools,
          ];
        } else {
          // No base MCP config -- create project manager from plugin servers
          mcpProjectManager = getMcpProjectManager(process.cwd(), pluginResults.mcpServers);
          const pluginMcpTools = await mcpProjectManager.getTools();
          if (pluginMcpTools.length > 0) {
            log().info(`Merged ${pluginMcpTools.length} plugin MCP tool(s)`);
            effectiveTools = [...effectiveTools, ...pluginMcpTools];
          }
        }
      }

      // Apply plugin-excluded tools
      if (pluginResults.excludeTools.size > 0) {
        const excludeList = Array.from(pluginResults.excludeTools);
        effectiveTools = effectiveTools.filter((t) => !excludeList.includes(t.name));
        log().info(`Excluded ${excludeList.length} tool(s) by plugins`, { tools: excludeList });
      }

      log().info('Plugin system initialized', {
        pluginCount: loadedPlugins.length,
        activeCount: loadedPlugins.filter((p) => p.isActive).length,
      });
    }
  } catch (err) {
    log().error('Plugin initialization failed (continuing without plugins)', {
      error: err instanceof Error ? err.message : String(err),
    });
    // Plugin failure is non-fatal -- agent continues without plugins
  }

  // --- Background Task System (Feature 22) ---
  // Initialize BackgroundTaskManager and register the 3 background task tools.
  // The manager persists across turns so background tasks survive between turns
  // and their results can be auto-injected into the LLM context.
  const backgroundTaskManager = new BackgroundTaskManager();
  const bgTaskTools = createBackgroundTaskTools(backgroundTaskManager);
  effectiveTools = [...effectiveTools, ...bgTaskTools];
  log().info(`Background task tools registered (${bgTaskTools.length} tools)`);

  // --- Team System (Feature 23) ---
  const currentTeamAgentName = runtimeTeamAgentName || 'team-lead';
  const activeTeamNameRef: { current?: string } = { current: runtimeTeamName };
  const teamManager = new TeamManager({
    parentAgent: agent,
    parentTools: effectiveTools,
    maxDepth: appConfig?.subAgents?.maxDepth,
    maxConcurrent: appConfig?.subAgents?.maxConcurrent,
    parentSignal: signal,
    model: effectiveModel,
    emitEvent: onEvent ? (event: AgentStreamEvent) => {
      try { onEvent(event); } catch (err) {
        log().error('Error in team onEvent callback', { error: String(err) });
      }
    } : undefined,
    runOptions: {
      hooks: initialHooks,
      truncation,
      mode: runtimeMode,
    },
  });

  const baseTeamTools = createTeamTools(teamManager, {
    currentAgentName: currentTeamAgentName,
    getTeamName: () => activeTeamNameRef.current,
    includeCreateTeam: true,
    includeCollaborationTools: !!activeTeamNameRef.current,
  });
  effectiveTools = [...effectiveTools, ...baseTeamTools];
  log().info(`Team tools registered (${baseTeamTools.length} tools)`);

  // --- Sub-Agent / Multi-Agent System (Feature 18 + 69) ---
  // Feature 69: subAgents flag resolved by assembleRuntime().
  const subAgentsEnabled = assembled.features.subAgents;
  let subAgentManager: SubAgentManager | undefined;
  if (subAgentsEnabled) {
    subAgentManager = new SubAgentManager({
      parentAgent: agent,
      parentTools: effectiveTools,
      maxDepth: appConfig?.subAgents?.maxDepth,
      maxConcurrent: appConfig?.subAgents?.maxConcurrent,
      parentSignal: signal,
      model: effectiveModel,
      emitEvent: onEvent ? (event: AgentStreamEvent) => {
        try { onEvent(event); } catch (err) {
          log().error('Error in sub-agent onEvent callback', { error: String(err) });
        }
      } : undefined,
      runOptions: {
        hooks: initialHooks,
        truncation,
        mode: runtimeMode,
      },
      teamManager,
    });
    const subAgentTools = createSubAgentTools(subAgentManager, { teamManager });
    effectiveTools = [...effectiveTools, ...subAgentTools];
    log().info(`Sub-agent tools registered (${subAgentTools.length} tools)`);
  }

  // Event emitter helper (no-op when not streaming) -- defined early so
  // that tool selection callbacks (Feature 67) can reference it via closure.
  const emitEvent = (event: AgentStreamEvent): void => {
    if (!onEvent) return;
    try {
      onEvent(event);
    } catch (err) {
      log().error('Error in onEvent callback', { error: String(err) });
    }
  };

  // --- Feature 81: Scope correlation ---
  // Generate a unique runId and set it on the emitter so all events
  // within this run carry the same runId in their envelope.
  const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  if (options?.emitter) {
    options.emitter.setScope({ runId });
  }

  // --- Dynamic Tool Selection (Feature 64) ---
  // Instead of simple truncation, use intent-based tool selection to stay under the
  // API limit while keeping relevant tools. The meta-tool allows LLM to request more.
  const toolSelectorConfig = appConfig?.toolSelector;
  const MAX_LLM_TOOLS = 128;

  // --- Tool Description Compression config (Feature 67, Phase B) ---
  // Declared early so the dynamic injection callback can reference them.
  const compressionEnabled = toolSelectorConfig?.compressDescriptions === true ||
    (toolSelectorConfig?.compressDescriptions !== false && effectiveTools.length > 80);
  const compressionMaxChars = 200;
  
  // State for tracking dynamically loaded tools (used by meta-tool)
  let toolSelectorState: ToolSelectorState | undefined;
  let toolSelectionResult: ToolSelectionResult | undefined;
  
  // Store all available tools before selection (for dynamic loading)
  const allAvailableTools = [...effectiveTools];
  
  if (toolSelectorConfig?.enabled) {
    // Apply intelligent tool selection based on user input
    const userInputText = typeof input === 'string'
      ? input
      : input.filter(p => p.type === 'text').map(p => p.text).join('\n');
    
    toolSelectionResult = applyToolSelection(effectiveTools, userInputText, {
      enabled: true,
      maxToolsPerRequest: toolSelectorConfig.maxToolsPerRequest ?? 100,
      alwaysIncludeCategories: toolSelectorConfig.alwaysIncludeCategories,
      excludeCategories: toolSelectorConfig.excludeCategories,
      alwaysIncludeTools: toolSelectorConfig.alwaysIncludeTools,
      excludeTools: appConfig?.tools?.exclude,
      maxMcpTools: toolSelectorConfig.maxMcpTools,
      maxPluginTools: toolSelectorConfig.maxPluginTools,
    });
    
    effectiveTools = toolSelectionResult.tools;
    
    log().info('Dynamic tool selection applied', {
      inputPreview: userInputText.substring(0, 80),
      totalAvailable: toolSelectionResult.totalAvailable,
      selected: effectiveTools.length,
      excluded: toolSelectionResult.excludedTools.length,
      categories: toolSelectionResult.includedCategories,
      truncated: toolSelectionResult.truncated,
    });
    
    // Initialize tool selector state for meta-tool
    if (toolSelectorConfig.enableMetaTool !== false) {
      toolSelectorState = new ToolSelectorState(allAvailableTools);
      toolSelectorState.markLoaded(effectiveTools);
      
      // Create and add the tool discovery meta-tool
      // Feature 67 Phase A: The callback now ACTUALLY injects tools into the
      // mutable effectiveTools and rebuilds llmTools for the next turn.
      const discoveryTool = createToolDiscoveryTool(
        toolSelectorState,
        (newTools) => {
          for (const tool of newTools) {
            if (!effectiveTools.find(t => t.name === tool.name)) {
              effectiveTools.push(tool);
            }
          }
          // Enforce API limit
          if (effectiveTools.length > MAX_LLM_TOOLS) {
            const overflow = effectiveTools.length - MAX_LLM_TOOLS;
            effectiveTools = effectiveTools.slice(0, MAX_LLM_TOOLS);
            log().warn('Tool injection capped at API limit', {
              maxTools: MAX_LLM_TOOLS,
              overflowDropped: overflow,
            });
          }
          // Rebuild llmTools for next turn
          llmTools = toLLMTools(effectiveTools);
          // Apply compression if configured
          if (compressionEnabled) {
            llmTools = compressToolDescriptions(llmTools, compressionMaxChars);
          }
          log().info('Tools dynamically injected', {
            injected: newTools.map(t => t.name),
            newTotal: effectiveTools.length,
          });
          // Emit observability event
          emitEvent({
            type: AgentStreamEventType.tools_injected,
            message: `Injected ${newTools.length} tool(s)`,
            data: {
              injected: newTools.map(t => t.name),
              newTotal: effectiveTools.length,
            },
          });
          // Emit tool surface changed event (Feature 77)
          toolSurfaceSnapshot = evolveToolSurface(toolSurfaceSnapshot, {
            kind: 'tools_requested',
            toolNames: newTools.map(t => t.name),
          });
          emitEvent({
            type: AgentStreamEventType.tool_surface_changed,
            data: {
              diagnostics: getToolSurfaceDiagnostics(toolSurfaceSnapshot),
              transition: {
                kind: 'tools_requested' as const,
                toolsAdded: newTools.map(t => t.name),
                toolsRemoved: [],
                reason: `Injected ${newTools.length} tool(s) via request_tools`,
              },
            },
          });
        },
      );
      effectiveTools = [...effectiveTools, discoveryTool];
      log().info('Tool discovery meta-tool added');
    }
  } else if (effectiveTools.length > MAX_LLM_TOOLS) {
    // Fallback: simple truncation when selector is disabled
    log().warn(
      `Tool count (${effectiveTools.length}) exceeds LLM API limit (${MAX_LLM_TOOLS}). ` +
      `Truncating to ${MAX_LLM_TOOLS} tools. Consider enabling toolSelector in config.`,
    );
    effectiveTools = effectiveTools.slice(0, MAX_LLM_TOOLS);
  }

  // Debug: log effective tool names
  log().info('Effective tools for LLM', { 
    count: effectiveTools.length,
    names: effectiveTools.map(t => t.name),
  });

  let llmTools = toLLMTools(effectiveTools);

  if (compressionEnabled) {
    const tokensBefore = estimateTotalToolTokens(llmTools);
    llmTools = compressToolDescriptions(llmTools, compressionMaxChars);
    const tokensAfter = estimateTotalToolTokens(llmTools);
    const reduction = tokensBefore > 0 ? ((tokensBefore - tokensAfter) / tokensBefore * 100).toFixed(1) : '0';
    log().info('Tool description compression applied', {
      tokensBefore,
      tokensAfter,
      reductionPercent: reduction,
      toolCount: effectiveTools.length,
    });
  }

  // --- Tool Surface Diagnostics (Feature 77) ---
  // Build a diagnostic tool surface snapshot for observability.
  // The existing tool assembly (selection, compression, injection) remains unchanged.
  const exposurePolicy: ToolExposurePolicy = {
    ...DEFAULT_EXPOSURE_POLICY,
    maxTools: MAX_LLM_TOOLS,
    enableSelection: !!toolSelectorConfig?.enabled,
    enableCompression: compressionEnabled,
    compressionMaxChars,
    enableMetaTool: toolSelectorConfig?.enableMetaTool !== false,
    maxMcpTools: toolSelectorConfig?.maxMcpTools ?? 50,
    maxPluginTools: toolSelectorConfig?.maxPluginTools ?? 30,
    excludeTools: assembled.toolExclude,
    toolRules: assembled.toolRules,
  };
  let toolSurfaceSnapshot = buildToolSurface(allAvailableTools, exposurePolicy,
    typeof input === 'string' ? input : input.filter(p => p.type === 'text').map(p => p.text).join('\n'),
  );
  emitEvent({
    type: AgentStreamEventType.tool_surface_changed,
    data: {
      diagnostics: getToolSurfaceDiagnostics(toolSurfaceSnapshot),
    },
  });
  log().info('Tool surface diagnostics', {
    exposed: toolSurfaceSnapshot.exposed.length,
    deferred: toolSurfaceSnapshot.deferred.length,
    hidden: toolSurfaceSnapshot.hidden.length,
    excluded: toolSurfaceSnapshot.excluded.length,
    tokenUsed: toolSurfaceSnapshot.tokenUsed,
    compressionApplied: toolSurfaceSnapshot.compressionApplied,
  });

  const toolCallRecords: ToolCallRecord[] = [];
  let fullText = '';

  // --- File Ignore System (Feature 51) ---
  // Initialize the global IgnoreManager so all tools can check ignore rules.
  // Reads .gitignore + .agentignore from project root. Only .git/ is hardcoded.
  initIgnoreManager({
    projectRoot: process.cwd(),
  });

  // --- Diff Tracking (Feature 29) ---
  const diffTracker = new TurnDiffTracker();

  // --- Checkpointing (Feature 37 + 69) ---
  // Feature 69: checkpointing flag resolved by assembleRuntime().
  const checkpointingEnabled = assembled.features.checkpointing;

  // --- Retry config (Feature 32) ---
  const retryConfig = {
    maxAttempts: appConfig?.retry?.maxAttempts ?? DEFAULT_RETRY_OPTIONS.maxAttempts,
    initialDelayMs: appConfig?.retry?.initialDelayMs ?? DEFAULT_RETRY_OPTIONS.initialDelayMs,
    maxDelayMs: appConfig?.retry?.maxDelayMs ?? DEFAULT_RETRY_OPTIONS.maxDelayMs,
  };
  log().info('Retry config', retryConfig);

  // --- Model Fallback (Feature 50) ---
  const availabilityService = new ModelAvailabilityService();
  const fallbackHandler = createFallbackHandler(
    effectiveModel,
    appConfig?.fallback,
    availabilityService,
    (event: ModelFallbackEvent) => {
      log().info('Model fallback event', {
        from: event.originalModel,
        to: event.fallbackModel,
        reason: event.reason,
      });
      emitEvent({
        type: AgentStreamEventType.model_fallback,
        message: `Switching from ${event.originalModel} to ${event.fallbackModel} due to ${event.reason}`,
        data: event,
      });
    },
  );
  log().info('Fallback handler initialized', {
    enabled: fallbackHandler.isEnabled(),
    chain: fallbackHandler.getChain().map((e) => e.model),
  });

  // Track the current effective model (may change due to fallback)
  let currentModel = effectiveModel;

  // --- Dead-letter tool failure tracker (Feature 32) ---
  const toolFailureTracker = new ToolFailureTracker();

  // Session: use external or create a transient one
  const session = externalSession ?? new ConversationSession({
    model: effectiveModel,
    instructions: agent.instructions,
  });

  // --- Telemetry Hooks: create now that session is available ---
  let telemetryHooksResult: TelemetryHooksResult | null = null;
  if (telemetryInitialized) {
    try {
      const telemetry = getTelemetry();
      // Determine provider name from config
      const providerName = appConfig?.provider ?? 'unknown';

      telemetryHooksResult = createTelemetryHooks(telemetry, {
        sessionId: session.id,
        model: effectiveModel,
        provider: providerName,
      });
    } catch (err) {
      log().warn('Telemetry hooks creation failed (continuing without telemetry hooks)', {
        error: err instanceof Error ? err.message : String(err),
      });
      telemetryHooksResult = null;
    }
  }

  // --- Merge all hooks: telemetry + user + plugin RunHooks ---
  // Execution order: telemetry first (span tracking), then user hooks,
  // then plugin hooks (e.g. codebuddy-mem memory recording).
  {
    const hooksList: Array<{ runHooks?: RunHooks }> = [];
    if (telemetryHooksResult) {
      hooksList.push({ runHooks: telemetryHooksResult.hooks });
    }
    if (initialHooks) {
      hooksList.push({ runHooks: initialHooks });
    }
    // Include plugin RunHooks (Feature 48) -- previously these were collected
    // by aggregatePlugins() but never merged into the final hooks chain.
    if (pluginResults?.runHooks) {
      for (const pluginRunHooks of pluginResults.runHooks) {
        hooksList.push({ runHooks: pluginRunHooks });
      }
    }
    if (hooksList.length > 0) {
      const merged = mergeRunHooks(hooksList);
      hooks = merged.runHooks;
      log().debug('Hooks merged', {
        telemetry: !!telemetryHooksResult,
        userHooks: !!initialHooks,
        pluginHookCount: pluginResults?.runHooks.length ?? 0,
      });
    }
  }

  // --- Checkpointing: initialize after session is created (Feature 37) ---
  // Uses a shadow Git repository for efficient incremental snapshots.
  const checkpointManager = checkpointingEnabled
    ? new CheckpointManager(session.id, undefined, {
        maxCheckpoints: appConfig?.checkpointing?.maxCheckpoints,
        projectRoot: process.cwd(),
      })
    : null;

  // --- System Prompt Builder (Feature 5) ---
  // On the first turn of a new session, inject prompt context messages
  // (environment, tools, project instructions, user instructions) before
  // the user message. This follows the Codex multi-section injection model.
  //
  // Note: When the workspace changes, all sessions are cleared and a new
  // session is created, so the environment context is always fresh.
  if (session.turnCount === 0) {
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
    // Replace scattered prompt/context assembly with explicit pipeline.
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

    log().debug('Request pipeline complete (Feature 79)', {
      sectionCount: pipelineResult.contextMessages.length,
      diagnostics: pipelineResult.diagnostics,
    });
  }

  // Add the user message to the session
  session.addMessage({ role: 'user', content: input });

  // ---------------------------------------------------------------------------
  // Core agent loop (shared between streaming and non-streaming)
  // ---------------------------------------------------------------------------
  const executeLoop = async (): Promise<AgentRunResult> => {
    const normalizedInput = typeof input === 'string'
      ? input
      : input.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
    const workflow = classifyWorkflow(normalizedInput, effectiveTools);
    let workflowState = workflow.state;
    let loopState = createInitialTurnRuntimeState();
    const recoveryHistory: RuntimeRecoveryResult[] = [];
    let consecutiveOverloadedCount = 0;
    const recoveryOptions: RecoveryPolicyOptions = {
      ...DEFAULT_RECOVERY_OPTIONS,
      maxRetryAttempts: retryConfig?.maxAttempts ?? 3,
      fallbackChain: appConfig?.fallback?.chain?.map((e: { model: string }) => e.model) ?? [],
      enableAutoRollback: appConfig?.checkpointing?.enabled ?? false,
      enablePersistentRetry: false,
    };

    log().debug('Workflow bootstrap', {
      level: workflow.level,
      intent: workflow.intent,
      state: workflow.state,
    });

    for (let turn = 0; turn < maxTurns; turn++) {
      if (signal?.aborted) {
        if (stream) emitEvent({ type: AgentStreamEventType.done, message: 'Aborted' });
        const result: AgentRunResult = {
          success: toolCallRecords.length > 0 || fullText.length > 0,
          output: fullText || 'Agent run was aborted.',
          error: new AbortError(),
          toolCalls: toolCallRecords,
          sessionId: session.id,
          completionStatus: deriveCompletionStatus(recoveryHistory),
        };
        await hooks?.onRunComplete?.(result);
        return result;
      }

      const turnCtx: TurnContext = {
        turnIndex: turn,
        agentName: agent.name,
        model: currentModel,
        toolCallCount: toolCallRecords.length,
        sessionId: session.id,
        userInput: normalizedInput,
      };

      diffTracker.reset();
      fallbackHandler.resetTurn();
      loopState = { ...loopState, turnIndex: turn, status: 'running' };

      // Feature 81: update turnIndex on emitter scope
      if (options?.emitter) {
        options.emitter.setScope({ turnIndex: turn });
      }

      const prepared = await prepareTurnRequest({
        session,
        currentModel,
        instructions: configInstructions || agent.instructions,
        llmTools,
        stream,
        signal,
        activeTeamName: activeTeamNameRef.current,
        currentTeamAgentName,
        teamManager,
        backgroundTaskManager,
        buildNotificationMessage,
      });
      const request = prepared.request;

      await hooks?.onBeforeTurn?.(turnCtx);

      log().info(`Turn ${turn + 1}/${maxTurns}${stream ? ' (streaming)' : ''}`);
      log().debug('LLM request', {
        model: request.model,
        instructions: request.instructions,
        messages: request.messages,
        tools: request.tools,
        toolChoice: request.toolChoice,
      });

      let turnContent = '';
      let turnToolCalls: LLMToolCall[];
      let turnResponseId: string;
      let turnUsage: { inputTokens: number; outputTokens: number; totalTokens: number };

      let llmSpan: import('@opentelemetry/api').Span | null = null;
      const llmStartMs = Date.now();
      if (telemetryInitialized && telemetryHooksResult) {
        try {
          const telemetry = getTelemetry();
          const parentForLLM = telemetryHooksResult.getTurnSpan()
            || telemetryHooksResult.getSessionSpan();
          if (parentForLLM) {
            const providerName = appConfig?.provider ?? 'unknown';
            llmSpan = telemetry.startLLMSpan(parentForLLM, currentModel, providerName);
          }
        } catch {
          // Telemetry initialization for this turn is non-fatal.
        }
      }

      try {
        const executedTurn = await executeProviderTurn({
          provider,
          request,
          stream,
          emitEvent,
          ensureToolCallId,
        });
        turnContent = executedTurn.content;
        turnToolCalls = executedTurn.toolCalls;
        turnResponseId = executedTurn.responseId;
        turnUsage = executedTurn.usage;
        fullText += turnContent;

        await finalizeLLMSpan(
          llmSpan,
          turnUsage,
          turnToolCalls,
          telemetryInitialized ? (latencyMs) => {
            try { getTelemetry().recordLLMLatency(latencyMs); } catch { /* non-fatal */ }
          } : undefined,
          llmStartMs,
        );
      } catch (turnError) {
        await failLLMSpan(llmSpan, turnError);
        const fallbackResult = fallbackHandler.handleError(turnError, currentModel);
        if (fallbackResult.success && fallbackResult.newModel) {
          currentModel = fallbackResult.newModel;
          log().info('Retrying turn with fallback model', {
            newModel: currentModel,
            reason: fallbackResult.event?.reason,
          });
          turn--;
          continue;
        }

        // --- Runtime Resilience tracking (Feature 76) ---
        const partialState: PartialTurnState = {
          ...createEmptyPartialTurnState(),
          checkpointId: null,
          hasFileChanges: diffTracker?.hasChanges() ?? false,
          orphanedAssistantContent: turnContent.length > 0,
        };

        const errMsg = (turnError as Error).message?.toLowerCase() ?? '';
        if (errMsg.includes('overloaded') || errMsg.includes('529')) {
          consecutiveOverloadedCount++;
        } else {
          consecutiveOverloadedCount = 0;
        }

        const failure = buildRuntimeFailure(turnError as Error, {
          turnIndex: turn,
          phase: 'llm_call',
          model: currentModel,
          partialState,
          retryCount: turn,
          consecutiveOverloadedCount,
        });

        const recovery = evaluateRecovery(failure, recoveryOptions);
        recoveryHistory.push(recovery);

        // Emit recovery event for adapters
        emitEvent({
          type: AgentStreamEventType.runtime_recovery,
          data: { result: recovery, turnIndex: turn },
        });

        throw turnError;
      }

      loopState = advanceTurnRuntimeState(loopState, {
        turnIndex: turn,
        toolCalls: turnToolCalls,
        content: turnContent,
      });

      // Record usage and turn
      session.recordUsage(turnUsage);
      session.recordDetailedUsage(turn, currentModel, turnUsage as DetailedUsage);
      session.incrementTurn();

      // --- Emit usage event (Feature 27) ---
      const usageSummary = session.getUsageSummary();
      const lastTurnUsage = session.getLastTurnUsage();
      if (lastTurnUsage) {
        log().info(`Turn ${turn + 1} usage`, {
          inputTokens: lastTurnUsage.usage.inputTokens,
          outputTokens: lastTurnUsage.usage.outputTokens,
          totalTokens: lastTurnUsage.usage.totalTokens,
          reasoningTokens: lastTurnUsage.usage.reasoningTokens,
          cacheReadTokens: lastTurnUsage.usage.cacheReadTokens,
          cumulativeTotal: usageSummary.totalUsage.totalTokens,
          totalCost: usageSummary.totalCost,
        });
        emitEvent({
          type: AgentStreamEventType.usage,
          message: `Turn ${turn + 1} usage: ${lastTurnUsage.usage.totalTokens} tokens`,
          data: {
            turn: lastTurnUsage,
            cumulative: usageSummary.totalUsage,
            totalCost: usageSummary.totalCost,
          },
        });
      }

      // --- Auto-compact trigger (Feature 6 + 73/74) ---
      // After each turn, check if context compaction is needed.
      // If contextRuntime is provided, delegate to it; otherwise use legacy inline path.
      if (options?.contextRuntime) {
        try {
          const compactResult = await options.contextRuntime.evaluateAndCompact(
            session,
            provider,
            { turnIndex: turn },
          );
          if (compactResult.method !== 'none' && stream) {
            emitEvent({
              type: AgentStreamEventType.status,
              message: compactResult.summaryInserted
                ? 'Context compacted (pruned + summarized)'
                : compactResult.method === 'prune'
                  ? 'Context compacted (pruned)'
                  : 'Context compaction skipped',
            });
          }
          // Validate post-compaction invariants
          options.contextRuntime.validateInvariants(session.getMessages());
        } catch (compactErr) {
          log().warn('Context runtime compaction failed', { error: String(compactErr) });
        }
      } else {
        // Legacy fallback: inline compaction for backward compatibility
        const estimatedTokens = session.estimateTokens();
        if (estimatedTokens > autoCompactLimit) {
          log().info('Auto-compact triggered', {
            estimatedTokens,
            autoCompactLimit,
            contextWindow: effectiveContextWindow,
          });
          try {
            const compactResult = await session.autoCompact(provider, {
              contextWindow: effectiveContextWindow,
              compactThreshold,
              pruneKeepTokens,
            });
            log().info('Auto-compact result', compactResult);
            if (stream) {
              emitEvent({
                type: AgentStreamEventType.status,
                message: compactResult.summarized
                  ? 'Context compacted (pruned + summarized)'
                  : compactResult.pruned
                    ? 'Context compacted (pruned)'
                    : 'Context compaction skipped',
              });
            }
          } catch (compactErr) {
            log().warn('Auto-compact failed', { error: String(compactErr) });
          }
        }
      }

      // Build the assistant message for session
      const assistantMsg: LLMMessage = {
        role: 'assistant',
        content: turnContent,
        toolCalls: turnToolCalls.length > 0 ? turnToolCalls : undefined,
      };
      session.addMessage(assistantMsg);

      // Build turn result for hooks
      const turnResult: TurnResult = {
        content: turnContent,
        toolCallNames: turnToolCalls.map((tc) => tc.function.name),
        finishReason: turnToolCalls.length > 0 ? 'tool_calls' : 'stop',
        usage: turnUsage,
      };

      // --- onAfterTurn hook ---
      await hooks?.onAfterTurn?.(turnCtx, turnResult);

      if (turnToolCalls.length > 0) {
        const toolNames = turnToolCalls.map((tc) => tc.function.name);
        log().info(`${turnToolCalls.length} tool call(s) requested: [${toolNames.join(', ')}]`);

        const batchResult = await executeToolBatch({
          calls: turnToolCalls,
          hooks,
          turnCtx,
          truncation,
          modeId: activeMode.id,
          appConfig,
          assembledPermissionRules: assembled.permissionRules,
          state: {
            effectiveTools,
            llmTools: { current: llmTools },
            activeTeamNameRef,
          },
          session,
          stream,
          emitEvent,
          toolFailureTracker,
          workflowUpdate: (toolName) => {
            workflowState = updateWorkflowStateFromTool(workflowState, toolName);
          },
          snapshotBeforeCall: async (call) => {
            const beforeArgs = parseToolArgs(call.function.arguments);
            const beforePaths = TurnDiffTracker.extractFilePaths(call.function.name, beforeArgs);
            for (const p of beforePaths) {
              await diffTracker.snapshotBefore(p);
            }
          },
          snapshotAfterCall: async (call) => {
            const afterArgs = parseToolArgs(call.function.arguments);
            const afterPaths = TurnDiffTracker.extractFilePaths(call.function.name, afterArgs);
            for (const p of afterPaths) {
              await diffTracker.snapshotAfter(p);
            }
          },
          createCheckpoint: checkpointManager ? async (calls) => {
            const allMutatingPaths: string[] = [];
            for (const call of calls) {
              const callArgs = parseToolArgs(call.function.arguments);
              const paths = TurnDiffTracker.extractFilePaths(call.function.name, callArgs);
              allMutatingPaths.push(...paths);
            }
            if (allMutatingPaths.length === 0) return;
            try {
              const toolNamesForCheckpoint = calls
                .filter(c => TurnDiffTracker.extractFilePaths(c.function.name, parseToolArgs(c.function.arguments)).length > 0)
                .map(c => c.function.name);
              const checkpoint = await checkpointManager.create({
                toolName: toolNamesForCheckpoint.join(', '),
                toolArgs: { tools: toolNamesForCheckpoint, fileCount: allMutatingPaths.length },
                filePaths: [...new Set(allMutatingPaths)],
                session: session.serialize(),
              });
              if (stream) {
                emitEvent({
                  type: AgentStreamEventType.status,
                  message: `Checkpoint created: ${checkpoint.label}`,
                  data: {
                    checkpointId: checkpoint.id,
                    label: checkpoint.label,
                    fileCount: checkpoint.trackedPaths.length,
                  },
                });
              }
            } catch (err) {
              log().warn('Checkpoint creation failed (non-blocking)', {
                error: (err as Error).message,
              });
            }
          } : undefined,
          onCreateTeamResult: async (record) => {
            if (record.toolName !== 'create_team' || typeof record.result !== 'string') return;
            try {
              const parsed = JSON.parse(record.result) as { team_name?: string };
              if (!parsed.team_name) return;
              activeTeamNameRef.current = parsed.team_name;
              const collaborationTools = createTeamTools(teamManager, {
                currentAgentName: currentTeamAgentName,
                getTeamName: () => activeTeamNameRef.current,
                includeCreateTeam: false,
                includeCollaborationTools: true,
              });
              effectiveTools = [
                ...effectiveTools.filter((tool) => !['send_message', 'team_create_task', 'team_list_tasks', 'team_update_task'].includes(tool.name)),
                ...collaborationTools,
              ];
              llmTools = toLLMTools(effectiveTools);
            } catch {
              // Ignore create_team result parse failures.
            }
          },
          hasChanges: () => diffTracker.hasChanges(),
          emitDiffEvent: () => {
            const changedFiles = diffTracker.getChangedFiles();
            const allDiffs = diffTracker.getDiff();
            const unifiedDiff = diffTracker.getUnifiedDiff();
            log().info(`Turn ${turn + 1} diff: ${changedFiles.length} file(s) changed`, {
              files: allDiffs.map((d) => ({ path: d.filePath, change: d.changeType })),
            });
            emitEvent({
              type: AgentStreamEventType.turn_diff,
              message: `${changedFiles.length} file(s) changed`,
              data: { changedFiles, unifiedDiff },
            });
          },
        });


        toolCallRecords.push(...batchResult.records);
        continue;
      }

      const completionDecision = evaluateCompletion(workflow.intent, workflowState);

      if (completionDecision.status === 'recovery' && completionDecision.violation && completionDecision.recoveryMessage) {
        workflowState.recoveryTurnUsed = true;
        log().info('Workflow violation detected, injecting recovery turn', {
          violationType: completionDecision.violation.type,
          turn: turn + 1,
          workflowLevel: workflow.level,
        });
        emitEvent({
          type: AgentStreamEventType.status,
          message: `Recovery turn: ${completionDecision.violation.type}`,
          data: {
            violationType: completionDecision.violation.type,
            violationMessage: completionDecision.violation.message,
            recoveryMessage: completionDecision.recoveryMessage,
          },
        });
        session.addMessage({
          role: 'user',
          content: completionDecision.recoveryMessage,
        });
        continue;
      }


      if (completionDecision.status === 'failure' && completionDecision.violation) {
        log().warn('Workflow violation persists after recovery turn', {
          violationType: completionDecision.violation.type,
          workflowLevel: workflow.level,
        });
        const result: AgentRunResult = {
          success: false,
          output: fullText || `Task incomplete: ${completionDecision.violation.message}`,
          toolCalls: toolCallRecords,
          lastResponseId: turnResponseId || undefined,
          error: new Error(`Workflow violation: ${completionDecision.violation.type} -- ${completionDecision.violation.message}`),
          sessionId: session.id,
          completionStatus: deriveCompletionStatus(recoveryHistory),
        };
        await hooks?.onRunComplete?.(result);
        return result;
      }

      loopState = { ...loopState, status: 'completed', completionCandidate: true };
      log().info(`Completed. Tool calls: ${toolCallRecords.length}, finishReason: stop`);
      log().debug('Workflow state at completion', {
        level: workflow.level,
        state: workflowState,
        loopState,
      });

      if (stream) {
        emitEvent({
          type: AgentStreamEventType.done,
          message: 'Stream completed',
          data: { toolCallCount: toolCallRecords.length, lastResponseId: turnResponseId },
        });
      }

      const result: AgentRunResult = {
        success: true,
        output: fullText,
        toolCalls: toolCallRecords,
        lastResponseId: turnResponseId || undefined,
        sessionId: session.id,
        completionStatus: deriveCompletionStatus(recoveryHistory),
      };
      await hooks?.onRunComplete?.(result);
      return result;
    }

    // --- Exhausted maxTurns ---
    log().warn(`Max turns (${maxTurns}) exceeded`);

    if (stream) {
      emitEvent({
        type: AgentStreamEventType.done,
        message: `Max turns (${maxTurns}) reached`,
      });
    }

    const lastAssistantMsg = session
      .getRecentMessages(5)
      .reverse()
      .find((m) => m.role === 'assistant');
    const partialOutput =
      typeof lastAssistantMsg?.content === 'string'
        ? lastAssistantMsg.content
        : '';

    const result: AgentRunResult = {
      success: toolCallRecords.length > 0 || fullText.length > 0 || partialOutput.length > 0,
      output:
        fullText || partialOutput ||
        `Agent completed ${toolCallRecords.length} tool call(s) but hit max turns (${maxTurns}).`,
      toolCalls: toolCallRecords,
      error: new MaxTurnsExceededError(maxTurns, maxTurns),
      sessionId: session.id,
      completionStatus: deriveCompletionStatus(recoveryHistory),
    };
    await hooks?.onRunComplete?.(result);
    return result;
  };

  // ---------------------------------------------------------------------------
  // Execution with retry (non-streaming) or single attempt (streaming)
  // Note: MCP shutdown is handled by process exit handlers in projectManager.ts
  // (Per-Project persistence mode -- connections survive across runs).
  // ---------------------------------------------------------------------------

  const shutdownTelemetry = async () => {
    if (telemetryInitialized) {
      try {
        await getTelemetry().shutdown();
        log().debug('Telemetry shutdown complete');
      } catch (err) {
        log().warn('Telemetry shutdown error (non-fatal)', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  };

  try {

  // --- Unified retry for both streaming and non-streaming (Feature 32) ---
  const runWithRetry = async (): Promise<AgentRunResult> => {
    log().info(`${stream ? 'Streaming' : 'Non-streaming'} run starting`);
    const inputPreview = typeof input === 'string'
      ? `${input.substring(0, 100)}${input.length > 100 ? '...' : ''}`
      : `[multipart: ${input.length} part(s)]`;
    log().info(`Input: "${inputPreview}"`);

    return await retryWithBackoff(
      () => executeLoop(),
      {
        ...retryConfig,
        signal,
        onRetry: (attempt, error, delayMs) => {
          const msg = `Retrying agent run (attempt ${attempt + 1}/${retryConfig.maxAttempts}, waiting ${delayMs}ms): ${error.message}`;
          log().warn(msg);
          if (stream) {
            emitEvent({
              type: AgentStreamEventType.status,
              message: `Reconnecting... attempt ${attempt + 1}/${retryConfig.maxAttempts}`,
            });
          }
          onProgress?.(msg);
        },
      },
    );
  };

  try {
    return await runWithRetry();
  } catch (error) {
    const classified = error instanceof LLMError ? error : classifyError(error);

    // If we have partial results (especially in streaming), return them
    if (fullText.length > 0 || toolCallRecords.length > 0) {
      log().warn('Run failed after partial results', {
        toolCallCount: toolCallRecords.length,
        outputLength: fullText.length,
        errorCode: classified.code,
        errorMessage: classified.message,
      });
      if (stream) {
        emitEvent({
          type: AgentStreamEventType.done,
          message: 'Stream completed with partial results',
        });
      }
      const partialOutput = fullText || (
        `Agent completed ${toolCallRecords.length} tool call(s), ` +
        `but failed before generating a final response: ${classified.message} ` +
        `(code: ${classified.code}).`
      );
      const result: AgentRunResult = {
        success: true,
        output: partialOutput,
        toolCalls: toolCallRecords,
        sessionId: session.id,
        completionStatus: 'failed',
      };
      await hooks?.onRunComplete?.(result);
      return result;
    }


    if (stream) {
      emitEvent({ type: AgentStreamEventType.error, message: classified.message });
      emitEvent({ type: AgentStreamEventType.done, message: 'Stream ended with error' });
    }

    const result: AgentRunResult = {
      success: false,
      output: '',
      error: classified,
      toolCalls: toolCallRecords,
      sessionId: session.id,
      completionStatus: 'failed',
    };
    await hooks?.onRunComplete?.(result);
    return result;
  }

  } finally {
    // Feature 81: clear scope so emitter is clean after run
    if (options?.emitter) {
      options.emitter.clearScope();
    }
    // Fire-and-forget cleanup: sub-agents, teams, and telemetry.
    // Note: MCP connections are NOT shut down here -- they persist at project level
    // and are cleaned up by process exit handlers (Feature 63: Per-Project mode).
    if (activeTeamNameRef.current) {
      teamManager.setMemberActive(activeTeamNameRef.current, currentTeamAgentName, false).catch((err) => {
        log().warn('Team member activity cleanup error (non-fatal)', {
          teamName: activeTeamNameRef.current,
          agentName: currentTeamAgentName,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
    if (subAgentManager) {
      subAgentManager.closeAll('run_complete').catch((err) => {
        log().warn('Sub-agent cleanup error (non-fatal)', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
    if (!runtimeTeamName) {
      teamManager.cleanupAll().catch((err) => {
        log().warn('Team cleanup error (non-fatal)', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
    shutdownTelemetry().catch(() => { /* already logged inside */ });
  }
}

// ============================================================================
// Helper exports
// ============================================================================

/**
 * Create standard run options with defaults
 */
export function createRunOptions(
  overrides?: Partial<RunOptions>,
): RunOptions {
  return {
    maxTurns: DEFAULT_RUN_OPTIONS.maxTurns,
    ...overrides,
  };
}

/**
 * Create a stream event object
 */
export function createStreamEvent(
  type: AgentStreamEventType,
  data?: Partial<AgentStreamEvent>,
): AgentStreamEvent {
  return {
    type,
    timestamp: Date.now(),
    ...data,
  };
}
