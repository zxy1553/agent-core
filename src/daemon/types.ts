/**
 * Daemon Types -- Feature 70 (Task 1)
 *
 * Type definitions for the agent daemon system: scheduled task execution,
 * run records, and status reporting.
 */

// ============================================================================
// Trigger types
// ============================================================================

export interface CronTrigger {
  type: 'cron';
  expression: string;
  timezone?: string;
}

export interface IntervalTrigger {
  type: 'interval';
  intervalMs: number;
}

export type TaskTrigger = CronTrigger | IntervalTrigger;

// ============================================================================
// Scheduled task definition
// ============================================================================

export interface ScheduledTask {
  /** Unique task name (used as identifier). */
  name: string;
  /** Human-readable description. */
  description?: string;
  /** Named agent to run (from agents config). Falls back to default agent. */
  agent?: string;
  /** Prompt to send to the agent on each execution. Supports template vars. */
  prompt: string;
  /** When/how often to trigger the task. */
  trigger: TaskTrigger;
  /** Working directory for task execution. Default: process.cwd(). */
  cwd?: string;
  /** Whether the task is active. Default: true. */
  enabled?: boolean;
  /** Maximum execution time in minutes. Default: 30. */
  timeoutMinutes?: number;
  /** Maximum concurrent runs of this task. Default: 1. */
  maxConcurrent?: number;
  /** Failure handling strategy. Default: 'log'. */
  onFailure?: 'log' | 'retry';
  /** Maximum retry attempts (only when onFailure is 'retry'). Default: 3. */
  maxRetries?: number;
}

// ============================================================================
// Execution records
// ============================================================================

export interface TaskRunRecord {
  /** Name of the task that was executed. */
  taskName: string;
  /** ISO timestamp when the run started. */
  startedAt: string;
  /** ISO timestamp when the run completed. */
  completedAt: string;
  /** Duration of the run in milliseconds. */
  durationMs: number;
  /** Whether the run completed successfully. */
  success: boolean;
  /** Output/result from the agent execution. */
  output: string;
  /** Error message if the run failed. */
  error?: string;
  /** Which trigger type initiated this run. */
  triggerType: 'cron' | 'interval';
  /** Attempt number (1-based). */
  attempt: number;
  /** Token usage for the run. */
  usage?: { inputTokens: number; outputTokens: number };
}

// ============================================================================
// Status types
// ============================================================================

export interface DaemonTaskStatus {
  /** Task name. */
  name: string;
  /** Whether the task is enabled. */
  enabled: boolean;
  /** Trigger type for this task. */
  triggerType: 'cron' | 'interval';
  /** Number of currently active runs. */
  activeRuns: number;
  /** Total number of completed runs. */
  totalRuns: number;
  /** Most recent run record (if any). */
  lastRun?: TaskRunRecord;
}

export interface DaemonStatus {
  /** Whether the daemon is currently running. */
  running: boolean;
  /** ISO timestamp when the daemon was started. */
  startedAt: string;
  /** Status of each registered task. */
  tasks: DaemonTaskStatus[];
  /** Total number of task executions since daemon start. */
  totalExecutions: number;
}

// ============================================================================
// Prompt template variables
// ============================================================================

export interface PromptTemplateVars {
  /** Current date (YYYY-MM-DD). */
  date: string;
  /** Current time (HH:MM:SS). */
  time: string;
  /** Full datetime (ISO 8601). */
  datetime: string;
  /** Current working directory. */
  cwd: string;
  /** Name of the task being executed. */
  task_name: string;
}
