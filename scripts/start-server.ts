#!/usr/bin/env npx ts-node
/**
 * start-server.ts — Full Agent Core HTTP Server + Web UI Dashboard
 *
 * Thin presentation shell: parses --port/--host flags and creates the adapter.
 * All initialization is delegated to bootstrap().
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

const PORT = parseInt(getArg('port', '3000'), 10);
const HOST = getArg('host', 'localhost');

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  console.log('╔════════════════════════════════════════════════╗');
  console.log('║   Agent Core -- Full Server + Web Dashboard    ║');
  console.log('╚════════════════════════════════════════════════╝');
  console.log();

  // --- Bootstrap: single-source initialization ---
  const { config: appConfig, agent, modelDisplay } = await bootstrap();

  console.log(`  Configuration loaded`);
  console.log(`    Provider: ${appConfig.provider || 'default'}`);
  console.log(`    Model:    ${appConfig.model || '(provider default)'}`);
  console.log(`  LLM provider initialized: ${modelDisplay}`);
  console.log(`  Agent created with ${agent.tools.length} tools`);

  // Create HTTP adapter with webDir for serving Web UI
  const webDir = path.resolve(__dirname, '..', 'web');
  const adapter = createHTTPAdapter(agent, {
    config: appConfig,
    port: PORT,
    host: HOST,
    webDir: webDir,
  });

  // Start the server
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
