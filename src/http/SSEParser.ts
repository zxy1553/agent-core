/**
 * SSE (Server-Sent Events) stream parser.
 *
 * Pure function: AsyncIterable<Uint8Array> -> AsyncIterable<SSEEvent>.
 * No side effects, no dependencies on HTTP transport -- easy to test.
 *
 * SSE spec reference: https://html.spec.whatwg.org/multipage/server-sent-events.html
 */

import type { SSEEvent } from './types';

/**
 * Parse a raw byte stream into structured SSE events.
 *
 * Handles:
 * - "data:" lines (multi-line data joined with newlines)
 * - "event:" field (defaults to "message")
 * - "id:" field
 * - "retry:" field
 * - Comment lines starting with ":"
 * - The [DONE] sentinel used by OpenAI
 *
 * @param stream - Raw byte stream from an HTTP response
 * @yields Parsed SSEEvent objects
 */
export async function* parseSSE(
  stream: AsyncIterable<Uint8Array>,
): AsyncIterable<SSEEvent> {
  const decoder = new TextDecoder();
  let buffer = '';

  // Accumulator for the current event being built
  let eventType = '';
  let dataLines: string[] = [];
  let eventId: string | undefined;
  let retry: number | undefined;

  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true });

    // Process all complete lines in the buffer
    const lines = buffer.split('\n');
    // The last element is an incomplete line -- keep it in the buffer
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.endsWith('\r')
        ? rawLine.slice(0, -1)
        : rawLine;

      // Empty line = end of event block
      if (line === '') {
        if (dataLines.length > 0) {
          const data = dataLines.join('\n');

          // Skip the [DONE] sentinel -- emit nothing, caller sees stream end
          if (data === '[DONE]') {
            return;
          }

          yield {
            event: eventType || 'message',
            data,
            id: eventId,
            retry,
          };
        }
        // Reset accumulator for next event
        eventType = '';
        dataLines = [];
        eventId = undefined;
        retry = undefined;
        continue;
      }

      // Comment line (heartbeat, etc.) -- ignore
      if (line.startsWith(':')) {
        continue;
      }

      // Parse field: value
      const colonIndex = line.indexOf(':');
      let field: string;
      let value: string;

      if (colonIndex === -1) {
        // Line with no colon -- treat entire line as field name, value is ""
        field = line;
        value = '';
      } else {
        field = line.slice(0, colonIndex);
        // Skip optional single space after colon
        value = line.slice(colonIndex + 1);
        if (value.startsWith(' ')) {
          value = value.slice(1);
        }
      }

      switch (field) {
        case 'data':
          dataLines.push(value);
          break;
        case 'event':
          eventType = value;
          break;
        case 'id':
          eventId = value;
          break;
        case 'retry': {
          const parsed = parseInt(value, 10);
          if (!isNaN(parsed)) {
            retry = parsed;
          }
          break;
        }
        // Unknown fields are ignored per spec
      }
    }
  }

  // Process any remaining data left in the buffer (stream ended without trailing newline)
  if (buffer.length > 0) {
    const line = buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
    if (line !== '' && !line.startsWith(':')) {
      const colonIndex = line.indexOf(':');
      let field: string;
      let value: string;
      if (colonIndex === -1) {
        field = line;
        value = '';
      } else {
        field = line.slice(0, colonIndex);
        value = line.slice(colonIndex + 1);
        if (value.startsWith(' ')) {
          value = value.slice(1);
        }
      }
      if (field === 'data') dataLines.push(value);
      else if (field === 'event') eventType = value;
      else if (field === 'id') eventId = value;
      else if (field === 'retry') {
        const parsed = parseInt(value, 10);
        if (!isNaN(parsed)) retry = parsed;
      }
    }
  }

  // Flush any accumulated event data
  if (dataLines.length > 0) {
    const data = dataLines.join('\n');
    if (data !== '[DONE]') {
      yield {
        event: eventType || 'message',
        data,
        id: eventId,
        retry,
      };
    }
  }
}
