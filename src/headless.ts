/**
 * Headless / Non-Interactive Mode -- Feature #44
 *
 * Run the agent with a single prompt, output result, exit.
 * Supports three output formats:
 * - text: plain text (default)
 * - json: structured JSON with response, stats, error
 * - stream-json: JSONL events (system/assistant/result/log) -- the native
 *   streaming protocol, compatible with Claude Code stream-json format
 *
 * Design:
 * - Pure logic module (no process.exit, no process.stdin reads)
 * - Entry point (CLI `run` command or separate bin) handles I/O and process lifecycle
 * - All tools auto-approved in headless mode
 * - Uses CoreEventEmitter + createEventBridge for event-driven execution
 *
 * References:
 * - Gemini CLI nonInteractiveCli.ts + headless.md
 * - Codex `codex exec PROMPT`
 * - OpenCode headless API server
 * - Claude Code pipe mode protocol
 */

import type { Agent } from './agent';
import type { AgentRunResult, RunOptions, ToolCallRecord } from './types';
import {
  CoreEventEmitter,
  createEventBridge,
} from './events';
import type { CoreEventEnvelope } from './events';
import { ConversationSession } from './session';
import { runAgent } from './runner';
import { getLogger } from './logger';
import { TaskManager, TaskKind } from './task';
import type { SessionTask, TaskContext, TaskResult } from './task';
import {
  serializeCoreEvent,
  toJsonLine,
} from './streamProtocol';
import type { StreamEvent } from './streamProtocol';

function log() {
  return getLogger().child('Headless');
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Output format for headless mode. */
export type OutputFormat = 'text' | 'json' | 'stream-json';

/** Parsed CLI arguments for headless mode. */
export interface HeadlessArgs {
  /** The prompt to send, or null if not in headless mode. */
  prompt: string | null;
  /** Output format. Default: 'text'. */
  outputFormat: OutputFormat;
  /** Model override. */
  model?: string;
  /** Auto-approve all tools. */
  yolo: boolean;
}

/** Options for runHeadless(). */
export interface HeadlessOptions {
  /** Output format. Default: 'text'. */
  outputFormat: OutputFormat;
  /** Model override. */
  model?: string;
  /** Max turns for the agent loop. Default: 25. */
  maxTurns?: number;
  /** AbortSignal for external cancellation. */
  signal?: AbortSignal;
  /**
   * Callback for stream-json format: receives each JSONL line as it is produced.
   * Lines follow the stream protocol (system/assistant/result/log events).
   * If not provided, events are collected internally in streamEvents[].
   */
  onStreamEvent?: (line: string) => void;
  /** Additional RunOptions overrides. */
  runOptions?: Partial<RunOptions>;
  /** Existing session ID to resume or reuse (overrides auto-generated ID). */
  sessionId?: string;
  /**
   * Existing ConversationSession to reuse across multiple runHeadless() calls.
   * When provided, message history is preserved between calls (pipe mode).
   * When absent, a fresh session is created per call (single-prompt mode).
   */
  session?: ConversationSession;
}

/** Result from headless execution. */
export interface HeadlessResult {
  /** Whether the run succeeded. */
  success: boolean;
  /** The final output text from the agent. */
  output: string;
  /** Process exit code: 0 = success, 1 = error. */
  exitCode: number;
  /** Tool calls executed during the run. */
  toolCalls: ToolCallRecord[];
  /** Session ID. */
  sessionId?: string;
  /** Token usage summary. */
  usage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
  /** Error message, if any. */
  error?: string;
  /** JSONL events collected during stream-json mode. */
  streamEvents?: string[];
}

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

/**
 * Parse CLI arguments for headless mode.
 *
 * Recognizes:
 * - --prompt / -p <text>
 * - --output-format / -o <text|json|stream-json>
 * - --model / -m <name>
 * - --yolo / -y
 *
 * @param argv - Array of CLI arguments (e.g., process.argv.slice(2))
 * @returns Parsed headless arguments
 */
export function parseHeadlessArgs(argv: string[]): HeadlessArgs {
  const result: HeadlessArgs = {
    prompt: null,
    outputFormat: 'text',
    yolo: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    switch (arg) {
      case '--prompt':
      case '-p':
        result.prompt = argv[++i] ?? null;
        break;

      case '--output-format':
      case '-o':
        result.outputFormat = (argv[++i] as OutputFormat) ?? 'text';
        break;

      case '--model':
      case '-m':
        result.model = argv[++i];
        break;

      case '--yolo':
      case '-y':
        result.yolo = true;
        break;

      default:
        // Ignore unknown args
        break;
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Headless runner
// ---------------------------------------------------------------------------

/**
 * Run the agent in headless (non-interactive) mode.
 *
 * Executes a single prompt to completion and returns a structured result.
 * All tools are auto-approved (no interactive approval UI).
 *
 * @param agent - The agent to run
 * @param prompt - The user prompt
 * @param options - Headless execution options
 * @returns HeadlessResult with output, exit code, and optional stream events
 */
export async function runHeadless(
  agent: Agent,
  prompt: string,
  options: HeadlessOptions,
): Promise<HeadlessResult> {
  const {
    outputFormat = 'text',
    model,
    maxTurns = 25,
    signal,
    onStreamEvent,
    runOptions: extraRunOptions,
    sessionId: externalSessionId,
    session: existingSession,
  } = options;

  const session = existingSession ?? new ConversationSession({ model: model ?? agent.model });
  const effectiveSessionId = externalSessionId ?? session.id;
  const emitter = new CoreEventEmitter();
  const streamEvents: string[] = [];
  const isStreaming = outputFormat === 'stream-json';

  // In stream-json mode, serialize CoreEvents to the stream protocol format
  if (isStreaming) {
    emitter.on((envelope: CoreEventEnvelope) => {
      const events: StreamEvent[] = serializeCoreEvent(envelope);
      for (const se of events) {
        const line = toJsonLine(se);
        streamEvents.push(line);
        if (onStreamEvent) {
          onStreamEvent(line);
        }
      }
    });
  }

  // Create event bridge for CoreEvent emissions
  const bridge = createEventBridge(emitter, {
    existingHooks: {
      // Auto-approve all tools in headless mode
      onToolApproval: async () => ({ approved: true }),
    },
  });

  const runOpts: RunOptions = {
    maxTurns,
    stream: isStreaming,
    session,
    hooks: bridge.hooks,
    emitter,
    signal,
    model,
    ...extraRunOptions,
  };

  let result: AgentRunResult;

  // Use TaskManager for consistent lifecycle management (Feature 21).
  // The TaskManager provides abort propagation and lifecycle events.
  const taskManager = new TaskManager();
  let capturedResult: AgentRunResult | undefined;
  let capturedError: Error | undefined;
  const regularTask: SessionTask = {
    kind: TaskKind.Regular,
    run: async (_ctx: TaskContext, taskSignal: AbortSignal): Promise<TaskResult> => {
      const effectiveOpts: RunOptions = {
        ...runOpts,
        signal: taskSignal,
      };
      capturedResult = await runAgent(agent, prompt, effectiveOpts);
      return { success: capturedResult.success, output: capturedResult.output ?? '' };
    },
  };

  try {
    const running = await taskManager.spawn(
      regularTask,
      session,
      { emitter },
    );

    // Link external signal to TaskManager abort
    if (signal) {
      signal.addEventListener('abort', () => {
        taskManager.abortAll('external-signal').catch(() => {});
      }, { once: true });
    }

    // Subscribe to task_failed events to capture the original error
    taskManager.on((event) => {
      if (event.type === 'task_failed' && event.error) {
        capturedError = event.error;
      }
    });

    await running.done;

    // If the task failed (capturedResult is undefined), return error result
    if (!capturedResult) {
      const errorMsg = capturedError?.message ?? 'Task completed without result';
      return {
        success: false,
        output: '',
        exitCode: 1,
        toolCalls: [],
        sessionId: effectiveSessionId,
        error: errorMsg,
        streamEvents: isStreaming ? streamEvents : undefined,
      };
    }
    result = capturedResult;
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    log().error('Headless execution failed', { error: error.message });

    return {
      success: false,
      output: '',
      exitCode: 1,
      toolCalls: [],
      sessionId: effectiveSessionId,
      error: error.message,
      streamEvents: isStreaming ? streamEvents : undefined,
    };
  }

  // Extract usage from session if available
  const usageSummary = session.getUsageSummary?.();
  const usage = usageSummary && usageSummary.turnCount > 0
    ? {
        inputTokens: usageSummary.totalUsage.inputTokens,
        outputTokens: usageSummary.totalUsage.outputTokens,
        totalTokens: usageSummary.totalUsage.totalTokens,
      }
    : undefined;

  return {
    success: result.success,
    output: result.output ?? '',
    exitCode: result.success ? 0 : 1,
    toolCalls: result.toolCalls ?? [],
    sessionId: result.sessionId ?? effectiveSessionId,
    usage,
    error: result.error?.message,
    streamEvents: isStreaming ? streamEvents : undefined,
  };
}

// ---------------------------------------------------------------------------
// Output formatting
// ---------------------------------------------------------------------------

/**
 * Format a headless result as plain text.
 * Returns only the agent response, or an error message on failure.
 */
export function formatTextOutput(result: HeadlessResult): string {
  if (result.success) {
    return result.output;
  }
  return `Error: ${result.error ?? 'Unknown error'}`;
}

/**
 * Format a headless result as a JSON string.
 * Includes response, tool calls, usage, session ID, and error.
 */
export function formatJsonOutput(result: HeadlessResult): string {
  return JSON.stringify(
    {
      success: result.success,
      response: result.output,
      sessionId: result.sessionId ?? null,
      toolCalls: result.toolCalls.map((tc) => ({
        toolName: tc.toolName,
        args: tc.args,
        result: tc.result,
      })),
      usage: result.usage ?? null,
      error: result.error ?? null,
    },
    null,
    2,
  );
}

/**
 * Determine if the CLI is in headless mode based on parsed args.
 * Returns true if --prompt was specified.
 */
export function isHeadlessMode(args: HeadlessArgs): boolean {
  return args.prompt !== null;
}

/**
 * Read stdin content as a string.
 * Returns null if stdin is a TTY (interactive).
 *
 * Note: This function reads from the real process.stdin.
 * For testing, use runHeadless() with the combined prompt directly.
 */
export async function readStdin(): Promise<string | null> {
  if (process.stdin.isTTY) {
    return null;
  }

  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: string) => (data += chunk));
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);

    // Safety timeout: if no data arrives in 5s, assume empty stdin
    setTimeout(() => {
      if (!data) {
        resolve(null);
      }
    }, 5000);
  });
}

/**
 * Combine prompt and stdin content.
 * If both are present, the prompt comes first, followed by stdin content.
 */
export function combinePromptAndStdin(
  prompt: string | null,
  stdinContent: string | null,
): string | null {
  if (prompt && stdinContent) {
    return `${prompt}\n\n${stdinContent}`;
  }
  return prompt ?? stdinContent;
}
