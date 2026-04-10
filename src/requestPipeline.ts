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

// Re-export types used by callers that may need them
export type { LLMMessage, LLMToolDefinition, ToolDefinition, ToolSurface, PromptContext, SystemPromptBuildResult };
