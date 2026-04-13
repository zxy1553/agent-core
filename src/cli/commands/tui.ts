/**
 * CLI Command: tui
 *
 * Launch the Ink TUI with an embedded HTTP server.
 * Works from any directory -- uses cwd as the agent's working directory.
 */

import * as path from 'path';
import * as net from 'net';
import { spawn, type ChildProcess } from 'child_process';
import type { CommandRegistry } from '../registry';
import type { CLICommand, ParsedArgs, CLIResult, CommandContext } from '../types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Resolve the agent-core project root (where tui/ and src/ live). */
function getProjectRoot(): string {
  // When running from dist: dist/cli/commands/tui.js -> 3 levels up
  // When running from src via ts-node: src/cli/commands/tui.ts -> 3 levels up
  return path.resolve(__dirname, '..', '..', '..');
}

function findFreePort(preferredPort: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        // Preferred port busy -- fall back to OS-assigned
        const fallback = net.createServer();
        fallback.listen(0, host, () => {
          const addr = fallback.address();
          const port = typeof addr === 'object' && addr ? addr.port : 0;
          fallback.close(() => resolve(port));
        });
        fallback.on('error', reject);
      } else {
        reject(err);
      }
    });
    server.listen(preferredPort, host, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close(() => resolve(port));
    });
  });
}

// ---------------------------------------------------------------------------
// Command
// ---------------------------------------------------------------------------

const tuiCommand: CLICommand = {
  group: 'tui',
  action: '',
  description: 'Launch the interactive TUI (works from any directory)',
  requires: 'full',
  options: [
    { name: 'port', alias: 'p', description: 'HTTP server port (auto-detected if not set)', type: 'number' },
    { name: 'host', description: 'HTTP server host', type: 'string', default: 'localhost' },
  ],
  execute: async (args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const projectRoot = getProjectRoot();
    const host = (args.flags['host'] as string) ?? 'localhost';
    const preferredPort = args.flags['port'] ? Number(args.flags['port']) : 3001;

    // Find available port
    let port: number;
    try {
      port = await findFreePort(preferredPort, host);
    } catch (err) {
      return { exitCode: 1, text: `Failed to find available port: ${err instanceof Error ? err.message : String(err)}` };
    }

    // Start HTTP server in-process
    const { createHTTPAdapter } = await import('../../adapters/http');
    const { bootstrap } = await import('../../bootstrap');

    const { config: appConfig, agent, modelDisplay } = await bootstrap({
      cwd: ctx.cwd,
      initialConsoleLevel: 'silent',
    });

    process.stdout.write(`  Agent Core TUI\n`);
    process.stdout.write(`  Provider: ${appConfig.provider || 'default'} | Model: ${modelDisplay}\n`);
    process.stdout.write(`  CWD: ${ctx.cwd}\n`);
    process.stdout.write(`  Tools: ${agent.tools.length} | Starting server on port ${port}...\n\n`);

    const webDir = path.resolve(projectRoot, 'web');
    const adapter = createHTTPAdapter(agent, {
      config: appConfig,
      port,
      host,
      webDir,
    });

    try {
      await adapter.start();
    } catch (err) {
      return { exitCode: 1, text: `Failed to start HTTP server: ${err instanceof Error ? err.message : String(err)}` };
    }

    // Launch TUI child process
    const tuiDir = path.resolve(projectRoot, 'tui');
    const serverUrl = `http://${host}:${port}`;

    const tuiProcess: ChildProcess = spawn('npx', ['tsx', 'src/index.tsx'], {
      cwd: tuiDir,
      stdio: 'inherit',
      env: {
        ...process.env,
        AGENT_CORE_URL: serverUrl,
        AGENT_CORE_CWD: ctx.cwd,
      },
      shell: true,
    });

    // Wait for TUI to exit
    return new Promise<CLIResult>((resolve) => {
      tuiProcess.on('exit', (code) => {
        adapter.stop()
          .then(() => resolve({ exitCode: code ?? 0 }))
          .catch(() => resolve({ exitCode: 1 }));
      });

      tuiProcess.on('error', (err) => {
        process.stderr.write(`Failed to start TUI: ${err.message}\n`);
        process.stderr.write(`Make sure tui/ dependencies are installed: cd ${tuiDir} && npm install\n`);
        adapter.stop()
          .then(() => resolve({ exitCode: 1 }))
          .catch(() => resolve({ exitCode: 1 }));
      });

      // Graceful shutdown on signals
      const shutdown = () => {
        if (!tuiProcess.killed) tuiProcess.kill('SIGINT');
        setTimeout(() => resolve({ exitCode: 0 }), 3000);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    });
  },
};

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerTuiCommands(registry: CommandRegistry): void {
  registry.register(tuiCommand);
}
