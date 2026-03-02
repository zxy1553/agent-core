import { Agent, tool as sdkTool } from '@openai/agents';
import type { z } from 'zod';
import type { AgentConfig, ToolDefinition } from './types';
import { DEFAULT_MODEL } from './client';

/**
 * Check if a tool is already an SDK FunctionTool instance (created by tool())
 */
function isSDKTool(t: unknown): boolean {
  return (
    typeof t === 'object' &&
    t !== null &&
    'type' in t &&
    'name' in t &&
    'invoke' in t &&
    typeof (t as Record<string, unknown>).invoke === 'function'
  );
}

/**
 * Convert tool definitions to SDK tools.
 * If a tool is already an SDK FunctionTool (e.g. created via tool()), pass it through.
 * If it's a plain ToolDefinition, wrap it with sdkTool().
 */
function convertToSDKTools(toolDefinitions: (ToolDefinition | unknown)[]): any[] {
  return toolDefinitions.map((definition) => {
    // Already an SDK tool — pass through
    if (isSDKTool(definition)) {
      return definition;
    }

    // Plain ToolDefinition — wrap with sdkTool()
    const def = definition as ToolDefinition;
    return sdkTool({
      name: def.name,
      description: def.description,
      parameters: def.parameters as any,
      execute: def.execute as any,
    });
  });
}

/**
 * Agent state manager for tracking agent lifecycle
 */
export class AgentStateManager {
  private static instance: AgentStateManager;
  private agents: Map<string, Agent> = new Map();

  private constructor() {}

  static getInstance(): AgentStateManager {
    if (!AgentStateManager.instance) {
      AgentStateManager.instance = new AgentStateManager();
    }
    return AgentStateManager.instance;
  }

  /**
   * Register an agent
   */
  registerAgent(name: string, agent: Agent): void {
    this.agents.set(name, agent);
  }

  /**
   * Get an agent by name
   */
  getAgent(name: string): Agent | undefined {
    return this.agents.get(name);
  }

  /**
   * Check if agent exists
   */
  hasAgent(name: string): boolean {
    return this.agents.has(name);
  }

  /**
   * Unregister an agent
   */
  unregisterAgent(name: string): void {
    this.agents.delete(name);
  }

  /**
   * Clear all agents
   */
  clear(): void {
    this.agents.clear();
  }
}

/**
 * Create an agent from configuration
 */
export function createAgent(config: AgentConfig): Agent {
  const manager = AgentStateManager.getInstance();

  // Check if agent already exists
  if (manager.hasAgent(config.name)) {
    const existingAgent = manager.getAgent(config.name);
    if (existingAgent) {
      return existingAgent;
    }
  }

  // Convert tools
  const sdkTools: any[] = config.tools ? convertToSDKTools(config.tools) : [];

  // Create the agent
  const agent = new Agent({
    name: config.name,
    instructions: config.instructions,
    model: config.model || DEFAULT_MODEL,
    tools: sdkTools,
  } as any);

  // Register the agent
  manager.registerAgent(config.name, agent);

  return agent;
}

/**
 * Define a tool
 */
export function defineTool<T extends z.ZodSchema>(
  name: string,
  description: string,
  parameters: T,
  execute: (args: z.infer<T>) => Promise<unknown> | unknown
): ToolDefinition {
  return {
    name,
    description,
    parameters,
    execute: execute as (args: Record<string, unknown>) => Promise<unknown> | unknown,
  };
}

/**
 * Export AgentStateManager instance getter
 */
export function getAgentStateManager(): AgentStateManager {
  return AgentStateManager.getInstance();
}
