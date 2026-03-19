/**
 * TIMI API LLM Provider.
 *
 * TIMI exposes an OpenAI Responses API compatible endpoint.
 * This provider:
 * 1. Converts LLMRequest -> TIMI Responses API wire format
 * 2. Sends the request via HttpClient
 * 3. Normalizes the response back to LLMResponse / LLMStreamEvent
 *
 * All known TIMI-specific quirks (null usage details, missing output items,
 * non-standard finish reasons) are absorbed here.
 */

import { HttpClient } from '../../http/HttpClient';
import { NodeFetchTransport } from '../../http/transports/NodeFetchTransport';
import type { SSEEvent } from '../../http/types';
import type {
  LLMProvider,
  LLMProviderConfig,
  LLMRequest,
  LLMResponse,
  LLMStreamEvent,
  LLMMessage,
  LLMToolCall,
  LLMToolDefinition,
  LLMUsage,
  FinishReason,
} from '../types';
import {
  deepCleanNulls,
  normalizeFinishReason,
  normalizeUsage,
  extractContentFromOutput,
  normalizeToolCalls,
} from '../normalizer';

// ---------------------------------------------------------------------------
// TIMI wire format types (Responses API style)
// ---------------------------------------------------------------------------

interface TIMIResponsesRequest {
  model: string;
  instructions?: string;
  input: TIMIInputItem[];
  tools?: TIMIToolDefinition[];
  tool_choice?: string | { type: string; name?: string };
  max_output_tokens?: number;
  temperature?: number;
  top_p?: number;
  stop?: string[];
  stream?: boolean;
  previous_response_id?: string;
}

type TIMIInputItem =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string }
  | { role: 'system'; content: string }
  | { type: 'function_call'; call_id: string; name: string; arguments: string }
  | { type: 'function_call_output'; call_id: string; output: string };

interface TIMIToolDefinition {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Provider implementation
// ---------------------------------------------------------------------------

export class TIMIProvider implements LLMProvider {
  readonly name = 'timi';

  private readonly httpClient: HttpClient;
  private readonly model: string;

  constructor(config: LLMProviderConfig) {
    const transport = new NodeFetchTransport();
    this.httpClient = new HttpClient(transport, {
      baseURL: config.baseURL,
      defaultHeaders: {
        'Authorization': `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
        ...config.defaultHeaders,
      },
      timeout: config.timeout ?? 300_000,
      maxRetries: 2,
      retryDelay: 1000,
    });
    this.model = config.model;
  }

  // -----------------------------------------------------------------------
  // complete (non-streaming)
  // -----------------------------------------------------------------------

  async complete(request: LLMRequest): Promise<LLMResponse> {
    const wireRequest = this.buildRequest(request, false);
    const response = await this.httpClient.post<Record<string, unknown>>(
      '/responses',
      wireRequest,
      { signal: request.signal },
    );

    return this.normalizeResponse(response.data, request);
  }

  // -----------------------------------------------------------------------
  // stream
  // -----------------------------------------------------------------------

  async *stream(request: LLMRequest): AsyncIterable<LLMStreamEvent> {
    const wireRequest = this.buildRequest(request, true);
    const sseStream = await this.httpClient.postStream(
      '/responses',
      wireRequest,
      { signal: request.signal },
    );

    let responseId = '';
    let finishReason: FinishReason = 'stop';
    let usage: LLMUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

    // Accumulate tool calls by index
    const toolCallAccumulator = new Map<number, {
      id: string;
      name: string;
      arguments: string;
    }>();

    for await (const sseEvent of sseStream) {
      const events = this.parseSSEEvent(sseEvent, toolCallAccumulator);

      for (const event of events) {
        // Capture metadata for the final 'done' event
        if (event.responseId) responseId = event.responseId;
        if (event.finishReason) finishReason = event.finishReason;
        if (event.usage) usage = event.usage;

        yield event;
      }
    }

    // Always emit a final 'done' event
    yield {
      type: 'done',
      finishReason,
      usage,
      responseId,
    };
  }

  // -----------------------------------------------------------------------
  // Request building
  // -----------------------------------------------------------------------

  private buildRequest(request: LLMRequest, stream: boolean): TIMIResponsesRequest {
    const wireRequest: TIMIResponsesRequest = {
      model: request.model || this.model,
      input: this.convertMessages(request.messages),
      stream,
    };

    if (request.instructions) {
      wireRequest.instructions = request.instructions;
    }

    if (request.tools && request.tools.length > 0) {
      wireRequest.tools = request.tools.map(this.convertToolDefinition);
    }

    if (request.toolChoice !== undefined) {
      wireRequest.tool_choice = this.convertToolChoice(request.toolChoice);
    }

    if (request.maxOutputTokens !== undefined) {
      wireRequest.max_output_tokens = request.maxOutputTokens;
    }

    if (request.temperature !== undefined) {
      wireRequest.temperature = request.temperature;
    }

    if (request.topP !== undefined) {
      wireRequest.top_p = request.topP;
    }

    if (request.stop !== undefined) {
      wireRequest.stop = request.stop;
    }

    if (request.previousResponseId) {
      wireRequest.previous_response_id = request.previousResponseId;
    }

    return wireRequest;
  }

  /**
   * Convert unified messages to TIMI Responses API input format.
   *
   * The Responses API uses a flat input array where tool calls and
   * tool results are top-level items (not nested inside messages).
   */
  private convertMessages(messages: LLMMessage[]): TIMIInputItem[] {
    const items: TIMIInputItem[] = [];

    for (const msg of messages) {
      if (msg.role === 'tool') {
        // Tool result -> function_call_output
        items.push({
          type: 'function_call_output',
          call_id: msg.toolCallId ?? '',
          output: typeof msg.content === 'string'
            ? msg.content
            : JSON.stringify(msg.content),
        });
      } else if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
        // Assistant message with tool calls: emit the text (if any) then each call
        const textContent = typeof msg.content === 'string' ? msg.content : '';
        if (textContent) {
          items.push({ role: 'assistant', content: textContent });
        }
        for (const tc of msg.toolCalls) {
          items.push({
            type: 'function_call',
            call_id: tc.id,
            name: tc.function.name,
            arguments: tc.function.arguments,
          });
        }
      } else {
        // Regular message
        const content = typeof msg.content === 'string'
          ? msg.content
          : msg.content.map(p => p.text ?? '').join('');

        items.push({
          role: msg.role as 'user' | 'assistant' | 'system',
          content,
        });
      }
    }

    return items;
  }

  private convertToolDefinition(tool: LLMToolDefinition): TIMIToolDefinition {
    return {
      type: 'function',
      name: tool.function.name,
      description: tool.function.description,
      parameters: tool.function.parameters,
    };
  }

  private convertToolChoice(
    choice: LLMRequest['toolChoice'],
  ): string | { type: string; name?: string } {
    if (typeof choice === 'string') return choice;
    if (choice && typeof choice === 'object') {
      return { type: 'function', name: choice.function.name };
    }
    return 'auto';
  }

  // -----------------------------------------------------------------------
  // Response normalization
  // -----------------------------------------------------------------------

  private normalizeResponse(
    raw: Record<string, unknown>,
    _request: LLMRequest,
  ): LLMResponse {
    // Clean null values throughout the response
    const cleaned = deepCleanNulls(raw);

    const id = String(cleaned.id ?? '');
    const model = String(cleaned.model ?? _request.model);

    // Extract content from Responses API output
    const { content, toolCalls, finishReason: extractedFinishReason } =
      extractContentFromOutput(cleaned.output as unknown[]);

    // Prefer the status field for finish reason (Responses API uses "status")
    const finishReason = cleaned.status
      ? normalizeFinishReason(String(cleaned.status))
      : extractedFinishReason;

    const usage = normalizeUsage(cleaned.usage as Record<string, unknown>);

    // Build the assistant message for conversation continuity
    const message: LLMMessage = {
      role: 'assistant',
      content,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    };

    return {
      id,
      model,
      content,
      toolCalls,
      finishReason,
      usage,
      message,
      rawResponse: raw,
    };
  }

  // -----------------------------------------------------------------------
  // SSE event parsing
  // -----------------------------------------------------------------------

  private parseSSEEvent(
    sseEvent: SSEEvent,
    toolCallAccumulator: Map<number, { id: string; name: string; arguments: string }>,
  ): LLMStreamEvent[] {
    const events: LLMStreamEvent[] = [];

    let data: Record<string, unknown>;
    try {
      data = JSON.parse(sseEvent.data);
    } catch {
      // Non-JSON SSE event (e.g. heartbeat) -- skip
      return events;
    }

    const eventType = String(data.type ?? sseEvent.event ?? '');

    switch (eventType) {
      // --- Text content ---
      case 'response.output_text.delta': {
        const delta = String((data as { delta?: string }).delta ?? '');
        if (delta) {
          events.push({ type: 'content_delta', contentDelta: delta });
        }
        break;
      }

      case 'response.output_text.done': {
        events.push({ type: 'content_done' });
        break;
      }

      // --- Thinking / reasoning ---
      case 'response.reasoning.delta':
      case 'response.reasoning_summary_text.delta': {
        const delta = String((data as { delta?: string }).delta ?? '');
        if (delta) {
          events.push({ type: 'thinking_delta', thinkingDelta: delta });
        }
        break;
      }

      case 'response.reasoning.done':
      case 'response.reasoning_summary_text.done': {
        events.push({ type: 'thinking_done' });
        break;
      }

      // --- Function calls ---
      case 'response.function_call_arguments.delta': {
        const index = Number(data.output_index ?? data.item_index ?? 0);
        const delta = String((data as { delta?: string }).delta ?? '');
        const callId = String(data.call_id ?? data.item_id ?? '');
        const name = String(data.name ?? '');

        // Update accumulator
        if (!toolCallAccumulator.has(index)) {
          toolCallAccumulator.set(index, { id: callId, name, arguments: '' });
        }
        const acc = toolCallAccumulator.get(index)!;
        if (callId && !acc.id) acc.id = callId;
        if (name && !acc.name) acc.name = name;
        acc.arguments += delta;

        events.push({
          type: 'tool_call_delta',
          toolCallDelta: {
            index,
            id: acc.id || undefined,
            function: {
              name: acc.name || undefined,
              arguments: delta,
            },
          },
        });
        break;
      }

      case 'response.function_call_arguments.done': {
        const index = Number(data.output_index ?? data.item_index ?? 0);
        const acc = toolCallAccumulator.get(index);
        if (acc) {
          events.push({
            type: 'tool_call_done',
            toolCall: {
              id: acc.id,
              type: 'function',
              function: {
                name: acc.name,
                arguments: acc.arguments,
              },
            },
          });
          toolCallAccumulator.delete(index);
        }
        break;
      }

      // --- Response lifecycle ---
      case 'response.created': {
        const respObj = (data.response ?? {}) as Record<string, unknown>;
        const _createdId = String(respObj.id ?? data.id ?? '');
        // We just note the ID; no event emitted to consumer yet
        break;
      }

      case 'response.completed':
      case 'response.done': {
        const response = (data.response ?? data) as Record<string, unknown>;
        const responseId = String(response.id ?? '');
        const status = String(response.status ?? '');
        const usage = normalizeUsage(response.usage as Record<string, unknown>);
        const finishReason = normalizeFinishReason(status);

        events.push({
          type: 'done',
          responseId,
          finishReason,
          usage,
        });
        break;
      }

      // --- Error ---
      case 'error': {
        const errorMsg = String(
          (data as { error?: { message?: string } }).error?.message ??
          (data as { message?: string }).message ??
          'Unknown stream error',
        );
        events.push({ type: 'error', error: errorMsg });
        break;
      }

      // Unknown event types are silently ignored
      default:
        break;
    }

    return events;
  }
}
