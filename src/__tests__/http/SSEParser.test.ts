import { parseSSE } from '../../http/SSEParser';
import type { SSEEvent } from '../../http/types';

/**
 * Helper: encode a string as a Uint8Array chunk.
 */
function encode(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}

/**
 * Helper: create an AsyncIterable from an array of Uint8Array chunks.
 */
async function* toStream(chunks: Uint8Array[]): AsyncIterable<Uint8Array> {
  for (const chunk of chunks) {
    yield chunk;
  }
}

/**
 * Helper: collect all events from an SSE stream.
 */
async function collectEvents(
  stream: AsyncIterable<SSEEvent>,
): Promise<SSEEvent[]> {
  const events: SSEEvent[] = [];
  for await (const event of stream) {
    events.push(event);
  }
  return events;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('SSEParser', () => {
  it('should parse a single data event', async () => {
    const chunks = [encode('data: {"msg":"hello"}\n\n')];
    const events = await collectEvents(parseSSE(toStream(chunks)));

    expect(events).toHaveLength(1);
    expect(events[0].event).toBe('message');
    expect(events[0].data).toBe('{"msg":"hello"}');
  });

  it('should parse multiple events in one chunk', async () => {
    const raw =
      'data: first\n\n' +
      'data: second\n\n' +
      'data: third\n\n';
    const chunks = [encode(raw)];
    const events = await collectEvents(parseSSE(toStream(chunks)));

    expect(events).toHaveLength(3);
    expect(events[0].data).toBe('first');
    expect(events[1].data).toBe('second');
    expect(events[2].data).toBe('third');
  });

  it('should handle events split across multiple chunks', async () => {
    // Split "data: hello\n\n" into two chunks mid-way
    const chunks = [
      encode('data: hel'),
      encode('lo\n\n'),
    ];
    const events = await collectEvents(parseSSE(toStream(chunks)));

    expect(events).toHaveLength(1);
    expect(events[0].data).toBe('hello');
  });

  it('should parse multi-line data fields', async () => {
    const raw = 'data: line1\ndata: line2\ndata: line3\n\n';
    const events = await collectEvents(parseSSE(toStream([encode(raw)])));

    expect(events).toHaveLength(1);
    expect(events[0].data).toBe('line1\nline2\nline3');
  });

  it('should parse event type field', async () => {
    const raw = 'event: custom_event\ndata: payload\n\n';
    const events = await collectEvents(parseSSE(toStream([encode(raw)])));

    expect(events).toHaveLength(1);
    expect(events[0].event).toBe('custom_event');
    expect(events[0].data).toBe('payload');
  });

  it('should parse id and retry fields', async () => {
    const raw = 'id: 42\nretry: 5000\ndata: test\n\n';
    const events = await collectEvents(parseSSE(toStream([encode(raw)])));

    expect(events).toHaveLength(1);
    expect(events[0].id).toBe('42');
    expect(events[0].retry).toBe(5000);
    expect(events[0].data).toBe('test');
  });

  it('should ignore comment lines', async () => {
    const raw = ': this is a comment\ndata: actual\n\n';
    const events = await collectEvents(parseSSE(toStream([encode(raw)])));

    expect(events).toHaveLength(1);
    expect(events[0].data).toBe('actual');
  });

  it('should stop at [DONE] sentinel', async () => {
    const raw =
      'data: {"content":"hi"}\n\n' +
      'data: [DONE]\n\n';
    const events = await collectEvents(parseSSE(toStream([encode(raw)])));

    expect(events).toHaveLength(1);
    expect(events[0].data).toBe('{"content":"hi"}');
  });

  it('should handle \\r\\n line endings', async () => {
    const raw = 'data: hello\r\n\r\n';
    const events = await collectEvents(parseSSE(toStream([encode(raw)])));

    expect(events).toHaveLength(1);
    expect(events[0].data).toBe('hello');
  });

  it('should handle empty stream', async () => {
    const events = await collectEvents(parseSSE(toStream([])));
    expect(events).toHaveLength(0);
  });

  it('should skip empty data blocks (double newlines with no data)', async () => {
    const raw = '\n\ndata: valid\n\n';
    const events = await collectEvents(parseSSE(toStream([encode(raw)])));

    expect(events).toHaveLength(1);
    expect(events[0].data).toBe('valid');
  });

  it('should flush remaining data when stream ends without trailing newline', async () => {
    // No trailing \n\n at the end
    const raw = 'data: incomplete';
    const events = await collectEvents(parseSSE(toStream([encode(raw)])));

    expect(events).toHaveLength(1);
    expect(events[0].data).toBe('incomplete');
  });

  it('should simulate OpenAI streaming response format', async () => {
    const raw =
      'data: {"id":"chatcmpl-1","choices":[{"delta":{"content":"Hello"}}]}\n\n' +
      'data: {"id":"chatcmpl-1","choices":[{"delta":{"content":" world"}}]}\n\n' +
      'data: {"id":"chatcmpl-1","choices":[{"delta":{},"finish_reason":"stop"}]}\n\n' +
      'data: [DONE]\n\n';

    const events = await collectEvents(parseSSE(toStream([encode(raw)])));

    expect(events).toHaveLength(3);

    // Verify we can JSON.parse each data field
    const parsed = events.map((e) => JSON.parse(e.data));
    expect(parsed[0].choices[0].delta.content).toBe('Hello');
    expect(parsed[1].choices[0].delta.content).toBe(' world');
    expect(parsed[2].choices[0].finish_reason).toBe('stop');
  });

  it('should handle data split across many small chunks (byte-by-byte)', async () => {
    const raw = 'data: tiny\n\n';
    // Split into individual bytes
    const chunks = Array.from(encode(raw)).map((byte) =>
      new Uint8Array([byte]),
    );
    const events = await collectEvents(parseSSE(toStream(chunks)));

    expect(events).toHaveLength(1);
    expect(events[0].data).toBe('tiny');
  });
});
