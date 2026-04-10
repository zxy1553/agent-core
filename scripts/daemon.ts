/**
 * Daemon CLI entry point -- Feature 70 (Task 5)
 *
 * Usage:
 *   npx ts-node scripts/daemon.ts                  # Start daemon (runs until Ctrl+C)
 *   npx ts-node scripts/daemon.ts --trigger <name> # Trigger a single task and exit
 */

import { bootstrap } from '../src/bootstrap';
import { AgentDaemon } from '../src/daemon/daemon';
import { runHeadless } from '../src/headless';
import type { Agent } from '../src/agent';
import type { HeadlessOptions } from '../src/headless';

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

function parseDaemonArgs(argv: string[]): { trigger?: string } {
  const result: { trigger?: string } = {};

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--trigger' && i + 1 < argv.length) {
      result.trigger = argv[++i];
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const args = parseDaemonArgs(process.argv.slice(2));

  const { config, agent } = await bootstrap({ agentName: 'AgentDaemon' });

  const daemon = new AgentDaemon({
    agent,
    config,
    runHeadless: async (agentArg: unknown, prompt: string, options: unknown) => {
      const opts = (options ?? {}) as Partial<HeadlessOptions>;
      const result = await runHeadless(agentArg as Agent, prompt, {
        outputFormat: opts.outputFormat ?? 'text',
        maxTurns: opts.maxTurns ?? 25,
        signal: opts.signal,
      });
      return result.output;
    },
  });

  if (args.trigger) {
    // One-shot: trigger a single task, print result, exit
    await daemon.start();
    const record = await daemon.triggerManually(args.trigger);
    await daemon.stop();

    if (record) {
      process.stdout.write(JSON.stringify(record, null, 2) + '\n');
      process.exitCode = record.success ? 0 : 1;
    } else {
      process.stderr.write(`Task "${args.trigger}" not found or rejected.\n`);
      process.exitCode = 1;
    }
    return;
  }

  // Long-running mode
  await daemon.start();
  process.stdout.write('Daemon started. Press Ctrl+C to stop.\n');

  const shutdown = async () => {
    process.stdout.write('\nShutting down daemon...\n');
    await daemon.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => { shutdown().catch(() => process.exit(1)); });
  process.on('SIGTERM', () => { shutdown().catch(() => process.exit(1)); });
}

main().catch((err) => {
  process.stderr.write(`Daemon failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
