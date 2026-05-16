/**
 * Background Task Tools (Feature #22)
 *
 * Three LLM tools for managing background tasks:
 * 1. spawn_background_task -- spawn a shell command as a background task
 * 2. check_background_tasks -- list all background tasks with status
 * 3. get_background_task_result -- get detailed result of a specific task
 *
 * These tools allow the agent to launch long-running operations (tests, builds,
 * deployments) without blocking the main conversation loop.
 *
 * All tools delegate to BackgroundTaskManager (src/backgroundTask.ts).
 *
 * References:
 * - Codex: spawn_agent, wait tools (collab.rs)
 * - Gemini CLI: is_background parameter on shell tool
 */

import type { ToolDefinition } from '../types';
import type { BackgroundTaskManager } from '../backgroundTask';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Min wait timeout in ms (Codex pattern: 10s floor). */
const MIN_WAIT_TIMEOUT_MS = 10_000;

/** Max wait timeout in ms (Codex pattern: 300s ceiling). */
const MAX_WAIT_TIMEOUT_MS = 300_000;

// ---------------------------------------------------------------------------
// Tool factory
// ---------------------------------------------------------------------------

/**
 * Create the three background task tools.
 *
 * @param manager - The BackgroundTaskManager instance to delegate to.
 *                  Typically initialized once per agent run and passed here.
 */
export function createBackgroundTaskTools(
  manager: BackgroundTaskManager,
): ToolDefinition[] {
  // -----------------------------------------------------------------------
  // 1. spawn_background_task
  // -----------------------------------------------------------------------
  const spawnTool: ToolDefinition = {
    name: 'spawn_background_task',
    description:
      'Spawn a shell command as a background task. The command runs asynchronously ' +
      'and does NOT block the conversation. Returns a task ID that can be used ' +
      'with check_background_tasks or get_background_task_result to monitor progress ' +
      'and retrieve output. Use this for long-running operations like test suites, ' +
      'builds, or deployments.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The shell command to execute in the background.' },
        label: { type: 'string', description: 'Human-readable label for the task (e.g. "Run unit tests"). Defaults to the command.' },
        timeout_ms: { type: 'number', description: 'Timeout in milliseconds. The task will be terminated after this duration. 0 or omit for no timeout.' },
      },
      required: ['command'],
    },
    requiresApproval: 'always', // AC-22.9: shell execution always requires approval
    supportsParallel: false, // Mutating operation
    execute: async (args: Record<string, unknown>) => {
      const command = args.command as string;
      const label = (args.label as string) || command;
      const timeoutMs = args.timeout_ms as number | undefined;

      if (!command || command.trim().length === 0) {
        return 'Error: command parameter is required and must not be empty.';
      }

      const info = manager.spawn({
        label,
        command,
        timeoutMs: timeoutMs && timeoutMs > 0 ? timeoutMs : undefined,
      });

      return JSON.stringify({
        taskId: info.taskId,
        label: info.label,
        status: info.state,
        message: `Background task spawned. Use check_background_tasks or ` +
          `get_background_task_result with task_id="${info.taskId}" to monitor.`,
      });
    },
  };

  // -----------------------------------------------------------------------
  // 2. check_background_tasks
  // -----------------------------------------------------------------------
  const checkTool: ToolDefinition = {
    name: 'check_background_tasks',
    description:
      'List all background tasks with their current status. Returns an array of ' +
      'task objects with taskId, label, status, command, elapsedMs, and result/error ' +
      'if the task has completed. Use this to get an overview of all background work.',
    parameters: { type: 'object', properties: {} },
    requiresApproval: 'never', // Read-only
    supportsParallel: true,
    execute: async () => {
      const tasks = manager.list();

      if (tasks.length === 0) {
        return 'No background tasks.';
      }

      const summary = tasks.map((t) => ({
        taskId: t.taskId,
        label: t.label,
        status: t.state,
        command: t.command,
        elapsedMs: t.elapsedMs,
        ...(t.result !== undefined ? { result: t.result.substring(0, 500) } : {}),
        ...(t.error !== undefined ? { error: t.error } : {}),
      }));

      return JSON.stringify(summary, null, 2);
    },
  };

  // -----------------------------------------------------------------------
  // 3. get_background_task_result
  // -----------------------------------------------------------------------
  const getResultTool: ToolDefinition = {
    name: 'get_background_task_result',
    description:
      'Get the detailed result of a specific background task. If the task is ' +
      'still running and wait=true, blocks until the task completes or the ' +
      'timeout elapses. Returns the full output, exit status, and metadata.',
    parameters: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: 'The task ID to query (returned by spawn_background_task).' },
        wait: { type: 'boolean', description: 'If true, block until the task completes. Default: false.' },
        timeout_ms: { type: 'number', description: 'Max wait time in ms when wait=true. Clamped to min 10s, max 300s.' },
      },
      required: ['task_id'],
    },
    requiresApproval: 'never', // Read-only (may block but does not execute)
    supportsParallel: true,
    execute: async (args: Record<string, unknown>) => {
      const taskId = args.task_id as string;
      const wait = args.wait as boolean | undefined;
      const timeoutMs = args.timeout_ms as number | undefined;

      if (!taskId || taskId.trim().length === 0) {
        return 'Error: task_id parameter is required.';
      }

      let info = manager.get(taskId);
      if (!info) {
        return `Error: No background task found with id "${taskId}".`;
      }

      // If wait is requested and task is still active, block
      if (wait && (info.state === 'pending' || info.state === 'running')) {
        // Clamp timeout (Codex pattern)
        let clampedTimeout: number | undefined;
        if (timeoutMs !== undefined && timeoutMs > 0) {
          clampedTimeout = Math.max(MIN_WAIT_TIMEOUT_MS, Math.min(MAX_WAIT_TIMEOUT_MS, timeoutMs));
        }
        // Default to 60s if wait=true but no timeout specified
        if (!clampedTimeout) {
          clampedTimeout = 60_000;
        }

        info = await manager.waitForCompletion(taskId, clampedTimeout) ?? info;
      }

      return JSON.stringify({
        taskId: info.taskId,
        label: info.label,
        status: info.state,
        command: info.command,
        elapsedMs: info.elapsedMs,
        ...(info.result !== undefined ? { result: info.result } : {}),
        ...(info.error !== undefined ? { error: info.error } : {}),
      });
    },
  };

  return [spawnTool, checkTool, getResultTool];
}
