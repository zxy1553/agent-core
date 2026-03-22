/**
 * Lint-after-Edit -- Feature 30
 *
 * Runs a configurable linter / type-checker after every file-editing tool call.
 * When lint errors are detected, they are appended to the tool result so the
 * LLM can self-correct on the next turn.
 *
 * Design references:
 *   - Aider: Linter class with configurable --lint-cmd, auto-retry
 *   - OpenCode: LSP.touchFile() + LSP.diagnostics() appended to tool output
 *
 * This module is a pure utility with no dependency on the runner or session.
 */

import { exec } from 'child_process';
import { getLogger } from './logger';

function log() { return getLogger().child('Lint'); }

// ============================================================================
// Constants
// ============================================================================

/** Default lint command when none is configured. */
export const DEFAULT_LINT_COMMAND = 'npx tsc --noEmit';

/** Default timeout for lint command execution (30 seconds). */
export const DEFAULT_LINT_TIMEOUT = 30000;

/** Maximum lines of lint output before truncation. */
export const MAX_LINT_OUTPUT_LINES = 50;

/** Maximum bytes of lint output before truncation. */
export const MAX_LINT_OUTPUT_BYTES = 4096;

/**
 * Set of built-in tool names that modify files and should trigger lint.
 */
export const FILE_EDITING_TOOLS: ReadonlySet<string> = new Set([
  'write_file',
  'edit_file',
  'apply_patch',
]);

/**
 * Check whether a tool name is a file-editing tool that should trigger lint.
 */
export function isFileEditingTool(toolName: string): boolean {
  return FILE_EDITING_TOOLS.has(toolName);
}

// ============================================================================
// Types
// ============================================================================

/**
 * Configuration for the lint-after-edit feature.
 */
export interface LintConfig {
  /** Enable lint-after-edit. */
  enabled?: boolean;
  /** Lint command to run (project-wide, no file arguments). */
  command?: string;
  /** Working directory for the lint command. */
  cwd?: string;
  /** Timeout in milliseconds for the lint command. */
  timeout?: number;
}

/**
 * Result of a lint command execution.
 */
export interface LintResult {
  /** Whether the lint command exited successfully (exit code 0). */
  success: boolean;
  /** Combined stdout + stderr output from the lint command. */
  output: string;
  /** Exit code of the lint command (-1 for signal/error). */
  exitCode: number;
}

// ============================================================================
// LintRunner
// ============================================================================

/**
 * Executes lint commands and captures results.
 *
 * Usage:
 * ```ts
 * const runner = new LintRunner();
 * const result = await runner.run({ enabled: true, command: 'npx tsc --noEmit' });
 * if (!result.success) {
 *   console.log('Lint errors:', result.output);
 * }
 * ```
 */
export class LintRunner {
  /**
   * Run the configured lint command.
   *
   * @param config - Lint configuration (command, cwd, timeout)
   * @returns LintResult with success status, output, and exit code
   */
  async run(config: LintConfig): Promise<LintResult> {
    const command = config.command || DEFAULT_LINT_COMMAND;
    const cwd = config.cwd || process.cwd();
    const timeout = config.timeout || DEFAULT_LINT_TIMEOUT;

    log().debug('Running lint command', { command, cwd, timeout });

    return new Promise<LintResult>((resolve) => {
      try {
        const child = exec(
          command,
          {
            cwd,
            timeout,
            maxBuffer: 1024 * 1024, // 1MB buffer
            windowsHide: true,
          },
          (error, stdout, stderr) => {
            const output = (stdout + (stderr ? '\n' + stderr : '')).trim();

            if (error) {
              // Check for timeout (killed)
              if (error.killed || error.signal === 'SIGTERM') {
                log().warn('Lint command timed out', { command, timeout });
                resolve({
                  success: false,
                  output: `Lint command timed out after ${timeout}ms:\n${output}`.trim(),
                  exitCode: -1,
                });
                return;
              }

              // Non-zero exit code (lint errors found)
              const exitCode = error.code ?? -1;
              log().info('[Feature 30] Lint command returned errors', { command, exitCode, outputLength: output.length });
              resolve({
                success: false,
                output,
                exitCode: typeof exitCode === 'number' ? exitCode : -1,
              });
              return;
            }

            // Success (exit code 0)
            log().info('[Feature 30] Lint command passed', { command, outputLength: output.length });
            resolve({
              success: true,
              output,
              exitCode: 0,
            });
          },
        );

        // Handle spawn errors (command not found, etc.)
        child.on('error', (err) => {
          log().warn('Lint command spawn error', { command, error: String(err) });
          resolve({
            success: false,
            output: `Lint command failed to execute: ${err.message}`,
            exitCode: -1,
          });
        });
      } catch (err) {
        // Synchronous errors during exec() setup
        const message = err instanceof Error ? err.message : String(err);
        log().warn('Lint command setup error', { command, error: message });
        resolve({
          success: false,
          output: `Lint command failed: ${message}`,
          exitCode: -1,
        });
      }
    });
  }
}

// ============================================================================
// formatLintErrors -- wrap lint output for LLM consumption
// ============================================================================

/**
 * Format lint errors for inclusion in tool results.
 *
 * Wraps the lint output in `<lint_errors>` XML tags and truncates if too long.
 * The format is designed for LLM consumption -- the LLM sees the errors and
 * can self-correct on the next turn.
 *
 * @param lintOutput - Raw lint command output (stdout + stderr)
 * @returns Formatted string to append to the tool result
 */
export function formatLintErrors(lintOutput: string): string {
  let output = lintOutput;
  let wasTruncated = false;

  // Truncate by lines
  const lines = output.split('\n');
  if (lines.length > MAX_LINT_OUTPUT_LINES) {
    output = lines.slice(0, MAX_LINT_OUTPUT_LINES).join('\n');
    wasTruncated = true;
  }

  // Truncate by bytes
  if (Buffer.byteLength(output, 'utf-8') > MAX_LINT_OUTPUT_BYTES) {
    // Cut at byte boundary (safe for UTF-8 since we just trim)
    const buf = Buffer.from(output, 'utf-8');
    output = buf.subarray(0, MAX_LINT_OUTPUT_BYTES).toString('utf-8');
    // Trim to last complete line to avoid partial line
    const lastNewline = output.lastIndexOf('\n');
    if (lastNewline > 0) {
      output = output.substring(0, lastNewline);
    }
    wasTruncated = true;
  }

  const truncationNote = wasTruncated
    ? '\n... (output truncated)'
    : '';

  return `\n\nLint errors detected. Please fix the issues below:\n<lint_errors>\n${output}${truncationNote}\n</lint_errors>`;
}
