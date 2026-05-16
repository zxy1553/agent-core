/**
 * Stream Protocol -- agent-core's native JSONL streaming format
 *
 * Defines the wire format for stream-json output. This is the standard
 * protocol for all non-interactive consumers (orchestrators, CI/CD, pipe mode).
 *
 * Event types (JSONL, one per line):
 * - system:    { type: "system", subtype: "init", session_id, tools, model, cwd }
 * - assistant: { type: "assistant", message: { role, content: [...blocks] } }
 * - result:    { type: "result", subtype, session_id, cost_usd, duration_ms, ... }
 * - log:       { type: "log", level, message }
 *
 * Input (from orchestrators):
 * - { type: "user", message: { role: "user", content: [{ type: "text", text }] } }
 *
 * This format is compatible with Claude Code's stream-json protocol,
 * so any tool that speaks that protocol can consume agent-core output natively.
 */

import type { CoreEventEnvelope, CoreEvent } from './events';

// ---------------------------------------------------------------------------
// Output event types
// ---------------------------------------------------------------------------

export interface StreamSystemEvent {
  type: 'system';
  subtype: 'init';
  session_id: string;
  model: string;
  tools: string[];
  cwd: string;
}

export interface StreamAssistantEvent {
  type: 'assistant';
  message: {
    role: 'assistant';
    content: StreamContentBlock[];
    model?: string;
    stop_reason?: string;
  };
}

export interface StreamContentBlockText {
  type: 'text';
  text: string;
}

export interface StreamContentBlockToolUse {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface StreamContentBlockToolResult {
  type: 'tool_result';
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}

export type StreamContentBlock =
  | StreamContentBlockText
  | StreamContentBlockToolUse
  | StreamContentBlockToolResult;

export interface StreamResultEvent {
  type: 'result';
  subtype: 'success' | 'error' | 'interrupted';
  session_id: string;
  cost_usd?: number;
  duration_ms: number;
  input_tokens?: number;
  output_tokens?: number;
  num_turns: number;
  result?: string;
  error?: string;
}

export interface StreamLogEvent {
  type: 'log';
  level: 'info' | 'warn' | 'error' | 'debug';
  message: string;
}

export type StreamEvent =
  | StreamSystemEvent
  | StreamAssistantEvent
  | StreamResultEvent
  | StreamLogEvent;

// ---------------------------------------------------------------------------
// Input event types
// ---------------------------------------------------------------------------

export interface StreamUserInput {
  type: 'user';
  message: {
    role: 'user';
    content: Array<{
      type: 'text';
      text: string;
    } | {
      type: 'image';
      source: {
        type: 'base64';
        media_type: string;
        data: string;
      };
    }>;
  };
}

// ---------------------------------------------------------------------------
// CoreEvent -> StreamEvent serialization
// ---------------------------------------------------------------------------

/**
 * Serialize a CoreEventEnvelope into zero or more StreamEvents.
 *
 * This is the standard serialization for stream-json output.
 * Some CoreEvents map to one StreamEvent, some are suppressed.
 */
export function serializeCoreEvent(envelope: CoreEventEnvelope): StreamEvent[] {
  const event: CoreEvent = envelope.event;

  switch (event.type) {
    // --- Content streaming ---
    case 'content_delta':
      return [{
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: event.text }],
        },
      }];

    case 'thinking_delta':
      return [{
        type: 'log',
        level: 'debug',
        message: event.text,
      }];

    // --- Tool lifecycle ---
    case 'tool_call_start':
      return [{
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{
            type: 'tool_use',
            id: event.callId,
            name: event.toolName,
            input: event.args,
          }],
        },
      }];

    case 'tool_call_done':
      return [{
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{
            type: 'tool_result',
            tool_use_id: event.callId ?? event.toolName,
            content: event.result,
            is_error: event.errorType !== undefined,
          }],
        },
      }];

    // --- Run lifecycle ---
    case 'run_start':
      return [{
        type: 'log',
        level: 'info',
        message: 'Agent run started',
      }];

    case 'run_complete':
      // Result event is emitted at the session level by the caller,
      // not derived from a single CoreEvent.
      return [];

    case 'run_error':
      return [{
        type: 'log',
        level: 'error',
        message: event.error?.message ?? 'Unknown error',
      }];

    case 'run_interrupted':
      return [{
        type: 'log',
        level: 'warn',
        message: `Run interrupted: ${event.reason ?? 'user abort'}`,
      }];

    // --- Turn lifecycle ---
    case 'turn_start':
      return [{
        type: 'log',
        level: 'debug',
        message: `Turn ${event.turnIndex} starting (model: ${event.model})`,
      }];

    case 'turn_complete':
      return [{
        type: 'log',
        level: 'debug',
        message: `Turn ${event.turnIndex} complete`,
      }];

    // --- Status/Info ---
    case 'status':
      return [{
        type: 'log',
        level: 'info',
        message: event.message,
      }];

    case 'error':
      return [{
        type: 'log',
        level: 'error',
        message: event.message,
      }];

    // --- Tool approval (auto-approved in headless, log for observability) ---
    case 'tool_approval_request':
      return [{
        type: 'log',
        level: 'debug',
        message: `Auto-approving tool: ${event.toolName}`,
      }];

    // --- Usage ---
    case 'usage':
      return [{
        type: 'log',
        level: 'debug',
        message: `Usage: input=${event.turn?.usage?.inputTokens ?? 0} output=${event.turn?.usage?.outputTokens ?? 0} cost=$${event.totalCost?.toFixed(4) ?? '0'}`,
      }];

    // --- Compaction ---
    case 'compaction_start':
      return [{
        type: 'log',
        level: 'info',
        message: 'Context compaction started',
      }];

    case 'compaction_done':
      return [{
        type: 'log',
        level: 'info',
        message: `Context compaction done: freed ${event.freedTokens} tokens (${event.method})`,
      }];

    // --- Background tasks ---
    case 'background_task_spawned':
      return [{
        type: 'log',
        level: 'info',
        message: `Background task started: ${event.label} (${event.taskId})`,
      }];

    case 'background_task_completed':
      return [{
        type: 'log',
        level: 'info',
        message: `Background task completed: ${event.label} (${event.elapsedMs}ms)`,
      }];

    case 'background_task_failed':
      return [{
        type: 'log',
        level: 'error',
        message: `Background task failed: ${event.label} - ${event.error}`,
      }];

    // --- Suppressed (internal lifecycle, not relevant to stream consumers) ---
    case 'content_done':
    case 'plan_update':
    case 'turn_diff':
    case 'lint_error':
    case 'checkpoint_created':
    case 'checkpoint_restored':
    case 'background_task_progress':
    case 'background_task_aborted':
    case 'tool_approval_resolved':
    case 'subagent_spawned':
    case 'subagent_completed':
    case 'runtime_recovery':
    case 'tool_surface_changed':
      return [];

    default:
      return [];
  }
}

// ---------------------------------------------------------------------------
// Factory helpers
// ---------------------------------------------------------------------------

/**
 * Create the system init event that opens a streaming session.
 */
export function createSystemEvent(opts: {
  sessionId: string;
  model: string;
  tools: string[];
  cwd: string;
}): StreamSystemEvent {
  return {
    type: 'system',
    subtype: 'init',
    session_id: opts.sessionId,
    model: opts.model,
    tools: opts.tools,
    cwd: opts.cwd,
  };
}

/**
 * Create the result event that closes a streaming session.
 */
export function createResultEvent(opts: {
  subtype: 'success' | 'error' | 'interrupted';
  sessionId: string;
  durationMs: number;
  numTurns: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  result?: string;
  error?: string;
}): StreamResultEvent {
  return {
    type: 'result',
    subtype: opts.subtype,
    session_id: opts.sessionId,
    cost_usd: opts.costUsd,
    duration_ms: opts.durationMs,
    input_tokens: opts.inputTokens,
    output_tokens: opts.outputTokens,
    num_turns: opts.numTurns,
    result: opts.result,
    error: opts.error,
  };
}

/**
 * Serialize a StreamEvent to a JSONL line.
 */
export function toJsonLine(event: StreamEvent): string {
  return JSON.stringify(event);
}

// ---------------------------------------------------------------------------
// Input parsing
// ---------------------------------------------------------------------------

/**
 * Parse a single JSONL input line into a StreamUserInput (or null if invalid).
 */
export function parseInputLine(line: string): StreamUserInput | null {
  try {
    const parsed = JSON.parse(line);
    if (parsed && parsed.type === 'user' && parsed.message) {
      return parsed as StreamUserInput;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Extract text content from a StreamUserInput message.
 */
export function extractTextFromInput(input: StreamUserInput): string {
  const parts = input.message.content;
  return parts
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map(p => p.text)
    .join('\n');
}
