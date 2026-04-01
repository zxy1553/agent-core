import type { Span } from '@opentelemetry/api';
import type {
  LLMProvider,
  LLMRequest,
  LLMResponse,
  LLMToolCall,
} from './llm';
import type { AgentStreamEvent } from './types';
import { AgentStreamEventType } from './types';
import {
  validateWorkflowCompletion,
  validateCommandObedience,
  buildRecoveryMessage,
  type WorkflowViolation,
  type WorkflowState,
  type UserIntentFlags,
} from './workflow';
import { getLogger } from './logger';

function log() { return getLogger().child('TurnLoop'); }

export interface TurnRuntimeState {
  turnIndex: number;
  status: 'running' | 'awaiting_tools' | 'completed' | 'failed' | 'interrupted';
  toolRoundTrips: number;
  lastAssistantMode: 'message' | 'tool_calls' | 'empty';
  completionCandidate: boolean;
}

export interface StreamTurnResult {
  content: string;
  toolCalls: LLMToolCall[];
  responseId: string;
  usage: { inputTokens: number; outputTokens: number; totalTokens: number };
}

export interface ExecutedTurnResult {
  content: string;
  toolCalls: LLMToolCall[];
  responseId: string;
  usage: { inputTokens: number; outputTokens: number; totalTokens: number };
}

export interface ExecuteProviderTurnParams {
  provider: LLMProvider;
  request: LLMRequest;
  stream: boolean;
  emitEvent: (event: AgentStreamEvent) => void;
  ensureToolCallId: (
    toolCall: LLMToolCall,
    index: number,
    usedIds: Set<string>,
    responseId?: string,
  ) => LLMToolCall;
}

export interface CompletionDecision {
  status: 'accept' | 'recovery' | 'failure';
  violation?: WorkflowViolation;
  recoveryMessage?: string;
}

export function createInitialTurnRuntimeState(): TurnRuntimeState {
  return {
    turnIndex: 0,
    status: 'running',
    toolRoundTrips: 0,
    lastAssistantMode: 'empty',
    completionCandidate: false,
  };
}

export function advanceTurnRuntimeState(
  state: TurnRuntimeState,
  input: {
    turnIndex: number;
    toolCalls: LLMToolCall[];
    content: string;
  },
): TurnRuntimeState {
  const hasToolCalls = input.toolCalls.length > 0;
  const hasContent = input.content.trim().length > 0;

  return {
    turnIndex: input.turnIndex,
    status: hasToolCalls ? 'awaiting_tools' : 'completed',
    toolRoundTrips: state.toolRoundTrips + (hasToolCalls ? 1 : 0),
    lastAssistantMode: hasToolCalls ? 'tool_calls' : hasContent ? 'message' : 'empty',
    completionCandidate: !hasToolCalls,
  };
}

export async function executeStreamTurn(
  provider: LLMProvider,
  request: LLMRequest,
  emitEvent: (event: AgentStreamEvent) => void,
  ensureToolCallId: (
    toolCall: LLMToolCall,
    index: number,
    usedIds: Set<string>,
    responseId?: string,
  ) => LLMToolCall,
): Promise<StreamTurnResult> {
  let turnContent = '';
  const turnToolCalls: LLMToolCall[] = [];
  let responseId = '';
  let turnUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  const partialToolCalls = new Map<number, { id: string; name: string; arguments: string }>();
  let eventCount = 0;
  const usedToolCallIds = new Set<string>();

  for await (const event of provider.stream(request)) {
    eventCount += 1;
    log().debug(`Stream event #${eventCount}: type=${event.type}`, {
      hasContentDelta: !!event.contentDelta,
      hasToolCall: !!event.toolCall,
      hasToolCallDelta: !!event.toolCallDelta,
    });

    switch (event.type) {
      case 'content_delta':
        if (event.contentDelta) {
          turnContent += event.contentDelta;
          emitEvent({
            type: AgentStreamEventType.text_delta,
            content: event.contentDelta,
            message: event.contentDelta,
          });
        }
        break;

      case 'content_done':
        emitEvent({
          type: AgentStreamEventType.text_done,
          message: 'Text output completed',
        });
        break;

      case 'thinking_delta':
        if (event.thinkingDelta) {
          emitEvent({
            type: AgentStreamEventType.thinking,
            content: event.thinkingDelta,
            message: event.thinkingDelta,
          });
        }
        break;

      case 'tool_call_delta': {
        if (!event.toolCallDelta) break;
        const idx = event.toolCallDelta.index;
        let partial = partialToolCalls.get(idx);
        if (!partial) {
          partial = { id: '', name: '', arguments: '' };
          partialToolCalls.set(idx, partial);
        }
        if (event.toolCallDelta.id) partial.id = event.toolCallDelta.id;
        if (event.toolCallDelta.function?.name) {
          partial.name = event.toolCallDelta.function.name;
        }
        if (event.toolCallDelta.function?.arguments) {
          partial.arguments += event.toolCallDelta.function.arguments;
        }
        break;
      }

      case 'tool_call_done':
        if (event.toolCall) {
          const normalizedToolCall = ensureToolCallId(
            event.toolCall,
            turnToolCalls.length,
            usedToolCallIds,
            responseId,
          );
          turnToolCalls.push(normalizedToolCall);
          emitEvent({
            type: AgentStreamEventType.tool_call,
            message: `Calling tool: ${normalizedToolCall.function.name}`,
            data: {
              toolName: normalizedToolCall.function.name,
              args: normalizedToolCall.function.arguments,
              callId: normalizedToolCall.id,
            },
          });
        }
        break;

      case 'done':
        if (event.responseId) responseId = event.responseId;
        if (event.usage) turnUsage = event.usage;
        if (turnToolCalls.length === 0 && partialToolCalls.size > 0) {
          let partialIndex = 0;
          for (const [, partial] of partialToolCalls) {
            if (!partial.name) continue;
            turnToolCalls.push(ensureToolCallId({
              id: partial.id,
              type: 'function',
              function: {
                name: partial.name,
                arguments: partial.arguments,
              },
            }, partialIndex, usedToolCallIds, responseId));
            partialIndex += 1;
          }
        }
        break;

      case 'error':
        emitEvent({
          type: AgentStreamEventType.error,
          message: event.error || 'Unknown streaming error',
        });
        break;
    }
  }

  log().debug('Stream turn finished', {
    eventCount,
    contentLength: turnContent.length,
    toolCallCount: turnToolCalls.length,
    responseId,
  });

  if (eventCount > 0 && turnContent.length === 0 && turnToolCalls.length === 0) {
    log().warn('Stream turn received events but produced no content and no tool calls', {
      eventCount,
      responseId,
    });
  }

  return { content: turnContent, toolCalls: turnToolCalls, responseId, usage: turnUsage };
}

export async function executeProviderTurn(
  params: ExecuteProviderTurnParams,
): Promise<ExecutedTurnResult> {
  const { provider, request, stream, emitEvent, ensureToolCallId } = params;
  if (stream) {
    return executeStreamTurn(provider, request, emitEvent, ensureToolCallId);
  }

  const response: LLMResponse = await provider.complete(request);
  const usedToolCallIds = new Set<string>();
  const toolCalls = response.toolCalls.map((call, index) =>
    ensureToolCallId(call, index, usedToolCallIds, response.id || ''),
  );

  return {
    content: response.content,
    toolCalls,
    responseId: response.id || '',
    usage: response.usage,
  };
}

export async function finalizeLLMSpan(
  llmSpan: Span | null,
  turnUsage: { inputTokens: number; outputTokens: number; totalTokens: number },
  turnToolCalls: LLMToolCall[],
  telemetryRecorder?: (latencyMs: number) => void,
  llmStartMs?: number,
): Promise<void> {
  if (!llmSpan) return;
  llmSpan.setAttribute('gen_ai.usage.input_tokens', turnUsage.inputTokens);
  llmSpan.setAttribute('gen_ai.usage.output_tokens', turnUsage.outputTokens);
  llmSpan.setAttribute(
    'gen_ai.response.finish_reason',
    turnToolCalls.length > 0 ? 'tool_calls' : 'stop',
  );
  llmSpan.end();
  if (telemetryRecorder && typeof llmStartMs === 'number') {
    telemetryRecorder(Date.now() - llmStartMs);
  }
}

export async function failLLMSpan(llmSpan: Span | null, turnError: unknown): Promise<void> {
  if (!llmSpan) return;
  const { SpanStatusCode } = await import('@opentelemetry/api');
  llmSpan.setStatus({
    code: SpanStatusCode.ERROR,
    message: turnError instanceof Error ? turnError.message : String(turnError),
  });
  llmSpan.end();
}

export function evaluateCompletion(
  workflowIntent: UserIntentFlags,
  workflowState: WorkflowState,
): CompletionDecision {
  const obedienceViolation = validateCommandObedience(workflowIntent, workflowState);
  const workflowViolation = validateWorkflowCompletion(workflowState);
  const violation = obedienceViolation || workflowViolation;

  if (!violation) {
    return { status: 'accept' };
  }

  if (!workflowState.recoveryTurnUsed) {
    return {
      status: 'recovery',
      violation,
      recoveryMessage: buildRecoveryMessage(violation),
    };
  }

  return { status: 'failure', violation };
}
