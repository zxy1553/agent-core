/**
 * Node.js fetch-based HTTP transport.
 *
 * Uses the native fetch API available in Node 18+.
 * This is the default transport for server-side usage.
 */

import type {
  HttpTransport,
  RequestConfig,
  HttpResponse,
  StreamResponse,
} from '../types';
import { HttpError } from '../types';

/**
 * Convert a RequestConfig into fetch() arguments.
 */
function buildFetchInit(config: RequestConfig): RequestInit {
  const init: RequestInit = {
    method: config.method,
    headers: config.headers ?? {},
    signal: config.signal,
  };

  if (config.body !== undefined && config.body !== null) {
    init.body = JSON.stringify(config.body);
  }

  return init;
}

/**
 * Extract headers from a fetch Response into a plain record.
 */
function extractHeaders(response: Response): Record<string, string> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  return headers;
}

/**
 * Classify HTTP status codes into error codes.
 */
function classifyStatus(status: number): 'RATE_LIMIT' | 'AUTH_ERROR' | 'API_ERROR' | null {
  if (status === 429) return 'RATE_LIMIT';
  if (status === 401 || status === 403) return 'AUTH_ERROR';
  if (status >= 400) return 'API_ERROR';
  return null;
}

export class NodeFetchTransport implements HttpTransport {
  async request<T = unknown>(config: RequestConfig): Promise<HttpResponse<T>> {
    let response: Response;

    try {
      const controller = new AbortController();
      let timeoutId: ReturnType<typeof setTimeout> | undefined;

      // Combine external signal with timeout signal
      const signal = config.signal ?? controller.signal;
      if (!config.signal) {
        // Only set up timeout if no external signal provided
        if (config.timeout) {
          timeoutId = setTimeout(() => controller.abort(), config.timeout);
        }
      }

      response = await fetch(config.url, {
        ...buildFetchInit(config),
        signal,
      });

      if (timeoutId) clearTimeout(timeoutId);
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new HttpError('Request timed out', 'TIMEOUT');
      }
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpError(`Network error: ${message}`, 'NETWORK_ERROR');
    }

    const headers = extractHeaders(response);

    // Check for error status
    const errorCode = classifyStatus(response.status);
    if (errorCode) {
      // Read body as text first, then attempt JSON parse.
      // This avoids consuming the body stream twice (json() + text()),
      // which causes "Body has already been read" on some runtimes.
      let body: unknown;
      const rawText = await response.text();
      try {
        body = JSON.parse(rawText);
      } catch {
        body = rawText;
      }
      throw new HttpError(
        `HTTP ${response.status}: ${response.statusText}`,
        errorCode,
        response.status,
        body,
      );
    }

    // Parse successful response as JSON
    let data: T;
    const rawText = await response.text();
    try {
      data = JSON.parse(rawText) as T;
    } catch {
      throw new HttpError(
        `Failed to parse response JSON: ${rawText.substring(0, 200)}`,
        'PARSE_ERROR',
        response.status,
      );
    }

    return {
      status: response.status,
      statusText: response.statusText,
      headers,
      data,
    };
  }

  async requestStream(config: RequestConfig): Promise<StreamResponse> {
    let response: Response;

    try {
      const controller = new AbortController();
      let timeoutId: ReturnType<typeof setTimeout> | undefined;

      const signal = config.signal ?? controller.signal;
      if (!config.signal && config.timeout) {
        timeoutId = setTimeout(() => controller.abort(), config.timeout);
      }

      response = await fetch(config.url, {
        ...buildFetchInit(config),
        signal,
      });

      if (timeoutId) clearTimeout(timeoutId);
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new HttpError('Request timed out', 'TIMEOUT');
      }
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpError(`Network error: ${message}`, 'NETWORK_ERROR');
    }

    const headers = extractHeaders(response);

    // Check for error status
    const errorCode = classifyStatus(response.status);
    if (errorCode) {
      // Read body as text first, then attempt JSON parse (same fix as request()).
      let body: unknown;
      const rawText = await response.text();
      try {
        body = JSON.parse(rawText);
      } catch {
        body = rawText;
      }
      throw new HttpError(
        `HTTP ${response.status}: ${response.statusText}`,
        errorCode,
        response.status,
        body,
      );
    }

    // Ensure body is available
    if (!response.body) {
      throw new HttpError(
        'Response body is null -- streaming not supported',
        'NETWORK_ERROR',
        response.status,
      );
    }

    // Convert ReadableStream<Uint8Array> to AsyncIterable<Uint8Array>
    const body = readableStreamToAsyncIterable(response.body);

    return {
      status: response.status,
      statusText: response.statusText,
      headers,
      body,
    };
  }
}

/**
 * Convert a Web ReadableStream to an AsyncIterable.
 * Node 18+ ReadableStream has [Symbol.asyncIterator] but some
 * environments do not, so we handle both cases.
 */
async function* readableStreamToAsyncIterable(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- ReadableStream type varies across environments
  stream: any,
): AsyncIterable<Uint8Array> {
  // If the stream already supports async iteration, use it directly
  if (stream && typeof stream[Symbol.asyncIterator] === 'function') {
    yield* stream as AsyncIterable<Uint8Array>;
    return;
  }

  // Fallback: use a reader (standard ReadableStream API)
  if (stream && typeof stream.getReader === 'function') {
    const reader = stream.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) yield value;
      }
    } finally {
      reader.releaseLock();
    }
    return;
  }

  throw new Error('Stream does not support async iteration or getReader()');
}
