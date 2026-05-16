/**
 * Task Family Types (Feature #82)
 *
 * Shared lifecycle types across all task-like execution families:
 * - Foreground turns (TaskManager, Feature 21)
 * - Background shell tasks (BackgroundTaskManager, Feature 22)
 * - Sub-agent tasks (SubAgentManager, Feature 18)
 *
 * These are overlay types -- existing managers keep their internal types.
 * Use toTaskFamilyState() and toTaskFamilyResult() to convert.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The three execution families in agent-core. */
export type TaskFamilyKind = 'foreground' | 'background_shell' | 'subagent';

/** Normalized lifecycle state shared across all task families. */
export type TaskFamilyState = 'pending' | 'running' | 'completed' | 'failed' | 'aborted';

/** Normalized result shared across all task families. */
export interface TaskFamilyResult {
  success: boolean;
  output?: string;
  error?: string;
  elapsedMs?: number;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** All task family kinds. */
export const TASK_FAMILY_KINDS: readonly TaskFamilyKind[] = ['foreground', 'background_shell', 'subagent'];

/** Terminal states -- once reached, the task will not change state again. */
export const TASK_FAMILY_TERMINAL_STATES: ReadonlySet<TaskFamilyState> = new Set(['completed', 'failed', 'aborted']);

// ---------------------------------------------------------------------------
// Conversion helpers
// ---------------------------------------------------------------------------

/** Known state strings from all managers. */
const STATE_MAP: Record<string, TaskFamilyState> = {
  pending: 'pending',
  running: 'running',
  completed: 'completed',
  failed: 'failed',
  aborted: 'aborted',
  aborting: 'aborted',
};

/**
 * Convert any manager's state string to a normalized TaskFamilyState.
 * Unknown states map to 'failed' (safe default -- surfaces the problem).
 */
export function toTaskFamilyState(state: string): TaskFamilyState {
  return STATE_MAP[state] ?? 'failed';
}

/**
 * Convert a result-like object to a normalized TaskFamilyResult.
 * Accepts any object with { success, output?, error?, elapsedMs? }.
 */
export function toTaskFamilyResult(input: {
  success: boolean;
  output?: string;
  error?: string;
  elapsedMs?: number;
}): TaskFamilyResult {
  return {
    success: input.success,
    output: input.output,
    error: input.error,
    elapsedMs: input.elapsedMs,
  };
}

/**
 * Check if a state is terminal (task will not change state again).
 */
export function isTerminalTaskState(state: TaskFamilyState): boolean {
  return TASK_FAMILY_TERMINAL_STATES.has(state);
}
