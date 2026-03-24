/**
 * CodeBuddy-Mem Plugin for agent-core
 * 
 * Integrates codebuddy-mem's memory system with agent-core's RunHooks.
 * Provides automatic recording of shell commands, file edits, MCP calls,
 * and session context injection.
 * 
 * @see E:\UGit\codebuddy-mem
 */

import type { Plugin, PluginContext, PluginHooks } from '../types';
import type { RunHooks, TurnContext, TurnResult, AgentRunResult } from '../../types';
import type { Logger } from '../../logger';

// Worker client configuration
const WORKER_HOST = process.env.CODEBUDDY_MEM_WORKER_HOST || '127.0.0.1';
const WORKER_PORT = process.env.CODEBUDDY_MEM_WORKER_PORT || '3847';
const WORKER_BASE_URL = `http://${WORKER_HOST}:${WORKER_PORT}`;

// Session state tracking
interface SessionState {
  sessionId: string;
  sessionDbId?: number;
  projectPath: string;
  isInitialized: boolean;
  turnCount: number;
}

/**
 * Call Worker HTTP API
 */
async function callWorkerAPI(
  endpoint: string,
  method: 'GET' | 'POST' = 'GET',
  body?: unknown,
  log?: Logger
): Promise<unknown> {
  try {
    const url = method === 'GET' && body
      ? `${WORKER_BASE_URL}${endpoint}?${new URLSearchParams(body as Record<string, string>).toString()}`
      : `${WORKER_BASE_URL}${endpoint}`;
    
    const options: RequestInit = {
      method,
      headers: { 'Content-Type': 'application/json' },
    };
    
    if (body && method === 'POST') {
      options.body = JSON.stringify(body);
    }
    
    const response = await fetch(url, options);
    
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Worker API error (${response.status}): ${errorText}`);
    }
    
    return await response.json();
  } catch (error) {
    log?.warn('Worker API call failed', { endpoint, error: String(error) });
    return null;
  }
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
 * Truncate long strings to prevent memory bloat
 */
function truncateString(str: string, maxLength: number = 5000): string {
  if (str.length <= maxLength) return str;
  return str.substring(0, maxLength) + '\n... [truncated]';
}

/**
 * Create the codebuddy-mem plugin
 */
const codebuddyMemPlugin: Plugin = async (ctx: PluginContext): Promise<PluginHooks> => {
  const logger = ctx.logger;
  
  // Check if Worker is available
  const workerAvailable = await checkWorkerHealth();
  if (!workerAvailable) {
    logger.warn('codebuddy-mem Worker not available at ' + WORKER_BASE_URL);
    logger.warn('Memory hooks disabled. Start Worker with: cd E:\\UGit\\codebuddy-mem && npm run worker:start');
    return {};
  }
  
  logger.info('codebuddy-mem Worker connected', { url: WORKER_BASE_URL });
  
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
        }, logger) as { context?: string } | null;
        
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
      
      // Fire-and-forget: record the agent response as an observation without blocking
      callWorkerAPI('/api/observation', 'POST', {
        sessionId: session.sessionId,
        toolName: 'agent_response',
        observationType: 'response',
        toolInput: { 
          turnIndex: turnCtx.turnIndex,
          model: turnCtx.model,
        },
        toolOutput: { 
          content: truncateString(result.content, 2000),
          toolCalls: result.toolCallNames,
          finishReason: result.finishReason,
          usage: result.usage,
        },
      }, logger).catch(() => { /* non-fatal, already logged inside callWorkerAPI */ });

      logger.debug('Turn observation recorded (fire-and-forget)', { 
        turnIndex: turnCtx.turnIndex 
      });
    },
    
    /**
     * After tool execution - record tool calls
     */
    onAfterToolExec: async (
      toolName: string,
      args: Record<string, unknown>,
      result: string,
      turnCtx: TurnContext
    ): Promise<string | void> => {
      if (!session) return;
      
      // Determine observation type based on tool name
      let obsType = 'tool';
      if (toolName === 'execute_command') {
        obsType = 'shell';
      } else if (toolName.startsWith('mcp__')) {
        obsType = 'mcp';
      } else if (['write_file', 'str_replace_editor', 'apply_diff', 'create_file'].includes(toolName)) {
        obsType = 'file_edit';
      } else if (['read_file', 'list_dir', 'grep_search', 'file_search'].includes(toolName)) {
        // Skip recording read-only tools to reduce noise
        return;
      }
      
      // Sanitize args (remove potentially large content)
      const sanitizedArgs = { ...args };
      if (sanitizedArgs.content && typeof sanitizedArgs.content === 'string') {
        sanitizedArgs.content = truncateString(sanitizedArgs.content as string, 1000);
      }
      if (sanitizedArgs.diff && typeof sanitizedArgs.diff === 'string') {
        sanitizedArgs.diff = truncateString(sanitizedArgs.diff as string, 1000);
      }
      
      await callWorkerAPI('/api/observation', 'POST', {
        sessionId: session.sessionId,
        toolName,
        observationType: obsType,
        toolInput: sanitizedArgs,
        toolOutput: truncateString(result, 3000),
      }, logger);
      
      logger.debug('Tool observation recorded', { toolName, type: obsType });
      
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
      (async () => {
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
          }, logger);

          // Trigger session summary generation (slow LLM call on Worker side)
          await callWorkerAPI('/api/session/end', 'POST', { 
            sessionId: currentSessionId,
          }, logger);
          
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
      CODEBUDDY_MEM_SESSION_ID: sessionId,
    },
  };
};

export default codebuddyMemPlugin;
