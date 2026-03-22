/**
 * Agent module -- pure data container for agent configuration.
 *
 * An "agent" is now just a validated AgentConfig object.  It holds:
 *   - name, instructions, model
 *   - tool definitions
 *
 * There is no SDK class wrapping.  The actual execution loop lives in
 * runner.ts and drives the LLMProvider directly.
 */
import type { z } from 'zod';
import type { AgentConfig, ToolDefinition, ToolResultInput } from './types';
import { DEFAULT_MODEL } from './client';

// ---------------------------------------------------------------------------
// Agent type
// ---------------------------------------------------------------------------

/**
 * An Agent is simply a frozen AgentConfig with defaults applied.
 * This is the object you pass to runAgent / runAgentStream.
 */
export type Agent = Readonly<Required<Pick<AgentConfig, 'name' | 'instructions' | 'model'>> & {
  tools: ToolDefinition[];
}>;

// ---------------------------------------------------------------------------
// Agent registry
// ---------------------------------------------------------------------------

const agentRegistry = new Map<string, Agent>();

/**
 * Create (or retrieve a cached) agent from configuration.
 *
 * Applies defaults (model, empty tools array) and freezes the result.
 */
export function createAgent(config: AgentConfig): Agent {
  // Return cached if exists
  const existing = agentRegistry.get(config.name);
  if (existing) return existing;

  const agent: Agent = Object.freeze({
    name: config.name,
    instructions: config.instructions,
    model: config.model || DEFAULT_MODEL,
    tools: config.tools ?? [],
  });

  agentRegistry.set(config.name, agent);
  return agent;
}

/**
 * Get an agent by name from the registry.
 */
export function getAgent(name: string): Agent | undefined {
  return agentRegistry.get(name);
}

/**
 * Check if an agent exists in the registry.
 */
export function hasAgent(name: string): boolean {
  return agentRegistry.has(name);
}

/**
 * Remove an agent from the registry.
 */
export function unregisterAgent(name: string): void {
  agentRegistry.delete(name);
}

/**
 * Clear the entire agent registry.
 */
export function clearAgents(): void {
  agentRegistry.clear();
}

// ---------------------------------------------------------------------------
// Helper
// ---------------------------------------------------------------------------

/**
 * Convenience: define a ToolDefinition inline.
 */
export function defineTool<T extends z.ZodTypeAny>(
  name: string,
  description: string,
  parameters: T,
  execute: (args: z.infer<T>) => Promise<ToolResultInput> | ToolResultInput,
): ToolDefinition {
  return {
    name,
    description,
    parameters,
    execute: execute as (args: Record<string, unknown>) => Promise<ToolResultInput> | ToolResultInput,
  };
}
