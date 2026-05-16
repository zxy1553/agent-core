/**
 * @fileoverview Agent Definitions (Declarative)
 *
 * Allows users to define custom agent personas via:
 * 1. Markdown files with YAML frontmatter (.agent-core/agents/*.md) -- recommended
 * 2. User-global agents (~/.agent-core/agents/*.md)
 * 3. JSON configuration (agent-core.json "agents" key -- deprecated, use markdown files)
 *
 * Reference: opencode AgentConfig, gemini-cli agentLoader.ts
 */

import yaml from 'js-yaml';
import * as fs from 'node:fs/promises';
import { type Dirent } from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import { getLogger } from './logger';
import { PermissionRuleSchema, type PermissionRule } from './permissions';

// ============================================================================
// Types
// ============================================================================

/**
 * Regex for valid agent names: lowercase letters, numbers, hyphens, underscores
 */
export const AGENT_NAME_REGEX = /^[a-z0-9_-]+$/;

/**
 * Agent definition schema for Zod validation
 */
const AgentDefinitionSchema = z.object({
  name: z
    .string()
    .min(1, 'name is required')
    .refine((val) => AGENT_NAME_REGEX.test(val), {
      message: 'Invalid agent name. Must be lowercase letters, numbers, hyphens, or underscores only.',
    }),
  description: z
    .string()
    .min(1, 'description is required'),
  model: z.string().optional(),
  temperature: z.number().min(0).max(2).optional(),
  systemPrompt: z.string().optional(),
  tools: z.record(z.string(), z.boolean()).optional(),
  maxTurns: z.number().int().positive().optional(),
  timeoutMinutes: z.number().positive().optional(),
  mode: z.enum(['primary', 'subagent']).optional(),
  sourcePath: z.string().optional(),

  // --- Composable Capability Fields (Feature 69) ---

  /** Collaboration mode override for this agent. */
  collaborationMode: z.enum(['plan', 'code', 'execute']).optional(),

  /** MCP server names to connect (subset of global mcpServers keys). */
  mcpServers: z.array(z.string()).optional(),

  /** Skill names to make available (subset of discovered skills). */
  skills: z.array(z.string()).optional(),

  /** Permission rules specific to this agent (prepended before global rules). */
  permissions: z.array(PermissionRuleSchema).optional(),

  /** Plugin names to activate for this agent. */
  plugins: z.array(z.string()).optional(),

  /** Enable/disable sub-agent spawning for this agent. */
  enableSubAgents: z.boolean().optional(),

  /** Enable/disable checkpointing for this agent. */
  enableCheckpointing: z.boolean().optional(),

  /** Repository map override. */
  repoMap: z.union([
    z.boolean(),
    z.object({
      enabled: z.boolean().optional(),
      maxTokens: z.number().int().positive().optional(),
    }),
  ]).optional(),

  /** Context window override for this agent. */
  contextWindow: z.number().positive().optional(),

  /** Custom instructions to inject (in addition to systemPrompt). */
  instructions: z.string().optional(),
});

/** Export the schema for use in config validation. */
export { AgentDefinitionSchema };

/**
 * Represents a declarative agent definition
 */
export interface AgentDefinition {
  /** Unique identifier (lowercase letters, numbers, hyphens, underscores) */
  name: string;
  /** Description of when to use this agent */
  description: string;
  /** Model override (e.g., "claude-sonnet", "gpt-4o") */
  model?: string;
  /** Model temperature (0.0 - 2.0) */
  temperature?: number;
  /** System prompt for the agent */
  systemPrompt?: string;
  /** Tool enablement rules: true = enabled, false = disabled */
  tools?: Record<string, boolean>;
  /** Maximum conversation turns before returning */
  maxTurns?: number;
  /** Maximum execution time in minutes */
  timeoutMinutes?: number;
  /** Agent mode: "primary" (main agent), "subagent" (spawned by main) */
  mode?: 'primary' | 'subagent';
  /** Source file path for debugging */
  sourcePath?: string;

  // --- Composable Capability Fields (Feature 69) ---

  /** Collaboration mode for this agent. Overrides global config.mode. */
  collaborationMode?: 'plan' | 'code' | 'execute';

  /** MCP server names to connect (subset of global mcpServers keys).
   *  When specified, only these servers are connected for this agent.
   *  When omitted, all global mcpServers are connected (current behavior). */
  mcpServers?: string[];

  /** Skill names to make available (subset of discovered skills).
   *  When specified, only these skills appear in system prompt.
   *  When omitted, all discovered skills are available (current behavior). */
  skills?: string[];

  /** Permission rules specific to this agent.
   *  Prepended before global tools.rules (first-match-wins).
   *  When omitted, only global rules apply. */
  permissions?: PermissionRule[];

  /** Plugin names to activate for this agent (subset of discovered plugins).
   *  When specified, only these plugins are loaded.
   *  When omitted, all configured plugins are loaded (current behavior). */
  plugins?: string[];

  /** Enable/disable sub-agent spawning for this agent. */
  enableSubAgents?: boolean;

  /** Enable/disable checkpointing for this agent. */
  enableCheckpointing?: boolean;

  /** Repository map override for this agent. */
  repoMap?: boolean | { enabled?: boolean; maxTokens?: number };

  /** Context window override for this agent. */
  contextWindow?: number;

  /** Custom instructions to inject (in addition to systemPrompt). */
  instructions?: string;
}

/**
 * Result of loading agents from a directory
 */
export interface AgentLoadResult {
  agents: AgentDefinition[];
  errors: AgentLoadError[];
}

/**
 * Options for loadAllAgents
 */
export interface LoadAllAgentsOptions {
  userAgentsDir?: string;
  projectAgentsDir?: string;
  configAgents?: AgentDefinition[];
}

/**
 * Options for getAgent
 */
export interface GetAgentOptions extends LoadAllAgentsOptions {}

/**
 * Options for applyAgentConfig
 */
export interface ApplyAgentConfigOptions {
  model?: string;
  temperature?: number;
  tools?: string[];
  maxTurns?: number;
  timeoutMinutes?: number;
}

/**
 * Result of applyAgentConfig
 */
export interface AppliedAgentConfig extends ApplyAgentConfigOptions {
  systemPrompt?: string;
}

/**
 * Error thrown when agent loading fails
 */
export class AgentLoadError extends Error {
  public readonly filePath: string;
  public readonly reason: string;

  constructor(filePath: string, reason: string) {
    super(`Failed to load agent from ${filePath}: ${reason}`);
    this.name = 'AgentLoadError';
    this.filePath = filePath;
    this.reason = reason;
  }
}

// ============================================================================
// Constants
// ============================================================================

/**
 * Regex to match YAML frontmatter in markdown files
 * Matches content between --- delimiters
 */
const FRONTMATTER_REGEX = /^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)?$/;

// ============================================================================
// Functions
// ============================================================================

/**
 * Parse a markdown file content with YAML frontmatter into an agent definition
 *
 * @param content - The markdown file content
 * @param filePath - Optional file path for error messages
 * @returns Array of agent definitions (usually single, but supports multiple for future extensibility)
 * @throws AgentLoadError if parsing or validation fails
 */
export async function parseAgentMarkdown(
  content: string,
  filePath?: string,
): Promise<AgentDefinition[]> {
  // Split frontmatter and body
  const match = content.match(FRONTMATTER_REGEX);
  if (!match) {
    throw new AgentLoadError(
      filePath || '<string>',
      'Missing mandatory YAML frontmatter. Agent Markdown files MUST start with YAML frontmatter enclosed in triple-dashes "---".',
    );
  }

  const frontmatterStr = match[1];
  const body = match[2] || '';

  let rawFrontmatter: unknown;
  try {
    rawFrontmatter = yaml.load(frontmatterStr);
  } catch (error) {
    throw new AgentLoadError(
      filePath || '<string>',
      `YAML frontmatter parsing failed: ${(error as Error).message}`,
    );
  }

  // Validate with Zod
  const result = AgentDefinitionSchema.safeParse(rawFrontmatter);

  if (!result.success) {
    const error = result.error;
    const errorMessage = error.issues
      .map((e) => `${e.path.join('.')}: ${e.message}`)
      .join('; ');
    throw new AgentLoadError(filePath || '<string>', `Validation failed: ${errorMessage}`);
  }

  const frontmatter = result.data;

  // Construct the agent definition
  const agentDef: AgentDefinition = {
    ...frontmatter,
    // Use body.trim() for systemPrompt, or empty string if body is empty
    systemPrompt: body.trim() || frontmatter.systemPrompt || '',
  };

  // Add source path if provided
  if (filePath) {
    agentDef.sourcePath = filePath;
  }

  return [agentDef];
}

/**
 * Load all agent definitions from a directory
 *
 * @param dir - Directory path to load from
 * @returns AgentLoadResult with agents and errors
 */
export async function loadAgentsFromDirectory(
  dir: string,
): Promise<AgentLoadResult> {
  const result: AgentLoadResult = {
    agents: [],
    errors: [],
  };

  let dirEntries: Dirent[];
  try {
    dirEntries = await fs.readdir(dir, { withFileTypes: true });
  } catch (error) {
    // If directory doesn't exist, just return empty
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return result;
    }
    result.errors.push(
      new AgentLoadError(
        dir,
        `Could not list directory: ${(error as Error).message}`,
      ),
    );
    return result;
  }

  // Filter for .md files that don't start with underscore
  const files = dirEntries.filter(
    (entry) =>
      entry.isFile() &&
      !entry.name.startsWith('_') &&
      entry.name.endsWith('.md'),
  );

  for (const entry of files) {
    const filePath = path.join(dir, entry.name);
    try {
      const content = await fs.readFile(filePath, 'utf-8');
      const agentDefs = await parseAgentMarkdown(content, filePath);
      for (const def of agentDefs) {
        def.sourcePath = filePath;
        result.agents.push(def);
      }
    } catch (error) {
      if (error instanceof AgentLoadError) {
        result.errors.push(error);
      } else {
        result.errors.push(
          new AgentLoadError(
            filePath,
            `Unexpected error: ${(error as Error).message}`,
          ),
        );
      }
    }
  }

  return result;
}

/**
 * Load all agents from all locations and merge by precedence
 *
 * Precedence (highest to lowest):
 * 1. Config file agents
 * 2. Project-level agents (.agent-core/agents/)
 * 3. User-level agents (~/.agent-core/agents/)
 *
 * @param options - Options specifying directories and config agents
 * @returns AgentLoadResult with merged agents and all errors
 */
export async function loadAllAgents(
  options: LoadAllAgentsOptions,
): Promise<AgentLoadResult> {
  const result: AgentLoadResult = {
    agents: [],
    errors: [],
  };

  const agentMap = new Map<string, AgentDefinition>();

  // Load from user-level directory (lowest precedence)
  if (options.userAgentsDir) {
    const userResult = await loadAgentsFromDirectory(options.userAgentsDir);
    result.errors.push(...userResult.errors);
    for (const agent of userResult.agents) {
      agentMap.set(agent.name, agent);
    }
  }

  // Load from project-level directory (medium precedence)
  if (options.projectAgentsDir) {
    const projectResult = await loadAgentsFromDirectory(options.projectAgentsDir);
    result.errors.push(...projectResult.errors);
    for (const agent of projectResult.agents) {
      agentMap.set(agent.name, agent); // Override user-level
    }
  }

  // Apply config agents (highest precedence)
  if (options.configAgents) {
    for (const agent of options.configAgents) {
      agentMap.set(agent.name, agent); // Override file-based
    }
  }

  result.agents = Array.from(agentMap.values());

  // Log errors but don't throw
  for (const error of result.errors) {
    getLogger().warn(`Agent load error: ${error.message}`);
  }

  return result;
}

/**
 * Get a specific agent by name
 *
 * @param name - Agent name to look up
 * @param options - Options specifying directories and config agents
 * @returns Agent definition or undefined if not found
 */
export async function getAgent(
  name: string,
  options: GetAgentOptions,
): Promise<AgentDefinition | undefined> {
  const result = await loadAllAgents(options);
  return result.agents.find((agent) => agent.name === name);
}

/**
 * Apply agent configuration overrides to base configuration
 *
 * @param agent - Agent definition with overrides
 * @param baseConfig - Base configuration to apply overrides to
 * @returns Configuration with agent overrides applied
 */
export function applyAgentConfig(
  agent: AgentDefinition,
  baseConfig: ApplyAgentConfigOptions,
): AppliedAgentConfig {
  const result: AppliedAgentConfig = {
    model: agent.model ?? baseConfig.model,
    temperature: agent.temperature ?? baseConfig.temperature,
    maxTurns: agent.maxTurns ?? baseConfig.maxTurns,
    timeoutMinutes: agent.timeoutMinutes ?? baseConfig.timeoutMinutes,
    systemPrompt: agent.systemPrompt,
  };

  // Apply tool filtering
  if (agent.tools && baseConfig.tools) {
    result.tools = baseConfig.tools.filter((toolName) => {
      // Only include tools explicitly enabled in agent config
      return agent.tools![toolName] === true;
    });
  } else if (baseConfig.tools) {
    result.tools = baseConfig.tools;
  }

  return result;
}
