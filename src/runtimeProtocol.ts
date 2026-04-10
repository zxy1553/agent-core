/**
 * Runtime Event Protocol (Feature #81)
 *
 * Authoritative protocol definitions for runtime lifecycle events:
 * - Event family groupings (run, turn, content, tool, task, agent, diagnostic)
 * - Shared outcome types (RunOutcome, TurnOutcome, TaskOutcome, ApprovalOutcome)
 * - Classification helpers (isRunEvent, isTerminalEvent, getEventFamily, etc.)
 *
 * This module is pure types + pure functions. No side effects, no singletons.
 * It does NOT re-export event interfaces -- those remain in events.ts.
 */

import type { CoreEvent } from './events';
import type {
  RunStartEvent,
  RunCompleteEvent,
  RunErrorEvent,
  RunInterruptedEvent,
  TurnStartEvent,
  TurnCompleteEvent,
  ContentDeltaEvent,
  ContentDoneEvent,
  ThinkingDeltaEvent,
  ToolCallStartEvent,
  ToolCallDoneEvent,
  ToolApprovalRequestEvent,
  ToolApprovalResolvedEvent,
  BackgroundTaskSpawnedEvent,
  BackgroundTaskProgressEvent,
  BackgroundTaskCompletedEvent,
  BackgroundTaskFailedEvent,
  BackgroundTaskAbortedEvent,
  SubagentSpawnedEvent,
  SubagentCompletedEvent,
  UsageEvent,
  TurnDiffEvent,
  LintErrorEvent,
  CompactionStartEvent,
  CompactionDoneEvent,
  PlanUpdateEvent,
  CheckpointCreatedEvent,
  CheckpointRestoredEvent,
  StatusEvent,
  ErrorEvent,
  RuntimeRecoveryEvent,
  ToolSurfaceChangedEvent,
} from './events';

// ---------------------------------------------------------------------------
// Outcome types
// ---------------------------------------------------------------------------

/** How a run ended. */
export type RunOutcome = 'completed' | 'failed' | 'interrupted' | 'partial';

/** How a turn ended. */
export type TurnOutcome = 'completed' | 'tool_followup' | 'recovery';

/** How a task ended. */
export type TaskOutcome = 'completed' | 'failed' | 'aborted' | 'timed_out';

/** How an approval resolved. */
export type ApprovalOutcome = 'approved' | 'denied' | 'expired' | 'auto_approved';

// ---------------------------------------------------------------------------
// Event families
// ---------------------------------------------------------------------------

export type EventFamily = 'run' | 'turn' | 'content' | 'tool' | 'task' | 'agent' | 'diagnostic';

export type RunLifecycleEvent = RunStartEvent | RunCompleteEvent | RunErrorEvent | RunInterruptedEvent;
export type TurnLifecycleEvent = TurnStartEvent | TurnCompleteEvent;
export type ContentStreamEvent = ContentDeltaEvent | ContentDoneEvent | ThinkingDeltaEvent;
export type ToolLifecycleEvent = ToolCallStartEvent | ToolCallDoneEvent | ToolApprovalRequestEvent | ToolApprovalResolvedEvent;
export type TaskLifecycleEvent = BackgroundTaskSpawnedEvent | BackgroundTaskProgressEvent | BackgroundTaskCompletedEvent | BackgroundTaskFailedEvent | BackgroundTaskAbortedEvent;
export type AgentLifecycleEvent = SubagentSpawnedEvent | SubagentCompletedEvent;
export type DiagnosticEvent = UsageEvent | TurnDiffEvent | LintErrorEvent | CompactionStartEvent | CompactionDoneEvent | PlanUpdateEvent | CheckpointCreatedEvent | CheckpointRestoredEvent | StatusEvent | ErrorEvent | RuntimeRecoveryEvent | ToolSurfaceChangedEvent;

// ---------------------------------------------------------------------------
// Complete event type registry
// ---------------------------------------------------------------------------

const RUN_TYPES = new Set(['run_start', 'run_complete', 'run_error', 'run_interrupted']);
const TURN_TYPES = new Set(['turn_start', 'turn_complete']);
const CONTENT_TYPES = new Set(['content_delta', 'content_done', 'thinking_delta']);
const TOOL_TYPES = new Set(['tool_call_start', 'tool_call_done', 'tool_approval_request', 'tool_approval_resolved']);
const TASK_TYPES = new Set(['background_task_spawned', 'background_task_progress', 'background_task_completed', 'background_task_failed', 'background_task_aborted']);
const AGENT_TYPES = new Set(['subagent_spawned', 'subagent_completed']);
const DIAGNOSTIC_TYPES = new Set([
  'usage', 'turn_diff', 'lint_error', 'compaction_start', 'compaction_done',
  'plan_update', 'checkpoint_created', 'checkpoint_restored', 'status', 'error',
  'runtime_recovery', 'tool_surface_changed',
]);

const TERMINAL_TYPES = new Set([
  'run_complete', 'run_error', 'run_interrupted',
  'background_task_completed', 'background_task_failed', 'background_task_aborted',
  'subagent_completed',
]);

/** All known event type strings. */
export const ALL_EVENT_TYPES: ReadonlyArray<string> = [
  ...RUN_TYPES, ...TURN_TYPES, ...CONTENT_TYPES, ...TOOL_TYPES,
  ...TASK_TYPES, ...AGENT_TYPES, ...DIAGNOSTIC_TYPES,
];

// ---------------------------------------------------------------------------
// Family classification helpers
// ---------------------------------------------------------------------------

export function isRunEvent(e: CoreEvent): e is RunLifecycleEvent {
  return RUN_TYPES.has(e.type);
}

export function isTurnEvent(e: CoreEvent): e is TurnLifecycleEvent {
  return TURN_TYPES.has(e.type);
}

export function isContentEvent(e: CoreEvent): e is ContentStreamEvent {
  return CONTENT_TYPES.has(e.type);
}

export function isToolEvent(e: CoreEvent): e is ToolLifecycleEvent {
  return TOOL_TYPES.has(e.type);
}

export function isTaskEvent(e: CoreEvent): e is TaskLifecycleEvent {
  return TASK_TYPES.has(e.type);
}

export function isAgentEvent(e: CoreEvent): e is AgentLifecycleEvent {
  return AGENT_TYPES.has(e.type);
}

export function isDiagnosticEvent(e: CoreEvent): e is DiagnosticEvent {
  return DIAGNOSTIC_TYPES.has(e.type);
}

export function isTerminalEvent(e: CoreEvent): boolean {
  return TERMINAL_TYPES.has(e.type);
}

export function getEventFamily(e: CoreEvent): EventFamily {
  if (RUN_TYPES.has(e.type)) return 'run';
  if (TURN_TYPES.has(e.type)) return 'turn';
  if (CONTENT_TYPES.has(e.type)) return 'content';
  if (TOOL_TYPES.has(e.type)) return 'tool';
  if (TASK_TYPES.has(e.type)) return 'task';
  if (AGENT_TYPES.has(e.type)) return 'agent';
  return 'diagnostic';
}

// ---------------------------------------------------------------------------
// Outcome extraction
// ---------------------------------------------------------------------------

/**
 * Extract the outcome from a terminal event.
 * Returns undefined for non-terminal / non-outcome events.
 */
export function getEventOutcome(e: CoreEvent): string | undefined {
  if ('outcome' in e && typeof (e as unknown as Record<string, unknown>).outcome === 'string') {
    return (e as unknown as Record<string, unknown>).outcome as string;
  }
  return undefined;
}
