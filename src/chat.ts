/**
 * Interactive Chat Script for agent-core
 *
 * Creates an agent with ALL built-in tools (file + shell) and supports
 * multi-turn conversation.
 *
 * Usage:
 *   npm run chat
 */
import * as dotenv from 'dotenv';
import * as readline from 'readline';
import { initializeClient, DEFAULT_MODEL } from './client';
import { createAgent } from './agent';
import { runAgent } from './runner';
import { fileTools } from './tools/fileTools';
import { shellTools } from './tools/shellTools';
import type { RunOptions } from './types';
import { configureLogger, getLogger } from './logger';

// Load environment variables
dotenv.config();

// Configure logger for chat session
const log = configureLogger({
  level: (process.env.LOG_LEVEL as 'debug' | 'info' | 'warn' | 'error') || 'info',
});

const AGENT_MODEL = process.env.TIMI_MODEL || DEFAULT_MODEL;

async function main(): Promise<void> {
  const apiKey = process.env.TIMI_API_KEY;
  const baseURL = process.env.TIMI_BASE_URL;

  if (!apiKey) {
    log.error('TIMI_API_KEY is not set in .env');
    process.exit(1);
  }

  console.log('========================================');
  console.log('  agent-core Interactive Chat');
  console.log('========================================');
  console.log(`Model: ${AGENT_MODEL}`);
  console.log('');

  initializeClient({ apiKey, baseURL });

  const allTools = [...fileTools, ...shellTools];

  const agent = createAgent({
    name: 'AgentCore',
    instructions: `You are a helpful development assistant with access to local file system tools and shell command execution.

Available tools:
- read_file: Read file content with line numbers
- write_file: Create or overwrite files
- edit_file: Search and replace text in files
- delete_file: Delete files or empty directories
- list_dir: List directory contents
- file_exists: Check if a file/directory exists
- execute_command: Run whitelisted shell commands (npm, node, git read-only, ls, cat, etc.)

When the user asks you to do something with files or run commands, use these tools.
Always provide clear feedback about what you did.
Working directory: ${process.cwd()}`,
    model: AGENT_MODEL,
    tools: allTools,
  });

  console.log(`Agent created with ${allTools.length} tools.`);
  console.log('Type your message. "exit" to quit. "reset" to start new conversation.');
  console.log('----------------------------------------\n');

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  let lastResponseId: string | undefined;

  const ask = (): void => {
    rl.question('You> ', async (input: string) => {
      const trimmed = input.trim();
      if (!trimmed) { ask(); return; }

      if (trimmed.toLowerCase() === 'exit' || trimmed.toLowerCase() === 'quit') {
        console.log('Goodbye!');
        rl.close();
        process.exit(0);
      }

      if (trimmed.toLowerCase() === 'reset') {
        lastResponseId = undefined;
        console.log('[Conversation reset]\n');
        ask();
        return;
      }

      try {
        const options: RunOptions = { maxTurns: 15, previousResponseId: lastResponseId };
        console.log('');
        const result = await runAgent(agent, trimmed, options);

        if (result.success) {
          if (result.toolCalls.length > 0) {
            console.log(`[${result.toolCalls.length} tool call(s)]`);
            for (const tc of result.toolCalls) {
              const argStr = typeof tc.args === 'string' ? tc.args : JSON.stringify(tc.args);
              const preview = tc.result.length > 200 ? tc.result.substring(0, 200) + '...' : tc.result;
              console.log(`  -> ${tc.toolName}(${argStr.substring(0, 100)})`);
              console.log(`     = ${preview}`);
            }
            console.log('');
          }
          console.log(`Agent> ${result.output}`);
          if (result.lastResponseId) lastResponseId = result.lastResponseId;
        } else {
          console.error(`Error: ${result.error?.message || 'Unknown error'}`);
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

main().catch((err) => { log.error('Fatal error', { error: String(err) }); process.exit(1); });
