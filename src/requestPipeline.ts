/**
 * Request Preparation Pipeline (Feature 79)
 *
 * Explicit boundary for building provider-facing request payloads from
 * normalized runtime inputs.
 */

import type { LLMMessage, LLMToolDefinition } from './llm/types';
import type { ToolDefinition } from './types';
import type { SkillDefinition } from './skills';
import { renderSkillsSection } from './skills';
import type { ToolSurface } from './toolSurface';
import { toLLMToolsFromSurface } from './toolSurface';
import {
  buildSystemPromptBundle,
  createPromptContext,
  type PromptContext,
  type SystemPromptBuildResult,
} from './prompt';
import { getLogger } from './logger';

function log() { return getLogger().child('RequestPipeline'); }

// ============================================================================
// Context Source Collection (AC-79.3)
// ============================================================================

export type ContextSourceKind =
  | 'project_instructions'
  | 'skills'
  | 'user_memory'
  | 'repo_map'
  | 'plugin_context'
  | 'mode_instructions';

export interface ContextSource {
  kind: ContextSourceKind;
  content: string;
  byteSize: number;
  priority: number;
}

export interface ContextSourceInput {
  cwd: string;
  projectInstructions: string | null;
  skills: SkillDefinition[];
  userMemory: string | null;
  repoMap: string | null;
  pluginContext: string | null;
  modeInstructions: string | null;
}

export interface ContextSourceCollection {
  sources: ContextSource[];
  totalSources: number;
  includedSources: ContextSourceKind[];
  omittedSources: ContextSourceKind[];
}

const SOURCE_PRIORITIES: Record<ContextSourceKind, number> = {
  repo_map: 15,
  skills: 28,
  project_instructions: 30,
  user_memory: 35,
  plugin_context: 40,
  mode_instructions: 5,
};

export function collectContextSources(input: ContextSourceInput): ContextSourceCollection {
  const sources: ContextSource[] = [];
  const includedSources: ContextSourceKind[] = [];
  const omittedSources: ContextSourceKind[] = [];

  const candidates: Array<{ kind: ContextSourceKind; content: string | null }> = [
    { kind: 'mode_instructions', content: input.modeInstructions },
    { kind: 'repo_map', content: input.repoMap },
    { kind: 'project_instructions', content: input.projectInstructions },
    { kind: 'user_memory', content: input.userMemory },
    { kind: 'plugin_context', content: input.pluginContext },
  ];

  if (input.skills.length > 0) {
    let skillsContent: string | null = null;
    try {
      skillsContent = renderSkillsSection(input.skills) || null;
    } catch (err) {
      log().warn('renderSkillsSection failed, falling back to basic rendering', { err });
      skillsContent = input.skills
        .map((s) => `<skill><name>${s.name}</name><description>${s.description}</description></skill>`)
        .join('\n');
    }
    candidates.push({ kind: 'skills', content: skillsContent });
  }

  for (const { kind, content } of candidates) {
    if (content && content.trim().length > 0) {
      sources.push({
        kind,
        content,
        byteSize: Buffer.byteLength(content, 'utf-8'),
        priority: SOURCE_PRIORITIES[kind],
      });
      includedSources.push(kind);
    } else if (content !== null && content !== undefined) {
      omittedSources.push(kind);
    }
  }

  sources.sort((a, b) => a.priority - b.priority);

  return {
    sources,
    totalSources: sources.length,
    includedSources,
    omittedSources,
  };
}

// ============================================================================
// Instruction Layering (AC-79.2)
// ============================================================================

export type InstructionLayerName =
  | 'base'
  | 'mode_instructions'
  | 'behavioral_guidelines'
  | 'command_obedience'
  | 'workflow_protocol'
  | 'planning_guidelines'
  | 'memory_guidelines'
  | 'custom_instructions'
  | 'agent_instructions';

export interface InstructionLayerInput {
  baseInstructions: string;
  customInstructions: string | null;
  agentInstructions: string | null;
  modeInstructions: string | null;
  tools: ToolDefinition[];
}

export interface InstructionLayers {
  authoritative: string;
  includedLayers: InstructionLayerName[];
  layerCount: number;
}

export function buildInstructionLayers(input: InstructionLayerInput): InstructionLayers {
  const includedLayers: InstructionLayerName[] = ['base'];

  const mergedCustom = [
    input.customInstructions,
    input.agentInstructions,
  ].filter(Boolean).join('\n\n') || undefined;

  const ctx: PromptContext = createPromptContext(input.tools, {
    customInstructions: mergedCustom,
    modeInstructions: input.modeInstructions ?? undefined,
  });

  if (input.modeInstructions && input.modeInstructions.trim().length > 0) {
    includedLayers.push('mode_instructions');
  }

  includedLayers.push('behavioral_guidelines');
  includedLayers.push('command_obedience');
  includedLayers.push('workflow_protocol');

  if (input.tools.some(t => t.name === 'update_plan')) {
    includedLayers.push('planning_guidelines');
  }
  if (input.tools.some(t => t.name === 'save_memory')) {
    includedLayers.push('memory_guidelines');
  }
  if (input.customInstructions && input.customInstructions.trim().length > 0) {
    includedLayers.push('custom_instructions');
  }
  if (input.agentInstructions && input.agentInstructions.trim().length > 0) {
    includedLayers.push('agent_instructions');
  }

  const authoritative = buildSystemPromptBundle(input.baseInstructions, ctx).instructions;

  return {
    authoritative,
    includedLayers,
    layerCount: includedLayers.length,
  };
}

// ============================================================================
// Tool Payload Shaping (AC-79.4)
// ============================================================================

export interface ToolPayloadResult {
  llmTools: LLMToolDefinition[];
  toolCount: number;
  compressionApplied: boolean;
  tokenEstimate: number;
  deferredCount: number;
}

export function shapeToolPayload(surface: ToolSurface): ToolPayloadResult {
  const llmTools = toLLMToolsFromSurface(surface);

  return {
    llmTools,
    toolCount: llmTools.length,
    compressionApplied: surface.compressionApplied,
    tokenEstimate: surface.tokenUsed,
    deferredCount: surface.deferred.length,
  };
}

// ============================================================================
// Pipeline Diagnostics (AC-79.8)
// ============================================================================

export interface PipelineDiagnostics {
  contextSourcesIncluded: ContextSourceKind[];
  contextSourcesOmitted: ContextSourceKind[];
  instructionLayersIncluded: InstructionLayerName[];
  instructionLayerCount: number;
  toolCount: number;
  toolCompressionApplied: boolean;
  toolTokenEstimate: number;
  deferredToolCount: number;
  isFirstTurn: boolean;
  totalContextBytes: number;
}

export interface PipelineDiagnosticsInput {
  contextCollection: ContextSourceCollection;
  instructionLayers: InstructionLayers;
  toolPayload: ToolPayloadResult;
  isFirstTurn: boolean;
}

export function buildPipelineDiagnostics(input: PipelineDiagnosticsInput): PipelineDiagnostics {
  const totalContextBytes = input.contextCollection.sources.reduce(
    (sum, s) => sum + s.byteSize,
    0,
  );

  return {
    contextSourcesIncluded: [...input.contextCollection.includedSources],
    contextSourcesOmitted: [...input.contextCollection.omittedSources],
    instructionLayersIncluded: [...input.instructionLayers.includedLayers],
    instructionLayerCount: input.instructionLayers.layerCount,
    toolCount: input.toolPayload.toolCount,
    toolCompressionApplied: input.toolPayload.compressionApplied,
    toolTokenEstimate: input.toolPayload.tokenEstimate,
    deferredToolCount: input.toolPayload.deferredCount,
    isFirstTurn: input.isFirstTurn,
    totalContextBytes,
  };
}

// ============================================================================
// Pipeline Orchestrator (AC-79.1, AC-79.10)
// ============================================================================

export interface FirstTurnPipelineInput {
  agent: { name: string; instructions: string; model?: string; tools: ToolDefinition[] };
  effectiveTools: ToolDefinition[];
  toolSurface: ToolSurface;
  contextSources: ContextSourceInput;
  customInstructions: string | null;
  agentInstructions: string | null;
  effectiveModel: string;
  modeId: string;
}

export interface FirstTurnPipelineResult {
  instructions: string;
  contextMessages: LLMMessage[];
  diagnostics: PipelineDiagnostics;
  toolPayload: ToolPayloadResult;
}

export function prepareFirstTurnContext(
  input: FirstTurnPipelineInput,
): FirstTurnPipelineResult {
  // Stage 1: Collect context sources (AC-79.3)
  const contextCollection = collectContextSources(input.contextSources);

  log().debug('Context sources collected', {
    included: contextCollection.includedSources,
    omitted: contextCollection.omittedSources,
  });

  // Stage 2: Layer instructions (AC-79.2)
  const instructionLayers = buildInstructionLayers({
    baseInstructions: input.agent.instructions,
    customInstructions: input.customInstructions,
    agentInstructions: input.agentInstructions,
    modeInstructions: input.contextSources.modeInstructions,
    tools: input.effectiveTools,
  });

  // Stage 3: Build prompt context and auxiliary messages
  const mergedCustom = [
    input.customInstructions,
    input.agentInstructions,
  ].filter(Boolean).join('\n\n') || undefined;

  const promptCtx = createPromptContext(input.effectiveTools, {
    projectInstructions: input.contextSources.projectInstructions ?? undefined,
    customInstructions: mergedCustom,
    skills: input.contextSources.skills.length > 0 ? input.contextSources.skills : undefined,
    modeInstructions: input.contextSources.modeInstructions ?? undefined,
    agentName: input.agent.name,
    model: input.effectiveModel,
    mode: input.modeId,
    pluginContext: input.contextSources.pluginContext ?? undefined,
    repoMap: input.contextSources.repoMap ?? undefined,
    userMemory: input.contextSources.userMemory ?? undefined,
  });

  const bundle = buildSystemPromptBundle(input.agent.instructions, promptCtx);

  // Stage 4: Shape tool payload from ToolSurface (AC-79.4)
  const toolPayload = shapeToolPayload(input.toolSurface);

  // Stage 5: Build diagnostics (AC-79.8)
  const diagnostics = buildPipelineDiagnostics({
    contextCollection,
    instructionLayers,
    toolPayload,
    isFirstTurn: true,
  });

  log().info('First-turn pipeline complete', {
    contextSources: diagnostics.contextSourcesIncluded.length,
    instructionLayers: diagnostics.instructionLayerCount,
    tools: diagnostics.toolCount,
    compressionApplied: diagnostics.toolCompressionApplied,
  });

  return {
    instructions: bundle.instructions,
    contextMessages: bundle.contextMessages,
    diagnostics,
    toolPayload,
  };
}

