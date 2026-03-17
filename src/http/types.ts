/**
 * HTTP layer type definitions.
 *
 * These types decouple "what request to make" from "how to send it",
 * enabling the same business code to run in Node.js, browsers, or tests.
 */

// ---------------------------------------------------------------------------
// Request / Response primitives
// ---------------------------------------------------------------------------

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';

export interface RequestConfig {
  /** Request URL (absolute or relative; HttpClient prepends baseURL if relative). */
  url: string;
  method: HttpMethod;
  headers?: Record<string, string>;
  body?: unknown;
  /** Per-request timeout in milliseconds. */
  timeout?: number;
  /** AbortSignal for external cancellation. */
  signal?: AbortSignal;
}

export interface HttpResponse<T = unknown> {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  data: T;
}

// ---------------------------------------------------------------------------
// Transport abstraction
// ---------------------------------------------------------------------------

/**
 * HttpTransport is the lowest-level pluggable interface.
 * Implementations wrap a concrete HTTP engine (native fetch, node-fetch, etc.).
 */
export interface HttpTransport {
  /** Send a normal (non-streaming) request and return the full response. */
  request<T = unknown>(config: RequestConfig): Promise<HttpResponse<T>>;

  /**
   * Send a request and return the response body as an async byte stream.
   * Used for SSE / streaming endpoints.
   */
  requestStream(config: RequestConfig): Promise<StreamResponse>;
}

/**
 * Wrapper around a streaming HTTP response.
 * Provides both the raw byte stream and response metadata.
 */
export interface StreamResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: AsyncIterable<Uint8Array>;
}

// ---------------------------------------------------------------------------
// SSE types
// ---------------------------------------------------------------------------

export interface SSEEvent {
  /** SSE event type (from the "event:" field). Defaults to "message". */
  event: string;
  /** The data payload (from "data:" lines, joined with newlines). */
  data: string;
  /** Optional event ID (from "id:" field). */
  id?: string;
  /** Optional retry interval in ms (from "retry:" field). */
  retry?: number;
}

// ---------------------------------------------------------------------------
// HttpClient options
// ---------------------------------------------------------------------------

export interface HttpClientOptions {
  /** Base URL prepended to relative request URLs. */
  baseURL: string;
  /** Default headers sent with every request. */
  defaultHeaders?: Record<string, string>;
  /** Default timeout in milliseconds. */
  timeout?: number;
  /** Maximum number of automatic retries on transient failures. */
  maxRetries?: number;
  /** Base delay (ms) for exponential backoff between retries. */
  retryDelay?: number;
}

// ---------------------------------------------------------------------------
// Error classification
// ---------------------------------------------------------------------------

export type HttpErrorCode =
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'RATE_LIMIT'
  | 'AUTH_ERROR'
  | 'API_ERROR'
  | 'PARSE_ERROR'
  | 'UNKNOWN';

export class HttpError extends Error {
  readonly code: HttpErrorCode;
  readonly status?: number;
  readonly responseBody?: unknown;

  constructor(
    message: string,
    code: HttpErrorCode,
    status?: number,
    responseBody?: unknown,
  ) {
    super(message);
    this.name = 'HttpError';
    this.code = code;
    this.status = status;
    this.responseBody = responseBody;
  }
}
