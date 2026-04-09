/**
 * CLI Adapter -- Feature #11: CLI Adapter Rewrite
 *
 * A CoreEvent-driven interactive REPL with:
 * - Streaming markdown rendering via content_delta events
 * - Tool progress indicators (start/done with duration)
 * - Tool approval UI
 * - Slash commands (/help, /new, /resume, /model, /compact, /sessions, /exit)
 * - Ctrl+C handling (single = interrupt turn, double = exit)
 * - Session auto-save
 *
 * Design:
 * - Subscribes to CoreEventEmitter for all rendering
 * - Translates user input into CoreSubmission
 * - Uses injectable writer interfaces for testability (defaults to process.stdout/stderr)
 *
 * References:
 * - Codex debug-client (commands.rs, main loop)
 * - Gemini CLI (AppContainer, streaming rendering)
 * - OpenCode (slash commands, prompt-input)
 */

import { BaseAdapter, AdapterOptions } from './base';
import {
  CoreEventEmitter,
} from '../events';
import type { CoreEventEnvelope } from '../events';
import type { Agent } from '../agent';
import type { ToolApprovalResult } from '../types';
import { ConversationSession } from '../session';
import type { PlanItem } from '../tools/planTool';
import { getLogger } from '../logger';
import {
  discoverCommands,
  renderCommandPrompt,
  type CommandDefinition,
} from '../commands';
import { RuntimeController } from '../runtimeController';
import { ApprovalController } from '../approvalController';
import { ContextRuntime, DefaultCompactionPolicy } from '../contextRuntime';
import type { ContextRuntimeConfig } from '../contextRuntime';
import * as readline from 'readline';
import * as os from 'os';
import { expandAtFileReferences, parseAtFileReferences } from '../inputExpansion';
import type { LLMContentPart } from '../llm/types';
import { CheckpointManager } from '../checkpoint';
import { loadAllAgents } from '../agents';
import * as path from 'path';

function log() {
  return getLogger().child('CLIAdapter');
}

// ---------------------------------------------------------------------------
// ANSI helpers (no external dependency)
// ---------------------------------------------------------------------------

const ANSI = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  bold: '\x1b[1m',
  italic: '\x1b[3m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
};

// ---------------------------------------------------------------------------
// Writer interface (for testability)
// ---------------------------------------------------------------------------

interface Writer {
  write(data: string): boolean;
}

// ---------------------------------------------------------------------------
// Slash command definitions
// ---------------------------------------------------------------------------

interface SlashCommandDef {
  name: string;
  description: string;
  handler: (args: string) => boolean | 'exit' | Promise<boolean | 'exit'>;
}

// ---------------------------------------------------------------------------
// CLIAdapterOptions
// ---------------------------------------------------------------------------

/**
 * CLI Adapter options.
 */
export interface CLIAdapterOptions extends AdapterOptions {
  /** Prompt prefix string. Default: 'You' */
  promptPrefix?: string;

  /** Override stdout for testing. */
  stdout?: Writer;

  /** Override stderr for testing. */
  stderr?: Writer;

  /** Initial session to use. */
  session?: ConversationSession;

  /** Model display string override. */
  modelDisplay?: string;

  /** Disable ANSI colors. */
  noColor?: boolean;

  /** Initial collaboration mode. Default: 'execute' */
  mode?: 'plan' | 'code' | 'execute';

  /** Agent definition name to use (Feature 69). */
  agentName?: string;
}

// ---------------------------------------------------------------------------
// CLIAdapter
// ---------------------------------------------------------------------------

/**
 * CLI Adapter -- CoreEvent-driven interactive REPL.
 *
 * Public API:
 * - `emitter` -- the CoreEventEmitter to subscribe to
 * - `handleSlashCommand(input)` -- parse and execute a slash command
 * - `handleInterrupt()` -- handle Ctrl+C
 * - `getPromptString()` -- get the formatted prompt string
 * - `start()` / `stop()` / `destroy()` -- lifecycle
 */
export class CLIAdapter extends BaseAdapter {
  readonly type = 'cli';

  /** The event emitter this adapter renders from. */
  emitter: CoreEventEmitter;

  // Writer targets
  private _stdout: Writer;
  private _stderr: Writer;

  // State
  private _rl: readline.Interface | null = null;
  private _session: ConversationSession;
  private _modelDisplay: string;
  private _promptPrefix: string;
  private _noColor: boolean;
  private _unsubscribe: (() => void) | null = null;

  // Interrupt state
  private _lastInterruptTime = 0;
  private _isInterrupted = false;
  _isRunningTurn = false;
  private _controller: RuntimeController;

  // Custom commands
  private _customCommands: CommandDefinition[] = [];

  // Checkpoint manager (Feature 37 integration)
  private _checkpointManager: CheckpointManager | null = null;

  // Collaboration mode (Feature 47)
  private _mode: 'plan' | 'code' | 'execute' = 'execute';

  // Streaming state
  private _hasStreamedContent = false;
  private _isThinking = false;
  private _contentBuffer = '';  // Accumulated markdown for final rendering
  private _agentName: string | undefined;

  // Double Ctrl+C window (ms)
  private static readonly DOUBLE_INTERRUPT_WINDOW = 1000;

  constructor(agent: Agent, options: CLIAdapterOptions = {}) {
    super(agent, options);

    this._stdout = (options.stdout as Writer) || process.stdout;
    this._stderr = (options.stderr as Writer) || process.stderr;
    this._session =
      options.session || new ConversationSession({ model: agent.model });
    this._modelDisplay = options.modelDisplay || agent.model;
    this._promptPrefix = options.promptPrefix || 'You';
    this._noColor = options.noColor || false;
    this._mode = options.mode || 'execute';
    this._agentName = options.agentName;

    const emitter = new CoreEventEmitter();

    const contextConfig: ContextRuntimeConfig = {
      contextWindow: 128000,  // TODO: get from resolved config if available
      reservedOutputTokens: 8000,
      warningRatio: 0.7,
      compactRatio: 0.85,
      blockingRatio: 0.95,
      pruneKeepTokens: 40000,
      keepRecentCount: 4,
      circuitBreakerThreshold: 3,
    };

    const contextRuntime = new ContextRuntime(contextConfig, new DefaultCompactionPolicy());

    const approvalController = new ApprovalController({
      emitter,
      approvalResponseDriver: async (requestId, request) => {
        const result = await this._promptApproval(request.toolName, request.args);
        this._controller.submit({
          type: 'approval_response',
          requestId,
          approved: result.approved,
          reason: result.reason,
        });
      },
    });

    this._controller = new RuntimeController({
      session: this._session,
      emitter,
      contextRuntime,
      approvalController,
      runAgent: (input, runOptions) => this.runAgentRequest(input, runOptions),
    });
    this.emitter = this._controller.emitter;

    // Subscribe to all events for rendering
    this._unsubscribe = this.emitter.on((envelope) => {
      this._renderEvent(envelope);
    });
  }

  // -----------------------------------------------------------------------
  // Public accessors
  // -----------------------------------------------------------------------

  /** Whether the current turn has been interrupted. */
  get isInterrupted(): boolean {
    return this._isInterrupted;
  }

  /** Get the current session. */
  get session(): ConversationSession {
    return this._session;
  }

  // -----------------------------------------------------------------------
  // Lifecycle
  // -----------------------------------------------------------------------

  async start(): Promise<void> {
    this.running = true;

    // Load custom commands
    try {
      this._customCommands = await discoverCommands(process.cwd());
      if (this._customCommands.length > 0) {
        log().debug('Loaded custom commands', {
          count: this._customCommands.length,
          names: this._customCommands.map((c) => c.name),
        });
      }
    } catch (err) {
      log().warn('Failed to load custom commands', {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    this._rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: false,
    });

    // Handle Ctrl+C via SIGINT
    const sigintHandler = () => {
      const result = this.handleInterrupt();
      if (result === 'exit') {
        this._cleanup();
        process.exit(0);
      }
    };
    process.on('SIGINT', sigintHandler);

    this._writeln('');
    this._writeln(
      `${this._style(ANSI.bold, 'agent-core')} interactive REPL`,
    );
    this._writeln(
      `  Model: ${this._style(ANSI.cyan, this._modelDisplay)}`,
    );
    this._writeln(
      `  Mode:  ${this._style(ANSI.cyan, this._mode)}`,
    );
    this._writeln(
      `  Type ${this._style(ANSI.cyan, '/help')} for commands, ${this._style(ANSI.cyan, '/mode')} to switch modes.`,
    );
    this._writeln('');

    await this._repl();
  }

  async stop(): Promise<void> {
    await this._saveSession();
    this._cleanup();
    await super.stop();
  }

  async destroy(): Promise<void> {
    this._cleanup();
    await super.destroy();
  }

  // -----------------------------------------------------------------------
  // Prompt
  // -----------------------------------------------------------------------

  /** Get the formatted prompt string. */
  getPromptString(): string {
    const modeIndicator = this._mode !== 'execute' ? ` (${this._mode})` : '';
    return `${this._promptPrefix} [${this._modelDisplay}${modeIndicator}]> `;
  }

  // -----------------------------------------------------------------------
  // Slash commands
  // -----------------------------------------------------------------------

  /**
   * Parse and execute a slash command.
   *
   * @returns true if handled, 'exit' if should exit, false if not a slash command
   */
  handleSlashCommand(input: string): boolean | 'exit' {
    const trimmed = input.trim();
    if (!trimmed.startsWith('/')) return false;

    const spaceIdx = trimmed.indexOf(' ');
    const cmd = spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx);
    const args = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx + 1).trim();

    const commands = this._getSlashCommands();
    const match = commands.find((c) => c.name === cmd);

    if (!match) {
      this._writeln(
        `  ${this._style(ANSI.yellow, 'Unknown command')}: ${cmd}. Type /help for available commands.`,
      );
      return false;
    }

    const result = match.handler(args);
    if (result instanceof Promise) {
      // Async commands -- for now we handle them sync-style
      // This works because the only async commands (resume, sessions) are simple I/O
      return true;
    }
    return result;
  }

  // -----------------------------------------------------------------------
  // Interrupt handling
  // -----------------------------------------------------------------------

  /**
   * Handle Ctrl+C interrupt.
   *
   * @returns 'warn' for first press at idle, 'exit' for double-press, undefined for active interrupt
   */
  handleInterrupt(): 'warn' | 'exit' | undefined {
    const now = Date.now();

    if (this._isRunningTurn) {
      this._isInterrupted = true;
      void this._controller.submit({ type: 'interrupt' }).catch((err: unknown) => {
        log().warn('Failed to interrupt runtime controller', { error: String(err) });
      });
      this._writeln(
        `\n  ${this._style(ANSI.yellow, '[interrupted]')}`,
      );
      return undefined;
    }

    // Idle state -- check for double-press
    if (
      now - this._lastInterruptTime <
      CLIAdapter.DOUBLE_INTERRUPT_WINDOW
    ) {
      return 'exit';
    }

    this._lastInterruptTime = now;
    this._writeln(
      `\n  ${this._style(ANSI.gray, '(Press Ctrl+C again to exit)')}`,
    );
    return 'warn';
  }

  // -----------------------------------------------------------------------
  // Event rendering
  // -----------------------------------------------------------------------

  private _renderEvent(envelope: CoreEventEnvelope): void {
    const event = envelope.event;

    switch (event.type) {
      case 'content_delta':
        this._renderContentDelta(event.text);
        break;

      case 'content_done':
        this._renderContentDone();
        break;

      case 'thinking_delta':
        this._renderThinkingDelta(event.text);
        break;

      case 'tool_call_start':
        this._renderToolStart(event.toolName, event.args);
        break;

      case 'tool_call_done':
        this._renderToolDone(event.toolName, event.duration, event.errorType);
        break;

      case 'tool_approval_request':
        this._renderToolApproval(event.toolName, event.args, event.requestId);
        break;

      case 'plan_update':
        this._renderPlanUpdate(event.steps);
        break;

      case 'compaction_start':
        this._write(
          `  ${this._style(ANSI.gray, '[compacting context...]')}\n`,
        );
        break;

      case 'compaction_done':
        this._write(
          `  ${this._style(ANSI.gray, `[compaction done: freed ${event.freedTokens} tokens via ${event.method}]`)}\n`,
        );
        break;

      case 'usage':
        this._renderUsage(event);
        break;

      case 'turn_diff':
        this._renderTurnDiff(event.changedFiles);
        break;

      case 'lint_error':
        this._writeErr(
          `  ${this._style(ANSI.yellow, '[lint]')} ${event.toolName}: ${event.output}\n`,
        );
        break;

      case 'run_start':
        // Minimal -- no visible output
        break;

      case 'run_complete':
        // Run completed. If no content was streamed, show the output directly.
        if (!this._hasStreamedContent && event.result.output) {
          this._write(`\n${event.result.output}\n`);
        }
        this._hasStreamedContent = false;
        break;

      case 'run_error':
        this._writeErr(
          `\n  ${this._style(ANSI.red, '[error]')} ${event.error.message}\n`,
        );
        break;

      case 'turn_start':
        // Minimal -- could show turn index in verbose mode
        break;

      case 'turn_complete':
        // Turn completed -- usage is shown via separate usage event
        break;

      case 'status':
        this._write(
          `  ${this._style(ANSI.gray, event.message)}\n`,
        );
        break;

      case 'error':
        this._writeErr(
          `  ${this._style(ANSI.red, '[error]')} ${event.message}\n`,
        );
        break;

      // --- Background Task Events (Feature 22) ---

      case 'background_task_spawned':
        this._write(
          `  ${this._style(ANSI.cyan, '[bg]')} Started: ${event.label} (id: ${event.taskId})\n`,
        );
        break;

      case 'background_task_progress':
        this._write(
          `  ${this._style(ANSI.cyan, '[bg]')} ${event.taskId}: ${event.message}\n`,
        );
        break;

      case 'background_task_completed': {
        const duration = (event.elapsedMs / 1000).toFixed(1) + 's';
        const resultPreview = event.result.length > 120
          ? event.result.slice(0, 117) + '...'
          : event.result;
        this._write(
          `  ${this._style(ANSI.green, '[bg] Completed')}: ${event.label} (${duration}) -- ${resultPreview}\n`,
        );
        break;
      }

      case 'background_task_failed': {
        const dur = (event.elapsedMs / 1000).toFixed(1) + 's';
        this._write(
          `  ${this._style(ANSI.red, '[bg] Failed')}: ${event.label} (${dur}) -- ${event.error}\n`,
        );
        break;
      }

      case 'background_task_aborted':
        this._write(
          `  ${this._style(ANSI.yellow, '[bg] Aborted')}: ${event.label}${event.reason ? ` -- ${event.reason}` : ''}\n`,
        );
        break;

      default:
        // Unknown event type -- ignore
        break;
    }
  }

  private _renderContentDelta(text: string): void {
    if (!this._hasStreamedContent) {
      this._hasStreamedContent = true;
      this._isThinking = false;
      this._contentBuffer = '';
    }
    this._contentBuffer += text;
    this._write(text);
  }

  private _renderContentDone(): void {
    if (this._hasStreamedContent) {
      this._write('\n');
      this._contentBuffer = '';
    }
  }

  /**
   * Render markdown to ANSI-styled terminal output.
   * Falls back to raw text if marked is not available.
   */
  private _renderMarkdown(text: string): string {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { marked } = require('marked');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { markedTerminal } = require('marked-terminal');
      marked.use(markedTerminal());
      const result = marked(text) as string;
      // marked-terminal adds a trailing newline; trim it
      return result.replace(/\n+$/, '\n');
    } catch {
      // Fallback: raw output
      return text;
    }
  }

  private _renderThinkingDelta(text: string): void {
    if (!this._isThinking) {
      this._write(
        `\n  ${this._style(ANSI.dim + ANSI.italic, '[thinking] ')}`,
      );
      this._isThinking = true;
    }
    this._write(this._style(ANSI.dim, text));
  }

  private _renderToolStart(toolName: string, args: Record<string, unknown>): void {
    // End any thinking section
    if (this._isThinking) {
      this._write('\n');
      this._isThinking = false;
    }

    const argSummary = this._summarizeArgs(args);
    this._write(
      `  ${this._style(ANSI.cyan, '>')} ${this._style(ANSI.bold, toolName)}${argSummary ? ` ${this._style(ANSI.gray, argSummary)}` : ''} ${this._style(ANSI.gray, 'running...')}\n`,
    );
  }

  private _renderToolDone(
    toolName: string,
    duration: number,
    errorType?: string,
  ): void {
    const durationStr = (duration / 1000).toFixed(1) + 's';
    if (errorType) {
      this._write(
        `  ${this._style(ANSI.red, 'x')} ${toolName} ${this._style(ANSI.red, 'failed')} (${durationStr})\n`,
      );
    } else {
      this._write(
        `  ${this._style(ANSI.green, 'v')} ${toolName} ${this._style(ANSI.green, 'done')} (${durationStr})\n`,
      );
    }
  }

  private _renderToolApproval(
    toolName: string,
    args: Record<string, unknown>,
    _requestId: string,
  ): void {
    this._write('\n');
    this._write(
      `  ${this._style(ANSI.yellow + ANSI.bold, 'Approval required')}: ${this._style(ANSI.bold, toolName)}\n`,
    );

    // Show args
    const entries = Object.entries(args);
    for (const [key, value] of entries.slice(0, 5)) {
      const valStr =
        typeof value === 'string'
          ? value.length > 120
            ? value.slice(0, 117) + '...'
            : value
          : JSON.stringify(value);
      this._write(`    ${this._style(ANSI.gray, key)}: ${valStr}\n`);
    }
    if (entries.length > 5) {
      this._write(
        `    ${this._style(ANSI.gray, `... and ${entries.length - 5} more`)}\n`,
      );
    }
    this._write(`  ${this._style(ANSI.yellow, 'Allow? [y/n]')} `);
  }

  /**
   * Interactively prompt the user for tool approval.
   * Blocks the runner until the user answers y/n.
   */
  private _promptApproval(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<ToolApprovalResult> {
    return new Promise((resolve) => {
      // Render the approval info
      this._write('\n');
      this._write(
        `  ${this._style(ANSI.yellow + ANSI.bold, 'Approval required')}: ${this._style(ANSI.bold, toolName)}\n`,
      );
      const entries = Object.entries(args);
      for (const [key, value] of entries.slice(0, 5)) {
        const valStr =
          typeof value === 'string'
            ? value.length > 120
              ? value.slice(0, 117) + '...'
              : value
            : JSON.stringify(value);
        this._write(`    ${this._style(ANSI.gray, key)}: ${valStr}\n`);
      }
      if (entries.length > 5) {
        this._write(
          `    ${this._style(ANSI.gray, `... and ${entries.length - 5} more`)}\n`,
        );
      }

      // Create a temporary readline for the approval prompt
      const approvalRl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
      });

      approvalRl.question(
        `  ${this._style(ANSI.yellow, 'Allow? [y/n]')} `,
        (answer: string) => {
          approvalRl.close();
          const trimmed = answer.trim().toLowerCase();
          if (trimmed === 'y' || trimmed === 'yes') {
            this._write(`  ${this._style(ANSI.green, 'Approved')}\n`);
            resolve({ approved: true });
          } else {
            this._write(`  ${this._style(ANSI.red, 'Denied')}\n`);
            resolve({ approved: false, reason: 'User denied' });
          }
        },
      );
    });
  }

  private _renderPlanUpdate(steps: PlanItem[]): void {
    this._write(`\n  ${this._style(ANSI.bold, 'Plan:')}\n`);
    for (const step of steps) {
      let icon: string;
      switch (step.status) {
        case 'completed':
          icon = this._style(ANSI.green, '[x]');
          break;
        case 'in_progress':
          icon = this._style(ANSI.yellow, '[>]');
          break;
        default:
          icon = this._style(ANSI.gray, '[ ]');
      }
      this._write(`    ${icon} ${step.step}\n`);
    }
  }

  private _renderUsage(event: {
    turn: { usage: { totalTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number } };
    totalCost: number;
  }): void {
    const tokens = event.turn.usage.totalTokens;
    const cost = event.totalCost;
    const costStr = cost > 0 ? ` | $${cost.toFixed(4)}` : '';

    // Feature 49: Display cache token statistics when non-zero
    const cacheRead = event.turn.usage.cacheReadTokens ?? 0;
    const cacheWrite = event.turn.usage.cacheWriteTokens ?? 0;
    const cacheStr = (cacheRead > 0 || cacheWrite > 0)
      ? ` | cache: ${cacheRead} read, ${cacheWrite} write`
      : '';

    this._write(
      `  ${this._style(ANSI.gray, `[${tokens} tokens${cacheStr}${costStr}]`)}\n`,
    );
  }

  private _renderTurnDiff(changedFiles: string[]): void {
    if (changedFiles.length === 0) return;
    this._write(
      `  ${this._style(ANSI.gray, 'Changed files:')}\n`,
    );
    for (const file of changedFiles) {
      this._write(`    ${this._style(ANSI.cyan, file)}\n`);
    }
  }

  // -----------------------------------------------------------------------
  // REPL loop
  // -----------------------------------------------------------------------

  private async _repl(): Promise<void> {
    if (!this._rl || !this.running) return;

    const prompt = this.getPromptString();

    this._rl.question(prompt, async (input: string) => {
      const trimmed = input.trim();

      if (!trimmed) {
        return this._repl();
      }

      // Check for slash commands
      if (trimmed.startsWith('/')) {
        const result = this.handleSlashCommand(trimmed);
        if (result === 'exit') {
          await this.stop();
          process.exit(0);
          return;
        }
        return this._repl();
      }

      // Check for legacy exit keywords
      if (
        trimmed.toLowerCase() === 'exit' ||
        trimmed.toLowerCase() === 'quit'
      ) {
        await this.stop();
        process.exit(0);
        return;
      }

      // Run agent turn
      await this._runTurn(trimmed);
      return this._repl();
    });
  }

  private async _runTurn(input: string): Promise<void> {
    this._isRunningTurn = true;
    this._isInterrupted = false;
    this._hasStreamedContent = false;
    this._isThinking = false;
    this._contentBuffer = '';

    // --- @path expansion (Feature 57) ---
    // Parse and expand @path references before sending to the agent.
    // Text files are inlined, images become multipart content parts.
    let agentInput: string | LLMContentPart[] = input;
    const atRefs = parseAtFileReferences(input);
    if (atRefs.length > 0) {
      log().info(`Expanding ${atRefs.length} @path reference(s)`);
      try {
        const expanded = await expandAtFileReferences(input);
        if (expanded.contentParts.length > 0) {
          const parts: LLMContentPart[] = [
            { type: 'text', text: expanded.expandedText },
            ...expanded.contentParts,
          ];
          agentInput = parts;
        } else {
          agentInput = expanded.expandedText;
        }
      } catch (err) {
        log().warn('Failed to expand @path references, using raw input', { error: String(err) });
      }
    }

    try {
      const result = await this._controller.submit({
        type: 'user_message',
        content: agentInput,
        options: {
          maxTurns: 15,
          mode: this._mode,
          agentDefinition: this._agentName,
        },
      });

      if (!result.accepted) {
        throw new Error(result.note ?? 'Runtime controller rejected submission');
      }

      await this._controller.awaitIdle();
      await this._saveSession();
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.emitter.emit({
        type: 'run_error',
        error,
        partial: false,
      });
      log().error('Turn execution failed', { error: error.message });
    } finally {
      this._isRunningTurn = false;
      this._writeln('');
    }
  }

  // -----------------------------------------------------------------------
  // Slash command definitions
  // -----------------------------------------------------------------------

  private _getSlashCommands(): SlashCommandDef[] {
    const builtInCommands: SlashCommandDef[] = [
      {
        name: '/help',
        description: 'Show available commands',
        handler: () => {
          this._writeln('');
          this._writeln(
            `  ${this._style(ANSI.bold, 'Available commands:')}`,
          );
          const cmds = this._getSlashCommands();
          for (const cmd of cmds) {
            this._writeln(
              `    ${this._style(ANSI.cyan, cmd.name.padEnd(14))} ${cmd.description}`,
            );
          }
          this._writeln('');
          return true;
        },
      },
      {
        name: '/new',
        description: 'Start a new session',
        handler: () => {
          this._session = new ConversationSession({ model: this._modelDisplay });
          void this._controller.destroy().catch(() => {});
          const newEmitter = new CoreEventEmitter();
          const newContextConfig: ContextRuntimeConfig = {
            contextWindow: 128000,
            reservedOutputTokens: 8000,
            warningRatio: 0.7,
            compactRatio: 0.85,
            blockingRatio: 0.95,
            pruneKeepTokens: 40000,
            keepRecentCount: 4,
            circuitBreakerThreshold: 3,
          };
          const newContextRuntime = new ContextRuntime(newContextConfig, new DefaultCompactionPolicy());
          const newApprovalController = new ApprovalController({
            emitter: newEmitter,
            approvalResponseDriver: async (requestId, request) => {
              const result = await this._promptApproval(request.toolName, request.args);
              this._controller.submit({
                type: 'approval_response',
                requestId,
                approved: result.approved,
                reason: result.reason,
              });
            },
          });
          this._controller = new RuntimeController({
            session: this._session,
            emitter: newEmitter,
            contextRuntime: newContextRuntime,
            approvalController: newApprovalController,
            runAgent: (agentInput, runOptions) => this.runAgentRequest(agentInput, runOptions),
          });
          this.emitter.removeAllListeners();
          this.emitter = this._controller.emitter;
          this._unsubscribe = this.emitter.on((envelope) => {
            this._renderEvent(envelope);
          });
          this._writeln(
            `  ${this._style(ANSI.green, '[new session started]')}`,
          );
          return true;
        },
      },
      {
        name: '/resume',
        description: 'Resume a saved session (list if no id)',
        handler: async (args: string) => {
          if (args) {
            try {
              this._session = await ConversationSession.loadFromDisk(args);
              this._writeln(
                `  [Resumed session: ${this._session.id} (${this._session.messageCount} msgs)]`,
              );
            } catch (err) {
              this._writeln(
                `  ${this._style(ANSI.red, 'Failed to resume')}: ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          } else {
            // List sessions
            try {
              const sessions = await ConversationSession.listSessions();
              if (sessions.length === 0) {
                this._writeln('  No saved sessions.');
              } else {
                this._writeln(`  Saved sessions (${sessions.length}):`);
                for (const s of sessions.slice(0, 15)) {
                  const date = new Date(s.updatedAt).toLocaleString();
                  const current =
                    s.id === this._session.id ? ' (current)' : '';
                  this._writeln(
                    `    ${s.id}  ${s.model || 'unknown'}  ${s.messageCount} msgs  ${date}${current}`,
                  );
                }
              }
            } catch (err) {
              this._writeln(
                `  ${this._style(ANSI.red, 'Failed to list sessions')}: ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }
          return true;
        },
      },
      {
        name: '/model',
        description: 'Show current model info',
        handler: () => {
          this._writeln(
            `  Current model: ${this._style(ANSI.cyan, this._modelDisplay)}`,
          );
          return true;
        },
      },
      {
        name: '/mode',
        description: 'Switch collaboration mode (plan/code/execute)',
        handler: (args: string) => {
          const arg = args.trim().toLowerCase();
          if (!arg) {
            // Show current mode and options
            this._writeln(`  Current mode: ${this._style(ANSI.cyan, this._mode)}`);
            this._writeln('');
            this._writeln('  Available modes:');
            this._writeln(`    ${this._style(ANSI.cyan, 'plan')}    - Read-only analysis and planning (no file changes)`);
            this._writeln(`    ${this._style(ANSI.cyan, 'code')}    - Standard coding with tool approval (default)`);
            this._writeln(`    ${this._style(ANSI.cyan, 'execute')} - Full autonomous execution (no questions)`);
            this._writeln('');
            this._writeln(`  Usage: ${this._style(ANSI.gray, '/mode <plan|code|execute>')}`);
            return true;
          }
          if (arg === 'plan' || arg === 'code' || arg === 'execute') {
            this._mode = arg;
            const modeDescriptions: Record<string, string> = {
              plan: 'Read-only analysis and planning',
              code: 'Standard coding with tool approval',
              execute: 'Full autonomous execution',
            };
            this._writeln(
              `  ${this._style(ANSI.green, 'Mode switched to:')} ${this._style(ANSI.cyan, arg)} - ${modeDescriptions[arg]}`,
            );
            return true;
          }
          this._writeln(
            `  ${this._style(ANSI.yellow, 'Invalid mode:')} ${arg}. Use: plan, code, or execute`,
          );
          return true;
        },
      },
      {
        name: '/compact',
        description: 'Trigger context compaction',
        handler: () => {
          const tokens = this._session.estimateTokens();
          this._writeln(
            `  Estimated tokens: ${tokens}. Use prune or compact via agent request.`,
          );
          return true;
        },
      },
      {
        name: '/sessions',
        description: 'List saved sessions',
        handler: async () => {
          try {
            const sessions = await ConversationSession.listSessions();
            if (sessions.length === 0) {
              this._writeln('  No saved sessions.');
            } else {
              this._writeln(`  Saved sessions (${sessions.length}):`);
              for (const s of sessions.slice(0, 20)) {
                const date = new Date(s.updatedAt).toLocaleString();
                this._writeln(
                  `    ${s.id}  ${s.model || 'unknown'}  ${s.messageCount} msgs  ${date}`,
                );
              }
            }
          } catch (err) {
            this._writeln(
              `  ${this._style(ANSI.red, 'Failed to list sessions')}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          return true;
        },
      },
      {
        name: '/export',
        description: 'Export session as JSON or Markdown (usage: /export [json|md] [filename])',
        handler: async (args: string) => {
          const parts = args.trim().split(/\s+/);
          const formatArg = parts[0]?.toLowerCase();
          const customFilename = parts.slice(1).join('_');

          // Parse format
          let format: 'json' | 'md' = 'json';
          if (formatArg === 'md' || formatArg === 'markdown') {
            format = 'md';
          } else if (formatArg && formatArg !== 'json') {
            // Unknown format, treat as filename
            this._writeln(
              `  ${this._style(ANSI.yellow, 'Unknown format')}: ${formatArg}. Use 'json' or 'md'.`,
            );
            return true;
          }

          // Check if session has content
          if (this._session.messageCount === 0) {
            this._writeln('  No messages to export. Session is empty.');
            return true;
          }

          try {
            // Import export functions
            const {
              exportSessionJSON,
              exportSessionMarkdown,
              writeExportFile,
              generateExportFilename,
            } = await import('../export');

            // Generate content
            const content =
              format === 'json'
                ? exportSessionJSON(this._session)
                : exportSessionMarkdown(this._session);

            // Determine filename
            const filename = customFilename || generateExportFilename(this._session);

            // Write file
            const filePath = await writeExportFile(content, filename, format);
            const displayPath = this._style(ANSI.green, filePath);

            this._writeln(`  Session exported to: ${displayPath}`);
            this._writeln(`  Format: ${format.toUpperCase()}, Messages: ${this._session.messageCount}`);
          } catch (err) {
            this._writeln(
              `  ${this._style(ANSI.red, 'Failed to export')}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          return true;
        },
      },
      {
        name: '/undo',
        description: 'Undo last file changes (restore latest checkpoint)',
        handler: async () => {
          try {
            const config = this.config;
            if (!config || config.checkpointing?.enabled !== true) {
              this._writeln('  Checkpointing is not enabled. Set checkpointing.enabled=true in agent-core.json.');
              return true;
            }
            if (!this._checkpointManager) {
              this._checkpointManager = new CheckpointManager(this._session.id, undefined, {
                maxCheckpoints: config.checkpointing?.maxCheckpoints,
                projectRoot: process.cwd(),
              });
            }
            const checkpoints = await this._checkpointManager.list();
            if (checkpoints.length === 0) {
              this._writeln('  No checkpoints available to restore.');
              return true;
            }
            const latest = checkpoints[0];
            this._writeln(`  Restoring checkpoint: ${this._style(ANSI.cyan, latest.label)}`);
            const result = await this._checkpointManager.restore(latest.id);
            this._writeln(`  ${this._style(ANSI.green, 'Restored')} ${result.filesRestored} file(s) to state before: ${result.label}`);
          } catch (err) {
            this._writeln(
              `  ${this._style(ANSI.red, 'Undo failed')}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          return true;
        },
      },
      {
        name: '/checkpoints',
        description: 'List available checkpoints',
        handler: async () => {
          try {
            const config = this.config;
            if (!config || config.checkpointing?.enabled !== true) {
              this._writeln('  Checkpointing is not enabled. Set checkpointing.enabled=true in agent-core.json.');
              return true;
            }
            if (!this._checkpointManager) {
              this._checkpointManager = new CheckpointManager(this._session.id, undefined, {
                maxCheckpoints: config.checkpointing?.maxCheckpoints,
                projectRoot: process.cwd(),
              });
            }
            const checkpoints = await this._checkpointManager.list();
            if (checkpoints.length === 0) {
              this._writeln('  No checkpoints available.');
              return true;
            }
            this._writeln(`  ${this._style(ANSI.bold, `Checkpoints (${checkpoints.length}):`)}`);  
            for (const cp of checkpoints.slice(0, 20)) {
              const date = new Date(cp.createdAt).toLocaleString();
              const files = cp.trackedPaths.length;
              this._writeln(
                `    ${this._style(ANSI.cyan, cp.id)}  ${cp.label}  ${files} file(s)  ${date}`,
              );
            }
          } catch (err) {
            this._writeln(
              `  ${this._style(ANSI.red, 'Failed to list checkpoints')}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          return true;
        },
      },
      {
        name: '/tasks',
        description: 'List all background tasks with status',
        handler: () => {
          // Access the background task manager via the runner
          // For now, emit a status message -- the agent can use check_background_tasks tool
          this._writeln('  Use the check_background_tasks tool or ask the agent to show background task status.');
          return true;
        },
      },
      {
        name: '/agents',
        description: 'List available declarative agent definitions',
        handler: async () => {
          try {
            const homedir = os.homedir();
            const result = await loadAllAgents({
              userAgentsDir: path.join(homedir, '.agent-core', 'agents'),
              projectAgentsDir: path.join(process.cwd(), '.agent-core', 'agents'),
            });

            // Feature 69: also include config-defined agents
            let configAgentDefs: { name: string; def: Record<string, unknown> }[] = [];
            try {
              const { getConfig } = await import('../config');
              const config = getConfig();
              if (config.agents) {
                configAgentDefs = Object.entries(config.agents).map(([name, def]) => ({
                  name,
                  def: def as Record<string, unknown>,
                }));
              }
            } catch {
              // Config not loaded -- skip
            }

            const totalCount = result.agents.length + configAgentDefs.length;
            if (totalCount === 0) {
              this._writeln('  No agent definitions found.');
              this._writeln(`  Place .md files in ${this._style(ANSI.cyan, '.agent-core/agents/')} to define agents.`);
              this._writeln(`  Or in ${this._style(ANSI.cyan, '~/.agent-core/agents/')} for user-global agents.`);
              return true;
            }
            this._writeln(`  ${this._style(ANSI.bold, `Agent Definitions (${totalCount}):`)}`);

            // Show config-defined agents first
            for (const { name, def } of configAgentDefs) {
              const model = def.model ? ` [${def.model}]` : '';
              const collab = def.collaborationMode ? ` (${def.collaborationMode})` : '';
              const desc = (def.description as string) || '(no description)';
              this._writeln(
                `    ${this._style(ANSI.cyan, name)}${model}${collab} -- ${desc} ${this._style(ANSI.gray, '[config]')}`,
              );
              // Show composable fields
              const extras: string[] = [];
              if (Array.isArray(def.mcpServers) && def.mcpServers.length > 0) extras.push(`mcp: ${(def.mcpServers as string[]).join(', ')}`);
              if (Array.isArray(def.skills) && def.skills.length > 0) extras.push(`skills: ${(def.skills as string[]).join(', ')}`);
              if (Array.isArray(def.plugins) && def.plugins.length > 0) extras.push(`plugins: ${(def.plugins as string[]).join(', ')}`);
              if (extras.length > 0) {
                this._writeln(`      ${this._style(ANSI.gray, extras.join(' | '))}`);
              }
            }

            // Show file-defined agents
            for (const agent of result.agents) {
              const model = agent.model ? ` [${agent.model}]` : '';
              const collab = agent.collaborationMode ? ` (${agent.collaborationMode})` : '';
              const mode = !collab && agent.mode ? ` (${agent.mode})` : '';
              this._writeln(
                `    ${this._style(ANSI.cyan, agent.name)}${model}${collab || mode} -- ${agent.description}`,
              );
              // Show composable fields
              const extras: string[] = [];
              if (agent.mcpServers?.length) extras.push(`mcp: ${agent.mcpServers.join(', ')}`);
              if (agent.skills?.length) extras.push(`skills: ${agent.skills.join(', ')}`);
              if (agent.plugins?.length) extras.push(`plugins: ${agent.plugins.join(', ')}`);
              if (extras.length > 0) {
                this._writeln(`      ${this._style(ANSI.gray, extras.join(' | '))}`);
              }
              if (agent.sourcePath) {
                this._writeln(`      ${this._style(ANSI.gray, agent.sourcePath)}`);
              }
            }

            // Show active agent
            if (this._agentName) {
              this._writeln(`  ${this._style(ANSI.green, `Active: ${this._agentName}`)}`);
            }

            if (result.errors.length > 0) {
              this._writeln(`  ${this._style(ANSI.yellow, `${result.errors.length} error(s) during loading:`)}`);
              for (const err of result.errors) {
                this._writeln(`    ${this._style(ANSI.red, err.message)}`);
              }
            }
          } catch (err) {
            this._writeln(
              `  ${this._style(ANSI.red, 'Failed to list agents')}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          return true;
        },
      },
      {
        name: '/agent',
        description: 'Switch active agent definition (e.g. /agent code-reviewer)',
        handler: async (arg?: string) => {
          if (!arg) {
            if (this._agentName) {
              this._writeln(`  Active agent: ${this._style(ANSI.cyan, this._agentName)}`);
            } else {
              this._writeln('  No active agent definition. Use /agent <name> to set one.');
            }
            this._writeln('  Use /agents to list available definitions.');
            return true;
          }
          if (arg === 'none' || arg === 'clear') {
            this._agentName = undefined;
            this._writeln('  Agent definition cleared. Using default configuration.');
            return true;
          }
          this._agentName = arg;
          this._writeln(`  Active agent set to: ${this._style(ANSI.cyan, arg)}`);
          this._writeln('  New sessions will use this agent definition.');
          return true;
        },
      },
      {
        name: '/exit',
        description: 'Exit the REPL',
        handler: () => {
          return 'exit' as const;
        },
      },
    ];

    // Add custom commands
    const customCommandDefs: SlashCommandDef[] = this._customCommands.map(
      (cmd) => ({
        name: `/${cmd.name}`,
        description: cmd.description,
        handler: async (args: string) => {
          // Render the prompt with argument substitution
          const prompt = renderCommandPrompt(cmd, args, {
            cwd: process.cwd(),
            user: os.userInfo().username,
          });

          // Execute as a normal turn
          await this._runTurn(prompt);
          return true;
        },
      }),
    );

    // Merge: custom commands override built-in with same name
    const commandMap = new Map<string, SlashCommandDef>();
    for (const cmd of builtInCommands) {
      commandMap.set(cmd.name, cmd);
    }
    for (const cmd of customCommandDefs) {
      commandMap.set(cmd.name, cmd);
    }

    return Array.from(commandMap.values());
  }

  // -----------------------------------------------------------------------
  // Internal helpers
  // -----------------------------------------------------------------------

  private _write(data: string): void {
    this._stdout.write(data);
  }

  private _writeln(data: string): void {
    this._stdout.write(data + '\n');
  }

  private _writeErr(data: string): void {
    this._stderr.write(data);
  }

  /** Apply ANSI style codes. Returns raw text if noColor is set. */
  private _style(code: string, text: string): string {
    if (this._noColor) return text;
    return `${code}${text}${ANSI.reset}`;
  }

  /** Summarize tool args into a short display string. */
  private _summarizeArgs(args: Record<string, unknown>): string {
    const entries = Object.entries(args);
    if (entries.length === 0) return '';

    const parts: string[] = [];
    for (const [key, value] of entries.slice(0, 3)) {
      if (typeof value === 'string') {
        const short =
          value.length > 60 ? value.slice(0, 57) + '...' : value;
        parts.push(`${key}="${short}"`);
      } else {
        parts.push(`${key}=${JSON.stringify(value)}`);
      }
    }
    if (entries.length > 3) {
      parts.push(`+${entries.length - 3} more`);
    }
    return `(${parts.join(', ')})`;
  }

  private async _saveSession(): Promise<void> {
    if (this._session.messageCount > 0) {
      try {
        await this._session.saveToDisk();
      } catch (err) {
        log().warn('Failed to save session', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  private _cleanup(): void {
    if (this._rl) {
      this._rl.close();
      this._rl = null;
    }
    if (this._unsubscribe) {
      this._unsubscribe();
      this._unsubscribe = null;
    }
    this.emitter.removeAllListeners();
    this.running = false;
  }
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Create a CLI adapter instance.
 */
export function createCLIAdapter(
  agent: Agent,
  options?: CLIAdapterOptions,
): CLIAdapter {
  return new CLIAdapter(agent, options);
}
