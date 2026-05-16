/**
 * E2E Test Infrastructure -- TestRig + InteractiveRun (Feature #54)
 *
 * Provides a reusable PTY-based test harness for end-to-end CLI testing.
 * Inspired by gemini-cli packages/test-utils/src/test-rig.ts.
 *
 * InteractiveRun: wraps a node-pty process with type/sendKeys/expectText/expectExit.
 * TestRig: manages temp dirs, config files, process lifecycle, spawns CLI in PTY or pipe mode.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import * as pty from '@lydell/node-pty';

// ---------------------------------------------------------------------------
// ANSI stripping (inline to avoid ESM-only strip-ansi dependency)
// ---------------------------------------------------------------------------

// Standard ANSI escape code regex -- covers CSI, OSC, and other sequences.
// eslint-disable-next-line no-control-regex
const ANSI_REGEX = /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><~]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_REGEX, '');
}

// ---------------------------------------------------------------------------
// Polling utility
// ---------------------------------------------------------------------------

export interface PollOptions {
  timeout: number;
  interval: number;
}

/**
 * Poll a predicate function until it returns true or timeout is reached.
 * Returns true if the predicate was satisfied, false on timeout.
 */
export async function poll(
  predicate: () => boolean,
  timeout: number,
  interval = 200,
): Promise<boolean> {
  const startTime = Date.now();
  while (Date.now() - startTime < timeout) {
    if (predicate()) {
      return true;
    }
    await sleep(interval);
  }
  return false;
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

const DEFAULT_TIMEOUT = process.env['CI'] ? 60000 : 15000;
const DEFAULT_POLL_INTERVAL = 200;

// ---------------------------------------------------------------------------
// InteractiveRun
// ---------------------------------------------------------------------------

export class InteractiveRun {
  private ptyProcess: pty.IPty;
  private _rawOutput = '';
  private _exited = false;
  private _exitCode: number | null = null;

  constructor(ptyProcess: pty.IPty) {
    this.ptyProcess = ptyProcess;
    ptyProcess.onData((data: string) => {
      this._rawOutput += data;
      if (process.env['VERBOSE'] === 'true') {
        process.stdout.write(data);
      }
    });
    ptyProcess.onExit(({ exitCode }) => {
      this._exited = true;
      this._exitCode = exitCode;
    });
  }

  /** Raw accumulated output including ANSI escape codes. */
  get rawOutput(): string {
    return this._rawOutput;
  }

  /** Accumulated output with ANSI escape codes stripped. */
  get output(): string {
    return stripAnsi(this._rawOutput);
  }

  /** Whether the PTY process has exited. */
  get exited(): boolean {
    return this._exited;
  }

  /**
   * Clear the accumulated output buffer.
   * Useful for focusing assertions on output from a specific interaction.
   */
  clearOutput(): void {
    this._rawOutput = '';
  }

  /**
   * Poll until the given text appears in the stripped output (case-insensitive).
   * Throws if text does not appear within the timeout.
   */
  async expectText(text: string, timeout?: number): Promise<void> {
    const t = timeout ?? DEFAULT_TIMEOUT;
    const found = await poll(
      () => this.output.toLowerCase().includes(text.toLowerCase()),
      t,
      DEFAULT_POLL_INTERVAL,
    );
    if (!found) {
      throw new Error(
        `expectText timed out after ${t}ms waiting for "${text}".\n` +
        `Stripped output (last 500 chars):\n${this.output.slice(-500)}`,
      );
    }
  }

  /**
   * Type characters one by one, waiting for each to be echoed back.
   * Best for short inputs where echo confirmation matters.
   */
  async type(text: string): Promise<void> {
    let typedSoFar = '';
    for (const char of text) {
      if (char === '\r') {
        // Small delay before Enter to avoid race conditions
        await sleep(50);
      }
      this.ptyProcess.write(char);
      typedSoFar += char;

      const found = await poll(
        () => stripAnsi(this._rawOutput).includes(typedSoFar),
        5000,
        10,
      );
      if (!found) {
        throw new Error(
          `type() timed out waiting for echo of "${typedSoFar}".\n` +
          `Stripped output:\n${this.output}`,
        );
      }
    }
  }

  /**
   * Send keystrokes one character at a time with a small delay between each.
   * Unlike type(), does NOT wait for echo. Use for commands, special keys, or
   * inputs where echo may not happen (e.g. password prompts).
   */
  async sendKeys(text: string, delayMs = 5): Promise<void> {
    for (const char of text) {
      this.ptyProcess.write(char);
      await sleep(delayMs);
    }
  }

  /**
   * Send an entire string at once (paste-like). May trigger paste detection
   * in some terminals.
   */
  async sendText(text: string): Promise<void> {
    this.ptyProcess.write(text);
    await sleep(5);
  }

  /**
   * Shorthand for sendKeys(text + '\r') -- sends text followed by Enter.
   */
  async sendLine(text: string): Promise<void> {
    await this.sendKeys(text);
    await sleep(30);
    this.ptyProcess.write('\r');
    await sleep(5);
  }

  /**
   * Wait for the PTY process to exit. Returns the exit code.
   * Throws on timeout.
   */
  async expectExit(timeout?: number): Promise<number> {
    const t = timeout ?? 60000;
    if (this._exited) {
      return this._exitCode ?? -1;
    }
    return new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`expectExit timed out after ${t}ms. Process did not exit.`));
      }, t);

      // Check if already exited during the setup
      if (this._exited) {
        clearTimeout(timer);
        resolve(this._exitCode ?? -1);
        return;
      }

      this.ptyProcess.onExit(({ exitCode }) => {
        clearTimeout(timer);
        resolve(exitCode);
      });
    });
  }

  /**
   * Forcefully terminate the PTY process.
   */
  kill(): void {
    try {
      this.ptyProcess.kill();
    } catch {
      // Process may already be dead -- ignore
    }
  }
}

// ---------------------------------------------------------------------------
// TestRig
// ---------------------------------------------------------------------------

export interface TestRigSetupOptions {
  /** Override agent-core.json config fields. */
  config?: Record<string, unknown>;
  /** Environment variables to set for spawned processes. */
  env?: Record<string, string>;
}

export interface RunOptions {
  /** Additional CLI arguments. */
  args?: string[];
  /** Text to pipe to stdin (non-interactive mode only). */
  stdin?: string;
  /** Timeout in ms (default: 300000). */
  timeout?: number;
  /** Extra environment variables. */
  env?: Record<string, string>;
}

export interface InteractiveRunOptions {
  /** Additional CLI arguments. */
  args?: string[];
  /** Extra environment variables. */
  env?: Record<string, string>;
  /** PTY columns (default: 120). */
  cols?: number;
  /** PTY rows (default: 40). */
  rows?: number;
}

export class TestRig {
  testDir: string | null = null;
  testName?: string;
  private _interactiveRuns: InteractiveRun[] = [];
  private _spawnedProcesses: ChildProcess[] = [];
  private _defaultEnv: Record<string, string> = {};

  /**
   * Set up the test rig: create temp directories, write config files.
   */
  setup(testName: string, options: TestRigSetupOptions = {}): void {
    this.testName = testName;
    const sanitized = testName
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '-')
      .replace(/-+/g, '-');
    this.testDir = join(tmpdir(), 'agent-core-tests', sanitized + '-' + Date.now());
    mkdirSync(this.testDir, { recursive: true });

    if (options.env) {
      this._defaultEnv = { ...options.env };
    }

    // Write a minimal agent-core.json config so the CLI can initialize
    const config = {
      provider: 'deepseek',
      model: 'test-model',
      logLevel: 'silent',
      ...options.config,
    };
    writeFileSync(
      join(this.testDir, 'agent-core.json'),
      JSON.stringify(config, null, 2),
    );
  }

  /**
   * Create a file in the test working directory.
   */
  createFile(fileName: string, content: string): string {
    if (!this.testDir) throw new Error('TestRig.setup() must be called first.');
    const filePath = join(this.testDir, fileName);
    const dir = join(filePath, '..');
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(filePath, content);
    return filePath;
  }

  /**
   * Read a file from the test working directory.
   */
  readFile(fileName: string): string {
    if (!this.testDir) throw new Error('TestRig.setup() must be called first.');
    return readFileSync(join(this.testDir, fileName), 'utf-8');
  }

  /**
   * Check if a file exists in the test working directory.
   */
  fileExists(fileName: string): boolean {
    if (!this.testDir) throw new Error('TestRig.setup() must be called first.');
    return existsSync(join(this.testDir, fileName));
  }

  /**
   * Spawn the agent-core CLI in interactive PTY mode.
   * Returns an InteractiveRun for programmatic interaction.
   */
  runInteractive(options: InteractiveRunOptions = {}): InteractiveRun {
    if (!this.testDir) throw new Error('TestRig.setup() must be called first.');

    const entryPoint = join(__dirname, '..', 'chat.js');
    const args = options.args ?? [];

    const envVars: Record<string, string> = {
      ...process.env as Record<string, string>,
      ...this._defaultEnv,
      ...options.env,
    };

    // Remove undefined values
    const cleanEnv = Object.fromEntries(
      Object.entries(envVars).filter(([, v]) => v !== undefined),
    ) as Record<string, string>;

    const ptyProcess = pty.spawn(process.execPath, [entryPoint, ...args], {
      name: 'xterm-color',
      cols: options.cols ?? 120,
      rows: options.rows ?? 40,
      cwd: this.testDir,
      env: cleanEnv,
    });

    const run = new InteractiveRun(ptyProcess);
    this._interactiveRuns.push(run);
    return run;
  }

  /**
   * Spawn a generic command in interactive PTY mode.
   * Useful for testing arbitrary CLI programs (not just agent-core).
   */
  runCommand(command: string, args: string[], options: InteractiveRunOptions = {}): InteractiveRun {
    if (!this.testDir) throw new Error('TestRig.setup() must be called first.');

    const envVars: Record<string, string> = {
      ...process.env as Record<string, string>,
      ...this._defaultEnv,
      ...options.env,
    };

    const cleanEnv = Object.fromEntries(
      Object.entries(envVars).filter(([, v]) => v !== undefined),
    ) as Record<string, string>;

    const ptyProcess = pty.spawn(command, args, {
      name: 'xterm-color',
      cols: options.cols ?? 120,
      rows: options.rows ?? 40,
      cwd: this.testDir,
      env: cleanEnv,
    });

    const run = new InteractiveRun(ptyProcess);
    this._interactiveRuns.push(run);
    return run;
  }

  /**
   * Run a command in non-interactive mode (piped stdio). Returns stdout as string.
   * The process receives stdin (if provided) and stdout/stderr are captured.
   */
  run(options: RunOptions = {}): Promise<string> {
    if (!this.testDir) throw new Error('TestRig.setup() must be called first.');

    const entryPoint = join(__dirname, '..', 'chat.js');
    const args = options.args ?? [];

    const child = spawn(process.execPath, [entryPoint, ...args], {
      cwd: this.testDir,
      stdio: 'pipe',
      env: {
        ...process.env,
        ...this._defaultEnv,
        ...options.env,
      },
    });
    this._spawnedProcesses.push(child);

    let stdout = '';
    let stderr = '';

    if (options.stdin) {
      child.stdin!.write(options.stdin);
      child.stdin!.end();
    } else {
      child.stdin!.end();
    }

    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (data: string) => {
      stdout += data;
      if (process.env['VERBOSE'] === 'true') {
        process.stdout.write(data);
      }
    });

    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (data: string) => {
      stderr += data;
      if (process.env['VERBOSE'] === 'true') {
        process.stderr.write(data);
      }
    });

    const timeout = options.timeout ?? 300000;

    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(
          `Process timed out after ${timeout}ms.\nStdout:\n${stdout}\nStderr:\n${stderr}`,
        ));
      }, timeout);

      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });

      child.on('close', (code: number | null) => {
        clearTimeout(timer);
        if (code === 0 || code === null) {
          resolve(stdout);
        } else {
          reject(new Error(
            `Process exited with code ${code}.\nStdout:\n${stdout}\nStderr:\n${stderr}`,
          ));
        }
      });
    });
  }

  /**
   * Clean up all resources: kill processes, remove temp directories.
   */
  async cleanup(): Promise<void> {
    // Kill interactive runs
    for (const run of this._interactiveRuns) {
      try {
        run.kill();
      } catch {
        // Ignore cleanup errors
      }
    }
    this._interactiveRuns = [];

    // Kill spawned processes
    for (const child of this._spawnedProcesses) {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore cleanup errors
        }
      }
    }
    this._spawnedProcesses = [];

    // Remove temp directory
    if (this.testDir && !process.env['KEEP_OUTPUT']) {
      try {
        rmSync(this.testDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}
