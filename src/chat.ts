/**
 * Interactive Chat Script for agent-core
 *
 * Thin presentation shell: parses CLI flags and creates the adapter.
 * All initialization is delegated to bootstrap().
 *
 * Usage:
 *   npm run chat
 */
import * as readline from 'readline';
import {
  getAvailableProviders,
  switchProvider,
  switchModel,
  getModelDisplayList,
  getActiveModelDisplay,
  getProviderConfig,
} from './client';
import { createAgent } from './agent';
import type { Agent } from './agent';
import { runAgent } from './runner';
import { allTools } from './tools';
import type { RunOptions, AgentStreamEvent } from './types';
import { AgentStreamEventType } from './types';
import { ConversationSession } from './session';
import { getLogger } from './logger';
import { getMode, type CollaborationModeId } from './modes';
import {
  bootstrap,
  createSession,
  DEFAULT_INSTRUCTIONS,
} from './bootstrap';
import type { AgentCoreConfig } from './config';

// Lazy accessor -- always gets the configured singleton
function log() { return getLogger(); }

/**
 * Print the model picker list to console.
 * Each line shows: index) display_name [status]
 * e.g.  1) gpt-5.4-pro(Timi) *
 *       2) gpt-5.4(Venus)
 */
function printModelList(): void {
  const models = getModelDisplayList();
  console.log('  Available models:');
  models.forEach((m, i) => {
    const marker = m.active ? ' *' : '';
    const status = m.configured ? '' : ' [not configured]';
    console.log(`    ${i + 1}) ${m.display}${marker}${status}`);
  });
}

/**
 * Create a new ConversationSession for the current model.
 */
function buildSession(): ConversationSession {
  return createSession();
}

/**
 * Create (or re-create) the agent with the current provider config.
 */
function buildAgent(): Agent {
  const config = getProviderConfig();
  return createAgent({
    name: 'AgentCore',
    instructions: DEFAULT_INSTRUCTIONS,
    model: config.model,
    tools: allTools,
  });
}

async function main(): Promise<void> {
  // Current collaboration mode (Feature 47)
  let currentMode: CollaborationModeId = 'code';

  // --- Bootstrap: single-source initialization ---
  let appConfig: AgentCoreConfig;
  try {
    const result = await bootstrap();
    appConfig = result.config;
  } catch (err) {
    console.error('Startup error:', err instanceof Error ? err.message : String(err));
    console.log('');
    console.log('Hint: create agent-core.json in your project directory.');
    console.log('See docs/specs/phase3-configuration.md for the schema.');
    process.exit(1);
  }

  // --- Parse CLI flags: --resume <id> / --resume-last ---
  const cliArgs = process.argv.slice(2);
  let resumeSessionId: string | undefined;
  let resumeLast = false;
  for (let i = 0; i < cliArgs.length; i++) {
    if (cliArgs[i] === '--resume' && cliArgs[i + 1]) {
      resumeSessionId = cliArgs[i + 1];
      i++;
    } else if (cliArgs[i] === '--resume-last') {
      resumeLast = true;
    }
  }

  console.log('========================================');
  console.log('  agent-core Interactive Chat');
  console.log('========================================');
  console.log(`  Model: ${getActiveModelDisplay()}`);
  console.log(`  Mode:  ${currentMode}`);
  console.log('');
  printModelList();
  console.log('');

  let agent = buildAgent();
  let session: ConversationSession;

  // --- Resume session from disk if requested ---
  if (resumeSessionId) {
    try {
      session = await ConversationSession.loadFromDisk(resumeSessionId);
      console.log(`  [Resumed session: ${session.id} (${session.messageCount} messages, ${session.turnCount} turns)]`);
    } catch (err) {
      console.error(`  Failed to resume session "${resumeSessionId}": ${err instanceof Error ? err.message : String(err)}`);
      console.log('  Starting a new session instead.');
      session = buildSession();
    }
  } else if (resumeLast) {
    try {
      const sessions = await ConversationSession.listSessions();
      if (sessions.length > 0) {
        session = await ConversationSession.loadFromDisk(sessions[0].id);
        console.log(`  [Resumed last session: ${session.id} (${session.messageCount} messages, ${session.turnCount} turns)]`);
      } else {
        console.log('  No saved sessions found. Starting new.');
        session = buildSession();
      }
    } catch (err) {
      console.error(`  Failed to resume last session: ${err instanceof Error ? err.message : String(err)}`);
      session = buildSession();
    }
  } else {
    session = buildSession();
  }

  console.log(`Agent created with ${allTools.length} tools.`);
  console.log('Type your message. "exit" to quit. "reset" to start new conversation.');
  console.log('Commands: /model  /switch  /sessions  /mode');
  console.log('----------------------------------------\n');

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  let lastResponseId: string | undefined;

  const ask = (): void => {
    const modelTag = getActiveModelDisplay() || 'unknown';
    const modeIndicator = currentMode !== 'code' ? ` (${currentMode})` : '';
    rl.question(`You [${modelTag}${modeIndicator}]> `, async (input: string) => {
      const trimmed = input.trim();
      if (!trimmed) { ask(); return; }

      if (trimmed.toLowerCase() === 'exit' || trimmed.toLowerCase() === 'quit') {
        // Auto-save before exit
        if (session.messageCount > 0) {
          try {
            const saved = await session.saveToDisk();
            if (saved) {
              console.log(`  [Session saved: ${session.id}]`);
            }
          } catch (err) {
            log().warn('Failed to save session on exit', { error: String(err) });
          }
        }
        console.log('Goodbye!');
        rl.close();
        process.exit(0);
      }

      if (trimmed.toLowerCase() === 'reset') {
        lastResponseId = undefined;
        session = buildSession();
        console.log('[Conversation reset]\n');
        ask();
        return;
      }

      // -- /model: show current model info
      if (trimmed.toLowerCase() === '/model') {
        console.log(`  Current: ${getActiveModelDisplay()}`);
        console.log('');
        printModelList();
        console.log('');
        ask();
        return;
      }

      // -- /sessions: list saved sessions
      if (trimmed.toLowerCase() === '/sessions') {
        try {
          const sessions = await ConversationSession.listSessions();
          if (sessions.length === 0) {
            console.log('  No saved sessions.');
          } else {
            console.log(`  Saved sessions (${sessions.length}):`);
            for (const s of sessions.slice(0, 20)) {
              const date = new Date(s.updatedAt).toLocaleString();
              const current = s.id === session.id ? ' (current)' : '';
              console.log(`    ${s.id}  ${s.model || 'unknown'}  ${s.messageCount} msgs  ${date}${current}`);
            }
          }
        } catch (err) {
          console.error(`  Failed to list sessions: ${err instanceof Error ? err.message : String(err)}`);
        }
        console.log('');
        ask();
        return;
      }

      // -- /mode: show or switch collaboration mode (Feature 47)
      if (trimmed.toLowerCase() === '/mode' || trimmed.toLowerCase().startsWith('/mode ')) {
        const arg = trimmed.slice('/mode'.length).trim().toLowerCase();
        
        if (!arg) {
          // Show current mode and available options
          console.log(`  Current mode: ${currentMode}`);
          console.log('');
          console.log('  Available modes:');
          console.log('    plan    - Read-only analysis and planning (no file changes)');
          console.log('    code    - Standard coding with tool approval (default)');
          console.log('    execute - Full autonomous execution (no questions)');
          console.log('');
          console.log('  Usage: /mode <plan|code|execute>');
          console.log('');
          ask();
          return;
        }
        
        if (arg === 'plan' || arg === 'code' || arg === 'execute') {
          currentMode = arg;
          const modeDescriptions: Record<string, string> = {
            plan: 'Read-only analysis and planning',
            code: 'Standard coding with tool approval',
            execute: 'Full autonomous execution',
          };
          console.log(`  Mode switched to: ${arg} - ${modeDescriptions[arg]}`);
          console.log('');
          ask();
          return;
        }
        
        console.log(`  Invalid mode: ${arg}. Use: plan, code, or execute`);
        console.log('');
        ask();
        return;
      }

      // -- /switch or /switch <number|provider>: interactive model selector
      if (trimmed.toLowerCase() === '/switch' || trimmed.toLowerCase().startsWith('/switch ')) {
        const arg = trimmed.slice('/switch'.length).trim();
        const models = getModelDisplayList();

      // If no argument, show the picker and ask for a number
        if (!arg) {
          console.log('');
          console.log('  Select a model:');
          models.forEach((m, i) => {
            const marker = m.active ? ' (current)' : '';
            const status = m.configured ? '' : ' [not configured]';
            console.log(`    ${i + 1}) ${m.display}${marker}${status}`);
          });
          console.log('');
          rl.question('  Enter number (or press Enter to cancel): ', (choice: string) => {
            const num = parseInt(choice.trim(), 10);
            if (isNaN(num) || num < 1 || num > models.length) {
              if (choice.trim()) {
                console.log('  Invalid selection.');
              }
              console.log('');
              ask();
              return;
            }
            const selected = models[num - 1];
            if (selected.active) {
              console.log(`  Already using ${selected.display}`);
              console.log('');
              ask();
              return;
            }
            try {
              switchModel(selected.provider, selected.model);
              agent = buildAgent();
              lastResponseId = undefined;
              console.log(`  [Switched to ${getActiveModelDisplay()}]`);
              console.log('');
            } catch (err) {
              console.error(`  Failed to switch: ${err instanceof Error ? err.message : String(err)}`);
              console.log('');
            }
            ask();
          });
          return;
        }

        // If argument is a number, use it directly
        const num = parseInt(arg, 10);
        if (!isNaN(num) && num >= 1 && num <= models.length) {
          const selected = models[num - 1];
          if (selected.active) {
            console.log(`  Already using ${selected.display}`);
            console.log('');
            ask();
            return;
          }
          try {
            switchModel(selected.provider, selected.model);
            agent = buildAgent();
            lastResponseId = undefined;
            console.log(`  [Switched to ${getActiveModelDisplay()}]\n`);
          } catch (err) {
            console.error(`  Failed to switch: ${err instanceof Error ? err.message : String(err)}`);
            console.log('');
          }
          ask();
          return;
        }

        // If argument is a provider name, switch to its default model
        const target = arg.toLowerCase();
        try {
          switchProvider(target);
          agent = buildAgent();
          lastResponseId = undefined;
          console.log(`  [Switched to ${getActiveModelDisplay()}]\n`);
        } catch (err) {
          console.error(`  Failed to switch: ${err instanceof Error ? err.message : String(err)}`);
          console.log('');
        }
        ask();
        return;
      }

      try {
        let streamedText = false;

        const onEvent = (event: AgentStreamEvent): void => {
          switch (event.type) {
            case AgentStreamEventType.text_delta:
              if (!streamedText) {
                process.stdout.write('\nAgent> ');
                streamedText = true;
              }
              if (event.content) {
                process.stdout.write(event.content);
              }
              break;

            case AgentStreamEventType.tool_call:
            case AgentStreamEventType.tool_result:
              // Logged to file by runner; no console output
              break;

            case AgentStreamEventType.error:
              process.stderr.write(`\n  [error] ${event.message || event.error || 'Unknown'}\n`);
              break;

            case AgentStreamEventType.done:
              // End of stream -- just add a newline if we streamed text
              if (streamedText) {
                process.stdout.write('\n');
              }
              break;

            default:
              // thinking, text_done, etc. -- ignore silently
              break;
          }
        };

        const options: RunOptions = {
          maxTurns: 15,
          previousResponseId: lastResponseId,
          stream: true,
          session,
          onEvent,
          mode: currentMode,
        };

        const result = await runAgent(agent, trimmed, options);

        if (result.success) {
          // If no text was streamed (edge case), print output directly
          if (!streamedText && result.output) {
            console.log(`\nAgent> ${result.output}`);
          }
          // If agent completed but produced no text at all, show a diagnostic hint
          if (!streamedText && !result.output) {
            const tcCount = result.toolCalls?.length ?? 0;
            if (tcCount > 0) {
              console.log(`\nAgent> [completed ${tcCount} tool call(s) but produced no text output]`);
            } else {
              console.log('\nAgent> [no output received from model]');
            }
            log().warn('Agent completed with empty output', {
              toolCalls: tcCount,
              sessionId: result.sessionId,
            });
          }
          if (result.lastResponseId) lastResponseId = result.lastResponseId;

          // Auto-save session to disk after each successful turn
          try {
            await session.saveToDisk();
          } catch (err) {
            log().warn('Failed to auto-save session', { error: String(err) });
          }
        } else {
          console.error(`\nError: ${result.error?.message || 'Unknown error'}`);
        }
      } catch (err) {
        console.error('Unexpected error:', err instanceof Error ? err.message : err);
      }

      console.log('');
      ask();
    });
  };

  ask();
}

main().catch((err) => { log().error('Fatal error', { error: String(err) }); process.exit(1); });
