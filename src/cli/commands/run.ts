/**
 * CLI Command: run
 *
 * Non-interactive mode for external orchestrators (Multica, CI/CD, etc.).
 * Reads input via -p flag or stdin JSON stream, outputs stream-json JSONL
 * events (system/assistant/result/log) on stdout.
 *
 * This is a thin CLI shell over headless mode (outputFormat='stream-json').
 *
 * Usage:
 *   agent-core run -p "explain this code"
 *   agent-core run -p "explain this code" --output-format text
 *   echo '{"type":"user","message":{"role":"user","content":[{"type":"text","text":"hello"}]}}' | agent-core run --input-format stream-json
 *   agent-core run -p "fix the bug" --permission-mode bypassPermissions --max-turns 20
 */

import * as readline from 'readline';
import type { CommandRegistry } from '../registry';
import type { CLICommand, ParsedArgs, CLIResult, CommandContext } from '../types';
import type { OutputFormat } from '../../headless';

// ---------------------------------------------------------------------------
// Command
// ---------------------------------------------------------------------------

const runCommand: CLICommand = {
  group: 'run',
  action: '',
  description: 'Run agent in non-interactive mode (stdin/stdout streaming)',
  requires: 'full',
  options: [
    { name: 'prompt', alias: 'p', description: 'Prompt text to send to the agent', type: 'string' },
    { name: 'output-format', alias: 'o', description: 'Output format: text, json, stream-json (default: stream-json)', type: 'string', default: 'stream-json' },
    { name: 'input-format', description: 'Input format: text, stream-json (default: text)', type: 'string', default: 'text' },
    { name: 'model', alias: 'm', description: 'Model override', type: 'string' },
    { name: 'max-turns', description: 'Maximum agent turns (default: 25)', type: 'number' },
    { name: 'permission-mode', description: 'Permission mode: default, bypassPermissions', type: 'string' },
    { name: 'resume', description: 'Resume a previous session by ID', type: 'string' },
  ],

  execute: async (args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const prompt = (args.flags['prompt'] ?? args.flags['p']) as string | undefined;
    const outputFormat = (args.flags['output-format'] ?? args.flags['o'] ?? 'stream-json') as OutputFormat;
    const inputFormat = (args.flags['input-format'] ?? 'text') as string;
    const model = (args.flags['model'] ?? args.flags['m']) as string | undefined;
    const maxTurns = args.flags['max-turns'] ? Number(args.flags['max-turns']) : 25;
    const permissionMode = (args.flags['permission-mode'] ?? 'default') as string;
    const resumeSessionId = args.flags['resume'] as string | undefined;

    // Also accept the prompt from the first positional if -p not given
    const effectivePrompt = prompt ?? args.positionals[0];

    // Need either a prompt or stream-json input
    if (!effectivePrompt && inputFormat !== 'stream-json') {
      return {
        exitCode: 1,
        text: 'Error: No prompt provided. Use -p "prompt" or --input-format stream-json for pipe mode.',
      };
    }

    // Lazy imports
    const { bootstrap } = await import('../../bootstrap');
    const { runHeadless, formatJsonOutput } = await import('../../headless');

    // Bootstrap
    const { agent } = await bootstrap({
      cwd: ctx.cwd,
      initialConsoleLevel: 'silent',
    });

    const isStreamJson = outputFormat === 'stream-json';
    const sessionId = resumeSessionId ?? `run_${Date.now()}`;

    // For stream-json, emit system init event at start
    if (isStreamJson) {
      const { createSystemEvent, toJsonLine } = await import('../../streamProtocol');
      const toolNames = agent.tools.map(t => t.name);
      const initEvent = createSystemEvent({
        sessionId,
        model: model ?? agent.model,
        tools: toolNames,
        cwd: ctx.cwd,
      });
      process.stdout.write(toJsonLine(initEvent) + '\n');
    }

    // Handle stream-json input mode (multi-turn)
    if (inputFormat === 'stream-json' && !effectivePrompt) {
      return runStreamInput({
        agent,
        outputFormat,
        model,
        maxTurns,
        permissionMode,
        runHeadless,
        sessionId,
      });
    }

    // Single prompt mode
    const abortController = new AbortController();
    const shutdown = () => abortController.abort();
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    const startTime = Date.now();

    const result = await runHeadless(agent, effectivePrompt!, {
      outputFormat,
      model,
      maxTurns,
      signal: abortController.signal,
      sessionId,
      onStreamEvent: isStreamJson
        ? (line: string) => { process.stdout.write(line + '\n'); }
        : undefined,
      runOptions: permissionMode === 'bypassPermissions'
        ? { hooks: { onToolApproval: async () => ({ approved: true }) } }
        : undefined,
    });

    // Emit result event for stream-json
    if (isStreamJson) {
      const { createResultEvent, toJsonLine } = await import('../../streamProtocol');
      const resultEvent = createResultEvent({
        subtype: result.success ? 'success' : 'error',
        sessionId: result.sessionId ?? '',
        durationMs: Date.now() - startTime,
        numTurns: result.toolCalls.length,
        inputTokens: result.usage?.inputTokens,
        outputTokens: result.usage?.outputTokens,
        result: result.success ? result.output : undefined,
        error: result.error,
      });
      process.stdout.write(toJsonLine(resultEvent) + '\n');
    } else if (outputFormat === 'json') {
      process.stdout.write(formatJsonOutput(result) + '\n');
    } else {
      // text
      if (result.output) {
        process.stdout.write(result.output + '\n');
      }
      if (result.error) {
        process.stderr.write(`Error: ${result.error}\n`);
      }
    }

    process.removeListener('SIGINT', shutdown);
    process.removeListener('SIGTERM', shutdown);

    return { exitCode: result.exitCode };
  },
};

// ---------------------------------------------------------------------------
// Stream-JSON input mode (multi-turn)
// ---------------------------------------------------------------------------

async function runStreamInput(deps: {
  agent: import('../../agent').Agent;
  outputFormat: OutputFormat;
  model?: string;
  maxTurns: number;
  permissionMode: string;
  runHeadless: typeof import('../../headless').runHeadless;
  sessionId: string;
}): Promise<CLIResult> {
  const {
    agent, outputFormat, model, maxTurns, permissionMode, runHeadless, sessionId,
  } = deps;

  const { parseInputLine, extractTextFromInput, createResultEvent, toJsonLine } = await import('../../streamProtocol');
  const { ConversationSession } = await import('../../session');

  const sharedSession = new ConversationSession({ model: model ?? agent.model });

  const rl = readline.createInterface({
    input: process.stdin,
    terminal: false,
  });

  let success = true;
  const isStreamJson = outputFormat === 'stream-json';

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const input = parseInputLine(trimmed);
    if (!input) {
      process.stdout.write(JSON.stringify({
        type: 'log',
        level: 'warn',
        message: `Invalid input line: ${trimmed.slice(0, 100)}`,
      }) + '\n');
      continue;
    }

    const text = extractTextFromInput(input);
    if (!text) continue;

    const startTime = Date.now();
    const result = await runHeadless(agent, text, {
      outputFormat,
      model,
      maxTurns,
      sessionId,
      session: sharedSession,
      onStreamEvent: (eventLine: string) => {
        process.stdout.write(eventLine + '\n');
      },
      runOptions: permissionMode === 'bypassPermissions'
        ? { hooks: { onToolApproval: async () => ({ approved: true }) } }
        : undefined,
    });

    if (isStreamJson) {
      const resultEvent = createResultEvent({
        subtype: result.success ? 'success' : 'error',
        sessionId,
        durationMs: Date.now() - startTime,
        numTurns: result.toolCalls.length,
        inputTokens: result.usage?.inputTokens,
        outputTokens: result.usage?.outputTokens,
        result: result.success ? result.output : undefined,
        error: result.error,
      });
      process.stdout.write(toJsonLine(resultEvent) + '\n');
    }

    if (!result.success) {
      success = false;
    }
  }

  return { exitCode: success ? 0 : 1 };
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerRunCommands(registry: CommandRegistry): void {
  registry.register(runCommand);
}
