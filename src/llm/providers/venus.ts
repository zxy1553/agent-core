/**
 * Venus API LLM Provider.
 *
 * Venus exposes an OpenAI Chat Completions API compatible endpoint.
 * This provider:
 * 1. Converts LLMRequest -> Chat Completions wire format
 * 2. Sends the request via HttpClient
 * 3. Normalizes the response back to LLMResponse / LLMStreamEvent
 *
 * Chat Completions API is the most widely supported format across
 * LLM providers, so this implementation can serve as a template
 * for future OpenAI-compatible backends.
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
  LLMToolDefinition,
  LLMUsage,
  FinishReason,
} from '../types';
import {
  deepCleanNulls,
  normalizeFinishReason,
  normalizeUsage,
  extractContentFromChoices,
} from '../normalizer';

// ---------------------------------------------------------------------------
// Chat Completions wire format types
// ---------------------------------------------------------------------------

interface ChatCompletionsRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ChatToolDefinition[];
  tool_choice?: string | { type: string; function?: { name: string } };
  max_tokens?: number;
  max_completion_tokens?: number;
  temperature?: number;
  top_p?: number;
  stop?: string[];
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
}

/** A single part inside a multipart content array (Chat Completions format). */
interface ChatContentPart {
  type: 'text' | 'image_url';
  text?: string;
  image_url?: { url: string; detail?: string };
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null | ChatContentPart[];
  name?: string;
  tool_calls?: ChatToolCall[];
  tool_call_id?: string;
}

interface ChatToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

interface ChatToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

// ---------------------------------------------------------------------------
// Provider implementation
// ---------------------------------------------------------------------------

export class VenusProvider implements LLMProvider {
  readonly name = 'venus';

  private readonly httpClient: HttpClient;
  private readonly model: string;

  private createFallbackToolCallId(
    toolName: string,
    index: number,
    responseId?: string,
  ): string {
    const safeToolName = (toolName || 'tool').replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeResponseId = (responseId || 'chat').replace(/[^a-zA-Z0-9_-]/g, '_');
    return `call_${safeResponseId}_${safeToolName}_${index}`;
  }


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
      '/chat/completions',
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
      '/chat/completions',
      wireRequest,
      { signal: request.signal },
    );

    let finishReason: FinishReason = 'stop';
    let usage: LLMUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
    let responseId = '';

    // Accumulate tool calls by index
    const toolCallAccumulator = new Map<number, {
      id: string;
      name: string;
      arguments: string;
    }>();

    for await (const sseEvent of sseStream) {
      const events = this.parseSSEEvent(sseEvent, toolCallAccumulator);

      for (const event of events) {
        if (event.responseId) responseId = event.responseId;
        if (event.finishReason) finishReason = event.finishReason;
        if (event.usage) usage = event.usage;

        yield event;
      }
    }

    // Emit completed tool calls that may not have had an explicit "done"
    for (const [index, acc] of toolCallAccumulator) {
      yield {
        type: 'tool_call_done',
        toolCall: {
          id: acc.id || this.createFallbackToolCallId(acc.name, index, responseId),
          type: 'function',
          function: {
            name: acc.name,
            arguments: acc.arguments,
          },
        },
      };
    }

    toolCallAccumulator.clear();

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

  private buildRequest(
    request: LLMRequest,
    stream: boolean,
  ): ChatCompletionsRequest {
    const messages = this.convertMessages(request);
    const modelToUse = request.model || this.model;

    const wireRequest: ChatCompletionsRequest = {
      model: modelToUse,
      messages,
      stream,
    };

    if (stream) {
      wireRequest.stream_options = { include_usage: true };
    }

    if (request.tools && request.tools.length > 0) {
      wireRequest.tools = request.tools.map(this.convertToolDefinition);
    }

    if (request.toolChoice !== undefined) {
      wireRequest.tool_choice = this.convertToolChoice(request.toolChoice);
    }

    if (request.maxOutputTokens !== undefined) {
      // GPT-5.x models require max_completion_tokens instead of max_tokens
      if (modelToUse.startsWith('gpt-5')) {
        wireRequest.max_completion_tokens = request.maxOutputTokens;
      } else {
        wireRequest.max_tokens = request.maxOutputTokens;
      }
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

    return wireRequest;
  }

  /**
   * Convert unified messages to Chat Completions format.
   *
   * Chat Completions uses a standard messages array with roles.
   * System instructions are prepended as a system message.
   */
  private convertMessages(request: LLMRequest): ChatMessage[] {
    const messages: ChatMessage[] = [];

    // Prepend instructions as system message
    if (request.instructions) {
      messages.push({ role: 'system', content: request.instructions });
    }

    for (const msg of request.messages) {
      if (msg.role === 'tool') {
        messages.push({
          role: 'tool',
          content: typeof msg.content === 'string'
            ? msg.content
            : JSON.stringify(msg.content),
          tool_call_id: msg.toolCallId,
        });
      } else if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
        messages.push({
          role: 'assistant',
          content: typeof msg.content === 'string' ? msg.content : null,
          tool_calls: msg.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function' as const,
            function: {
              name: tc.function.name,
              arguments: tc.function.arguments,
            },
          })),
        });
      } else {
        // Regular message -- may be plain text or multipart (text + images)
        if (typeof msg.content === 'string') {
          messages.push({
            role: msg.role as 'system' | 'user' | 'assistant',
            content: msg.content,
            name: msg.name,
          });
        } else {
          // Check if any part is non-text (image_url)
          const hasNonText = msg.content.some((p) => p.type !== 'text');
          if (!hasNonText) {
            // All text -- join into a single string for simplicity
            messages.push({
              role: msg.role as 'system' | 'user' | 'assistant',
              content: msg.content.map((p) => p.text ?? '').join(''),
              name: msg.name,
            });
          } else {
            // Multipart content with image(s) -- emit Chat Completions content array
            const parts: ChatContentPart[] = msg.content.map((p) => {
              if (p.type === 'image_url' && p.imageUrl) {
                return {
                  type: 'image_url' as const,
                  image_url: {
                    url: p.imageUrl.url,
                    detail: p.imageUrl.detail,
                  },
                };
              }
              return { type: 'text' as const, text: p.text ?? '' };
            });
            messages.push({
              role: msg.role as 'system' | 'user' | 'assistant',
              content: parts,
              name: msg.name,
            });
          }
        }
      }
    }

    return messages;
  }

  private convertToolDefinition(tool: LLMToolDefinition): ChatToolDefinition {
    return {
      type: 'function',
      function: {
        name: tool.function.name,
        description: tool.function.description,
        parameters: tool.function.parameters,
      },
    };
  }

  private convertToolChoice(
    choice: LLMRequest['toolChoice'],
  ): string | { type: string; function?: { name: string } } {
    if (typeof choice === 'string') return choice;
    if (choice && typeof choice === 'object') {
      return { type: 'function', function: { name: choice.function.name } };
    }
    return 'auto';
  }

  // -----------------------------------------------------------------------
  // Response normalization
  // -----------------------------------------------------------------------

  private normalizeResponse(
    raw: Record<string, unknown>,
    request: LLMRequest,
  ): LLMResponse {
    const cleaned = deepCleanNulls(raw);

    const id = String(cleaned.id ?? '');
    const model = String(cleaned.model ?? request.model);

    // Extract from Chat Completions choices
    const { content, toolCalls, finishReason } =
      extractContentFromChoices(cleaned.choices as unknown[]);

    const usage = normalizeUsage(cleaned.usage as Record<string, unknown>);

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
  // SSE event parsing (Chat Completions streaming format)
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
      return events;
    }

    // Chat Completions stream: each chunk has an id, choices array, and optional usage
    const responseId = String(data.id ?? '');

    // Handle usage (sent with stream_options.include_usage)
    if (data.usage) {
      const usage = normalizeUsage(data.usage as Record<string, unknown>);
      events.push({
        type: 'done',
        usage,
        responseId,
      });
      return events;
    }

    const choices = data.choices as Array<Record<string, unknown>> | undefined;
    if (!choices || choices.length === 0) return events;

    const choice = choices[0];
    const delta = (choice.delta ?? {}) as Record<string, unknown>;
    const rawFinishReason = choice.finish_reason as string | null | undefined;

    // Content delta
    if (delta.content !== undefined && delta.content !== null) {
      const contentDelta = String(delta.content);
      if (contentDelta) {
        events.push({ type: 'content_delta', contentDelta, rawEvent: data });
      }
    }

    // Tool call deltas
    const toolCallDeltas = delta.tool_calls as Array<Record<string, unknown>> | undefined;
    if (toolCallDeltas && Array.isArray(toolCallDeltas)) {
      for (const tcDelta of toolCallDeltas) {
        const index = Number(tcDelta.index ?? 0);
        const fn = (tcDelta.function ?? {}) as Record<string, unknown>;
        const id = String(tcDelta.id ?? '');
        const name = String(fn.name ?? '');
        const args = String(fn.arguments ?? '');

        // Update accumulator
        if (!toolCallAccumulator.has(index)) {
          toolCallAccumulator.set(index, { id, name, arguments: '' });
        }
        const acc = toolCallAccumulator.get(index)!;
        if (id && !acc.id) acc.id = id;
        if (name && !acc.name) acc.name = name;
        acc.arguments += args;

        events.push({
          type: 'tool_call_delta',
          toolCallDelta: {
            index,
            id: acc.id || undefined,
            function: {
              name: acc.name || undefined,
              arguments: args,
            },
          },
        });
      }
    }

    // Finish reason
    if (rawFinishReason) {
      const finishReason = normalizeFinishReason(rawFinishReason);

      // If finish reason is tool_calls, flush accumulated tool calls
      if (finishReason === 'tool_calls') {
        for (const [index, acc] of toolCallAccumulator) {
          events.push({
            type: 'tool_call_done',
            toolCall: {
              id: acc.id || this.createFallbackToolCallId(acc.name, index, responseId),
              type: 'function',
              function: {
                name: acc.name,
                arguments: acc.arguments,
              },
            },
          });
        }
        toolCallAccumulator.clear();
      }


      events.push({
        type: 'done',
        finishReason,
        responseId,
      });
    }

    return events;
  }
}
