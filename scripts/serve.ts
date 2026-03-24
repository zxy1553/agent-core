#!/usr/bin/env npx ts-node
/**
 * serve.ts — One-click launcher for Agent Core Web Dashboard
 *
 * Usage:
 *   npx ts-node scripts/serve.ts [--port 3000] [--host localhost]
 *
 * This script starts a lightweight HTTP server that:
 * 1. Serves the web/ directory for the Web UI dashboard
 * 2. Proxies API requests to a running agent-core HTTP adapter (if any)
 * 3. Falls back to minimal stub responses for standalone viewing
 *
 * The Web UI is accessible at http://localhost:PORT/
 */

import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { URL } from 'url';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
function getArg(name: string, def: string): string {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : def;
}

const PORT = parseInt(getArg('port', '3456'), 10);
const HOST = getArg('host', 'localhost');
const WEB_DIR = path.resolve(__dirname, '..', 'web');

// If a separate agent server is running, we can proxy to it
const AGENT_PORT = parseInt(getArg('agent-port', '3000'), 10);
const AGENT_HOST = getArg('agent-host', 'localhost');

// ---------------------------------------------------------------------------
// MIME types
// ---------------------------------------------------------------------------

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json',
};

// ---------------------------------------------------------------------------
// Static file server
// ---------------------------------------------------------------------------

function serveStatic(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): boolean {
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  let filePath = url.pathname;

  // Serve index.html for root
  if (filePath === '/' || filePath === '') {
    filePath = '/index.html';
  }

  // Security: prevent path traversal
  const safePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(WEB_DIR, safePath);

  // Only serve files that are within WEB_DIR
  if (!fullPath.startsWith(path.resolve(WEB_DIR))) {
    return false;
  }

  try {
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      return false;
    }
  } catch {
    return false;
  }

  const ext = path.extname(fullPath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  try {
    const content = fs.readFileSync(fullPath);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': content.length,
      'Cache-Control': 'no-cache',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(content);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Proxy to agent server
// ---------------------------------------------------------------------------

function proxyToAgent(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): void {
  const proxyReq = http.request(
    {
      hostname: AGENT_HOST,
      port: AGENT_PORT,
      path: req.url,
      method: req.method,
      headers: {
        ...req.headers,
        host: `${AGENT_HOST}:${AGENT_PORT}`,
      },
    },
    (proxyRes) => {
      // Copy headers from proxy response
      const headers = { ...proxyRes.headers };
      headers['access-control-allow-origin'] = '*';
      res.writeHead(proxyRes.statusCode || 502, headers);
      proxyRes.pipe(res);
    },
  );

  proxyReq.on('error', () => {
    // Agent server not available — return stub
    sendStubResponse(req, res);
  });

  req.pipe(proxyReq);
}

// ---------------------------------------------------------------------------
// Stub responses (when agent server is not running)
// ---------------------------------------------------------------------------

function sendStubResponse(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): void {
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (url.pathname === '/health') {
    res.writeHead(200);
    res.end(JSON.stringify({
      status: 'standalone',
      running: false,
      sessions: 0,
      clients: 0,
      note: `No agent server on port ${AGENT_PORT}. Start one first.`,
    }));
    return;
  }
  if (url.pathname === '/sessions' && req.method === 'GET') {
    res.writeHead(200);
    res.end(JSON.stringify({ sessions: [] }));
    return;
  }
  if (url.pathname === '/sessions' && req.method === 'POST') {
    res.writeHead(503);
    res.end(JSON.stringify({
      error: `Agent server not running. Start HTTP adapter on port ${AGENT_PORT} first.`,
    }));
    return;
  }
  if (url.pathname === '/agents') {
    res.writeHead(200);
    res.end(JSON.stringify({
      agents: [],
      errors: [`Standalone mode — start agent server on port ${AGENT_PORT}`],
    }));
    return;
  }
  if (url.pathname === '/config') {
    res.writeHead(200);
    res.end(JSON.stringify({
      model: 'N/A',
      provider: 'N/A',
      workspace: process.cwd(),
      note: `Standalone mode — start agent server on port ${AGENT_PORT}`,
    }));
    return;
  }
  if (url.pathname === '/workspace' && req.method === 'GET') {
    res.writeHead(200);
    res.end(JSON.stringify({
      current: process.cwd(),
      recent: [process.cwd()],
    }));
    return;
  }
  if (url.pathname === '/workspace' && req.method === 'POST') {
    res.writeHead(503);
    res.end(JSON.stringify({
      error: `Cannot change workspace in standalone mode. Start agent server on port ${AGENT_PORT} first.`,
    }));
    return;
  }

  // Any other API endpoint
  res.writeHead(503);
  res.end(JSON.stringify({
    error: 'Agent server not available',
    hint: `Start the agent HTTP adapter on port ${AGENT_PORT} first`,
  }));
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main() {
  console.log('╔════════════════════════════════════════════════╗');
  console.log('║     ⚡ Agent Core — Web Dashboard Server      ║');
  console.log('╚════════════════════════════════════════════════╝');
  console.log();

  // Check if web directory exists
  if (!fs.existsSync(WEB_DIR)) {
    console.error(`[Error] Web directory not found: ${WEB_DIR}`);
    console.error('Make sure the web/index.html file exists.');
    process.exit(1);
  }

  const server = http.createServer((req, res) => {
    // CORS preflight
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Last-Event-ID');

    if (req.method === 'OPTIONS') {
      res.writeHead(200);
      res.end();
      return;
    }

    // Try static files first (for GET requests)
    if (req.method === 'GET' && serveStatic(req, res)) {
      return;
    }

    // Everything else: proxy to agent server
    proxyToAgent(req, res);
  });

  server.listen(PORT, HOST, () => {
    console.log(`[Ready] ✓ Web Dashboard:  http://${HOST}:${PORT}/`);
    console.log(`[Ready] ✓ Agent server:   http://${AGENT_HOST}:${AGENT_PORT}/ (proxy target)`);
    console.log();
    console.log('Usage modes:');
    console.log('  1. Start agent with HTTP adapter on port 3000, then open this dashboard');
    console.log('  2. Or use --agent-port to point to a different port');
    console.log('  3. Or set webDir option on HTTPAdapter to serve Web UI directly');
    console.log();
    console.log('Press Ctrl+C to stop');
  });

  // Graceful shutdown
  const shutdown = () => {
    console.log('\n[Shutdown] Stopping server...');
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
