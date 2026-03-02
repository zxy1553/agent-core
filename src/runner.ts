import { run, Runner, RunToolCallItem, RunToolCallOutputItem } from '@openai/agents';
import type { Agent, RunItem } from '@openai/agents';
import {
  AgentStreamEventType,
  type AgentRunResult,
  type AgentStreamEvent,
  type RunOptions,
  type ToolCallRecord,
} from './types';
import { ensureClientInitialized } from './client';
import { formatError } from './utils';

/**
 * Default run options
 */
export const DEFAULT_RUN_OPTIONS = {
  maxTurns: 10,
};

/**
 * Check if error indicates model not found
 */
function isModelNotFoundError(error: unknown): boolean {
  if (error instanceof Error) {
    const msg = error.message.toLowerCase();
    return msg.includes('model not found') ||
           msg.includes('model does not exist') ||
           msg.includes('invalid model');
  }
  return false;
}

/**
 * Check if error is retryable (network/server errors)
 */
function isRetryableError(error: unknown): boolean {
  if (error instanceof Error) {
    const msg = error.message.toLowerCase();
    return msg.includes('timeout') ||
           msg.includes('econnreset') ||
           msg.includes('econnrefused') ||
           msg.includes('socket hang up') ||
           msg.includes('500') ||
           msg.includes('502') ||
           msg.includes('503') ||
           msg.includes('429');
  }
  return false;
}

// ============================================================================
// Tool call extraction helpers
// ============================================================================

function getToolName(rawItem: unknown): string {
  if (rawItem && typeof rawItem === 'object' && 'name' in rawItem) {
    return String((rawItem as { name: unknown }).name);
  }
  return 'unknown';
}

function getCallId(rawItem: unknown): string {
  if (rawItem && typeof rawItem === 'object') {
    const item = rawItem as { callId?: unknown; id?: unknown };
    if (item.callId) return String(item.callId);
    if (item.id) return String(item.id);
  }
  return `call_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

function getToolArguments(rawItem: unknown): unknown {
  if (rawItem && typeof rawItem === 'object' && 'arguments' in rawItem) {
    const args = (rawItem as { arguments: unknown }).arguments;
    if (typeof args === 'string') {
      try { return JSON.parse(args); } catch { return args; }
    }
    return args;
  }
  return {};
}

function outputToString(output: unknown): string {
  if (output === undefined || output === null) return '';
  if (typeof output === 'string') return output;
  if (typeof output === 'object') {
    const obj = output as Record<string, unknown>;
    if (obj.type === 'text' && typeof obj.text === 'string') return obj.text;
    return JSON.stringify(output);
  }
  return String(output);
}

/**
 * Extract tool call records from SDK run items
 */
function extractToolCallRecords(items: RunItem[]): ToolCallRecord[] {
  const records: ToolCallRecord[] = [];
  const toolCallMap = new Map<string, { toolName: string; args: unknown; timestamp: number }>();

  for (const item of items) {
    if (item instanceof RunToolCallItem) {
      const rawItem = item.rawItem;
      const callId = getCallId(rawItem);
      toolCallMap.set(callId, {
        toolName: getToolName(rawItem),
        args: getToolArguments(rawItem),
        timestamp: Date.now(),
      });
    }

    if (item instanceof RunToolCallOutputItem) {
      const outputValue = item.output;
      const rawItem = item.rawItem;
      const callId = getCallId(rawItem);
      const callInfo = toolCallMap.get(callId);

      if (callInfo) {
        records.push({
          toolName: callInfo.toolName,
          args: callInfo.args,
          result: outputToString(outputValue),
          timestamp: callInfo.timestamp,
        });
      } else {
        const toolName = getToolName(rawItem);
        records.push({
          toolName: toolName !== 'unknown' ? toolName : 'unknown_tool',
          args: {},
          result: outputToString(outputValue),
          timestamp: Date.now(),
        });
      }
    }
  }

  return records;
}

// ============================================================================
// runAgent - non-streaming
// ============================================================================

/**
 * Run an agent with full support for tools, multi-turn, model override, retry
 */
export async function runAgent<TContext = unknown>(
  agent: Agent,
  input: string,
  options?: RunOptions<TContext>
): Promise<AgentRunResult> {
  ensureClientInitialized();

  const {
    maxTurns = DEFAULT_RUN_OPTIONS.maxTurns,
    model,
    signal,
    previousResponseId,
    onProgress,
  } = options || {};

  const maxRetries = 2;
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      if (signal?.aborted) {
        return {
          success: false,
          output: '',
          error: new Error('Agent run was aborted'),
          toolCalls: [],
        };
      }

      if (attempt > 0) {
        const msg = `Retrying agent run (attempt ${attempt + 1}/${maxRetries + 1})...`;
        console.log(`[AgentCore:Runner] ${msg}`);
        onProgress?.(msg);
      }

      console.log(`[AgentCore:Runner] Input: "${input.substring(0, 100)}${input.length > 100 ? '...' : ''}"`);
      if (previousResponseId) {
        console.log(`[AgentCore:Runner] Continuing conversation: ${previousResponseId}`);
      }

      const runOptions: Record<string, unknown> = {
        maxTurns,
        signal,
        previousResponseId,
      };
      if (options?.context !== undefined) {
        runOptions.context = options.context;
      }

      let result;
      if (model) {
        console.log(`[AgentCore:Runner] Using Runner with model override: ${model}`);
        const runner = new Runner({ model });
        result = await runner.run(agent, input, runOptions);
      } else {
        result = await run(agent, input, runOptions);
      }

      // Extract tool call records
      const toolCalls = extractToolCallRecords(result.newItems || []);

      // Get final output
      const finalOutput = result.finalOutput;
      const outputText = typeof finalOutput === 'string'
        ? finalOutput
        : finalOutput != null
          ? JSON.stringify(finalOutput)
          : '';

      console.log(`[AgentCore:Runner] Completed. Tool calls: ${toolCalls.length}, lastResponseId: ${result.lastResponseId || 'none'}`);

      return {
        success: true,
        output: outputText,
        toolCalls,
        lastResponseId: result.lastResponseId,
      };
    } catch (error) {
      lastError = error;
      console.error(`[AgentCore:Runner] Error:`, error);

      // Model not found - fail immediately
      if (isModelNotFoundError(error)) {
        const modelName = model || 'default';
        return {
          success: false,
          output: '',
          error: new Error(`Model "${modelName}" not found or no access.`),
          toolCalls: [],
        };
      }

      // Handle MaxTurnsExceededError / ModelBehaviorError - extract partial results
      const errorName = error instanceof Error ? error.name : '';
      const errorMsg = error instanceof Error ? error.message : String(error);
      const isMaxTurns = errorName === 'MaxTurnsExceededError' || errorMsg.includes('Max turns');
      const isModelBehavior = errorName === 'ModelBehaviorError' || errorMsg.includes('did not produce a final response');

      if (isMaxTurns || isModelBehavior) {
        console.log(`[AgentCore:Runner] ${errorName}: extracting partial results`);
        const errorObj = error as Error & { state?: any };
        const state = errorObj.state;
        let items: RunItem[] = [];
        let outputText = '';

        if (state) {
          items = state._generatedItems || state.generatedItems || [];
          if (state._modelResponses && Array.isArray(state._modelResponses)) {
            for (const resp of state._modelResponses) {
              if (resp?.output && Array.isArray(resp.output)) {
                for (const outputItem of resp.output) {
                  if (outputItem?.content && Array.isArray(outputItem.content)) {
                    for (const content of outputItem.content) {
                      if (content?.text) outputText += content.text;
                    }
                  }
                }
              }
            }
          }
        }

        const toolCalls = items.length > 0 ? extractToolCallRecords(items) : [];
        return {
          success: toolCalls.length > 0 || outputText.length > 0,
          output: outputText || `Agent completed with ${toolCalls.length} tool call(s) but hit ${errorName}.`,
          toolCalls,
          error: new Error(errorMsg),
        };
      }

      // Retry if retryable
      if (!isRetryableError(error) || attempt === maxRetries) break;

      const delay = Math.pow(2, attempt) * 1000;
      console.log(`[AgentCore:Runner] Waiting ${delay}ms before retry...`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }

  // Final error fallback
  return {
    success: false,
    output: '',
    error: lastError instanceof Error ? lastError : new Error(String(lastError)),
    toolCalls: [],
  };
}

// ============================================================================
// runAgentStream - streaming
// ============================================================================

/**
 * Run agent with streaming support
 */
export async function runAgentStream<TContext = unknown>(
  agent: Agent,
  input: string,
  options?: RunOptions<TContext>
): Promise<AgentRunResult> {
  ensureClientInitialized();

  const {
    maxTurns = DEFAULT_RUN_OPTIONS.maxTurns,
    model,
    signal,
    previousResponseId,
    onEvent,
    onProgress,
  } = options || {};

  const emitEvent = (event: AgentStreamEvent): void => {
    try { onEvent?.(event); } catch (err) {
      console.error('[AgentCore:Stream] Error in onEvent callback:', err);
    }
  };

  const toolCallMap = new Map<string, { toolName: string; args: unknown; timestamp: number }>();
  const toolCallRecords: ToolCallRecord[] = [];
  let fullText = '';

  try {
    if (signal?.aborted) {
      emitEvent({ type: AgentStreamEventType.error, message: 'Aborted' });
      emitEvent({ type: AgentStreamEventType.done, message: 'Stream ended (aborted)' });
      return { success: false, output: '', error: new Error('Aborted'), toolCalls: [] };
    }

    console.log(`[AgentCore:Stream] Starting streaming run`);
    onProgress?.('Starting streaming agent loop...');

    const runner = model ? new Runner({ model }) : new Runner();

    const streamResult = await runner.run(agent, input, {
      maxTurns,
      signal,
      stream: true,
      previousResponseId,
    });

    // Process streaming events
    const { RunRawModelStreamEvent, RunItemStreamEvent } = await import('@openai/agents');

    for await (const sdkEvent of streamResult) {
      if (sdkEvent instanceof RunRawModelStreamEvent) {
        const rawData = sdkEvent.data as Record<string, unknown>;
        const eventType = rawData.type as string | undefined;

        if (eventType === 'response.output_text.delta') {
          const delta = (rawData as { delta?: string }).delta ?? '';
          if (delta) {
            fullText += delta;
            emitEvent({ type: AgentStreamEventType.text_delta, content: delta, message: delta });
          }
        } else if (eventType === 'response.output_text.done') {
          emitEvent({ type: AgentStreamEventType.text_done, message: 'Text output completed' });
        } else if (eventType === 'response.reasoning.delta' || eventType === 'response.reasoning_summary_text.delta') {
          const delta = (rawData as { delta?: string }).delta ?? '';
          if (delta) {
            emitEvent({ type: AgentStreamEventType.thinking, content: delta, message: delta });
          }
        }
      } else if (sdkEvent instanceof RunItemStreamEvent) {
        const eventName = sdkEvent.name;
        const item = sdkEvent.item;

        if (eventName === 'tool_called') {
          const rawItem = item.rawItem;
          const toolName = getToolName(rawItem);
          const callId = getCallId(rawItem);
          const args = getToolArguments(rawItem);
          toolCallMap.set(callId, { toolName, args, timestamp: Date.now() });
          emitEvent({
            type: AgentStreamEventType.tool_call,
            message: `Calling tool: ${toolName}`,
            data: { toolName, args, callId },
          });
        } else if (eventName === 'tool_output') {
          if (item instanceof RunToolCallOutputItem) {
            const outputValue = item.output;
            const rawItem = item.rawItem;
            const callId = getCallId(rawItem);
            const callInfo = toolCallMap.get(callId);
            const resultStr = outputToString(outputValue);

            if (callInfo) {
              toolCallRecords.push({
                toolName: callInfo.toolName,
                args: callInfo.args,
                result: resultStr,
                timestamp: callInfo.timestamp,
              });
              emitEvent({
                type: AgentStreamEventType.tool_result,
                message: `Tool ${callInfo.toolName} returned result`,
                data: { toolName: callInfo.toolName, result: resultStr },
              });
            }
          }
        }
      }
    }

    await streamResult.completed;

    // Get final output
    const finalOutput = streamResult.finalOutput;
    const outputText = typeof finalOutput === 'string'
      ? finalOutput
      : finalOutput != null
        ? JSON.stringify(finalOutput)
        : fullText;

    const lastResponseId = streamResult.lastResponseId;

    emitEvent({
      type: AgentStreamEventType.done,
      message: 'Stream completed',
      data: { toolCallCount: toolCallRecords.length, lastResponseId },
    });

    return {
      success: true,
      output: outputText,
      toolCalls: toolCallRecords,
      lastResponseId,
    };
  } catch (error) {
    console.error(`[AgentCore:Stream] Error:`, error);
    const errorMsg = formatError(error);

    // Handle partial results from ModelBehaviorError / MaxTurnsExceededError
    const errorName = error instanceof Error ? error.name : '';
    const isPartial = errorName === 'ModelBehaviorError' || errorName === 'MaxTurnsExceededError';

    if (isPartial && (fullText.length > 0 || toolCallRecords.length > 0)) {
      emitEvent({ type: AgentStreamEventType.done, message: 'Stream completed with partial results' });
      return {
        success: true,
        output: fullText || `Agent completed with ${toolCallRecords.length} tool call(s).`,
        toolCalls: toolCallRecords,
      };
    }

    emitEvent({ type: AgentStreamEventType.error, message: errorMsg });
    emitEvent({ type: AgentStreamEventType.done, message: 'Stream ended with error' });
    return {
      success: false,
      output: '',
      error: error instanceof Error ? error : new Error(errorMsg),
      toolCalls: toolCallRecords,
    };
  }
}

// ============================================================================
// Helper exports
// ============================================================================

/**
 * Create standard run options
 */
export function createRunOptions<TContext>(
  overrides?: Partial<RunOptions<TContext>>
): RunOptions<TContext> {
  return {
    maxTurns: DEFAULT_RUN_OPTIONS.maxTurns,
    ...overrides,
  };
}

/**
 * Create a stream event
 */
export function createStreamEvent(
  type: AgentStreamEventType,
  data?: Partial<AgentStreamEvent>
): AgentStreamEvent {
  return {
    type,
    timestamp: Date.now(),
    ...data,
  };
}
