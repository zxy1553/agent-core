/**
 * Memory Recorder Plugin for agent-core
 *
 * Integrates memory-recorder's memory system with agent-core's RunHooks.
 * Provides automatic recording of shell commands, file edits, MCP calls,
 * and session context injection.
 *
 * @see https://github.com/example/memory-recorder
 */

import type { Plugin, PluginContext, PluginHooks } from '../types';
import type { RunHooks, TurnContext, TurnResult, AgentRunResult } from '../../types';
import type { Logger } from '../../logger';

// Worker client configuration
const WORKER_HOST = process.env.MEMORY_RECORDER_WORKER_HOST || '127.0.0.1';
const WORKER_PORT = process.env.MEMORY_RECORDER_WORKER_PORT || '3847';
const WORKER_BASE_URL = `http://${WORKER_HOST}:${WORKER_PORT}`;

const READ_ONLY_TOOL_NAMES = new Set([
  'read_file',
  'list_dir',
  'grep_search',
  'search_files',
  'file_exists',
  'view_image',
  'check_background_tasks',
]);

const FILE_EDIT_TOOL_NAMES = new Set([
  'write_file',
  'edit_file',
  'multi_edit_file',
  'apply_patch',
  'delete_file',
]);

const INTERNAL_TOOL_NAMES = new Set([
  'update_plan',
  'save_memory',
  'spawn_background_task',
  'get_background_task_result',
]);

const PREVIEW_ONLY_TOOL_NAMES = new Set([
  'web_fetch',
  'web_search',
  'view_image',
]);

// Session state tracking
interface SessionState {
  sessionId: string;
  sessionDbId?: number;
  projectPath: string;
  isInitialized: boolean;
  turnCount: number;
}

interface WorkerCallOptions {
  failureLogLevel?: 'warn' | 'debug' | 'silent';
}

function normalizeText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value == null) return '';

  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/**
 * Truncate long strings to prevent memory bloat
 */
function truncateString(value: unknown, maxLength: number = 5000): string {
  const str = normalizeText(value);
  if (str.length <= maxLength) return str;
  return str.substring(0, maxLength) + '\n... [truncated]';
}

function sanitizeValue(
  value: unknown,
  options: {
    maxStringLength?: number;
    maxDepth?: number;
    maxEntries?: number;
  } = {}
): unknown {
  const {
    maxStringLength = 400,
    maxDepth = 2,
    maxEntries = 20,
  } = options;

  if (typeof value === 'string') {
    return truncateString(value, maxStringLength);
  }

  if (value == null || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }

  if (maxDepth <= 0) {
    if (Array.isArray(value)) {
      return `[array(${value.length})]`;
    }
    return '[object]';
  }

  if (Array.isArray(value)) {
    const sliced = value.slice(0, maxEntries).map((item) =>
      sanitizeValue(item, {
        maxStringLength,
        maxDepth: maxDepth - 1,
        maxEntries,
      })
    );

    if (value.length > maxEntries) {
      sliced.push(`... [${value.length - maxEntries} more item(s)]`);
    }

    return sliced;
  }

  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    const sanitizedEntries = entries.slice(0, maxEntries).map(([key, entryValue]) => [
      key,
      sanitizeValue(entryValue, {
        maxStringLength,
        maxDepth: maxDepth - 1,
        maxEntries,
      }),
    ]);

    const result = Object.fromEntries(sanitizedEntries);
    if (entries.length > maxEntries) {
      result.__truncated = `... [${entries.length - maxEntries} more field(s)]`;
    }

    return result;
  }

  return String(value);
}

function summarizeToolResult(toolName: string, result: string): unknown {
  if (PREVIEW_ONLY_TOOL_NAMES.has(toolName)) {
    return {
      preview: truncateString(result, 600),
      originalLength: result.length,
      truncated: result.length > 600,
    };
  }

  if (result.length > 1200) {
    return {
      preview: truncateString(result, 1200),
      originalLength: result.length,
      truncated: true,
    };
  }

  return truncateString(result, 1200);
}

function classifyObservationType(toolName: string): string | null {
  if (READ_ONLY_TOOL_NAMES.has(toolName) || INTERNAL_TOOL_NAMES.has(toolName)) {
    return null;
  }

  if (toolName.startsWith('memory-recorder__')) {
    // Avoid recursively recording memory-tool traffic into memory itself.
    return null;
  }

  if (toolName === 'execute_command') {
    return 'shell';
  }

  if (FILE_EDIT_TOOL_NAMES.has(toolName)) {
    return 'file_edit';
  }

  if (toolName.includes('__')) {
    return 'mcp';
  }

  return 'tool';
}

/**
 * Call Worker HTTP API
 */
async function callWorkerAPI(
  endpoint: string,
  method: 'GET' | 'POST' = 'GET',
  body?: unknown,
  log?: Logger,
  options: WorkerCallOptions = {}
): Promise<unknown> {
  const { failureLogLevel = 'warn' } = options;

  try {
    const url = method === 'GET' && body
      ? `${WORKER_BASE_URL}${endpoint}?${new URLSearchParams(body as Record<string, string>).toString()}`
      : `${WORKER_BASE_URL}${endpoint}`;

    const requestOptions: RequestInit = {
      method,
      headers: { 'Content-Type': 'application/json' },
    };

    if (body && method === 'POST') {
      requestOptions.body = JSON.stringify(body);
    }

    const response = await fetch(url, requestOptions);

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Worker API error (${response.status}): ${errorText}`);
    }

    return await response.json();
  } catch (error) {
    if (failureLogLevel === 'warn') {
      log?.warn('Worker API call failed', { endpoint, error: String(error) });
    } else if (failureLogLevel === 'debug') {
      log?.debug('Worker API call failed (non-fatal)', { endpoint, error: String(error) });
    }
    return null;
  }
}

function recordObservationInBackground(
  sessionId: string,
  payload: {
    toolName: string;
    observationType: string;
    toolInput: unknown;
    toolOutput: unknown;
  },
  logger: Logger,
): void {
  void callWorkerAPI(
    '/api/observation',
    'POST',
    {
      sessionId,
      ...payload,
    },
    logger,
    { failureLogLevel: 'debug' },
  );
}

/**
 * Check if Worker is available
 */
async function checkWorkerHealth(): Promise<boolean> {
  try {
    const response = await fetch(`${WORKER_BASE_URL}/health`, {
      signal: AbortSignal.timeout(3000)
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Create the memory-recorder plugin
 */
const memoryRecorderPlugin: Plugin = async (ctx: PluginContext): Promise<PluginHooks> => {
  const logger = ctx.logger;

  // Check if Worker is available
  const workerAvailable = await checkWorkerHealth();
  if (!workerAvailable) {
    logger.warn('memory-recorder Worker not available at ' + WORKER_BASE_URL);
    logger.warn('Memory hooks disabled. Start Worker from the memory-recorder project with: npm run worker:start');
    return {};
  }

  logger.info('memory-recorder Worker connected', { url: WORKER_BASE_URL });

  // Generate a session ID
  const sessionId = `session_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;

  // Session state
  let session: SessionState | null = null;

  // Create RunHooks for memory integration
  const runHooks: RunHooks = {
    /**
     * Before each turn - initialize session on first turn
     */
    onBeforeTurn: async (turnCtx: TurnContext) => {
      if (!session) {
        // Initialize session on first turn
        const initResult = await callWorkerAPI('/api/session/start', 'POST', {
          sessionId,
          project: ctx.cwd,
          userPrompt: turnCtx.userInput ?? '',
        }, logger) as { sessionDbId?: number; memorySessionId?: string } | null;

        session = {
          sessionId,
          sessionDbId: initResult?.sessionDbId,
          projectPath: ctx.cwd,
          isInitialized: true,
          turnCount: 0,
        };

        logger.info('Memory session initialized', {
          sessionId: session.sessionId,
          projectPath: ctx.cwd
        });

        // Try to get historical context (for logging purposes)
        const contextResult = await callWorkerAPI('/api/context/inject', 'GET', {
          project: ctx.cwd,
        }, logger, { failureLogLevel: 'debug' }) as { context?: string } | null;

        if (contextResult?.context) {
          logger.debug('Historical context available', {
            length: contextResult.context.length
          });
        }
      }

      session.turnCount++;
    },

    /**
     * After each turn - record the turn result (fire-and-forget to avoid blocking the agent loop)
     */
    onAfterTurn: async (turnCtx: TurnContext, result: TurnResult) => {
      if (!session) return;

      recordObservationInBackground(
        session.sessionId,
        {
          toolName: 'agent_response',
          observationType: 'response',
          toolInput: {
            turnIndex: turnCtx.turnIndex,
            model: turnCtx.model,
          },
          toolOutput: {
            response: truncateString(result.content, 2000),
            toolCalls: result.toolCallNames,
            finishReason: result.finishReason,
            usage: sanitizeValue(result.usage, { maxDepth: 2, maxEntries: 12 }),
          },
        },
        logger,
      );

      logger.debug('Turn observation queued', {
        turnIndex: turnCtx.turnIndex
      });
    },

    /**
     * After tool execution - record tool calls without blocking the tool pipeline.
     */
    onAfterToolExec: async (
      toolName: string,
      args: Record<string, unknown>,
      result: string,
      _turnCtx: TurnContext
    ): Promise<string | void> => {
      if (!session) return;

      const obsType = classifyObservationType(toolName);
      if (!obsType) {
        return;
      }

      recordObservationInBackground(
        session.sessionId,
        {
          toolName,
          observationType: obsType,
          toolInput: sanitizeValue(args, { maxStringLength: 300, maxDepth: 2, maxEntries: 16 }),
          toolOutput: summarizeToolResult(toolName, result),
        },
        logger,
      );

      logger.debug('Tool observation queued', { toolName, type: obsType });

      return; // Don't modify the result
    },

    /**
     * On run complete - summarize the session
     *
     * PERF: The entire onRunComplete body is fire-and-forget.
     * Both the observation recording (/api/observation) and the session
     * summary generation (/api/session/end) can be slow (the Worker may
     * queue requests or the observation endpoint itself takes 30s+).
     * We capture session state into local variables, reset immediately,
     * and let everything run in the background so runAgent() returns
     * instantly and the CLI prompt appears without delay.
     */
    onRunComplete: async (result: AgentRunResult) => {
      if (!session) return;

      // Capture state before resetting (closures need these after session = null)
      const currentSessionId = session.sessionId;
      const currentTurnCount = session.turnCount;
      const currentToolCalls = result.toolCalls.length;
      const resultSuccess = result.success;
      const resultOutput = truncateString(result.output, 2000);

      // Reset session state immediately so the hook returns fast
      session = null;

      logger.info('Session end triggered (fire-and-forget)', {
        sessionId: currentSessionId,
        turnCount: currentTurnCount,
        toolCalls: currentToolCalls,
      });

      // Fire-and-forget: record observation + trigger summary in background
      void (async () => {
        try {
          // Record final state observation
          await callWorkerAPI('/api/observation', 'POST', {
            sessionId: currentSessionId,
            toolName: 'run_complete',
            observationType: 'session_end',
            toolInput: {
              success: resultSuccess,
              toolCallCount: currentToolCalls,
            },
            toolOutput: { output: resultOutput },
          }, logger, { failureLogLevel: 'debug' });

          // Trigger session summary generation (slow LLM call on Worker side)
          await callWorkerAPI('/api/session/end', 'POST', {
            sessionId: currentSessionId,
          }, logger, { failureLogLevel: 'debug' });

          logger.info('Session completed and summarized', {
            sessionId: currentSessionId,
            turnCount: currentTurnCount,
            toolCalls: currentToolCalls,
          });
        } catch (error) {
          logger.warn('Background session finalization failed', { error: String(error) });
        }
      })();
    },
  };

  return {
    runHooks,
    // Expose session ID as environment variable for shell commands
    shellEnv: {
      MEMORY_RECORDER_SESSION_ID: sessionId,
    },
  };
};

export default memoryRecorderPlugin;
