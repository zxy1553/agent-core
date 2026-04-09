// src/toolSurface.ts

import type { ToolDefinition } from './types';
import type { LLMToolDefinition } from './llm/types';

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
