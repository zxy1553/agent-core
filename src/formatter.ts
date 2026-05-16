/**
 * Formatter Integration -- Feature 53
 *
 * Auto-runs code formatters after file-editing tool calls, before lint checks.
 * Supports built-in formatters with auto-detection and custom formatter definitions.
 *
 * Design references:
 *   - OpenCode: FormatService with built-in formatters, auto-detection via config files
 *     and dependencies, $FILE placeholder substitution
 *
 * This module is a pure utility with no dependency on the runner or session.
 */

import { exec } from 'child_process';
import { existsSync } from 'fs';
import { readFile } from 'fs/promises';
import { extname } from 'path';
import { getLogger } from './logger';

function log() { return getLogger().child('Formatter'); }

// ============================================================================
// Constants
// ============================================================================

/** Default timeout for formatter command execution (10 seconds). */
export const DEFAULT_FORMATTER_TIMEOUT = 10000;

/** Maximum output bytes to capture from formatter (for debugging). */
export const MAX_FORMATTER_OUTPUT_BYTES = 4096;

/**
 * Set of built-in tool names that modify files and should trigger formatting.
 * Includes multi_edit_file from Feature 34.
 */
export const FILE_FORMATTING_TOOLS: ReadonlySet<string> = new Set([
  'write_file',
  'edit_file',
  'apply_patch',
  'multi_edit_file',
]);

/**
 * Check whether a tool name is a file-editing tool that should trigger formatting.
 */
export function isFileFormattingTool(toolName: string): boolean {
  return FILE_FORMATTING_TOOLS.has(toolName);
}

// ============================================================================
// Types
// ============================================================================

/**
 * Information about a formatter: how to run it and which files it handles.
 */
export interface FormatterInfo {
  /** Unique name for this formatter (e.g., 'prettier', 'biome'). */
  name: string;
  /** Command to run. Use $FILE as placeholder for the file path. */
  command: string[];
  /** File extensions this formatter handles (e.g., ['.ts', '.tsx']). */
  extensions: string[];
  /** Environment variables to set when running the formatter. */
  environment?: Record<string, string>;
  /** Check if this formatter is available/enabled. Returns true if should be used. */
  enabled(): Promise<boolean>;
}

/**
 * Result of a formatter command execution.
 */
export interface FormatterResult {
  /** Whether the formatter command exited successfully (exit code 0). */
  success: boolean;
  /** Combined stdout + stderr output from the formatter (truncated). */
  output: string;
  /** Exit code of the formatter command (-1 for signal/error). */
  exitCode: number;
  /** Name of the formatter that was run. */
  formatterName: string;
}

/**
 * Configuration for a custom formatter.
 */
export interface CustomFormatterConfig {
  /** File extensions this formatter handles. */
  extensions: string[];
  /** Command to run. Use $FILE as placeholder. */
  command: string[];
  /** Environment variables to set. */
  environment?: Record<string, string>;
  /** Force enable (skip auto-detection). */
  force?: boolean;
}

/**
 * Configuration for the formatter integration.
 */
export interface FormatterConfig {
  /** Enable format-after-edit. Default: true. */
  enabled?: boolean;
  /** Timeout in milliseconds for formatter commands. */
  timeout?: number;
  /** Custom formatter definitions. */
  custom?: Record<string, CustomFormatterConfig>;
  /** Built-in formatters to disable by name. */
  disabled?: string[];
}

// ============================================================================
// Built-in Formatters
// ============================================================================

/**
 * Check if a command is available in PATH.
 */
async function which(command: string): Promise<boolean> {
  return new Promise((resolve) => {
    const isWindows = process.platform === 'win32';
    const cmd = isWindows ? 'where' : 'which';
    exec(`${cmd} ${command}`, (error) => {
      resolve(!error);
    });
  });
}

/**
 * Find a file by walking up from a directory.
 */
async function findUp(filename: string, startDir: string): Promise<string | null> {
  let current = startDir;
  const root = process.platform === 'win32' ? current.split(/[\\/]/)[0] : '/';

  while (current !== root && current.length > 0) {
    const filePath = `${current}/${filename}`;
    if (existsSync(filePath)) {
      return filePath;
    }
    const parent = current.split(/[\\/]/).slice(0, -1).join('/');
    if (parent === current) break;
    current = parent;
  }
  return null;
}

/**
 * Check if prettier is in package.json dependencies.
 */
async function hasPrettierDependency(startDir: string): Promise<boolean> {
  const pkgPath = await findUp('package.json', startDir);
  if (!pkgPath) return false;
  try {
    const content = await readFile(pkgPath, 'utf-8');
    const pkg = JSON.parse(content);
    return !!(pkg.dependencies?.prettier || pkg.devDependencies?.prettier);
  } catch {
    return false;
  }
}

/**
 * Check if biome config exists.
 */
async function hasBiomeConfig(startDir: string): Promise<boolean> {
  const biomeJson = await findUp('biome.json', startDir);
  if (biomeJson) return true;
  const biomeJsonc = await findUp('biome.jsonc', startDir);
  return !!biomeJsonc;
}

/**
 * Check if ruff is available and configured.
 */
async function hasRuffConfig(startDir: string): Promise<boolean> {
  if (!(await which('ruff'))) return false;
  const configs = ['pyproject.toml', 'ruff.toml', '.ruff.toml'];
  for (const config of configs) {
    const found = await findUp(config, startDir);
    if (found) {
      if (config === 'pyproject.toml') {
        try {
          const content = await readFile(found, 'utf-8');
          if (content.includes('[tool.ruff]')) return true;
        } catch { /* ignore */ }
      } else {
        return true;
      }
    }
  }
  return false;
}

/**
 * Check if .clang-format exists.
 */
async function hasClangFormatConfig(startDir: string): Promise<boolean> {
  const found = await findUp('.clang-format', startDir);
  return !!found;
}

// --- Built-in formatter definitions ---

const JS_TS_EXTENSIONS = [
  '.js', '.jsx', '.mjs', '.cjs',
  '.ts', '.tsx', '.mts', '.cts',
];

const WEB_EXTENSIONS = [
  ...JS_TS_EXTENSIONS,
  '.html', '.htm', '.css', '.scss', '.sass', '.less',
  '.vue', '.svelte',
  '.json', '.jsonc',
  '.yaml', '.yml',
  '.md', '.mdx',
  '.graphql', '.gql',
];

/** Prettier formatter -- requires prettier in package.json */
export const prettierFormatter: FormatterInfo = {
  name: 'prettier',
  command: ['npx', 'prettier', '--write', '$FILE'],
  extensions: WEB_EXTENSIONS,
  enabled: () => hasPrettierDependency(process.cwd()),
};

/** Biome formatter -- requires biome.json or biome.jsonc */
export const biomeFormatter: FormatterInfo = {
  name: 'biome',
  command: ['npx', '@biomejs/biome', 'check', '--write', '$FILE'],
  extensions: WEB_EXTENSIONS,
  enabled: () => hasBiomeConfig(process.cwd()),
};

/** Ruff formatter -- requires ruff command and config */
export const ruffFormatter: FormatterInfo = {
  name: 'ruff',
  command: ['ruff', 'format', '$FILE'],
  extensions: ['.py', '.pyi'],
  enabled: () => hasRuffConfig(process.cwd()),
};

/** Black formatter -- requires black command */
export const blackFormatter: FormatterInfo = {
  name: 'black',
  command: ['black', '$FILE'],
  extensions: ['.py', '.pyi'],
  enabled: () => which('black'),
};

/** gofmt -- requires gofmt command */
export const gofmtFormatter: FormatterInfo = {
  name: 'gofmt',
  command: ['gofmt', '-w', '$FILE'],
  extensions: ['.go'],
  enabled: () => which('gofmt'),
};

/** rustfmt -- requires rustfmt command */
export const rustfmtFormatter: FormatterInfo = {
  name: 'rustfmt',
  command: ['rustfmt', '$FILE'],
  extensions: ['.rs'],
  enabled: () => which('rustfmt'),
};

/** shfmt -- requires shfmt command */
export const shfmtFormatter: FormatterInfo = {
  name: 'shfmt',
  command: ['shfmt', '-w', '$FILE'],
  extensions: ['.sh', '.bash'],
  enabled: () => which('shfmt'),
};

/** dart format -- requires dart command */
export const dartFormatter: FormatterInfo = {
  name: 'dart',
  command: ['dart', 'format', '$FILE'],
  extensions: ['.dart'],
  enabled: () => which('dart'),
};

/** clang-format -- requires .clang-format config */
export const clangFormatFormatter: FormatterInfo = {
  name: 'clang-format',
  command: ['clang-format', '-i', '$FILE'],
  extensions: ['.c', '.cc', '.cpp', '.cxx', '.c++', '.h', '.hh', '.hpp', '.hxx', '.h++'],
  enabled: () => hasClangFormatConfig(process.cwd()),
};

/**
 * All built-in formatters in priority order.
 * Earlier formatters take precedence for the same extension.
 */
export const BUILTIN_FORMATTERS: FormatterInfo[] = [
  // JS/TS: prettier > biome (prettier is more common)
  prettierFormatter,
  biomeFormatter,
  // Python: ruff > black (ruff is faster and more modern)
  ruffFormatter,
  blackFormatter,
  // Other languages
  gofmtFormatter,
  rustfmtFormatter,
  shfmtFormatter,
  dartFormatter,
  clangFormatFormatter,
];

// ============================================================================
// FormatterRunner
// ============================================================================

/**
 * Executes formatter commands and captures results.
 *
 * Usage:
 * ```ts
 * const runner = new FormatterRunner();
 * const result = await runner.formatFile('/path/to/file.ts');
 * if (!result.success) {
 *   console.log('Formatter failed:', result.output);
 * }
 * ```
 */
export class FormatterRunner {
  private enabledCache: Map<string, boolean> = new Map();
  private formatters: FormatterInfo[] = [];
  private config: FormatterConfig | null = null;

  /**
   * Initialize the runner with configuration.
   * Must be called before formatFile() to apply custom/disabled formatters.
   */
  async init(config?: FormatterConfig): Promise<void> {
    this.config = config ?? null;

    if (config?.enabled === false) {
      log().info('Formatter integration disabled');
      this.formatters = [];
      return;
    }

    // Start with built-in formatters
    this.formatters = [...BUILTIN_FORMATTERS];

    // Remove disabled formatters
    const disabled = new Set(config?.disabled ?? []);
    this.formatters = this.formatters.filter((f) => !disabled.has(f.name));

    // Add custom formatters
    if (config?.custom) {
      for (const [name, custom] of Object.entries(config.custom)) {
        const customFormatter: FormatterInfo = {
          name,
          command: custom.command,
          extensions: custom.extensions,
          environment: custom.environment,
          enabled: custom.force ? async () => true : async () => true,
        };
        // Custom formatters are prepended (highest priority)
        this.formatters.unshift(customFormatter);
      }
    }

    log().debug('FormatterRunner initialized', {
      formatterCount: this.formatters.length,
      names: this.formatters.map((f) => f.name),
    });
  }

  /**
   * Get the appropriate formatter for a file extension.
   * Returns the first enabled formatter that handles the extension.
   */
  async getFormatterForExtension(ext: string): Promise<FormatterInfo | null> {
    // Normalize extension to start with dot
    const normalizedExt = ext.startsWith('.') ? ext : `.${ext}`;

    for (const formatter of this.formatters) {
      if (!formatter.extensions.includes(normalizedExt)) continue;

      // Check cache
      let isEnabled = this.enabledCache.get(formatter.name);
      if (isEnabled === undefined) {
        try {
          isEnabled = await formatter.enabled();
          this.enabledCache.set(formatter.name, isEnabled);
        } catch (err) {
          log().warn('Formatter enabled() check failed', {
            name: formatter.name,
            error: String(err),
          });
          isEnabled = false;
          this.enabledCache.set(formatter.name, false);
        }
      }

      if (isEnabled) {
        return formatter;
      }
    }

    return null;
  }

  /**
   * Format a file using the appropriate formatter.
   *
   * @param filePath - Absolute path to the file to format
   * @param cwd - Working directory for the formatter command
   * @param timeout - Timeout in milliseconds (default: 10000)
   * @returns FormatterResult with success status, output, and formatter name
   */
  async formatFile(
    filePath: string,
    cwd?: string,
    timeout?: number,
  ): Promise<FormatterResult> {
    const ext = extname(filePath);
    const formatter = await this.getFormatterForExtension(ext);

    if (!formatter) {
      log().debug('No formatter found for extension', { ext, file: filePath });
      return {
        success: true, // No formatter is not an error
        output: '',
        exitCode: 0,
        formatterName: 'none',
      };
    }

    const actualTimeout = timeout ?? this.config?.timeout ?? DEFAULT_FORMATTER_TIMEOUT;
    const actualCwd = cwd ?? process.cwd();

    // Replace $FILE placeholder in command
    const command = formatter.command.map((arg) => arg.replace('$FILE', filePath));

    log().debug('Running formatter', {
      name: formatter.name,
      command: command.join(' '),
      timeout: actualTimeout,
    });

    return new Promise<FormatterResult>((resolve) => {
      try {
        const child = exec(
          command.join(' '),
          {
            cwd: actualCwd,
            timeout: actualTimeout,
            maxBuffer: 1024 * 1024, // 1MB buffer
            windowsHide: true,
            env: { ...process.env, ...formatter.environment },
          },
          (error, stdout, stderr) => {
            let output = (stdout + (stderr ? '\n' + stderr : '')).trim();
            // Truncate output
            if (Buffer.byteLength(output, 'utf-8') > MAX_FORMATTER_OUTPUT_BYTES) {
              const buf = Buffer.from(output, 'utf-8');
              output = buf.subarray(0, MAX_FORMATTER_OUTPUT_BYTES).toString('utf-8');
            }

            if (error) {
              // Check for timeout (killed)
              if (error.killed || error.signal === 'SIGTERM') {
                log().warn('Formatter command timed out', {
                  name: formatter.name,
                  timeout: actualTimeout,
                });
                resolve({
                  success: false,
                  output: `Formatter timed out after ${actualTimeout}ms`,
                  exitCode: -1,
                  formatterName: formatter.name,
                });
                return;
              }

              // Non-zero exit code
              const exitCode = error.code ?? -1;
              log().info('Formatter returned errors', {
                name: formatter.name,
                exitCode,
                outputLength: output.length,
              });
              resolve({
                success: false,
                output,
                exitCode: typeof exitCode === 'number' ? exitCode : -1,
                formatterName: formatter.name,
              });
              return;
            }

            // Success
            log().info('Formatter succeeded', { name: formatter.name, file: filePath });
            resolve({
              success: true,
              output,
              exitCode: 0,
              formatterName: formatter.name,
            });
          },
        );

        // Handle spawn errors
        child.on('error', (err) => {
          log().warn('Formatter command spawn error', {
            name: formatter.name,
            error: String(err),
          });
          resolve({
            success: false,
            output: `Formatter failed to execute: ${err.message}`,
            exitCode: -1,
            formatterName: formatter.name,
          });
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log().warn('Formatter command setup error', { error: message });
        resolve({
          success: false,
          output: `Formatter failed: ${message}`,
          exitCode: -1,
          formatterName: formatter.name,
        });
      }
    });
  }

  /**
   * Get status of all formatters (for debugging/UI).
   */
  async getStatus(): Promise<Array<{ name: string; extensions: string[]; enabled: boolean }>> {
    const result = [];
    for (const formatter of this.formatters) {
      let isEnabled = this.enabledCache.get(formatter.name);
      if (isEnabled === undefined) {
        try {
          isEnabled = await formatter.enabled();
          this.enabledCache.set(formatter.name, isEnabled);
        } catch {
          isEnabled = false;
        }
      }
      result.push({
        name: formatter.name,
        extensions: formatter.extensions,
        enabled: isEnabled,
      });
    }
    return result;
  }
}

// ============================================================================
// Singleton for convenience
// ============================================================================

let globalFormatterRunner: FormatterRunner | null = null;

/**
 * Get the global formatter runner instance.
 * Returns null if not initialized.
 */
export function getFormatterRunner(): FormatterRunner | null {
  return globalFormatterRunner;
}

/**
 * Initialize the global formatter runner.
 */
export async function initFormatterRunner(config?: FormatterConfig): Promise<FormatterRunner> {
  globalFormatterRunner = new FormatterRunner();
  await globalFormatterRunner.init(config);
  return globalFormatterRunner;
}

/**
 * Format a file using the global runner (convenience function).
 */
export async function formatFile(
  filePath: string,
  cwd?: string,
  timeout?: number,
): Promise<FormatterResult> {
  const runner = getFormatterRunner();
  if (!runner) {
    return {
      success: true,
      output: '',
      exitCode: 0,
      formatterName: 'none',
    };
  }
  return runner.formatFile(filePath, cwd, timeout);
}
