// src/toolSurface.ts

import type { ToolDefinition } from './types';
import type { LLMToolDefinition } from './llm/types';
import { estimateToolTokens } from './toolCompression';
import { getToolCategory } from './toolSelector';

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
  alwaysExposeCategories: ['FILE_CORE'],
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
