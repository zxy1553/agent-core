import { z } from 'zod';
import type { Agent, RunResult } from '@openai/agents';

/**
 * Tool definition type
 */
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: z.ZodSchema;
  execute: (args: Record<string, unknown>) => Promise<unknown> | unknown;
}

/**
 * Tool call record for tracking executed tool calls
 */
export interface ToolCallRecord {
  toolName: string;
  args: unknown;
  result: string;
  timestamp: number;
}

/**
 * Agent stream event types
 */
export enum AgentStreamEventType {
  thinking = 'thinking',
  text_delta = 'text_delta',
  text_done = 'text_done',
  tool_call = 'tool_call',
  tool_result = 'tool_result',
  turn_complete = 'turn_complete',
  agent_updated = 'agent_updated',
  error = 'error',
  web_search_call = 'web_search_call',
  done = 'done',
}

/**
 * Agent stream event
 */
export interface AgentStreamEvent {
  type: AgentStreamEventType;
  content?: string;
  message?: string;
  data?: unknown;
  toolCall?: {
    name: string;
    arguments: string;
  };
  toolResult?: unknown;
  error?: string;
  rawResponse?: unknown;
  timestamp?: number;
}

/**
 * Agent run result
 */
export interface AgentRunResult {
  success: boolean;
  output: string;
  toolCalls: ToolCallRecord[];
  lastResponseId?: string;
  error?: Error;
  rawResponse?: unknown;
}

/**
 * Agent configuration
 */
export interface AgentConfig {
  name: string;
  instructions: string;
  model?: string;
  tools?: (ToolDefinition | unknown)[];
  maxIterations?: number;
  outputSchema?: z.ZodSchema;
  enableWebSearch?: boolean;
}

/**
 * Agent run options
 */
export interface RunOptions<TContext = unknown> {
  context?: TContext;
  onEvent?: (event: AgentStreamEvent) => void;
  onProgress?: (message: string) => void;
  maxTurns?: number;
  model?: string;
  previousResponseId?: string;
  signal?: AbortSignal;
}

/**
 * Re-export SDK types for compatibility
 */
export type { Agent, RunResult };

/**
 * Client configuration
 */
export interface ClientConfig {
  apiKey: string;
  baseURL?: string;
  model?: string;
}
