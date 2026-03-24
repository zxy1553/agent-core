#!/usr/bin/env npx ts-node
/**
 * start-server.ts — Full Agent Core HTTP Server + Web UI Dashboard
 *
 * Boots the complete agent backend (LLM provider, tools, runner) and serves
 * the Web UI dashboard from the same port.
 *
 * Usage:
 *   npx ts-node scripts/start-server.ts [--port 3000] [--host localhost]
 *
 * This is the "batteries included" mode:
 *   http://localhost:3000/          → Web UI Dashboard
 *   http://localhost:3000/health    → Health check
 *   http://localhost:3000/sessions  → Session management API
 *   ...all other HTTP adapter endpoints
 */

import * as path from 'path';

// Configure logger BEFORE any other agent-core imports
import { configureLogger, getLogger } from '../src/logger';
configureLogger({
  level: (process.env.LOG_LEVEL as 'debug' | 'info' | 'warn' | 'error') || 'info',
  consoleLevel: 'silent',
});

import { resolveConfig } from '../src/config';
import type { AgentCoreConfig } from '../src/config';
import { ensureClientInitialized, getProviderConfig, getActiveModelDisplay } from '../src/client';
import { createAgent } from '../src/agent';
import { fileTools } from '../src/tools/fileTools';
import { shellTools } from '../src/tools/shellTools';
import { searchTools } from '../src/tools/searchTools';
import { patchTools } from '../src/tools/patchTools';
import { createHTTPAdapter } from '../src/adapters/http';

function log() { return getLogger(); }

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
function getArg(name: string, def: string): string {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : def;
}

const PORT = parseInt(getArg('port', '3000'), 10);
const HOST = getArg('host', 'localhost');

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  console.log('╔════════════════════════════════════════════════╗');
  console.log('║   ⚡ Agent Core — Full Server + Web Dashboard  ║');
  console.log('╚════════════════════════════════════════════════╝');
  console.log();

  // Step 1: Load configuration
  let appConfig: AgentCoreConfig;
  try {
    appConfig = await resolveConfig();
    console.log(`  ✓ Configuration loaded`);
    console.log(`    Provider: ${appConfig.provider || 'default'}`);
    console.log(`    Model:    ${appConfig.model || '(provider default)'}`);

    // Re-configure logger if config specifies a log level
    if (appConfig.logLevel) {
      configureLogger({
        level: appConfig.logLevel,
        consoleLevel: 'silent',
      });
    }
  } catch (err) {
    console.error('  ✗ Failed to load configuration');
    console.error('   ', err instanceof Error ? err.message : String(err));
    console.log();
    console.log('  Hint: create agent-core.json (see agent-core.example.json)');
    process.exit(1);
  }

  // Step 2: Initialize LLM provider
  try {
    ensureClientInitialized(appConfig);
    const modelDisplay = getActiveModelDisplay();
    console.log(`  ✓ LLM provider initialized: ${modelDisplay}`);
  } catch (err) {
    console.error('  ✗ Failed to initialize LLM provider');
    console.error('   ', err instanceof Error ? err.message : String(err));
    console.log();
    console.log('  Hint: set up provider config in agent-core.json');
    console.log('        or set API key environment variables');
    process.exit(1);
  }

  // Step 3: Create agent with all tools
  const allTools = [...fileTools, ...shellTools, ...searchTools, ...patchTools];
  const providerConfig = getProviderConfig();
  const agent = createAgent({
    name: 'AgentCore',
    instructions: `You are a helpful development assistant with access to local file system tools, shell command execution, search tools, and a structured patch tool.

Available tools:
- read_file: Read file content with line numbers
- write_file: Create or overwrite files
- edit_file: Search and replace text in files
- delete_file: Delete files or empty directories
- list_dir: List directory contents
- file_exists: Check if a file/directory exists
- execute_command: Run whitelisted shell commands (npm, node, git read-only, ls, cat, etc.)
- grep_search: Search file contents using regex patterns
- search_files: Find files by glob pattern
- apply_patch: Apply structured patches to create/update/delete files

When the user asks you to do something with files or run commands, use these tools.
Always provide clear feedback about what you did.

Note: The working directory may change during the session. Use relative paths or confirm the current directory if needed.`,
    model: providerConfig.model,
    tools: allTools,
  });

  console.log(`  ✓ Agent created with ${allTools.length} tools`);

  // Step 4: Create HTTP adapter with webDir for serving Web UI
  const webDir = path.resolve(__dirname, '..', 'web');
  const adapter = createHTTPAdapter(agent, {
    port: PORT,
    host: HOST,
    webDir: webDir,
  });

  // Step 5: Start the server
  try {
    await adapter.start();
  } catch (err) {
    console.error('  ✗ Failed to start HTTP server');
    console.error('   ', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  console.log();
  console.log('  ═══════════════════════════════════════════');
  console.log(`  🌐 Web Dashboard:  http://${HOST}:${PORT}/`);
  console.log(`  📡 API Endpoint:   http://${HOST}:${PORT}/health`);
  console.log(`  📋 Sessions:       http://${HOST}:${PORT}/sessions`);
  console.log('  ═══════════════════════════════════════════');
  console.log();
  console.log('  The Web UI can now create sessions, send messages,');
  console.log('  and interact with the agent in real time via SSE.');
  console.log();
  console.log('  Press Ctrl+C to stop');
  console.log();

  // Graceful shutdown
  const shutdown = () => {
    console.log('\n  [Shutdown] Stopping server...');
    adapter.stop().then(() => {
      console.log('  [Shutdown] Server stopped.');
      process.exit(0);
    }).catch(() => {
      process.exit(1);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  log().error('Fatal error', { error: String(err) });
  console.error('Fatal error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
