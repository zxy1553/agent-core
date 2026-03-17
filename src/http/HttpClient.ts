/**
 * High-level HTTP client that delegates to a pluggable HttpTransport.
 *
 * Responsibilities:
 * - Base URL resolution
 * - Default headers injection
 * - Timeout management
 * - Automatic retry with exponential backoff
 * - SSE stream parsing
 * - Error classification
 */

import type {
  HttpTransport,
  HttpResponse,
  HttpClientOptions,
  SSEEvent,
  HttpMethod,
  RequestConfig,
} from './types';
import { HttpError } from './types';
import { parseSSE } from './SSEParser';

/**
 * Default retry configuration.
 */
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_DELAY = 1000; // ms
const DEFAULT_TIMEOUT = 30_000; // 30 seconds

/**
 * HTTP status codes that are safe to retry.
 */
const RETRYABLE_STATUS_CODES = new Set([429, 500, 502, 503, 504]);

export class HttpClient {
  private readonly transport: HttpTransport;
  private readonly baseURL: string;
  private readonly defaultHeaders: Record<string, string>;
  private readonly timeout: number;
  private readonly maxRetries: number;
  private readonly retryDelay: number;

  constructor(transport: HttpTransport, options: HttpClientOptions) {
    this.transport = transport;
    // Remove trailing slash from baseURL for clean concatenation
    this.baseURL = options.baseURL.replace(/\/+$/, '');
    this.defaultHeaders = {
      'Content-Type': 'application/json',
      ...options.defaultHeaders,
    };
    this.timeout = options.timeout ?? DEFAULT_TIMEOUT;
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.retryDelay = options.retryDelay ?? DEFAULT_RETRY_DELAY;
  }

  // -----------------------------------------------------------------------
  // Public convenience methods
  // -----------------------------------------------------------------------

  async get<T = unknown>(
    path: string,
    options?: { headers?: Record<string, string>; signal?: AbortSignal },
  ): Promise<HttpResponse<T>> {
    return this.requestWithRetry<T>({
      url: this.resolveURL(path),
      method: 'GET',
      headers: this.mergeHeaders(options?.headers),
      timeout: this.timeout,
      signal: options?.signal,
    });
  }

  async post<T = unknown>(
    path: string,
    body?: unknown,
    options?: { headers?: Record<string, string>; signal?: AbortSignal },
  ): Promise<HttpResponse<T>> {
    return this.requestWithRetry<T>({
      url: this.resolveURL(path),
      method: 'POST',
      headers: this.mergeHeaders(options?.headers),
      body,
      timeout: this.timeout,
      signal: options?.signal,
    });
  }

  /**
   * Send a POST request and return the response body as a parsed SSE stream.
   *
   * This is the primary method for consuming streaming LLM responses.
   */
  async postStream(
    path: string,
    body?: unknown,
    options?: { headers?: Record<string, string>; signal?: AbortSignal },
  ): Promise<AsyncIterable<SSEEvent>> {
    const streamResponse = await this.transport.requestStream({
      url: this.resolveURL(path),
      method: 'POST',
      headers: this.mergeHeaders(options?.headers),
      body,
      timeout: this.timeout,
      signal: options?.signal,
    });

    return parseSSE(streamResponse.body);
  }

  // -----------------------------------------------------------------------
  // Internal helpers
  // -----------------------------------------------------------------------

  /**
   * Execute a request with automatic retry on transient failures.
   */
  private async requestWithRetry<T>(config: RequestConfig): Promise<HttpResponse<T>> {
    let lastError: HttpError | undefined;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        return await this.transport.request<T>(config);
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
        lastError = err;

        // Only retry on transient errors
        const isRetryable =
          err.code === 'NETWORK_ERROR' ||
          err.code === 'TIMEOUT' ||
          (err.code === 'RATE_LIMIT') ||
          (err.status !== undefined && RETRYABLE_STATUS_CODES.has(err.status));

        if (!isRetryable || attempt === this.maxRetries) {
          throw err;
        }

        // Exponential backoff: delay * 2^attempt
        const delay = this.retryDelay * Math.pow(2, attempt);
        await sleep(delay);
      }
    }

    // Should not reach here, but satisfy TypeScript
    throw lastError ?? new HttpError('Unknown error', 'UNKNOWN');
  }

  /**
   * Resolve a path against the base URL.
   * If path is already absolute (starts with http), use it directly.
   */
  private resolveURL(path: string): string {
    if (path.startsWith('http://') || path.startsWith('https://')) {
      return path;
    }
    // Ensure path starts with /
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    return `${this.baseURL}${normalizedPath}`;
  }

  /**
   * Merge per-request headers with defaults.
   * Per-request headers take precedence over defaults.
   */
  private mergeHeaders(
    requestHeaders?: Record<string, string>,
  ): Record<string, string> {
    return {
      ...this.defaultHeaders,
      ...requestHeaders,
    };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
