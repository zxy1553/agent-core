import type { RunCompletionStatus } from './runtimeResilience';

// ---------------------------------------------------------------------------
// Tool definition
// ---------------------------------------------------------------------------

/**
 * Tool approval policy -- controls whether the user is asked before execution.
 *
 * - 'always'  -- always ask (e.g. destructive shell commands)
 * - 'never'   -- never ask (safe read-only tools)
 * - 'auto'    -- let the runner / harness decide based on heuristics
 */
export type ToolApprovalPolicy = 'always' | 'never' | 'auto';

// ---------------------------------------------------------------------------
// Structured Tool Results (Feature 35)
// ---------------------------------------------------------------------------

/**
 * Classifies tool errors into actionable categories for framework-level decisions.
 *
 * The framework uses this to decide whether to retry, skip, or escalate
 * without involving the LLM.
 */
export enum ToolErrorType {
  /** Missing or invalid arguments from the LLM. Recoverable -- LLM can fix args. */
  INVALID_ARGS = 'INVALID_ARGS',
  /** Requested resource (file, path, URL) does not exist. Recoverable. */
  NOT_FOUND = 'NOT_FOUND',
  /** OS-level or policy-level access denied. Usually not recoverable. */
  PERMISSION_DENIED = 'PERMISSION_DENIED',
  /** Operation exceeded time limit. Recoverable with shorter scope. */
  TIMEOUT = 'TIMEOUT',
  /** Tool threw an unclassified exception. May or may not be recoverable. */
  EXECUTION_FAILED = 'EXECUTION_FAILED',
  /** Tool output failed a validation check. Recoverable. */
  VALIDATION_ERROR = 'VALIDATION_ERROR',
}

/**
 * Structured result returned by a tool execution.
 *
 * Separates the content sent to the LLM from what is displayed to the user,
 * and provides structured error classification and optional metadata.
 */
export interface ToolResult {
  /** Content sent to the LLM as the tool call response in conversation history. */
  llmContent: string;

  /**
   * Content displayed to the user / UI layer.
   * When omitted, the UI falls back to `llmContent`.
   */
  displayContent?: string;

  /**
   * Structured error information.
   * When present, the framework treats this as a failed tool call and can
   * make programmatic decisions (retry, skip, dead-letter) without LLM.
   */
  error?: {
    message: string;
    type: ToolErrorType;
  };

  /**
   * Optional structured data payload for downstream consumers
   * (caching, auditing, telemetry, etc.).
   */
  metadata?: Record<string, unknown>;
}

/**
 * The union type that ToolDefinition.execute may return.
 * Plain strings are normalized into ToolResult by the runner.
 */
export type ToolResultInput = string | ToolResult;

/**
 * A tool definition that is independent of any LLM SDK.
 *
 * - `parameters` is a JSON Schema object describing the tool's input.
 *   It is sent directly to the LLM in the tool list (after normalisation).
 * - `execute` receives the parsed arguments and returns a string or ToolResult.
 */
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => Promise<ToolResultInput> | ToolResultInput;

  /**
   * Whether this tool requires user approval before execution.
   * Default behavior when omitted: 'never' (execute without asking).
   */
  requiresApproval?: ToolApprovalPolicy;

  /**
   * Whether this tool can be executed in parallel with other parallel-safe
   * tools within the same turn.
   *
   * When all tool calls in a turn target tools with supportsParallel !== false,
   * the runner executes them concurrently via Promise.all. If any tool has
   * supportsParallel === false, the entire batch falls back to serial execution.
   *
   * Default: true (safe for read-only tools like read_file, list_dir, grep_search).
   * Set to false for mutating tools (write_file, execute_command, apply_patch, etc.).
   */
  supportsParallel?: boolean;
}

/**
 * Tool call record for tracking executed tool calls
 */
export interface ToolCallRecord {
  toolName: string;
  args: unknown;
  result: string;
  timestamp: number;
  /** Whether user approval was requested and what the decision was. */
  approvalStatus?: 'approved' | 'denied' | 'not_required';
  /**
   * The full structured result from the tool execution (Feature 35).
   * Contains llmContent, displayContent, error classification, and metadata.
   * When absent, `result` is the only available output (legacy path).
   */
  structuredResult?: ToolResult;
}

// ---------------------------------------------------------------------------
// Tool approval request/result (for harness/UI integration)
// ---------------------------------------------------------------------------

/**
 * Sent to the onToolApproval hook when a tool requires user confirmation.
 */
export interface ToolApprovalRequest {
  toolName: string;
  args: Record<string, unknown>;
  /** Raw arguments string from the LLM. */
  rawArgs: string;
  /** The tool definition. */
  tool: ToolDefinition;
}

/**
 * Returned from the onToolApproval hook.
 */
export interface ToolApprovalResult {
  approved: boolean;
  /** Optional message to feed back (e.g. "user denied because ..."). */
  reason?: string;
}

// ---------------------------------------------------------------------------
// Stream events
// ---------------------------------------------------------------------------

/**
 * Agent stream event types
 *
 * @deprecated Use CoreEvent from events.ts instead.
 * Retained for backward compatibility with the event bridge.
 */
export enum AgentStreamEventType {
  thinking = 'thinking',
  text_delta = 'text_delta',
  text_done = 'text_done',
  tool_call = 'tool_call',
  tool_result = 'tool_result',
  tool_approval = 'tool_approval',
  turn_complete = 'turn_complete',
  agent_updated = 'agent_updated',
  plan_update = 'plan_update',
  status = 'status',
  turn_diff = 'turn_diff',
  lint_error = 'lint_error',
  format_done = 'format_done',
  usage = 'usage',
  error = 'error',
  web_search_call = 'web_search_call',
  model_fallback = 'model_fallback',
  subagent_spawn = 'subagent_spawn',
  subagent_complete = 'subagent_complete',
  background_task_spawned = 'background_task_spawned',
  background_task_progress = 'background_task_progress',
  background_task_completed = 'background_task_completed',
  background_task_failed = 'background_task_failed',
  background_task_aborted = 'background_task_aborted',
  tools_injected = 'tools_injected',
  tool_surface_changed = 'tool_surface_changed',
  runtime_recovery = 'runtime_recovery',
  done = 'done',
}

/**
 * Agent stream event
 *
 * @deprecated Use CoreEvent from events.ts instead.
 * The event bridge in events.ts translates these to typed CoreEvent.
 */
export interface AgentStreamEvent {
  type: AgentStreamEventType;
  content?: string;
  message?: string;
  data?: unknown;
  toolCall?: {
    name: string;
    arguments: string;
  };
  toolResult?: unknown;
  error?: string;
  rawResponse?: unknown;
  timestamp?: number;
}

/**
 * Agent run result
 */
export interface AgentRunResult {
  success: boolean;
  output: string;
  toolCalls: ToolCallRecord[];
  lastResponseId?: string;
  error?: Error;
  rawResponse?: unknown;
  /** Session snapshot at the end of the run (if a session was used). */
  sessionId?: string;
  completionStatus?: RunCompletionStatus;
}

/**
 * Agent configuration
 */
export interface AgentConfig {
  name: string;
  instructions: string;
  model?: string;
  tools?: ToolDefinition[];
  maxIterations?: number;
  outputSchema?: Record<string, unknown>;
  enableWebSearch?: boolean;
}

// ---------------------------------------------------------------------------
// Run hooks -- the primary harness / extension API
// ---------------------------------------------------------------------------

/**
 * RunHooks allows external code (harness, test framework, UI, logger) to
 * observe and intercept every phase of the agent loop without modifying
 * runner.ts internals.
 *
 * Every hook is optional. Hooks that return a value can influence the loop
 * (e.g. onToolApproval can deny tool execution).
 *
 * A test harness typically supplies hooks to:
 *   - Record every turn for assertion
 *   - Mock tool approval decisions
 *   - Inject latency or errors for chaos testing
 *   - Capture token usage per turn
 */
export interface RunHooks {
  /**
   * Called BEFORE each LLM call.
   * Receives the turn index and the request that is about to be sent.
   * Can modify the request in-place (e.g. inject extra messages).
   */
  onBeforeTurn?: (ctx: TurnContext) => void | Promise<void>;

  /**
   * Called AFTER each LLM call returns (before tool execution).
   * Receives the turn index, the response, and token usage.
   */
  onAfterTurn?: (ctx: TurnContext, response: TurnResult) => void | Promise<void>;

  /**
   * Called BEFORE each tool is executed.
   * Return false to skip execution (the tool result will be
   * "Tool execution skipped by hook").
   */
  onBeforeToolExec?: (
    toolName: string,
    args: Record<string, unknown>,
    ctx: TurnContext,
  ) => boolean | Promise<boolean>;

  /**
   * Called AFTER each tool execution completes.
   * Receives the result string. Can transform the result by returning
   * a new string, or return void to keep the original.
   */
  onAfterToolExec?: (
    toolName: string,
    args: Record<string, unknown>,
    result: string,
    ctx: TurnContext,
  ) => string | void | Promise<string | void>;

  /**
   * Called when a tool with `requiresApproval` is about to execute.
   * The harness / UI must return an approval decision.
   * If not provided, the default behavior is to approve all calls.
   */
  onToolApproval?: (
    request: ToolApprovalRequest,
  ) => ToolApprovalResult | Promise<ToolApprovalResult>;

  /**
   * Called when the entire run completes (success or error).
   * Useful for cleanup, metric reporting, or session persistence.
   */
  onRunComplete?: (result: AgentRunResult) => void | Promise<void>;
}

/**
 * Context passed to each hook invocation.
 * Gives the hook visibility into where in the loop we are.
 */
export interface TurnContext {
  /** Zero-based turn index within this run. */
  turnIndex: number;
  /** The agent being run. */
  agentName: string;
  /** Current model. */
  model: string;
  /** Number of tool calls executed so far in this run. */
  toolCallCount: number;
  /** Session ID, if a session is active. */
  sessionId?: string;
  /** The original user input that initiated this run (available from turn 0). */
  userInput?: string;
}

/**
 * Summary of what happened in a single turn (passed to onAfterTurn).
 */
export interface TurnResult {
  /** The assistant's text content from this turn. */
  content: string;
  /** Tool calls requested in this turn (may be empty). */
  toolCallNames: string[];
  /** Finish reason from the LLM. */
  finishReason: string;
  /** Token usage for this turn. */
  usage: { inputTokens: number; outputTokens: number; totalTokens: number };
}

// ---------------------------------------------------------------------------
// Run options
// ---------------------------------------------------------------------------

import type { ConversationSession } from './session';
import type { TruncationOptions } from './tools/truncation';
import type { ContextRuntime } from './contextRuntime';

/**
 * Agent run options
 */
export interface RunOptions<TContext = unknown> {
  context?: TContext;
  onEvent?: (event: AgentStreamEvent) => void;
  onProgress?: (message: string) => void;
  maxTurns?: number;
  model?: string;
  previousResponseId?: string;
  signal?: AbortSignal;

  /**
   * Enable streaming mode.
   *
   * When true, the runner uses `provider.stream()` and emits real-time
   * events (text deltas, tool calls, etc.) through `onEvent`.
   * When false (default), the runner uses `provider.complete()` and
   * returns the full result synchronously.
   */
  stream?: boolean;

  /**
   * Conversation session for multi-turn state management.
   * If provided, messages are persisted to the session and token usage
   * is tracked.  If omitted, a transient in-memory history is used.
   */
  session?: ConversationSession;

  /**
   * Lifecycle hooks for harness / test / UI integration.
   * See RunHooks for the full list of extension points.
   */
  hooks?: RunHooks;

  /**
   * Tool output truncation options.
   * Controls how large tool outputs are truncated before being sent
   * back to the LLM as context. If omitted, default limits apply
   * (2000 lines / 50KB).
   *
   * Set `{ maxLines: Infinity, maxBytes: Infinity }` to disable truncation.
   */
  truncation?: TruncationOptions;

  /**
   * Custom user instructions to inject into the system prompt.
   * Wrapped in <user_instructions> XML tags and appended to the
   * prompt context messages. Useful for per-run behavioral overrides.
   */
  customInstructions?: string;

  /**
   * Collaboration mode for this run (Feature 47).
   * Overrides the config-level mode setting.
   * Valid values: 'plan', 'code', 'execute'. Default: 'execute'.
   */
  mode?: string;

  /**
   * Override the context window size (tokens) for this run.
   * Highest priority -- takes precedence over config file and model registry.
   * Used by auto-compact to determine when to trigger context compaction.
   */
  contextWindow?: number;

  /**
   * Name of a declarative agent definition to load (Feature 38).
   * The runner will search for a matching agent in:
   * 1. Config file "agents" array
   * 2. Project-level .agent-core/agents/*.md
   * 3. User-level ~/.agent-core/agents/*.md
   *
   * When found, the agent definition overrides model, system prompt,
   * tools (enable/disable), maxTurns, and temperature.
   */
  agentDefinition?: string;

  /**
   * Enable sub-agent / multi-agent tools for this run (Feature 18).
   *
   * When true, the runner injects spawn_agent, send_input, wait, and
   * close_agent tools into the agent's tool set. The parent agent can
   * then delegate subtasks to isolated sub-agents.
   *
   * Can also be enabled via config: subAgents.enabled = true.
   * RunOptions takes precedence over config.
   */
  enableSubAgents?: boolean;

  /**
   * Optional active team name for this run (Feature 23).
   * When set, team mailbox messages and shared task tools become available.
   */
  teamName?: string;

  /**
   * Optional current agent/member name inside the active team (Feature 23).
   * Defaults to "team-lead" for root runs when omitted.
   */
  teamAgentName?: string;

  /**
   * Context runtime for compaction management. If provided, runner delegates compaction to it.
   */
  contextRuntime?: ContextRuntime;

  /**
   * Optional CoreEventEmitter for enriched event correlation (Feature 81).
   * When provided, the runner sets scope (runId, turnIndex) on the emitter.
   */
  emitter?: import('./events').CoreEventEmitter;
}

/**
 * Client configuration
 */
export interface ClientConfig {
  apiKey: string;
  baseURL?: string;
  model?: string;
}
