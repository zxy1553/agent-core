#!/usr/bin/env npx ts-node
/**
 * tui.ts -- Launches both the agent-core HTTP server and the Ink TUI.
 *
 * Usage:
 *   npx ts-node scripts/tui.ts [--port 3001] [--host localhost]
 *
 * Starts the HTTP adapter in-process, then spawns the Ink TUI as a child
 * process pointing at the running server. Ctrl+C tears down both.
 */

import * as path from 'path';
import * as net from 'net';
import { spawn, type ChildProcess } from 'child_process';
import { getLogger } from '../src/logger';
import { bootstrap } from '../src/bootstrap';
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

const PORT_ARG = getArg('port', '');
const HOST = getArg('host', 'localhost');

// ---------------------------------------------------------------------------
// Dynamic port discovery
// ---------------------------------------------------------------------------

/** Find an available port. If preferredPort is given, try it first. */
function findFreePort(preferredPort?: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' && preferredPort) {
        // Preferred port busy -- fall back to OS-assigned
        findFreePort().then(resolve).catch(reject);
      } else {
        reject(err);
      }
    });
    server.listen(preferredPort ?? 0, HOST, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close(() => resolve(port));
    });
  });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

let tuiProcess: ChildProcess | null = null;

async function main(): Promise<void> {
  // --- Bootstrap the agent ---
  const { config: appConfig, agent, modelDisplay } = await bootstrap();

  // --- Find available port ---
  const preferredPort = PORT_ARG ? parseInt(PORT_ARG, 10) : 3001;
  const PORT = await findFreePort(preferredPort);

  console.log(`  Agent Core TUI`);
  console.log(`  Provider: ${appConfig.provider || 'default'} | Model: ${modelDisplay}`);
  console.log(`  Tools: ${agent.tools.length} | Starting server on port ${PORT}...`);
  console.log();

  // --- Start HTTP server ---
  const webDir = path.resolve(__dirname, '..', 'web');
  const adapter = createHTTPAdapter(agent, {
    config: appConfig,
    port: PORT,
    host: HOST,
    webDir,
  });

  try {
    await adapter.start();
  } catch (err) {
    console.error('Failed to start HTTP server:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  // --- Launch TUI ---
  const tuiDir = path.resolve(__dirname, '..', 'tui');
  const serverUrl = `http://${HOST}:${PORT}`;

  tuiProcess = spawn('npx', ['tsx', 'src/index.tsx'], {
    cwd: tuiDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      AGENT_CORE_URL: serverUrl,
    },
    shell: true,
  });

  tuiProcess.on('exit', (code) => {
    // TUI exited (user quit) -- tear down server
    adapter.stop().then(() => process.exit(code ?? 0)).catch(() => process.exit(1));
  });

  tuiProcess.on('error', (err) => {
    console.error('Failed to start TUI:', err.message);
    console.error('Make sure tui/ dependencies are installed: cd tui && npm install');
    adapter.stop().then(() => process.exit(1)).catch(() => process.exit(1));
  });
}

// Graceful shutdown
function shutdown() {
  if (tuiProcess && !tuiProcess.killed) {
    tuiProcess.kill('SIGINT');
  }
  // The tuiProcess 'exit' handler will stop the adapter
  // If TUI is already gone, force exit after timeout
  setTimeout(() => process.exit(0), 3000);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

main().catch((err) => {
  log().error('Fatal error', { error: String(err) });
  console.error('Fatal error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
