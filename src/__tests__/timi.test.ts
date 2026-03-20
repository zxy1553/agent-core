/**
 * Tests for TIMI LLM Provider (Responses API)
 *
 * Tests the SSE event parsing, request building, and response normalization.
 * HTTP layer is mocked -- no real API calls are made.
 */
import { TIMIProvider } from '../llm/providers/timi';
import { HttpClient } from '../http/HttpClient';
import type { LLMRequest, LLMStreamEvent, LLMResponse } from '../llm/types';
import type { SSEEvent } from '../http/types';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

jest.mock('../http/HttpClient');
jest.mock('../http/transports/NodeFetchTransport');

function createProvider(): TIMIProvider {
  return new TIMIProvider({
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

/** Helper: mock postStream to yield SSE events */
function mockSSEStream(events: SSEEvent[]): void {
  const MockedHttpClient = HttpClient as jest.MockedClass<typeof HttpClient>;
  MockedHttpClient.prototype.postStream.mockResolvedValue(
    (async function* () {
      for (const event of events) {
        yield event;
      }
    })(),
  );
}

/** Helper: mock post for non-streaming */
function mockPostResponse(data: Record<string, unknown>): void {
  const MockedHttpClient = HttpClient as jest.MockedClass<typeof HttpClient>;
  MockedHttpClient.prototype.post.mockResolvedValue({
    data,
    status: 200,
    statusText: 'OK',
    headers: {},
  });
}

/** Collect all events from an async iterable */
async function collectEvents(iterable: AsyncIterable<LLMStreamEvent>): Promise<LLMStreamEvent[]> {
  const events: LLMStreamEvent[] = [];
  for await (const event of iterable) {
    events.push(event);
  }
  return events;
}

// ---------------------------------------------------------------------------
// Streaming -- text content
// ---------------------------------------------------------------------------

describe('TIMIProvider streaming', () => {
  afterEach(() => jest.restoreAllMocks());

  it('should emit content_delta events from text deltas', async () => {
    const provider = createProvider();
    mockSSEStream([
      { event: '', data: JSON.stringify({ type: 'response.output_text.delta', delta: 'Hello ' }) },
      { event: '', data: JSON.stringify({ type: 'response.output_text.delta', delta: 'world' }) },
      { event: '', data: JSON.stringify({ type: 'response.output_text.done' }) },
      { event: '', data: JSON.stringify({ type: 'response.completed', response: { id: 'resp_1', status: 'completed', usage: { input_tokens: 10, output_tokens: 5 } } }) },
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));
    const contentDeltas = events.filter(e => e.type === 'content_delta');
    expect(contentDeltas).toHaveLength(2);
    expect(contentDeltas[0].contentDelta).toBe('Hello ');
    expect(contentDeltas[1].contentDelta).toBe('world');
    expect(events.some(e => e.type === 'content_done')).toBe(true);

    // Last event should always be 'done'
    const lastEvent = events[events.length - 1];
    expect(lastEvent.type).toBe('done');
  });

  // --------------------------------------------------------------------------
  // Streaming -- function calls (the bug that was fixed)
  // --------------------------------------------------------------------------

  it('should correctly parse tool call name from response.output_item.added', async () => {
    const provider = createProvider();
    mockSSEStream([
      // Step 1: output_item.added with the function name + call_id
      { event: '', data: JSON.stringify({
        type: 'response.output_item.added',
        output_index: 0,
        item: { type: 'function_call', call_id: 'call_abc123', name: 'read_file', id: 'fc_abc' },
      })},
      // Step 2: argument deltas (no name here!)
      { event: '', data: JSON.stringify({
        type: 'response.function_call_arguments.delta',
        output_index: 0,
        delta: '{"file_',
      })},
      { event: '', data: JSON.stringify({
        type: 'response.function_call_arguments.delta',
        output_index: 0,
        delta: 'path":"test.ts"}',
      })},
      // Step 3: done
      { event: '', data: JSON.stringify({
        type: 'response.function_call_arguments.done',
        output_index: 0,
      })},
      // Lifecycle
      { event: '', data: JSON.stringify({
        type: 'response.completed',
        response: { id: 'resp_2', status: 'completed', usage: { input_tokens: 20, output_tokens: 10 } },
      })},
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));

    // Check that tool_call_done has correct name
    const toolCallDone = events.find(e => e.type === 'tool_call_done');
    expect(toolCallDone).toBeDefined();
    expect(toolCallDone!.toolCall).toBeDefined();
    expect(toolCallDone!.toolCall!.function.name).toBe('read_file');
    expect(toolCallDone!.toolCall!.id).toBe('call_abc123');
    expect(toolCallDone!.toolCall!.function.arguments).toBe('{"file_path":"test.ts"}');

    // Check deltas have name too
    const toolCallDeltas = events.filter(e => e.type === 'tool_call_delta');
    expect(toolCallDeltas.length).toBe(2);
    expect(toolCallDeltas[0].toolCallDelta!.function!.name).toBe('read_file');
  });

  it('should handle parallel tool calls from multiple output_item.added events', async () => {
    const provider = createProvider();
    mockSSEStream([
      // Tool call 0
      { event: '', data: JSON.stringify({
        type: 'response.output_item.added',
        output_index: 0,
        item: { type: 'function_call', call_id: 'call_1', name: 'read_file' },
      })},
      // Tool call 1
      { event: '', data: JSON.stringify({
        type: 'response.output_item.added',
        output_index: 1,
        item: { type: 'function_call', call_id: 'call_2', name: 'list_dir' },
      })},
      // Deltas interleaved
      { event: '', data: JSON.stringify({
        type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"path":"a"}',
      })},
      { event: '', data: JSON.stringify({
        type: 'response.function_call_arguments.delta', output_index: 1, delta: '{"dir":"/"}',
      })},
      // Done for both
      { event: '', data: JSON.stringify({ type: 'response.function_call_arguments.done', output_index: 0 })},
      { event: '', data: JSON.stringify({ type: 'response.function_call_arguments.done', output_index: 1 })},
      // Lifecycle
      { event: '', data: JSON.stringify({
        type: 'response.completed', response: { id: 'resp_3', status: 'completed', usage: {} },
      })},
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));
    const toolCallsDone = events.filter(e => e.type === 'tool_call_done');
    expect(toolCallsDone).toHaveLength(2);

    expect(toolCallsDone[0].toolCall!.function.name).toBe('read_file');
    expect(toolCallsDone[0].toolCall!.id).toBe('call_1');

    expect(toolCallsDone[1].toolCall!.function.name).toBe('list_dir');
    expect(toolCallsDone[1].toolCall!.id).toBe('call_2');
  });

  it('should flush accumulated tool calls if done event is missing', async () => {
    const provider = createProvider();
    mockSSEStream([
      { event: '', data: JSON.stringify({
        type: 'response.output_item.added',
        output_index: 0,
        item: { type: 'function_call', call_id: 'call_orphan', name: 'write_file' },
      })},
      { event: '', data: JSON.stringify({
        type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"content":"hi"}',
      })},
      // No response.function_call_arguments.done! Simulate a buggy API.
      { event: '', data: JSON.stringify({
        type: 'response.completed', response: { id: 'resp_4', status: 'completed', usage: {} },
      })},
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));
    const toolCallsDone = events.filter(e => e.type === 'tool_call_done');
    // Should still get 1 tool_call_done from the flush
    expect(toolCallsDone).toHaveLength(1);
    expect(toolCallsDone[0].toolCall!.function.name).toBe('write_file');
    expect(toolCallsDone[0].toolCall!.id).toBe('call_orphan');
  });

  // --------------------------------------------------------------------------
  // Streaming -- thinking/reasoning
  // --------------------------------------------------------------------------

  it('should emit thinking_delta events', async () => {
    const provider = createProvider();
    mockSSEStream([
      { event: '', data: JSON.stringify({ type: 'response.reasoning.delta', delta: 'Let me think...' }) },
      { event: '', data: JSON.stringify({ type: 'response.reasoning.done' }) },
      { event: '', data: JSON.stringify({ type: 'response.completed', response: { id: 'r1', status: 'completed', usage: {} } }) },
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));
    const thinkingDeltas = events.filter(e => e.type === 'thinking_delta');
    expect(thinkingDeltas).toHaveLength(1);
    expect(thinkingDeltas[0].thinkingDelta).toBe('Let me think...');
    expect(events.some(e => e.type === 'thinking_done')).toBe(true);
  });

  // --------------------------------------------------------------------------
  // Streaming -- error handling
  // --------------------------------------------------------------------------

  it('should emit error event on stream error', async () => {
    const provider = createProvider();
    mockSSEStream([
      { event: '', data: JSON.stringify({ type: 'error', error: { message: 'Rate limited' } }) },
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));
    const errorEvents = events.filter(e => e.type === 'error');
    expect(errorEvents).toHaveLength(1);
    expect(errorEvents[0].error).toBe('Rate limited');
  });

  it('should skip non-JSON SSE events', async () => {
    const provider = createProvider();
    mockSSEStream([
      { event: '', data: 'not json' },
      { event: '', data: JSON.stringify({ type: 'response.output_text.delta', delta: 'ok' }) },
      { event: '', data: JSON.stringify({ type: 'response.completed', response: { id: 'r2', status: 'completed', usage: {} } }) },
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));
    // Should not crash, should still get the delta
    const deltas = events.filter(e => e.type === 'content_delta');
    expect(deltas).toHaveLength(1);
  });

  it('should always emit a final done event', async () => {
    const provider = createProvider();
    mockSSEStream([]);

    const events = await collectEvents(provider.stream(makeRequest()));
    expect(events[events.length - 1].type).toBe('done');
  });

  it('should extract text from response.completed output when no delta events were sent', async () => {
    // This covers the case where TIMI includes full output in the completed
    // event without sending any prior output_text.delta events.
    const provider = createProvider();
    mockSSEStream([
      { event: '', data: JSON.stringify({
        type: 'response.completed',
        response: {
          id: 'resp_no_delta',
          status: 'completed',
          usage: { input_tokens: 100, output_tokens: 60 },
          output: [
            { type: 'message', content: [{ type: 'output_text', text: 'Your report looks great!' }] },
          ],
        },
      })},
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));

    // Should extract text from the completed event's output
    const contentDeltas = events.filter(e => e.type === 'content_delta');
    expect(contentDeltas).toHaveLength(1);
    expect(contentDeltas[0].contentDelta).toBe('Your report looks great!');

    // Should emit content_done
    expect(events.some(e => e.type === 'content_done')).toBe(true);

    // Should still have a final done event
    const doneEvents = events.filter(e => e.type === 'done');
    expect(doneEvents.length).toBeGreaterThanOrEqual(1);
    // Last event from the stream() generator is always done
    expect(events[events.length - 1].type).toBe('done');
  });

  it('should extract tool calls from response.completed output when no prior events', async () => {
    const provider = createProvider();
    mockSSEStream([
      { event: '', data: JSON.stringify({
        type: 'response.completed',
        response: {
          id: 'resp_tc_in_completed',
          status: 'completed',
          usage: { input_tokens: 50, output_tokens: 30 },
          output: [
            { type: 'function_call', call_id: 'call_from_completed', name: 'read_file', arguments: '{"path":"x.ts"}' },
          ],
        },
      })},
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));
    const toolCallsDone = events.filter(e => e.type === 'tool_call_done');
    expect(toolCallsDone).toHaveLength(1);
    expect(toolCallsDone[0].toolCall!.function.name).toBe('read_file');
    expect(toolCallsDone[0].toolCall!.id).toBe('call_from_completed');
  });

  it('should not duplicate tool calls already tracked via delta events', async () => {
    const provider = createProvider();
    mockSSEStream([
      // Normal delta flow
      { event: '', data: JSON.stringify({
        type: 'response.output_item.added',
        output_index: 0,
        item: { type: 'function_call', call_id: 'call_dup', name: 'list_dir' },
      })},
      { event: '', data: JSON.stringify({
        type: 'response.function_call_arguments.delta', output_index: 0, delta: '{}',
      })},
      { event: '', data: JSON.stringify({
        type: 'response.function_call_arguments.done', output_index: 0,
      })},
      // Completed event also includes the same tool call in output
      { event: '', data: JSON.stringify({
        type: 'response.completed',
        response: {
          id: 'resp_dup',
          status: 'completed',
          usage: {},
          output: [
            { type: 'function_call', call_id: 'call_dup', name: 'list_dir', arguments: '{}' },
          ],
        },
      })},
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));
    const toolCallsDone = events.filter(e => e.type === 'tool_call_done');
    // Should only be 1, not 2 (no duplicate)
    expect(toolCallsDone).toHaveLength(1);
    expect(toolCallsDone[0].toolCall!.id).toBe('call_dup');
  });

  it('should not duplicate text when deltas were already sent before response.completed', async () => {
    // This is the "text duplication" bug fix test.
    // Scenario: TIMI sends output_text.delta events, then response.completed
    // also includes the full text in response.output. We should NOT re-emit it.
    const provider = createProvider();
    mockSSEStream([
      // Delta events (incremental text)
      { event: '', data: JSON.stringify({ type: 'response.output_text.delta', delta: 'Hello ' }) },
      { event: '', data: JSON.stringify({ type: 'response.output_text.delta', delta: 'world!' }) },
      { event: '', data: JSON.stringify({ type: 'response.output_text.done' }) },
      // response.completed ALSO includes the text in output
      { event: '', data: JSON.stringify({
        type: 'response.completed',
        response: {
          id: 'resp_dedup',
          status: 'completed',
          usage: { input_tokens: 10, output_tokens: 5 },
          output: [
            { type: 'message', content: [{ type: 'output_text', text: 'Hello world!' }] },
          ],
        },
      })},
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));
    const contentDeltas = events.filter(e => e.type === 'content_delta');
    // Should be exactly 2 (from the delta events), NOT 3 (no extra from completed)
    expect(contentDeltas).toHaveLength(2);
    expect(contentDeltas[0].contentDelta).toBe('Hello ');
    expect(contentDeltas[1].contentDelta).toBe('world!');
  });

  it('should not emit duplicate done events when response.completed is present', async () => {
    const provider = createProvider();
    mockSSEStream([
      { event: '', data: JSON.stringify({ type: 'response.output_text.delta', delta: 'hi' }) },
      { event: '', data: JSON.stringify({
        type: 'response.completed',
        response: { id: 'resp_done', status: 'completed', usage: {} },
      })},
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));
    const doneEvents = events.filter(e => e.type === 'done');
    // Should be exactly 1 done event (from response.completed), not 2
    expect(doneEvents).toHaveLength(1);
    expect(doneEvents[0].responseId).toBe('resp_done');
  });
});

// ---------------------------------------------------------------------------
// Non-streaming (complete)
// ---------------------------------------------------------------------------

describe('TIMIProvider complete', () => {
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => jest.restoreAllMocks());

  it('should normalize a text-only response', async () => {
    const provider = createProvider();
    mockPostResponse({
      id: 'resp_100',
      model: 'test-model',
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'Hello!' }] }],
      usage: { input_tokens: 50, output_tokens: 10, total_tokens: 60 },
    });

    const response = await provider.complete(makeRequest());
    expect(response.id).toBe('resp_100');
    expect(response.content).toBe('Hello!');
    expect(response.toolCalls).toEqual([]);
    expect(response.finishReason).toBe('stop');
    expect(response.usage.inputTokens).toBe(50);
  });

  it('should normalize a tool call response', async () => {
    const provider = createProvider();
    mockPostResponse({
      id: 'resp_101',
      model: 'test-model',
      status: 'completed',
      output: [{
        type: 'function_call',
        call_id: 'call_xyz',
        name: 'search_files',
        arguments: '{"pattern":"*.ts"}',
      }],
      usage: { input_tokens: 30, output_tokens: 15 },
    });

    const response = await provider.complete(makeRequest());
    expect(response.toolCalls).toHaveLength(1);
    expect(response.toolCalls[0].id).toBe('call_xyz');
    expect(response.toolCalls[0].function.name).toBe('search_files');
    // Note: TIMI normalizeResponse prefers status field ("completed" -> "stop")
    // over extractContentFromOutput's finish reason. When tool calls are present
    // but status is "completed", finishReason is "stop".
    // The runner detects tool calls by checking toolCalls.length, not finishReason.
    expect(response.finishReason).toBe('stop');
  });

  it('should handle response with null fields', async () => {
    const provider = createProvider();
    mockPostResponse({
      id: 'resp_102',
      model: null,
      status: null,
      output: null,
      usage: null,
    });

    const response = await provider.complete(makeRequest());
    expect(response.content).toBe('');
    expect(response.toolCalls).toEqual([]);
    expect(response.usage).toEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
  });
});

// ---------------------------------------------------------------------------
// Request building
// ---------------------------------------------------------------------------

describe('TIMIProvider request building', () => {
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => jest.restoreAllMocks());

  it('should convert tool calls and tool results to flat input format', async () => {
    const provider = createProvider();

    const MockedHttpClient = HttpClient as jest.MockedClass<typeof HttpClient>;
    MockedHttpClient.prototype.post.mockResolvedValue({
      data: { id: 'r', status: 'completed', output: [], usage: {} },
      status: 200,
      statusText: 'OK',
      headers: {},
    });

    await provider.complete({
      model: 'test-model',
      messages: [
        { role: 'user', content: 'help me' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{}' } }],
        },
        { role: 'tool', content: 'file contents here', toolCallId: 'call_1' },
      ],
      instructions: 'You are a helper.',
      tools: [{ type: 'function', function: { name: 'read_file', description: 'Read a file', parameters: {} } }],
    });

    const postCall = MockedHttpClient.prototype.post.mock.calls[0];
    const wireBody = postCall[1] as Record<string, unknown>;

    // Check instructions
    expect(wireBody.instructions).toBe('You are a helper.');

    // Check input array has flat structure
    const input = wireBody.input as Array<Record<string, unknown>>;
    expect(input[0]).toEqual({ role: 'user', content: 'help me' });
    expect(input[1]).toEqual({ type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{}' });
    expect(input[2]).toEqual({ type: 'function_call_output', call_id: 'call_1', output: 'file contents here' });

    // Check tools
    const tools = wireBody.tools as Array<Record<string, unknown>>;
    expect(tools[0]).toEqual({ type: 'function', name: 'read_file', description: 'Read a file', parameters: {} });
  });

  it('should pass optional parameters', async () => {
    const provider = createProvider();
    const MockedHttpClient = HttpClient as jest.MockedClass<typeof HttpClient>;
    MockedHttpClient.prototype.post.mockResolvedValue({
      data: { id: 'r', status: 'completed', output: [], usage: {} },
      status: 200,
      statusText: 'OK',
      headers: {},
    });

    await provider.complete({
      model: 'custom-model',
      messages: [{ role: 'user', content: 'hi' }],
      maxOutputTokens: 1024,
      temperature: 0.5,
      topP: 0.9,
      stop: ['END'],
      previousResponseId: 'prev_resp',
    });

    const wireBody = MockedHttpClient.prototype.post.mock.calls[0][1] as Record<string, unknown>;
    // model from request overrides provider default
    expect(wireBody.model).toBe('custom-model');
    expect(wireBody.max_output_tokens).toBe(1024);
    expect(wireBody.temperature).toBe(0.5);
    expect(wireBody.top_p).toBe(0.9);
    expect(wireBody.stop).toEqual(['END']);
    expect(wireBody.previous_response_id).toBe('prev_resp');
    expect(wireBody.stream).toBe(false);
  });
});
