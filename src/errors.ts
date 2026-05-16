/**
 * Structured error types for agent-core.
 *
 * Every error thrown or returned by the runner/provider layer is an instance
 * of (or wrapped in) one of these types.  Upper layers can `instanceof`
 * check to decide recovery strategy, and harness / test code can assert
 * on `error.code` for deterministic matching.
 *
 * Design:
 * - `LLMError` is the base class (extends Error).
 * - Each subclass carries a `code` string and `retryable` boolean.
 * - `classifyError()` is a one-shot helper that turns an unknown
 *   thrown value into the most specific LLMError subclass.
 */

// ---------------------------------------------------------------------------
// Base
// ---------------------------------------------------------------------------

export class LLMError extends Error {
  /** Machine-readable error code (e.g. "RATE_LIMIT", "MODEL_NOT_FOUND"). */
  readonly code: string;

  /** Whether the caller should retry with backoff. */
  readonly retryable: boolean;

  /** HTTP status code, if available. */
  readonly statusCode?: number;

  /** The original error, if this is a wrapper. */
  readonly cause?: unknown;

  constructor(
    message: string,
    opts: {
      code: string;
      retryable?: boolean;
      statusCode?: number;
      cause?: unknown;
    },
  ) {
    super(message);
    this.name = 'LLMError';
    this.code = opts.code;
    this.retryable = opts.retryable ?? false;
    this.statusCode = opts.statusCode;
    this.cause = opts.cause;

    // Maintain proper prototype chain for instanceof checks
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

// ---------------------------------------------------------------------------
// Subclasses
// ---------------------------------------------------------------------------

/** The request exceeded the model's context window. */
export class ContextWindowExceededError extends LLMError {
  /** Token count that triggered the overflow, if known. */
  readonly tokenCount?: number;

  /** The model's maximum context size, if known. */
  readonly maxTokens?: number;

  constructor(opts?: {
    message?: string;
    tokenCount?: number;
    maxTokens?: number;
    cause?: unknown;
  }) {
    super(
      opts?.message ??
        `Context window exceeded${opts?.maxTokens ? ` (limit: ${opts.maxTokens})` : ''}`,
      {
        code: 'CONTEXT_WINDOW_EXCEEDED',
        retryable: false,
        statusCode: 400,
        cause: opts?.cause,
      },
    );
    this.name = 'ContextWindowExceededError';
    this.tokenCount = opts?.tokenCount;
    this.maxTokens = opts?.maxTokens;
  }
}

/** Provider returned 429 -- too many requests. */
export class RateLimitError extends LLMError {
  /** Seconds until the caller should retry, if the header was present. */
  readonly retryAfter?: number;

  constructor(opts?: {
    message?: string;
    retryAfter?: number;
    cause?: unknown;
  }) {
    super(opts?.message ?? 'Rate limit exceeded', {
      code: 'RATE_LIMIT',
      retryable: true,
      statusCode: 429,
      cause: opts?.cause,
    });
    this.name = 'RateLimitError';
    this.retryAfter = opts?.retryAfter;
  }
}

/** The requested model does not exist or the key has no access. */
export class ModelNotFoundError extends LLMError {
  readonly model: string;

  constructor(model: string, opts?: { message?: string; cause?: unknown }) {
    super(opts?.message ?? `Model "${model}" not found or not accessible`, {
      code: 'MODEL_NOT_FOUND',
      retryable: false,
      statusCode: 404,
      cause: opts?.cause,
    });
    this.name = 'ModelNotFoundError';
    this.model = model;
  }
}

/** A tool threw during execution. */
export class ToolExecutionError extends LLMError {
  readonly toolName: string;
  readonly toolArgs?: unknown;

  constructor(
    toolName: string,
    originalError: unknown,
    opts?: { toolArgs?: unknown },
  ) {
    const msg =
      originalError instanceof Error
        ? originalError.message
        : String(originalError);
    super(`Tool "${toolName}" failed: ${msg}`, {
      code: 'TOOL_EXECUTION_ERROR',
      retryable: false,
      cause: originalError,
    });
    this.name = 'ToolExecutionError';
    this.toolName = toolName;
    this.toolArgs = opts?.toolArgs;
  }
}

/** The agent run was aborted via AbortSignal. */
export class AbortError extends LLMError {
  constructor(opts?: { message?: string; cause?: unknown }) {
    super(opts?.message ?? 'Operation was aborted', {
      code: 'ABORT',
      retryable: false,
      cause: opts?.cause,
    });
    this.name = 'AbortError';
  }
}

/** The agent exhausted the maximum allowed turns. */
export class MaxTurnsExceededError extends LLMError {
  readonly maxTurns: number;
  readonly turnsCompleted: number;

  constructor(maxTurns: number, turnsCompleted: number) {
    super(
      `Agent exceeded maximum turns (${maxTurns}). Completed ${turnsCompleted} turns.`,
      {
        code: 'MAX_TURNS_EXCEEDED',
        retryable: false,
      },
    );
    this.name = 'MaxTurnsExceededError';
    this.maxTurns = maxTurns;
    this.turnsCompleted = turnsCompleted;
  }
}

/** Network-level transient error (timeout, connection refused, etc.). */
export class NetworkError extends LLMError {
  constructor(opts?: {
    message?: string;
    statusCode?: number;
    cause?: unknown;
  }) {
    super(opts?.message ?? 'Network error', {
      code: 'NETWORK_ERROR',
      retryable: true,
      statusCode: opts?.statusCode,
      cause: opts?.cause,
    });
    this.name = 'NetworkError';
  }
}

/** Content was filtered / blocked by the provider's safety layer. */
export class ContentFilterError extends LLMError {
  constructor(opts?: { message?: string; cause?: unknown }) {
    super(opts?.message ?? 'Content was blocked by safety filter', {
      code: 'CONTENT_FILTER',
      retryable: false,
      statusCode: 400,
      cause: opts?.cause,
    });
    this.name = 'ContentFilterError';
  }
}

/** The user denied a tool approval request. */
export class ToolApprovalDeniedError extends LLMError {
  readonly toolName: string;

  constructor(toolName: string) {
    super(`User denied execution of tool "${toolName}"`, {
      code: 'TOOL_APPROVAL_DENIED',
      retryable: false,
    });
    this.name = 'ToolApprovalDeniedError';
    this.toolName = toolName;
  }
}

// ---------------------------------------------------------------------------
// Error classifier
// ---------------------------------------------------------------------------

/**
 * Classify an unknown thrown value into the most specific LLMError subclass.
 *
 * This is the single place where string-matching heuristics live.  Provider
 * implementations should call this in their `catch` blocks; the runner
 * should never need raw string matching.
 */
export function classifyError(error: unknown): LLMError {
  // Already classified
  if (error instanceof LLMError) return error;

  // Extract HttpError.responseBody for richer error messages.
  // The transport captures the full API response body, but previously
  // only the status line ("HTTP 400: Bad Request") was propagated.
  let enrichedMessage: string | undefined;
  if (
    error instanceof Error &&
    'responseBody' in error &&
    (error as { responseBody?: unknown }).responseBody
  ) {
    const body = (error as { responseBody?: unknown }).responseBody;
    try {
      const bodyStr = typeof body === 'string' ? body : JSON.stringify(body);
      // Prepend the original message with the API error detail
      enrichedMessage = `${error.message} -- ${bodyStr.substring(0, 500)}`;
    } catch {
      // Ignore stringify errors
    }
  }

  const rawMsg = enrichedMessage ?? (error instanceof Error ? error.message : String(error));
  const msg = rawMsg.toLowerCase();

  if (error instanceof Error && 'code' in error) {
    const httpCode = String((error as { code?: unknown }).code ?? '');
    const httpStatus = typeof (error as unknown as { status?: unknown }).status === 'number'
      ? (error as unknown as { status: number }).status
      : undefined;

    if (httpCode === 'TIMEOUT') {
      return new NetworkError({ message: rawMsg, statusCode: httpStatus, cause: error });
    }
    if (httpCode === 'NETWORK_ERROR') {
      return new NetworkError({ message: rawMsg, statusCode: httpStatus, cause: error });
    }
    if (httpCode === 'RATE_LIMIT') {
      return new RateLimitError({ message: rawMsg, cause: error });
    }
    if (httpCode === 'AUTH_ERROR') {
      return new LLMError(rawMsg, {
        code: 'AUTH_ERROR',
        retryable: false,
        statusCode: httpStatus,
        cause: error,
      });
    }
    if (httpCode === 'API_ERROR') {
      return new LLMError(rawMsg, {
        code: 'API_ERROR',
        retryable: httpStatus !== undefined ? httpStatus >= 500 : false,
        statusCode: httpStatus,
        cause: error,
      });
    }
  }


  // Context window
  if (
    msg.includes('context window') ||
    msg.includes('context_length_exceeded') ||
    msg.includes('maximum context length') ||
    msg.includes('token limit') ||
    msg.includes('too many tokens')
  ) {
    return new ContextWindowExceededError({ cause: error });
  }

  // Rate limit
  if (msg.includes('429') || msg.includes('rate limit') || msg.includes('too many requests')) {
    return new RateLimitError({ cause: error });
  }

  // Model not found
  if (
    msg.includes('model not found') ||
    msg.includes('model does not exist') ||
    msg.includes('invalid model') ||
    msg.includes('no such model')
  ) {
    return new ModelNotFoundError('unknown', { cause: error });
  }

  // Content filter
  if (
    msg.includes('content_filter') ||
    msg.includes('content filter') ||
    msg.includes('safety') ||
    msg.includes('blocked')
  ) {
    return new ContentFilterError({ cause: error });
  }

  // Network / transient
  if (
    msg.includes('timeout') ||
    msg.includes('econnreset') ||
    msg.includes('econnrefused') ||
    msg.includes('socket hang up') ||
    msg.includes('fetch failed') ||
    msg.includes('network')
  ) {
    const statusCode =
      msg.includes('500') ? 500 :
      msg.includes('502') ? 502 :
      msg.includes('503') ? 503 : undefined;
    return new NetworkError({ statusCode, cause: error });
  }

  // Server errors
  if (msg.includes('500') || msg.includes('502') || msg.includes('503')) {
    return new NetworkError({
      message: error instanceof Error ? error.message : String(error),
      cause: error,
    });
  }

  // Abort
  if (msg.includes('abort') || (error instanceof DOMException && error.name === 'AbortError')) {
    return new AbortError({ cause: error });
  }

  // Fallback: generic LLMError (use enrichedMessage if available)
  return new LLMError(
    enrichedMessage ?? (error instanceof Error ? error.message : String(error)),
    { code: 'UNKNOWN', retryable: false, cause: error },
  );
}
