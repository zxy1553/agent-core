/**
 * CoreEvent types for TUI consumption.
 * Copied from core src/events.ts -- TUI does NOT import from core directly.
 */

// ---------------------------------------------------------------------------
// Step/Plan types
// ---------------------------------------------------------------------------

export type StepStatus = 'pending' | 'in_progress' | 'completed';

export interface PlanItem {
  step: string;
  status: StepStatus;
}

// ---------------------------------------------------------------------------
// Usage types
// ---------------------------------------------------------------------------

export interface DetailedUsage {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
}

export interface TurnUsageRecord {
  turnIndex: number;
  timestamp: number;
  model: string;
  usage: DetailedUsage;
  cost?: number;
}

// ---------------------------------------------------------------------------
// CoreEvent -- discriminated union
// ---------------------------------------------------------------------------

export interface ContentDeltaEvent {
  type: 'content_delta';
  text: string;
}

export interface ContentDoneEvent {
  type: 'content_done';
}

export interface ThinkingDeltaEvent {
  type: 'thinking_delta';
  text: string;
}

export interface ToolCallStartEvent {
  type: 'tool_call_start';
  toolName: string;
  args: Record<string, unknown>;
  callId: string;
}

export interface ToolCallDoneEvent {
  type: 'tool_call_done';
  toolName: string;
  result: string;
  displayContent?: string;
  errorType?: string;
  duration: number;
}

export interface ToolApprovalRequestEvent {
  type: 'tool_approval_request';
  toolName: string;
  args: Record<string, unknown>;
  requestId: string;
}

export interface PlanUpdateEvent {
  type: 'plan_update';
  steps: PlanItem[];
}

export interface UsageEvent {
  type: 'usage';
  turn: TurnUsageRecord;
  cumulative: DetailedUsage;
  totalCost: number;
}

export interface TurnDiffEvent {
  type: 'turn_diff';
  changedFiles: string[];
  unifiedDiff?: string;
}

export interface RunStartEvent {
  type: 'run_start';
}

export interface RunCompleteEvent {
  type: 'run_complete';
  result: {
    success: boolean;
    output: string;
    error?: { message: string };
  };
}

export interface RunErrorEvent {
  type: 'run_error';
  error: { message: string };
  partial: boolean;
}

export interface RunInterruptedEvent {
  type: 'run_interrupted';
  outcome: 'interrupted';
  reason?: string;
}

export interface StatusEvent {
  type: 'status';
  message: string;
}

export interface ErrorEvent {
  type: 'error';
  message: string;
}

export interface TurnStartEvent {
  type: 'turn_start';
  turnIndex: number;
  model: string;
}

export interface TurnCompleteEvent {
  type: 'turn_complete';
  turnIndex: number;
  output: string;
}

export interface CompactionStartEvent {
  type: 'compaction_start';
}

export interface CompactionDoneEvent {
  type: 'compaction_done';
  freedTokens: number;
  method: 'prune' | 'summarize';
}

export type CoreEvent =
  | ContentDeltaEvent
  | ContentDoneEvent
  | ThinkingDeltaEvent
  | ToolCallStartEvent
  | ToolCallDoneEvent
  | ToolApprovalRequestEvent
  | PlanUpdateEvent
  | UsageEvent
  | TurnDiffEvent
  | RunStartEvent
  | RunCompleteEvent
  | RunErrorEvent
  | RunInterruptedEvent
  | StatusEvent
  | ErrorEvent
  | TurnStartEvent
  | TurnCompleteEvent
  | CompactionStartEvent
  | CompactionDoneEvent;

// ---------------------------------------------------------------------------
// CoreEventEnvelope -- wraps a CoreEvent with metadata
// ---------------------------------------------------------------------------

export interface CoreEventEnvelope {
  seq: number;
  timestamp: number;
  correlationId: string;
  event: CoreEvent;
}

// ---------------------------------------------------------------------------
// Session / UI types
// ---------------------------------------------------------------------------

export interface SessionInfo {
  sessionId: string;
  model: string;
  messageCount: number;
  turnCount: number;
  isRunning: boolean;
  clientCount: number;
}

export interface Message {
  role: 'user' | 'assistant' | 'system' | 'error';
  content: string;
  timestamp: number;
}

export interface ToolCall {
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
  status: 'running' | 'done' | 'error';
  result?: string;
  duration?: number;
  errorType?: string;
  startTime: number;
}

export interface PendingApproval {
  requestId: string;
  toolName: string;
  args: Record<string, unknown>;
}
