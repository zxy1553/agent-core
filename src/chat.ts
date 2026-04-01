/**
 * Interactive Chat Script for agent-core
 *
 * Thin presentation shell: bootstrap + CLIAdapter.
 * All initialization is delegated to bootstrap().
 * All REPL logic is handled by CLIAdapter (Feature #11).
 *
 * Usage:
 *   npm run chat
 *   npm run chat -- --resume <id>
 *   npm run chat -- --resume-last
 *   npm run chat -- --mode execute
 *   npm run chat -- --agent code-reviewer
 */
import { getActiveModelDisplay } from './client';
import { ConversationSession } from './session';
import { getLogger } from './logger';
import { bootstrap, createSession } from './bootstrap';
import { CLIAdapter } from './adapters/cli';
import type { CollaborationModeId } from './modes';

function log() { return getLogger(); }

async function main(): Promise<void> {
  // --- Parse CLI flags ---
  const cliArgs = process.argv.slice(2);

  let resumeSessionId: string | undefined;
  let resumeLast = false;
  let initialMode: CollaborationModeId = 'execute';
  let agentName: string | undefined;

  for (let i = 0; i < cliArgs.length; i++) {
    if (cliArgs[i] === '--resume' && cliArgs[i + 1]) {
      resumeSessionId = cliArgs[i + 1];
      i++;
    } else if (cliArgs[i] === '--resume-last') {
      resumeLast = true;
    } else if (cliArgs[i] === '--mode' && cliArgs[i + 1]) {
      const m = cliArgs[i + 1].toLowerCase();
      if (m === 'plan' || m === 'code' || m === 'execute') {
        initialMode = m;
      }
      i++;
    } else if (cliArgs[i] === '--agent' && cliArgs[i + 1]) {
      agentName = cliArgs[i + 1];
      i++;
    }
  }

  // --- Bootstrap: single-source initialization ---
  let appConfig;
  let agent;
  try {
    const result = await bootstrap({ initialConsoleLevel: 'silent' });
    appConfig = result.config;
    agent = result.agent;

    // Ensure console logs stay silent in CLI mode (file logging still active).
    // This is needed because dotenv v17 auto-loads .env before bootstrap,
    // and LOG_LEVEL=debug in .env can leak through to child loggers.
    getLogger().reconfigure({
      level: appConfig.logLevel || 'info',
      consoleLevel: 'silent',
    });
  } catch (err) {
    console.error('Startup error:', err instanceof Error ? err.message : String(err));
    console.log('');
    console.log('Hint: create agent-core.json (project config) or ~/.agent-core/config.json (user config).');
    console.log('MCP servers can be defined in a separate mcp.json file.');
    process.exit(1);
  }

  // --- Resolve session ---
  let session: ConversationSession;

  if (resumeSessionId) {
    try {
      session = await ConversationSession.loadFromDisk(resumeSessionId);
      console.log(`  [Resumed session: ${session.id} (${session.messageCount} messages)]`);
    } catch (err) {
      console.error(`  Failed to resume "${resumeSessionId}": ${err instanceof Error ? err.message : String(err)}`);
      session = createSession();
    }
  } else if (resumeLast) {
    try {
      const sessions = await ConversationSession.listSessions();
      if (sessions.length > 0) {
        session = await ConversationSession.loadFromDisk(sessions[0].id);
        console.log(`  [Resumed last session: ${session.id} (${session.messageCount} messages)]`);
      } else {
        session = createSession();
      }
    } catch (err) {
      console.error(`  Failed to resume last: ${err instanceof Error ? err.message : String(err)}`);
      session = createSession();
    }
  } else {
    session = createSession();
  }

  // --- Create and start CLI adapter ---
  const adapter = new CLIAdapter(agent, {
    config: appConfig,
    session,
    modelDisplay: getActiveModelDisplay() || undefined,
    mode: initialMode,
    agentName,
  });

  await adapter.start();
}

main().catch((err) => {
  log().error('Fatal error', { error: String(err) });
  console.error('Fatal error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
