/**
 * Tests for Venus LLM Provider (Chat Completions API)
 *
 * Tests SSE event parsing, request building, and response normalization.
 * HTTP layer is mocked -- no real API calls are made.
 */
import { VenusProvider } from '../llm/providers/venus';
import { HttpClient } from '../http/HttpClient';
import type { LLMRequest, LLMStreamEvent } from '../llm/types';
import type { SSEEvent } from '../http/types';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

jest.mock('../http/HttpClient');
jest.mock('../http/transports/NodeFetchTransport');

function createProvider(): VenusProvider {
  return new VenusProvider({
    apiKey: 'test-key',
    baseURL: 'https://api.test.com',
    model: 'test-model',
  });
}

function makeRequest(overrides: Partial<LLMRequest> = {}): LLMRequest {
  return {
    model: 'test-model',
    messages: [{ role: 'user', content: 'hello' }],
    ...overrides,
  };
}

function mockSSEStream(events: SSEEvent[]): void {
  const Mocked = HttpClient as jest.MockedClass<typeof HttpClient>;
  Mocked.prototype.postStream.mockResolvedValue(
    (async function* () {
      for (const event of events) yield event;
    })(),
  );
}

function mockPostResponse(data: Record<string, unknown>): void {
  const Mocked = HttpClient as jest.MockedClass<typeof HttpClient>;
  Mocked.prototype.post.mockResolvedValue({
    data,
    status: 200,
    statusText: 'OK',
    headers: {},
  });
}

async function collectEvents(iterable: AsyncIterable<LLMStreamEvent>): Promise<LLMStreamEvent[]> {
  const events: LLMStreamEvent[] = [];
  for await (const event of iterable) events.push(event);
  return events;
}

// Chat Completions SSE chunk helper
function chatChunk(delta: Record<string, unknown>, opts?: { finish_reason?: string; id?: string }): SSEEvent {
  return {
    event: '',
    data: JSON.stringify({
      id: opts?.id ?? 'chatcmpl-1',
      choices: [{ index: 0, delta, finish_reason: opts?.finish_reason ?? null }],
    }),
  };
}

function usageChunk(input: number, output: number): SSEEvent {
  return {
    event: '',
    data: JSON.stringify({
      id: 'chatcmpl-1',
      choices: [],
      usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output },
    }),
  };
}

// ---------------------------------------------------------------------------
// Streaming -- text content
// ---------------------------------------------------------------------------

describe('VenusProvider streaming', () => {
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => jest.restoreAllMocks());

  it('should emit content_delta events from text deltas', async () => {
    const provider = createProvider();
    mockSSEStream([
      chatChunk({ content: 'Hello ' }),
      chatChunk({ content: 'world' }),
      chatChunk({}, { finish_reason: 'stop' }),
      usageChunk(10, 5),
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));
    const deltas = events.filter(e => e.type === 'content_delta');
    expect(deltas).toHaveLength(2);
    expect(deltas[0].contentDelta).toBe('Hello ');
    expect(deltas[1].contentDelta).toBe('world');

    const doneEvents = events.filter(e => e.type === 'done');
    expect(doneEvents.length).toBeGreaterThanOrEqual(1);
  });

  // --------------------------------------------------------------------------
  // Streaming -- tool calls
  // --------------------------------------------------------------------------

  it('should accumulate tool calls across multiple deltas', async () => {
    const provider = createProvider();
    mockSSEStream([
      // First chunk: tool call id + name
      chatChunk({
        tool_calls: [{ index: 0, id: 'call_abc', function: { name: 'read_file', arguments: '' } }],
      }),
      // Subsequent chunks: arguments only
      chatChunk({
        tool_calls: [{ index: 0, function: { arguments: '{"file' } }],
      }),
      chatChunk({
        tool_calls: [{ index: 0, function: { arguments: '_path":"test.ts"}' } }],
      }),
      // Finish with tool_calls
      chatChunk({}, { finish_reason: 'tool_calls' }),
      usageChunk(20, 10),
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));

    const toolCallDone = events.filter(e => e.type === 'tool_call_done');
    expect(toolCallDone).toHaveLength(1);
    expect(toolCallDone[0].toolCall!.id).toBe('call_abc');
    expect(toolCallDone[0].toolCall!.function.name).toBe('read_file');
    expect(toolCallDone[0].toolCall!.function.arguments).toBe('{"file_path":"test.ts"}');

    const deltas = events.filter(e => e.type === 'tool_call_delta');
    expect(deltas).toHaveLength(3);
  });

  it('should handle parallel tool calls', async () => {
    const provider = createProvider();
    mockSSEStream([
      // Tool 0 start
      chatChunk({
        tool_calls: [{ index: 0, id: 'call_1', function: { name: 'read_file', arguments: '' } }],
      }),
      // Tool 1 start
      chatChunk({
        tool_calls: [{ index: 1, id: 'call_2', function: { name: 'list_dir', arguments: '' } }],
      }),
      // Tool 0 args
      chatChunk({
        tool_calls: [{ index: 0, function: { arguments: '{"path":"a"}' } }],
      }),
      // Tool 1 args
      chatChunk({
        tool_calls: [{ index: 1, function: { arguments: '{"dir":"/"}' } }],
      }),
      // Finish
      chatChunk({}, { finish_reason: 'tool_calls' }),
      usageChunk(30, 20),
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));
    const toolCallsDone = events.filter(e => e.type === 'tool_call_done');
    expect(toolCallsDone).toHaveLength(2);
    expect(toolCallsDone[0].toolCall!.function.name).toBe('read_file');
    expect(toolCallsDone[1].toolCall!.function.name).toBe('list_dir');
  });

  it('should flush accumulated tool calls if no finish_reason=tool_calls', async () => {
    const provider = createProvider();
    mockSSEStream([
      chatChunk({
        tool_calls: [{ index: 0, id: 'call_orphan', function: { name: 'search', arguments: '{}' } }],
      }),
      // No finish_reason=tool_calls, just stop
      chatChunk({}, { finish_reason: 'stop' }),
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));
    // The final flush in stream() should still emit tool_call_done
    const toolCallsDone = events.filter(e => e.type === 'tool_call_done');
    expect(toolCallsDone).toHaveLength(1);
    expect(toolCallsDone[0].toolCall!.function.name).toBe('search');
  });

  it('should synthesize tool call ids when streaming chunks omit them', async () => {
    const provider = createProvider();
    mockSSEStream([
      chatChunk({
        tool_calls: [{ index: 0, function: { name: 'read_file', arguments: '' } }],
      }),
      chatChunk({
        tool_calls: [{ index: 0, function: { arguments: '{"path":"test.ts"}' } }],
      }),
      chatChunk({}, { finish_reason: 'tool_calls', id: 'chatcmpl-missing-id' }),
      usageChunk(12, 6),
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));
    const toolCallsDone = events.filter(e => e.type === 'tool_call_done');
    expect(toolCallsDone).toHaveLength(1);
    expect(toolCallsDone[0].toolCall!.id).toBe('call_chatcmpl-missing-id_read_file_0');
    expect(toolCallsDone[0].toolCall!.function.name).toBe('read_file');
    expect(toolCallsDone[0].toolCall!.function.arguments).toBe('{"path":"test.ts"}');
  });


  // --------------------------------------------------------------------------
  // Streaming -- edge cases
  // --------------------------------------------------------------------------

  it('should skip non-JSON SSE events gracefully', async () => {
    const provider = createProvider();
    mockSSEStream([
      { event: '', data: '[DONE]' },
      chatChunk({ content: 'ok' }),
      chatChunk({}, { finish_reason: 'stop' }),
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));
    const deltas = events.filter(e => e.type === 'content_delta');
    expect(deltas).toHaveLength(1);
  });

  it('should emit final done event even with empty stream', async () => {
    const provider = createProvider();
    mockSSEStream([]);

    const events = await collectEvents(provider.stream(makeRequest()));
    expect(events[events.length - 1].type).toBe('done');
  });

  it('should parse usage from stream_options include_usage', async () => {
    const provider = createProvider();
    mockSSEStream([
      chatChunk({ content: 'hi' }),
      chatChunk({}, { finish_reason: 'stop' }),
      usageChunk(100, 50),
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));
    const doneEvents = events.filter(e => e.type === 'done');
    // Last done should have usage
    const lastDone = doneEvents[doneEvents.length - 1];
    expect(lastDone.usage!.inputTokens).toBe(100);
    expect(lastDone.usage!.outputTokens).toBe(50);
  });
});

// ---------------------------------------------------------------------------
// Non-streaming (complete)
// ---------------------------------------------------------------------------

describe('VenusProvider complete', () => {
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => jest.restoreAllMocks());

  it('should normalize a text-only response', async () => {
    const provider = createProvider();
    mockPostResponse({
      id: 'chatcmpl-100',
      model: 'test-model',
      choices: [{
        message: { role: 'assistant', content: 'Hello!' },
        finish_reason: 'stop',
      }],
      usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
    });

    const response = await provider.complete(makeRequest());
    expect(response.id).toBe('chatcmpl-100');
    expect(response.content).toBe('Hello!');
    expect(response.toolCalls).toEqual([]);
    expect(response.finishReason).toBe('stop');
    expect(response.usage.inputTokens).toBe(50);
    expect(response.usage.outputTokens).toBe(10);
  });

  it('should normalize a tool call response', async () => {
    const provider = createProvider();
    mockPostResponse({
      id: 'chatcmpl-101',
      model: 'test-model',
      choices: [{
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [{
            id: 'call_xyz',
            type: 'function',
            function: { name: 'search_files', arguments: '{"pattern":"*.ts"}' },
          }],
        },
        finish_reason: 'tool_calls',
      }],
      usage: { prompt_tokens: 30, completion_tokens: 15, total_tokens: 45 },
    });

    const response = await provider.complete(makeRequest());
    expect(response.toolCalls).toHaveLength(1);
    expect(response.toolCalls[0].id).toBe('call_xyz');
    expect(response.toolCalls[0].function.name).toBe('search_files');
    expect(response.finishReason).toBe('tool_calls');
  });

  it('should handle null/empty choices', async () => {
    const provider = createProvider();
    mockPostResponse({
      id: 'chatcmpl-102',
      model: 'test-model',
      choices: [],
      usage: null,
    });

    const response = await provider.complete(makeRequest());
    expect(response.content).toBe('');
    expect(response.toolCalls).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Request building
// ---------------------------------------------------------------------------

describe('VenusProvider request building', () => {
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => jest.restoreAllMocks());

  it('should build messages with system instructions prepended', async () => {
    const provider = createProvider();
    mockPostResponse({ id: 'r', choices: [{ message: { content: '' }, finish_reason: 'stop' }], usage: {} });

    await provider.complete({
      model: 'test-model',
      messages: [{ role: 'user', content: 'help me' }],
      instructions: 'You are a helper.',
    });

    const Mocked = HttpClient as jest.MockedClass<typeof HttpClient>;
    const wireBody = Mocked.prototype.post.mock.calls[0][1] as Record<string, unknown>;
    const messages = wireBody.messages as Array<Record<string, unknown>>;

    // First message should be system with instructions
    expect(messages[0]).toEqual({ role: 'system', content: 'You are a helper.' });
    expect(messages[1]).toEqual({ role: 'user', content: 'help me' });
  });

  it('should convert tool results to tool messages with tool_call_id', async () => {
    const provider = createProvider();
    mockPostResponse({ id: 'r', choices: [{ message: { content: '' }, finish_reason: 'stop' }], usage: {} });

    await provider.complete({
      model: 'test-model',
      messages: [
        { role: 'user', content: 'read file' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{}' } }],
        },
        { role: 'tool', content: 'file contents', toolCallId: 'call_1' },
      ],
    });

    const Mocked = HttpClient as jest.MockedClass<typeof HttpClient>;
    const wireBody = Mocked.prototype.post.mock.calls[0][1] as Record<string, unknown>;
    const messages = wireBody.messages as Array<Record<string, unknown>>;

    // User message
    expect(messages[0].role).toBe('user');

    // Assistant message with tool_calls
    expect(messages[1]).toEqual({
      role: 'assistant',
      content: '',
      tool_calls: [{
        id: 'call_1',
        type: 'function',
        function: { name: 'read_file', arguments: '{}' },
      }],
    });

    // Tool result message
    expect(messages[2]).toEqual({
      role: 'tool',
      content: 'file contents',
      tool_call_id: 'call_1',
    });
  });

  it('should pass tools and optional parameters', async () => {
    const provider = createProvider();
    mockPostResponse({ id: 'r', choices: [{ message: { content: '' }, finish_reason: 'stop' }], usage: {} });

    await provider.complete({
      model: 'custom-model',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [{ type: 'function', function: { name: 'test', description: 'test', parameters: {} } }],
      maxOutputTokens: 1024,
      temperature: 0.7,
      topP: 0.95,
      stop: ['END'],
    });

    const Mocked = HttpClient as jest.MockedClass<typeof HttpClient>;
    const wireBody = Mocked.prototype.post.mock.calls[0][1] as Record<string, unknown>;
    expect(wireBody.model).toBe('custom-model');
    expect(wireBody.max_tokens).toBe(1024);
    expect(wireBody.temperature).toBe(0.7);
    expect(wireBody.top_p).toBe(0.95);
    expect(wireBody.stop).toEqual(['END']);
    expect(wireBody.tools).toHaveLength(1);
    expect(wireBody.stream).toBe(false);
  });

  it('should set stream_options when streaming', async () => {
    const provider = createProvider();
    const Mocked = HttpClient as jest.MockedClass<typeof HttpClient>;
    Mocked.prototype.postStream.mockResolvedValue(
      (async function* () {
        // empty stream
      })(),
    );

    // Consume stream to trigger the request
    const events: LLMStreamEvent[] = [];
    for await (const e of provider.stream(makeRequest())) events.push(e);

    const wireBody = Mocked.prototype.postStream.mock.calls[0][1] as Record<string, unknown>;
    expect(wireBody.stream).toBe(true);
    expect(wireBody.stream_options).toEqual({ include_usage: true });
  });
});
