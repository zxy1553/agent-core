// src/toolSurface.ts

import type { ToolDefinition } from './types';
import type { LLMToolDefinition } from './llm/types';
import { estimateToolTokens } from './toolCompression';
import { compressToolDescriptions, estimateTotalToolTokens } from './toolCompression';
import { getToolCategory, selectTools, type ToolSelectionConfig } from './toolSelector';

// --- Tool Source Classification ---

export type ToolSource = 'builtin' | 'mcp' | 'plugin' | 'meta' | 'background' | 'team' | 'subagent';

export type ToolCapabilityClass = 'read' | 'write' | 'execute' | 'meta' | 'mixed';

export type ToolExposureLevel = 'always' | 'selected' | 'deferred' | 'excluded';

// --- Runtime Tool Descriptor ---

export interface RuntimeToolDescriptor {
  name: string;
  source: ToolSource;
  definition: ToolDefinition;

  // Structured semantics (AC-77.2)
  capabilityClass: ToolCapabilityClass;
  mutating: boolean;
  parallelSafe: boolean;
  approvalRequired: boolean;

  // Exposure control
  exposureLevel: ToolExposureLevel;
  categories: string[];
  compressed: boolean;
  compressionSavedTokens: number;

  // Budget
  tokenEstimate: number;
}

// --- Tool Surface (AC-77.1) ---

export interface ToolSurface {
  available: RuntimeToolDescriptor[];
  exposed: RuntimeToolDescriptor[];
  hidden: RuntimeToolDescriptor[];
  deferred: RuntimeToolDescriptor[];
  excluded: RuntimeToolDescriptor[];

  // Budget accounting (AC-77.5)
  tokenBudget: number;
  tokenUsed: number;
  tokenRemaining: number;

  // Diagnostics (AC-77.7)
  exposureReasoning: string[];
  compressionApplied: boolean;
  selectionApplied: boolean;
  maxToolsLimit: number;
}

// --- Exposure Policy (AC-77.3) ---

export interface ToolExposurePolicy {
  maxTools: number;
  tokenBudget: number;
  alwaysExposeTools: string[];
  alwaysExposeCategories: string[];
  excludeTools: string[];
  excludeCategories: string[];
  enableSelection: boolean;
  enableCompression: boolean;
  compressionMaxChars: number;
  enableMetaTool: boolean;
  maxMcpTools: number;
  maxPluginTools: number;
  toolRules: Record<string, boolean> | null;
}

// --- Surface Evolution (AC-77.4) ---

export type SurfaceTransitionKind =
  | 'initial_build'
  | 'tools_requested'
  | 'model_switched'
  | 'agent_changed';

export interface SurfaceTransition {
  kind: SurfaceTransitionKind;
  toolsAdded: string[];
  toolsRemoved: string[];
  reason: string;
}

// --- Diagnostics (AC-77.7) ---

export interface ToolSurfaceDiagnostics {
  totalAvailable: number;
  totalExposed: number;
  totalHidden: number;
  totalDeferred: number;
  totalExcluded: number;
  tokenBudgetUsed: number;
  tokenBudgetTotal: number;
  compressedToolCount: number;
  injectedSinceStart: string[];
  transitions: SurfaceTransition[];
  bySource: Record<ToolSource, number>;
}

// --- Defaults ---

export const DEFAULT_EXPOSURE_POLICY: ToolExposurePolicy = {
  maxTools: 128,
  tokenBudget: 50000,
  alwaysExposeTools: [],
  alwaysExposeCategories: ['file_core'],
  excludeTools: [],
  excludeCategories: [],
  enableSelection: false,
  enableCompression: false,
  compressionMaxChars: 200,
  enableMetaTool: true,
  maxMcpTools: 50,
  maxPluginTools: 30,
  toolRules: null,
};

export function createEmptyToolSurface(): ToolSurface {
  return {
    available: [],
    exposed: [],
    hidden: [],
    deferred: [],
    excluded: [],
    tokenBudget: DEFAULT_EXPOSURE_POLICY.tokenBudget,
    tokenUsed: 0,
    tokenRemaining: DEFAULT_EXPOSURE_POLICY.tokenBudget,
    exposureReasoning: [],
    compressionApplied: false,
    selectionApplied: false,
    maxToolsLimit: DEFAULT_EXPOSURE_POLICY.maxTools,
  };
}

// --- Tool name classification tables ---

const READ_TOOLS = new Set([
  'read_file', 'list_dir', 'file_exists', 'grep_search', 'search_files',
  'view_image', 'web_fetch', 'web_search', 'get_background_task_result',
  'check_background_tasks',
]);

const WRITE_TOOLS = new Set([
  'write_file', 'edit_file', 'delete_file', 'multi_edit_file', 'apply_patch',
  'save_memory',
]);

const EXECUTE_TOOLS = new Set(['execute_command']);

const META_TOOLS = new Set(['request_tools', 'update_plan', 'get_plan', 'clear_plan']);

const BACKGROUND_TOOLS = new Set([
  'spawn_background_task', 'check_background_tasks', 'get_background_task_result',
]);

const SUBAGENT_TOOLS = new Set([
  'spawn_agent', 'send_input', 'wait_agent', 'close_agent',
]);

const TEAM_TOOLS = new Set([
  'send_team_message', 'read_team_inbox', 'create_shared_task',
  'update_shared_task', 'list_shared_tasks',
]);

export function classifyToolDescriptor(
  tool: ToolDefinition,
  sourceOverride?: ToolSource,
): RuntimeToolDescriptor {
  const source = sourceOverride ?? inferToolSource(tool.name);
  const capabilityClass = inferCapabilityClass(tool.name);
  const mutating = capabilityClass === 'write' || capabilityClass === 'execute';
  const parallelSafe = tool.supportsParallel !== false;
  const approvalRequired = tool.requiresApproval != null && tool.requiresApproval !== 'never';
  const categories = getToolCategorySafe(tool);

  const exposureLevel = inferExposureLevel(tool.name, source, categories);

  const llmTool: LLMToolDefinition = {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  };
  const tokenEstimate = estimateToolTokens(llmTool);

  return {
    name: tool.name,
    source,
    definition: tool,
    capabilityClass,
    mutating,
    parallelSafe,
    approvalRequired,
    exposureLevel,
    categories,
    compressed: false,
    compressionSavedTokens: 0,
    tokenEstimate,
  };
}

function inferToolSource(name: string): ToolSource {
  if (META_TOOLS.has(name)) return 'meta';
  if (BACKGROUND_TOOLS.has(name)) return 'background';
  if (SUBAGENT_TOOLS.has(name)) return 'subagent';
  if (TEAM_TOOLS.has(name)) return 'team';
  if (name.includes('__')) return 'mcp';
  return 'builtin';
}

function inferCapabilityClass(name: string): ToolCapabilityClass {
  if (META_TOOLS.has(name)) return 'meta';
  if (READ_TOOLS.has(name)) return 'read';
  if (WRITE_TOOLS.has(name)) return 'write';
  if (EXECUTE_TOOLS.has(name)) return 'execute';
  return 'mixed';
}

function inferExposureLevel(
  name: string,
  source: ToolSource,
  categories: string[],
): ToolExposureLevel {
  if (categories.includes('file_core') || source === 'meta') return 'always';
  if (source === 'mcp' || source === 'plugin') return 'selected';
  return 'selected';
}

function getToolCategorySafe(tool: ToolDefinition): string[] {
  try {
    const cats = getToolCategory(tool);
    return Array.isArray(cats) ? cats.map(String) : [String(cats)];
  } catch {
    return ['UNKNOWN'];
  }
}

// --- buildToolSurface ---

export function buildToolSurface(
  tools: ToolDefinition[],
  policy: ToolExposurePolicy,
  userInput?: string,
): ToolSurface {
  if (tools.length === 0) {
    return createEmptyToolSurface();
  }

  const reasoning: string[] = [];

  // Step 1: Classify all tools into descriptors
  const allDescriptors = tools.map(t => classifyToolDescriptor(t));
  reasoning.push(`Classified ${allDescriptors.length} tools`);

  // Step 2: Apply exclusion rules
  const { eligible, excluded } = applyExclusions(allDescriptors, policy, reasoning);

  // Step 3: Determine always-exposed tools
  const { alwaysExposed, remaining } = separateAlwaysExposed(eligible, policy, reasoning);

  // Step 4: Apply intent-based selection if enabled
  let selected: RuntimeToolDescriptor[];
  let hidden: RuntimeToolDescriptor[];
  let selectionApplied = false;

  if (policy.enableSelection && userInput) {
    const selectionResult = applyIntentSelection(remaining, userInput, policy, reasoning);
    selected = selectionResult.selected;
    hidden = selectionResult.hidden;
    selectionApplied = true;
  } else {
    selected = remaining;
    hidden = [];
  }

  // Step 5: Apply per-source limits (maxMcpTools, maxPluginTools)
  const { withinLimits, overLimit } = applySourceLimits(selected, policy, reasoning);
  hidden = [...hidden, ...overLimit];

  // Step 6: Combine always-exposed + selected, enforce maxTools
  // Explicit alwaysExposeTools take priority over category-based always tools when truncating
  const explicitAlways = alwaysExposed.filter(d => policy.alwaysExposeTools.includes(d.name));
  const categoryAlways = alwaysExposed.filter(d => !policy.alwaysExposeTools.includes(d.name));
  const orderedPool = [...explicitAlways, ...categoryAlways, ...withinLimits];
  let exposed: RuntimeToolDescriptor[];
  if (orderedPool.length > policy.maxTools) {
    const overflow = orderedPool.slice(policy.maxTools);
    exposed = orderedPool.slice(0, policy.maxTools);
    hidden = [...hidden, ...overflow];
    reasoning.push(`Truncated to ${policy.maxTools} tools (${overflow.length} moved to hidden)`);
  } else {
    exposed = orderedPool;
  }

  // Step 7: Compute token budget
  const llmTools = exposed.map(d => toLLMToolDef(d));
  let tokenUsed = estimateTotalToolTokens(llmTools);

  // Step 8: Apply compression if needed/enabled
  let compressionApplied = false;
  if (policy.enableCompression || exposed.length > 80) {
    const beforeTokens = tokenUsed;
    const compressed = compressToolDescriptions(llmTools, policy.compressionMaxChars);
    tokenUsed = estimateTotalToolTokens(compressed);
    const saved = beforeTokens - tokenUsed;
    if (saved > 0) {
      compressionApplied = true;
      reasoning.push(`Compression saved ${saved} tokens (${beforeTokens} -> ${tokenUsed})`);
      const compressedNames = new Set<string>();
      for (let i = 0; i < compressed.length; i++) {
        if (JSON.stringify(compressed[i]) !== JSON.stringify(llmTools[i])) {
          compressedNames.add(compressed[i]!.function.name);
        }
      }
      for (const desc of exposed) {
        if (compressedNames.has(desc.name)) {
          desc.compressed = true;
        }
      }
    }
  }

  // Step 9: Mark deferred tools (hidden tools eligible for request_tools injection)
  const deferred = hidden.filter(d => d.source === 'mcp' || d.source === 'plugin' || d.exposureLevel === 'selected');
  const trueHidden = hidden.filter(d => !deferred.includes(d));

  reasoning.push(`Surface: ${exposed.length} exposed, ${deferred.length} deferred, ${trueHidden.length} hidden, ${excluded.length} excluded`);

  return {
    available: allDescriptors,
    exposed,
    hidden: trueHidden,
    deferred,
    excluded,
    tokenBudget: policy.tokenBudget,
    tokenUsed,
    tokenRemaining: policy.tokenBudget - tokenUsed,
    exposureReasoning: reasoning,
    compressionApplied,
    selectionApplied,
    maxToolsLimit: policy.maxTools,
  };
}

// --- Internal helpers for buildToolSurface ---

function toLLMToolDef(desc: RuntimeToolDescriptor): LLMToolDefinition {
  return {
    type: 'function',
    function: {
      name: desc.name,
      description: desc.definition.description,
      parameters: desc.definition.parameters,
    },
  };
}

function applyExclusions(
  descriptors: RuntimeToolDescriptor[],
  policy: ToolExposurePolicy,
  reasoning: string[],
): { eligible: RuntimeToolDescriptor[]; excluded: RuntimeToolDescriptor[] } {
  const eligible: RuntimeToolDescriptor[] = [];
  const excluded: RuntimeToolDescriptor[] = [];

  for (const desc of descriptors) {
    if (policy.toolRules) {
      if (policy.toolRules[desc.name] === false) {
        desc.exposureLevel = 'excluded';
        excluded.push(desc);
        continue;
      }
      if (policy.toolRules[desc.name] === true) {
        eligible.push(desc);
        continue;
      }
    }

    if (policy.excludeTools.includes(desc.name)) {
      desc.exposureLevel = 'excluded';
      excluded.push(desc);
      continue;
    }

    if (desc.categories.some(c => policy.excludeCategories.includes(c))) {
      desc.exposureLevel = 'excluded';
      excluded.push(desc);
      continue;
    }

    eligible.push(desc);
  }

  if (excluded.length > 0) {
    reasoning.push(`Excluded ${excluded.length} tools by rules/config`);
  }
  return { eligible, excluded };
}

function separateAlwaysExposed(
  eligible: RuntimeToolDescriptor[],
  policy: ToolExposurePolicy,
  reasoning: string[],
): { alwaysExposed: RuntimeToolDescriptor[]; remaining: RuntimeToolDescriptor[] } {
  const alwaysExposed: RuntimeToolDescriptor[] = [];
  const remaining: RuntimeToolDescriptor[] = [];

  const alwaysNames = new Set(policy.alwaysExposeTools);
  const alwaysCats = new Set(policy.alwaysExposeCategories);

  for (const desc of eligible) {
    const isAlways =
      desc.exposureLevel === 'always' ||
      alwaysNames.has(desc.name) ||
      desc.categories.some(c => alwaysCats.has(c));

    if (isAlways) {
      desc.exposureLevel = 'always';
      alwaysExposed.push(desc);
    } else {
      remaining.push(desc);
    }
  }

  if (alwaysExposed.length > 0) {
    reasoning.push(`${alwaysExposed.length} always-exposed tools`);
  }
  return { alwaysExposed, remaining };
}

function applyIntentSelection(
  tools: RuntimeToolDescriptor[],
  userInput: string,
  policy: ToolExposurePolicy,
  reasoning: string[],
): { selected: RuntimeToolDescriptor[]; hidden: RuntimeToolDescriptor[] } {
  const definitions = tools.map(d => d.definition);
  const config: ToolSelectionConfig = {
    maxTools: policy.maxTools,
    alwaysInclude: [],
    exclude: [],
    alwaysIncludeTools: [],
    excludeTools: [],
    includeMcp: true,
    includePlugins: true,
    maxMcpTools: policy.maxMcpTools,
    maxPluginTools: policy.maxPluginTools,
  };
  const result = selectTools(definitions, userInput, config);
  const selectedNames = new Set(result.tools.map(t => t.name));

  const selected = tools.filter(d => selectedNames.has(d.name));
  const hidden = tools.filter(d => !selectedNames.has(d.name));

  reasoning.push(`Intent selection: ${selected.length} selected, ${hidden.length} hidden (categories: ${result.includedCategories.join(', ')})`);
  return { selected, hidden };
}

function applySourceLimits(
  tools: RuntimeToolDescriptor[],
  policy: ToolExposurePolicy,
  reasoning: string[],
): { withinLimits: RuntimeToolDescriptor[]; overLimit: RuntimeToolDescriptor[] } {
  const withinLimits: RuntimeToolDescriptor[] = [];
  const overLimit: RuntimeToolDescriptor[] = [];

  let mcpCount = 0;
  let pluginCount = 0;

  for (const desc of tools) {
    if (desc.source === 'mcp') {
      if (mcpCount < policy.maxMcpTools) {
        withinLimits.push(desc);
        mcpCount++;
      } else {
        overLimit.push(desc);
      }
    } else if (desc.source === 'plugin') {
      if (pluginCount < policy.maxPluginTools) {
        withinLimits.push(desc);
        pluginCount++;
      } else {
        overLimit.push(desc);
      }
    } else {
      withinLimits.push(desc);
    }
  }

  if (overLimit.length > 0) {
    reasoning.push(`Source limits: ${overLimit.length} tools deferred (MCP: ${mcpCount}/${policy.maxMcpTools}, Plugin: ${pluginCount}/${policy.maxPluginTools})`);
  }
  return { withinLimits, overLimit };
}
