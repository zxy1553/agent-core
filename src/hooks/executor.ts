/**
 * Hook Command Executor -- Feature 72
 *
 * Executes hook commands as child processes with JSON stdin/stdout protocol.
 * Handles timeout, error isolation, and output parsing.
 *
 * Reference: Claude Code hooks.ts executeHookCommand, Gemini CLI hookExecutor.ts
 */

import { exec } from 'child_process';
import { getLogger } from '../logger';
import type { HookCommand, HookOutput, HookInput } from './types';

function log() { return getLogger().child('HookExecutor'); }

const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Result of executing a single hook command.
 */
export interface HookExecutionResult {
  /** Whether the command exited successfully (exit code 0). */
  success: boolean;

  /** Parsed JSON output from stdout, if any. */
  output?: HookOutput;

  /** Raw stdout string. */
  stdout: string;

  /** Raw stderr string. */
  stderr: string;

  /** Process exit code. */
  exitCode: number | null;

  /** Execution duration in milliseconds. */
  durationMs: number;

  /** Error message if the command failed to execute. */
  error?: string;
}

/**
 * Execute a single hook command.
 *
 * The command receives JSON input via stdin and may return JSON output via stdout.
 * Exit code semantics:
 *   0 -- success, stdout parsed as JSON output
 *   2 -- explicit block (BeforeTool: block tool execution)
 *   other -- error, stderr shown as warning but execution continues
 *
 * @param hookConfig The hook command configuration
 * @param input The hook input to send via stdin
 * @param cwd Working directory for the command
 * @returns Execution result
 */
export async function executeHookCommand(
  hookConfig: HookCommand,
  input: HookInput,
  cwd: string,
): Promise<HookExecutionResult> {
  const timeout = hookConfig.timeout ?? DEFAULT_TIMEOUT_MS;
  const startTime = Date.now();
  const hookName = hookConfig.name ?? hookConfig.command;

  log().debug('Executing hook command', {
    hook: hookName,
    event: input.hook_event_name,
    timeout,
  });

  return new Promise<HookExecutionResult>((resolve) => {
    try {
      // Use exec with shell: the command string is passed to the platform shell.
      // On Windows this uses cmd.exe, on Unix /bin/sh.
      // Unlike execFile, exec handles complex commands (pipes, redirects, etc.)
      // and properly passes the command string to the shell.
      const child = exec(
        hookConfig.command,
        {
          cwd,
          timeout,
          maxBuffer: 1024 * 1024, // 1MB
          env: {
            ...process.env,
            ...hookConfig.env,
          },
        },
        (error, stdout, stderr) => {
          const durationMs = Date.now() - startTime;
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const rawCode = error ? (error as any).code : 0;
          const exitCode: number | null = typeof rawCode === 'number' ? rawCode : null;

          // Parse stdout as JSON if possible
          let output: HookOutput | undefined;
          const trimmedStdout = stdout.trim();
          if (trimmedStdout) {
            try {
              output = JSON.parse(trimmedStdout) as HookOutput;
            } catch {
              // Not JSON -- that's fine, treat as plain text
              log().debug('Hook stdout is not JSON', { hook: hookName });
            }
          }

          if (error) {
            // Check if it was a timeout
            if ('killed' in error && error.killed) {
              log().warn('Hook command timed out', {
                hook: hookName,
                timeout,
                durationMs,
              });
              resolve({
                success: false,
                stdout: stdout || '',
                stderr: stderr || `Hook timed out after ${timeout}ms`,
                exitCode: null,
                durationMs,
                error: `Hook "${hookName}" timed out after ${timeout}ms`,
              });
              return;
            }

            log().debug('Hook command exited with error', {
              hook: hookName,
              exitCode,
              stderr: stderr?.substring(0, 200),
              durationMs,
            });

            resolve({
              success: false,
              output,
              stdout: stdout || '',
              stderr: stderr || '',
              exitCode: typeof exitCode === 'number' ? exitCode : null,
              durationMs,
              error: error.message,
            });
            return;
          }

          log().debug('Hook command completed', {
            hook: hookName,
            exitCode: 0,
            durationMs,
            hasOutput: !!output,
          });

          resolve({
            success: true,
            output,
            stdout: stdout || '',
            stderr: stderr || '',
            exitCode: 0,
            durationMs,
          });
        },
      );

      // Send input via stdin
      if (child.stdin) {
        child.stdin.write(JSON.stringify(input));
        child.stdin.end();
      }
    } catch (err) {
      const durationMs = Date.now() - startTime;
      const errorMsg = err instanceof Error ? err.message : String(err);
      log().error('Failed to spawn hook command', {
        hook: hookName,
        error: errorMsg,
      });
      resolve({
        success: false,
        stdout: '',
        stderr: errorMsg,
        exitCode: null,
        durationMs,
        error: errorMsg,
      });
    }
  });
}
