/**
 * Core-UI Event Protocol (Feature #10)
 *
 * Typed event protocol for communication between the core engine and UI adapters.
 * Inspired by the Codex SQ/EQ (Submission Queue / Event Queue) pattern.
 *
 * Design references:
 * - Codex protocol.rs: Event { id, msg: EventMsg } + Op enum
 * - Gemini CLI turn.ts: ServerGeminiStreamEvent discriminated union
 * - OpenCode sdk.tsx: Event type + createGlobalEmitter pattern
 *
 * Key concepts:
 * - CoreEvent (Core -> UI): discriminated union of all lifecycle events
 * - CoreSubmission (UI -> Core): discriminated union of all UI inputs
 * - CoreEventEmitter: typed pub-sub bus with optional type-filtered subscriptions
 * - createEventBridge(): adapts existing RunHooks + onEvent to CoreEvent emissions
 */

import type { AgentRunResult, AgentStreamEvent, RunHooks, RunOptions, ToolApprovalRequest, ToolApprovalResult } from './types';
import { AgentStreamEventType } from './types';
import type { LLMContentPart, LLMUsage } from './llm';
import type { DetailedUsage, TurnUsageRecord } from './usage';
import type { PlanItem } from './tools/planTool';
import { getLogger } from './logger';
import type { RunOutcome, TurnOutcome, TaskOutcome, ApprovalOutcome } from './runtimeProtocol';

// ---------------------------------------------------------------------------
// CoreEvent -- Core -> UI (discriminated union)
// ---------------------------------------------------------------------------

/** Turn lifecycle: a new turn is starting. */
export interface TurnStartEvent {
  type: 'turn_start';
  turnIndex: number;
  model: string;
}

/** Turn lifecycle: a turn has completed. */
export interface TurnCompleteEvent {
  type: 'turn_complete';
  turnIndex: number;
  output: string;
  usage: LLMUsage;
  outcome?: TurnOutcome;
}

/** Content streaming: incremental text delta from the LLM. */
export interface ContentDeltaEvent {
  type: 'content_delta';
  text: string;
}

/** Content streaming: the LLM has finished outputting text. */
export interface ContentDoneEvent {
  type: 'content_done';
}

/** Content streaming: incremental thinking/reasoning delta. */
export interface ThinkingDeltaEvent {
  type: 'thinking_delta';
  text: string;
}

/** Tool lifecycle: a tool call is starting. */
export interface ToolCallStartEvent {
  type: 'tool_call_start';
  toolName: string;
  args: Record<string, unknown>;
  callId: string;
}

/** Tool lifecycle: a tool call has completed. */
export interface ToolCallDoneEvent {
  type: 'tool_call_done';
  toolName: string;
  result: string;
  displayContent?: string;
  errorType?: string;
  duration: number;
}

/** Tool lifecycle: approval is required before execution. */
export interface ToolApprovalRequestEvent {
  type: 'tool_approval_request';
  toolName: string;
  args: Record<string, unknown>;
  requestId: string;
}

/** Plan tool updated the task plan. */
export interface PlanUpdateEvent {
  type: 'plan_update';
  steps: PlanItem[];
}

/** Context compaction has started. */
export interface CompactionStartEvent {
  type: 'compaction_start';
}

/** Context compaction has completed. */
export interface CompactionDoneEvent {
  type: 'compaction_done';
  freedTokens: number;
  method: 'prune' | 'summarize';
}

/** Token usage report for a turn. */
export interface UsageEvent {
  type: 'usage';
  turn: TurnUsageRecord;
  cumulative: DetailedUsage;
  totalCost: number;
}

/** File changes detected after a turn. */
export interface TurnDiffEvent {
  type: 'turn_diff';
  changedFiles: string[];
  unifiedDiff?: string;
}

/** Lint errors detected after a file edit. */
export interface LintErrorEvent {
  type: 'lint_error';
  toolName: string;
  output: string;
}

/** Run lifecycle: an agent run is starting. */
export interface RunStartEvent {
  type: 'run_start';
}

/** Run lifecycle: an agent run has completed successfully. */
export interface RunCompleteEvent {
  type: 'run_complete';
  result: AgentRunResult;
  outcome?: RunOutcome;
}

/** Run lifecycle: an agent run ended with an error. */
export interface RunErrorEvent {
  type: 'run_error';
  error: Error;
  partial: boolean;
  outcome?: RunOutcome;
}

/** Informational status message. */
export interface StatusEvent {
  type: 'status';
  message: string;
}

/** Error event that does not terminate the run. */
export interface ErrorEvent {
  type: 'error';
  message: string;
  error?: Error;
}

/** Checkpoint created before file-modifying tool execution (Feature 37). */
export interface CheckpointCreatedEvent {
  type: 'checkpoint_created';
  checkpointId: string;
  label: string;
  fileCount: number;
}

/** Checkpoint restored (Feature 37). */
export interface CheckpointRestoredEvent {
  type: 'checkpoint_restored';
  checkpointId: string;
  label: string;
  filesRestored: number;
}

// ---------------------------------------------------------------------------
// Background Task Events (Feature 22)
// ---------------------------------------------------------------------------

/** A background task was spawned and started executing. */
export interface BackgroundTaskSpawnedEvent {
  type: 'background_task_spawned';
  taskId: string;
  label: string;
}

/** Progress output (stdout chunk) from a running background task. */
export interface BackgroundTaskProgressEvent {
  type: 'background_task_progress';
  taskId: string;
  message: string;
}

/** A background task completed successfully. */
export interface BackgroundTaskCompletedEvent {
  type: 'background_task_completed';
  taskId: string;
  label: string;
  result: string;
  elapsedMs: number;
  outcome?: TaskOutcome;
}

/** A background task failed (non-zero exit or timeout). */
export interface BackgroundTaskFailedEvent {
  type: 'background_task_failed';
  taskId: string;
  label: string;
  error: string;
  elapsedMs: number;
  outcome?: TaskOutcome;
}

/** A background task was aborted by the user. */
export interface BackgroundTaskAbortedEvent {
  type: 'background_task_aborted';
  taskId: string;
  label: string;
  reason?: string;
  outcome?: TaskOutcome;
}

// ---------------------------------------------------------------------------
// New Lifecycle Events (Feature 81)
// ---------------------------------------------------------------------------

/** Run lifecycle: an agent run was interrupted (abort/Ctrl+C). */
export interface RunInterruptedEvent {
  type: 'run_interrupted';
  outcome: 'interrupted';
  reason?: string;
  turnIndex: number;
}

/** Tool lifecycle: an approval decision was made. */
export interface ToolApprovalResolvedEvent {
  type: 'tool_approval_resolved';
  outcome: ApprovalOutcome;
  requestId: string;
  toolName: string;
  reason?: string;
}

/** Agent lifecycle: a sub-agent was spawned. */
export interface SubagentSpawnedEvent {
  type: 'subagent_spawned';
  agentId: string;
  agentType?: string;
  parentAgentId?: string;
}

/** Agent lifecycle: a sub-agent completed its work. */
export interface SubagentCompletedEvent {
  type: 'subagent_completed';
  agentId: string;
  outcome: TaskOutcome;
  result?: string;
}

/** The runtime resilience system evaluated a failure and determined a recovery disposition. */
export interface RuntimeRecoveryEvent {
  type: 'runtime_recovery';
  result: import('./runtimeResilience').RuntimeRecoveryResult;
  turnIndex: number;
}

/** The tool surface model was rebuilt or evolved (e.g., tools injected via request_tools). */
export interface ToolSurfaceChangedEvent {
  type: 'tool_surface_changed';
  diagnostics: import('./toolSurface').ToolSurfaceDiagnostics;
  transition?: import('./toolSurface').SurfaceTransition;
}

/**
 * CoreEvent -- the discriminated union of all events emitted by the core engine.
 *
 * Every variant has a `type` discriminant field. UIs can switch on `event.type`
 * to handle each case with full type safety.
 *
 * Events are wrapped in `CoreEventEnvelope` when emitted, which adds a
 * correlation ID and timestamp.
 */
export type CoreEvent =
  | TurnStartEvent
  | TurnCompleteEvent
  | ContentDeltaEvent
  | ContentDoneEvent
  | ThinkingDeltaEvent
  | ToolCallStartEvent
  | ToolCallDoneEvent
  | ToolApprovalRequestEvent
  | ToolApprovalResolvedEvent
  | PlanUpdateEvent
  | CompactionStartEvent
  | CompactionDoneEvent
  | UsageEvent
  | TurnDiffEvent
  | LintErrorEvent
  | RunStartEvent
  | RunCompleteEvent
  | RunErrorEvent
  | RunInterruptedEvent
  | StatusEvent
  | ErrorEvent
  | CheckpointCreatedEvent
  | CheckpointRestoredEvent
  | BackgroundTaskSpawnedEvent
  | BackgroundTaskProgressEvent
  | BackgroundTaskCompletedEvent
  | BackgroundTaskFailedEvent
  | BackgroundTaskAbortedEvent
  | RuntimeRecoveryEvent
  | ToolSurfaceChangedEvent
  | SubagentSpawnedEvent
  | SubagentCompletedEvent;

// ---------------------------------------------------------------------------
// EventScope -- correlation context for envelope enrichment (Feature 81)
// ---------------------------------------------------------------------------

/**
 * Scope context that auto-populates envelope correlation fields.
 * Set via `CoreEventEmitter.setScope()` and merged into every emitted envelope.
 */
export interface EventScope {
  runId?: string;
  turnIndex?: number;
  taskId?: string;
  childAgentId?: string;
}

/**
 * Envelope that wraps a CoreEvent with metadata.
 * This is what handlers actually receive.
 */
export interface CoreEventEnvelope {
  /** Monotonically increasing event sequence number. */
  seq: number;
  /** Epoch milliseconds when the event was emitted. */
  timestamp: number;
  /**
   * Correlation ID linking this event to the submission that triggered it.
   * Corresponds to a CoreSubmission.id value. May be empty for unsolicited events.
   */
  correlationId: string;
  /** The actual event payload. */
  event: CoreEvent;
  /** Unique ID for this runAgent() invocation. */
  runId?: string;
  /** 0-based turn index within the run. */
  turnIndex?: number;
  /** Background task or session task ID. */
  taskId?: string;
  /** Sub-agent or team member ID. */
  childAgentId?: string;
}

// ---------------------------------------------------------------------------
// CoreSubmission -- UI -> Core (discriminated union)
// ---------------------------------------------------------------------------

/** User sends a new message to the agent. */
export interface UserMessageSubmission {
  type: 'user_message';
  content: string | LLMContentPart[];
  options?: Partial<RunOptions>;
}

/** User responds to a tool approval request. */
export interface ApprovalResponseSubmission {
  type: 'approval_response';
  requestId: string;
  approved: boolean;
  reason?: string;
}

/** User interrupts the current run. */
export interface InterruptSubmission {
  type: 'interrupt';
}

/** User updates session configuration. */
export interface SessionConfigureSubmission {
  type: 'session_configure';
  config: Record<string, unknown>;
}

/**
 * CoreSubmission -- the discriminated union of all inputs the UI can send.
 */
export type CoreSubmission =
  | UserMessageSubmission
  | ApprovalResponseSubmission
  | InterruptSubmission
  | SessionConfigureSubmission;

// ---------------------------------------------------------------------------
// CoreEventEmitter -- typed pub-sub bus
// ---------------------------------------------------------------------------

/** Handler that receives all events. */
export type CoreEventHandler = (envelope: CoreEventEnvelope) => void;

/** Handler that receives events of a specific type. */
export type TypedCoreEventHandler<T extends CoreEvent['type']> = (
  envelope: CoreEventEnvelope & { event: Extract<CoreEvent, { type: T }> },
) => void;

/**
 * CoreEventEmitter -- a lightweight typed pub-sub bus for CoreEvent distribution.
 *
 * Supports two subscription modes:
 * 1. `on(handler)` -- receive ALL events
 * 2. `on(type, handler)` -- receive only events matching a specific type
 *
 * Both return an unsubscribe function.
 *
 * Thread-safe for single-threaded JS (no concurrent mutation).
 * Handlers that throw are caught and logged -- one bad handler does not
 * prevent delivery to others.
 */
export class CoreEventEmitter {
  private handlers: Set<CoreEventHandler> = new Set();
  private typedHandlers: Map<string, Set<CoreEventHandler>> = new Map();
  private seq = 0;
  private correlationId = '';
  private scope: EventScope = {};

  /** Lazy logger accessor. */
  private log() { return getLogger().child('CoreEventEmitter'); }

  /**
   * Set the correlation ID for subsequent events.
   * Typically set when a new submission is received.
   */
  setCorrelationId(id: string): void {
    this.correlationId = id;
  }

  /**
   * Merge scope fields for subsequent events.
   * Only provided keys are updated; unset keys remain unchanged.
   */
  setScope(scope: Partial<EventScope>): void {
    this.scope = { ...this.scope, ...scope };
  }

  /**
   * Reset the scope to an empty object.
   */
  clearScope(): void {
    this.scope = {};
  }

  /**
   * Return a readonly copy of the current scope.
   */
  getScope(): Readonly<EventScope> {
    return { ...this.scope };
  }

  /**
   * Emit a CoreEvent to all matching handlers.
   * The event is wrapped in a CoreEventEnvelope with seq, timestamp, correlationId,
   * and scope fields. An optional scopeOverride merges on top of the current scope.
   */
  emit(event: CoreEvent, scopeOverride?: Partial<EventScope>): void {
    const mergedScope = scopeOverride
      ? { ...this.scope, ...scopeOverride }
      : this.scope;

    const envelope: CoreEventEnvelope = {
      seq: this.seq++,
      timestamp: Date.now(),
      correlationId: this.correlationId,
      event,
      runId: mergedScope.runId,
      turnIndex: mergedScope.turnIndex,
      taskId: mergedScope.taskId,
      childAgentId: mergedScope.childAgentId,
    };

    // Deliver to global handlers
    for (const handler of this.handlers) {
      try {
        handler(envelope);
      } catch (err) {
        this.log().error('Error in global CoreEvent handler', {
          eventType: event.type,
          error: String(err),
        });
      }
    }

    // Deliver to type-specific handlers
    const typed = this.typedHandlers.get(event.type);
    if (typed) {
      for (const handler of typed) {
        try {
          handler(envelope);
        } catch (err) {
          this.log().error('Error in typed CoreEvent handler', {
            eventType: event.type,
            error: String(err),
          });
        }
      }
    }
  }

  /**
   * Subscribe to events.
   *
   * Overloaded:
   * - `on(handler)` -- receive all events
   * - `on(type, handler)` -- receive only events of the given type
   *
   * Returns an unsubscribe function.
   */
  on(handler: CoreEventHandler): () => void;
  on<T extends CoreEvent['type']>(type: T, handler: TypedCoreEventHandler<T>): () => void;
  on(
    handlerOrType: CoreEventHandler | CoreEvent['type'],
    maybeHandler?: CoreEventHandler,
  ): () => void {
    if (typeof handlerOrType === 'function') {
      // Global subscription
      const handler = handlerOrType;
      this.handlers.add(handler);
      return () => {
        this.handlers.delete(handler);
      };
    } else {
      // Type-filtered subscription
      const type = handlerOrType;
      const handler = maybeHandler!;
      let set = this.typedHandlers.get(type);
      if (!set) {
        set = new Set();
        this.typedHandlers.set(type, set);
      }
      set.add(handler);
      return () => {
        const s = this.typedHandlers.get(type);
        if (s) {
          s.delete(handler);
          if (s.size === 0) {
            this.typedHandlers.delete(type);
          }
        }
      };
    }
  }

  /**
   * Subscribe to the next single event of a given type, then auto-unsubscribe.
   * Returns a promise that resolves with the envelope.
   */
  once<T extends CoreEvent['type']>(
    type: T,
  ): Promise<CoreEventEnvelope & { event: Extract<CoreEvent, { type: T }> }> {
    return new Promise((resolve) => {
      const unsub = this.on(type, (envelope) => {
        unsub();
        resolve(envelope as CoreEventEnvelope & { event: Extract<CoreEvent, { type: T }> });
      });
    });
  }

  /**
   * Remove all handlers (global and typed).
   */
  removeAllListeners(): void {
    this.handlers.clear();
    this.typedHandlers.clear();
  }

  /**
   * Get the current number of global handlers.
   */
  get listenerCount(): number {
    return this.handlers.size;
  }

  /**
   * Get the number of typed handlers for a specific event type.
   */
  typedListenerCount(type: CoreEvent['type']): number {
    return this.typedHandlers.get(type)?.size ?? 0;
  }
}

// ---------------------------------------------------------------------------
// Event Bridge -- translates AgentStreamEvent + RunHooks -> CoreEvent
// ---------------------------------------------------------------------------

/**
 * Maps AgentStreamEventType to the corresponding CoreEvent factory.
 * Used by the event bridge to translate old-style events to new typed events.
 */
function translateStreamEvent(event: AgentStreamEvent): CoreEvent | null {
  switch (event.type) {
    case AgentStreamEventType.text_delta:
      return { type: 'content_delta', text: event.content ?? event.message ?? '' };

    case AgentStreamEventType.text_done:
      return { type: 'content_done' };

    case AgentStreamEventType.thinking:
      return { type: 'thinking_delta', text: event.content ?? event.message ?? '' };

    case AgentStreamEventType.tool_call: {
      const data = event.data as Record<string, unknown> | undefined;
      return {
        type: 'tool_call_start',
        toolName: data?.toolName as string ?? '',
        args: typeof data?.args === 'string' ? safeParseJson(data.args as string) : (data?.args as Record<string, unknown> ?? {}),
        callId: data?.callId as string ?? '',
      };
    }

    case AgentStreamEventType.tool_result: {
      const data = event.data as Record<string, unknown> | undefined;
      return {
        type: 'tool_call_done',
        toolName: data?.toolName as string ?? '',
        result: data?.result as string ?? '',
        displayContent: data?.displayContent as string | undefined,
        errorType: data?.errorType as string | undefined,
        duration: 0, // not available from old event
      };
    }

    case AgentStreamEventType.tool_approval: {
      const data = event.data as Record<string, unknown> | undefined;
      return {
        type: 'tool_approval_request',
        toolName: data?.toolName as string ?? '',
        args: data?.args as Record<string, unknown> ?? {},
        requestId: data?.requestId as string ?? '',
      };
    }

    case AgentStreamEventType.plan_update: {
      const data = event.data as Record<string, unknown> | undefined;
      return {
        type: 'plan_update',
        steps: (data?.steps as PlanItem[]) ?? [],
      };
    }

    case AgentStreamEventType.usage: {
      const data = event.data as Record<string, unknown> | undefined;
      return {
        type: 'usage',
        turn: data?.turn as TurnUsageRecord,
        cumulative: data?.cumulative as DetailedUsage,
        totalCost: (data?.totalCost as number) ?? 0,
      };
    }

    case AgentStreamEventType.turn_diff: {
      const data = event.data as Record<string, unknown> | undefined;
      return {
        type: 'turn_diff',
        changedFiles: (data?.changedFiles as string[]) ?? [],
        unifiedDiff: data?.unifiedDiff as string | undefined,
      };
    }

    case AgentStreamEventType.lint_error: {
      const data = event.data as Record<string, unknown> | undefined;
      return {
        type: 'lint_error',
        toolName: data?.toolName as string ?? '',
        output: event.content ?? event.message ?? '',
      };
    }

    case AgentStreamEventType.status:
      return { type: 'status', message: event.message ?? '' };

    case AgentStreamEventType.error:
      return { type: 'error', message: event.message ?? event.error ?? 'Unknown error' };

    case AgentStreamEventType.done:
      // 'done' is translated to run_complete at the bridge level, not here
      return null;

    case AgentStreamEventType.turn_complete:
      // Handled via hooks, not stream events
      return null;

    case AgentStreamEventType.agent_updated:
    case AgentStreamEventType.web_search_call:
      // Pass as status events
      return { type: 'status', message: event.message ?? `${event.type}` };

    case AgentStreamEventType.background_task_spawned: {
      const data = event.data as Record<string, unknown> | undefined;
      return {
        type: 'background_task_spawned',
        taskId: data?.taskId as string ?? '',
        label: data?.label as string ?? '',
      };
    }

    case AgentStreamEventType.background_task_progress: {
      const data = event.data as Record<string, unknown> | undefined;
      return {
        type: 'background_task_progress',
        taskId: data?.taskId as string ?? '',
        message: data?.message as string ?? event.message ?? '',
      };
    }

    case AgentStreamEventType.background_task_completed: {
      const data = event.data as Record<string, unknown> | undefined;
      return {
        type: 'background_task_completed',
        taskId: data?.taskId as string ?? '',
        label: data?.label as string ?? '',
        result: data?.result as string ?? '',
        elapsedMs: (data?.elapsedMs as number) ?? 0,
      };
    }

    case AgentStreamEventType.background_task_failed: {
      const data = event.data as Record<string, unknown> | undefined;
      return {
        type: 'background_task_failed',
        taskId: data?.taskId as string ?? '',
        label: data?.label as string ?? '',
        error: data?.error as string ?? '',
        elapsedMs: (data?.elapsedMs as number) ?? 0,
      };
    }

    case AgentStreamEventType.background_task_aborted: {
      const data = event.data as Record<string, unknown> | undefined;
      return {
        type: 'background_task_aborted',
        taskId: data?.taskId as string ?? '',
        label: data?.label as string ?? '',
        reason: data?.reason as string | undefined,
      };
    }

    default:
      return null;
  }
}

/** Safe JSON parse helper. */
function safeParseJson(str: string): Record<string, unknown> {
  try {
    return JSON.parse(str);
  } catch {
    return {};
  }
}

/**
 * Result of createEventBridge() -- a pair of RunHooks + onEvent callback
 * that bridge existing runner internals to CoreEvent emissions.
 */
export interface EventBridge {
  /** RunHooks to pass to runAgent(). */
  hooks: RunHooks;
  /** onEvent callback to pass to RunOptions. */
  onEvent: (event: AgentStreamEvent) => void;
}

export interface CreateEventBridgeOptions {
  /** Existing hooks to merge with (bridge hooks run after these). */
  existingHooks?: RunHooks;
  /** Existing onEvent to chain with (runs before bridge translation). */
  existingOnEvent?: (event: AgentStreamEvent) => void;
  /** Optional custom request ID factory for approval events. */
  approvalRequestIdFactory?: (request: ToolApprovalRequest) => string;
  /** Optional handler that can fully own the approval decision path. */
  onToolApprovalRequested?: (
    request: ToolApprovalRequest,
    requestId: string,
  ) => ToolApprovalResult | Promise<ToolApprovalResult>;
}

/**
 * Create an event bridge that translates RunHooks and AgentStreamEvent
 * into typed CoreEvent emissions on the given emitter.
 *
 * Usage:
 * ```ts
 * const emitter = new CoreEventEmitter();
 * const bridge = createEventBridge(emitter);
 * const result = await runAgent(agent, input, {
 *   stream: true,
 *   hooks: bridge.hooks,
 *   onEvent: bridge.onEvent,
 * });
 * ```
 */
export function createEventBridge(
  emitter: CoreEventEmitter,
  options?: CreateEventBridgeOptions,
): EventBridge {
  const existing = options?.existingHooks;
  const existingOnEvent = options?.existingOnEvent;

  const hooks: RunHooks = {
    onBeforeTurn: async (ctx) => {
      await existing?.onBeforeTurn?.(ctx);
      emitter.emit({
        type: 'turn_start',
        turnIndex: ctx.turnIndex,
        model: ctx.model,
      });
    },

    onAfterTurn: async (ctx, result) => {
      await existing?.onAfterTurn?.(ctx, result);
      emitter.emit({
        type: 'turn_complete',
        turnIndex: ctx.turnIndex,
        output: result.content,
        usage: result.usage,
      });
    },

    onBeforeToolExec: async (toolName, args, ctx) => {
      const proceed = existing?.onBeforeToolExec
        ? await existing.onBeforeToolExec(toolName, args, ctx)
        : true;
      // Tool start is emitted via onEvent (tool_call stream event), not here
      return proceed;
    },

    onAfterToolExec: async (toolName, args, result, ctx) => {
      const transformed = existing?.onAfterToolExec
        ? await existing.onAfterToolExec(toolName, args, result, ctx)
        : undefined;
      // Tool result is emitted via onEvent (tool_result stream event), not here
      return transformed;
    },

    onToolApproval: async (request: ToolApprovalRequest) => {
      const requestId = options?.approvalRequestIdFactory
        ? options.approvalRequestIdFactory(request)
        : `approval_${Date.now()}_${request.toolName}`;

      emitter.emit({
        type: 'tool_approval_request',
        toolName: request.toolName,
        args: request.args,
        requestId,
      });

      if (options?.onToolApprovalRequested) {
        return options.onToolApprovalRequested(request, requestId);
      }

      if (existing?.onToolApproval) {
        return existing.onToolApproval(request);
      }

      return { approved: true };
    },

    onRunComplete: async (result) => {
      await existing?.onRunComplete?.(result);
      if (result.error) {
        emitter.emit({
          type: 'run_error',
          error: result.error,
          partial: result.success,
        });
      } else {
        emitter.emit({
          type: 'run_complete',
          result,
        });
      }
    },
  };

  const onEvent = (event: AgentStreamEvent): void => {
    // Chain existing handler
    existingOnEvent?.(event);

    // Translate to CoreEvent
    const coreEvent = translateStreamEvent(event);
    if (coreEvent) {
      emitter.emit(coreEvent);
    }
  };

  return { hooks, onEvent };
}
