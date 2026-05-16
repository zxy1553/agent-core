/**
 * Telemetry Hooks -- Feature 39 Integration
 *
 * Creates a RunHooks implementation that automatically manages
 * telemetry spans and metrics for the agent loop.
 *
 * This integrates TelemetryManager with the runner's hook system,
 * covering: turn lifecycle, tool execution tracking, and run completion.
 *
 * LLM request spans are NOT handled here -- they require direct
 * integration in the runner because no onBeforeLLMRequest hook exists.
 * The runner accesses the current turn/session span via the returned
 * accessor functions to create LLM child spans.
 */

import type { Span } from '@opentelemetry/api';
import { SpanStatusCode } from '@opentelemetry/api';
import type { RunHooks, TurnContext, TurnResult, AgentRunResult } from '../types';
import type { TelemetryManager } from './manager';
import { getLogger } from '../logger';

function log() { return getLogger().child('TelemetryHooks'); }

/**
 * Internal state tracked across hook invocations within a single run.
 * This is scoped to one createTelemetryHooks() call -- each run gets
 * its own instance.
 */
interface TelemetryHookState {
  /** Root session span for the entire run. */
  sessionSpan: Span | null;
  /** Current turn span (replaced on each turn). */
  turnSpan: Span | null;
  /** Tool spans keyed by "toolName:timestamp" to support parallel tool calls. */
  toolSpans: Map<string, { span: Span; startTime: number }>;
  /** Session start time for duration metric. */
  sessionStartMs: number;
}

/**
 * Options for creating telemetry hooks.
 */
export interface TelemetryHookOptions {
  /** Session ID to tag on the session span. */
  sessionId: string;
  /** Model name (e.g. "gpt-4o"). */
  model: string;
  /** Provider name (e.g. "openai", "anthropic"). */
  provider: string;
  /** Current agent name for top-level run grouping. */
  agentName?: string;
  /** Current collaboration mode (plan/code/execute). */
  mode?: string;
}

/**
 * Result from createTelemetryHooks().
 *
 * Contains the RunHooks implementation and span accessor functions
 * that the runner uses to create LLM child spans.
 */
export interface TelemetryHooksResult {
  /** The RunHooks implementation to merge with user hooks. */
  hooks: RunHooks;
  /** Get the current session span (root). Returns null if not active. */
  getSessionSpan: () => Span | null;
  /** Get the current turn span. Returns null between turns. */
  getTurnSpan: () => Span | null;
}

/**
 * Create a RunHooks implementation that automatically tracks telemetry.
 *
 * Returns hooks + span accessor functions. The runner uses the accessors
 * to create LLM child spans (since no onBeforeLLMRequest hook exists).
 *
 * Usage in the runner:
 *   const { hooks, getTurnSpan } = createTelemetryHooks(telemetry, opts);
 *   const mergedHooks = mergeRunHooks([{ runHooks: hooks }, { runHooks: userHooks }]);
 *   // In the LLM call:
 *   const llmSpan = telemetry.startLLMSpan(getTurnSpan() || getSessionSpan(), model, provider);
 *
 * Covered by hooks:
 *   - Session span (created eagerly, ended on onRunComplete)
 *   - Turn spans (onBeforeTurn / onAfterTurn)
 *   - Tool spans (onBeforeToolExec / onAfterToolExec)
 *   - Token usage metrics (onAfterTurn)
 *   - Tool call metrics (onAfterToolExec)
 *
 * NOT covered (requires direct runner integration):
 *   - LLM request spans (use getTurnSpan()/getSessionSpan() as parent)
 */
export function createTelemetryHooks(
  telemetry: TelemetryManager,
  options: TelemetryHookOptions,
): TelemetryHooksResult {
  const state: TelemetryHookState = {
    sessionSpan: null,
    turnSpan: null,
    toolSpans: new Map(),
    sessionStartMs: Date.now(),
  };

  // Create the session span immediately (root span for this run)
  state.sessionSpan = telemetry.startSessionSpan(options.sessionId, {
    model: options.model,
    provider: options.provider,
    agentName: options.agentName,
    mode: options.mode,
    extraAttributes: {
      'telemetry.source': 'agent-core',
    },
  });

  log().debug('Telemetry session span created', {
    sessionId: options.sessionId,
    model: options.model,
  });

  const hooks: RunHooks = {
    onBeforeTurn(ctx: TurnContext): void {
      if (!state.sessionSpan) return;

      // End previous turn span if still open (shouldn't happen, but defensive)
      if (state.turnSpan) {
        state.turnSpan.end();
        state.turnSpan = null;
      }

      const userInputPreview = telemetry.shouldIncludeSensitiveData()
        ? serializePreview(ctx.userInput)
        : undefined;
      state.turnSpan = telemetry.startTurnSpanWithAttributes(state.sessionSpan, ctx.turnIndex, {
        'agent.name': ctx.agentName,
        'gen_ai.request.model': ctx.model,
        'session.id': ctx.sessionId,
      });
      if (userInputPreview) {
        state.turnSpan.setAttribute('turn.user_input_preview', userInputPreview);
      }
      telemetry.recordTurnStart();

      log().debug('Telemetry turn span started', { turn: ctx.turnIndex });
    },

    onAfterTurn(ctx: TurnContext, result: TurnResult): void {
      if (!state.turnSpan) return;

      // Record token usage on the turn span
      state.turnSpan.setAttribute('gen_ai.usage.input_tokens', result.usage.inputTokens);
      state.turnSpan.setAttribute('gen_ai.usage.output_tokens', result.usage.outputTokens);
      state.turnSpan.setAttribute('turn.finish_reason', result.finishReason);
      state.turnSpan.setAttribute('turn.tool_call_count', result.toolCallNames.length);

      // Record token metrics
      telemetry.recordTokenUsage(result.usage.inputTokens, result.usage.outputTokens);

      // End the turn span
      state.turnSpan.end();
      state.turnSpan = null;

      log().debug('Telemetry turn span ended', {
        turn: ctx.turnIndex,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
      });
    },

    onBeforeToolExec(
      toolName: string,
      args: Record<string, unknown>,
      _ctx: TurnContext,
    ): boolean {
      const parentSpan = state.turnSpan || state.sessionSpan;
      if (!parentSpan) return true;

      const key = `${toolName}:${Date.now()}`;
      const span = telemetry.startToolSpan(parentSpan, toolName, {
        'tool.args_preview': telemetry.shouldIncludeSensitiveData()
          ? serializePreview(args)
          : undefined,
      });
      state.toolSpans.set(key, { span, startTime: Date.now() });

      log().debug('Telemetry tool span started', { tool: toolName, key });

      // Always return true -- telemetry never blocks tool execution
      return true;
    },

    onAfterToolExec(
      toolName: string,
      _args: Record<string, unknown>,
      result: string,
      _ctx: TurnContext,
    ): void {
      // Find the most recent tool span for this tool name
      let matchedKey: string | null = null;
      let matchedEntry: { span: Span; startTime: number } | null = null;

      for (const [key, entry] of state.toolSpans) {
        if (key.startsWith(`${toolName}:`)) {
          if (!matchedEntry || entry.startTime > matchedEntry.startTime) {
            matchedKey = key;
            matchedEntry = entry;
          }
        }
      }

      if (!matchedKey || !matchedEntry) {
        log().debug('No matching telemetry tool span found', { tool: toolName });
        return;
      }

      const durationMs = Date.now() - matchedEntry.startTime;
      const isError = result.startsWith('Error:') ||
        result.startsWith('Tool execution denied') ||
        result.startsWith('Tool execution skipped');

      matchedEntry.span.setAttribute('tool.success', !isError);
      matchedEntry.span.setAttribute('tool.duration_ms', durationMs);
      if (telemetry.shouldIncludeSensitiveData()) {
        const resultPreview = serializePreview(result);
        if (resultPreview) {
          matchedEntry.span.setAttribute('tool.result_preview', resultPreview);
        }
      }
      if (isError) {
        matchedEntry.span.setStatus({
          code: SpanStatusCode.ERROR,
          message: result.substring(0, 200),
        });
      }
      matchedEntry.span.end();

      // Record tool call metrics
      telemetry.recordToolCall(toolName, !isError, durationMs);

      state.toolSpans.delete(matchedKey);

      log().debug('Telemetry tool span ended', {
        tool: toolName,
        durationMs,
        success: !isError,
      });
    },

    async onRunComplete(result: AgentRunResult): Promise<void> {
      // End any dangling turn span
      if (state.turnSpan) {
        state.turnSpan.end();
        state.turnSpan = null;
      }

      // End any dangling tool spans
      for (const [, entry] of state.toolSpans) {
        entry.span.setStatus({ code: SpanStatusCode.ERROR, message: 'Run completed with open tool span' });
        entry.span.end();
      }
      state.toolSpans.clear();

      // End the session span
      if (state.sessionSpan) {
        const sessionDurationMs = Date.now() - state.sessionStartMs;

        state.sessionSpan.setAttribute('session.success', result.success);
        state.sessionSpan.setAttribute('session.tool_call_count', result.toolCalls.length);
        state.sessionSpan.setAttribute('session.duration_ms', sessionDurationMs);
        state.sessionSpan.setAttribute('session.output_length', result.output.length);

        if (!result.success && result.error) {
          state.sessionSpan.setStatus({
            code: SpanStatusCode.ERROR,
            message: result.error.message,
          });
        }

        state.sessionSpan.end();
        state.sessionSpan = null;

        // Record session duration metric
        telemetry.recordSessionDuration(sessionDurationMs);

        log().debug('Telemetry session span ended', {
          success: result.success,
          toolCalls: result.toolCalls.length,
          durationMs: sessionDurationMs,
        });
      }
    },
  };

  return {
    hooks,
    getSessionSpan: () => state.sessionSpan,
    getTurnSpan: () => state.turnSpan,
  };
}

function serializePreview(value: unknown, maxLength: number = 240): string | undefined {
  if (value === undefined) return undefined;

  const raw = typeof value === 'string'
    ? value
    : safeJsonStringify(value);
  const normalized = raw.replace(/\s+/g, ' ').trim();

  if (!normalized) return undefined;
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength)}...`;
}

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
