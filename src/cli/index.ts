#!/usr/bin/env node
/**
 * CLI Entry Point -- agent-core subcommand dispatcher
 *
 * Parses argv, resolves the target command, performs lazy bootstrap
 * (only init what the command needs), then dispatches.
 *
 * Usage:
 *   agent-core <command> [action] [args] [--flags]
 *   agent-core --help
 *   agent-core --version
 */

import { parseArgv, hasFlag } from './parser';
import { CommandRegistry } from './registry';
import { formatRootHelp, formatGroupHelp, formatCommandHelp, formatJson } from './formatter';
import type { CLIResult, CommandContext } from './types';

// Import all command modules (each exports a register function)
import { registerConfigCommands } from './commands/config';
import { registerMcpCommands } from './commands/mcp';
import { registerModelCommands } from './commands/model';
import { registerHookCommands } from './commands/hook';
import { registerPluginCommands } from './commands/plugin';
import { registerSkillCommands } from './commands/skill';
import { registerSessionCommands } from './commands/session';
import { registerAgentCommands } from './commands/agent';
import { registerDoctorCommands } from './commands/doctor';
import { registerTuiCommands } from './commands/tui';
import { registerRunCommands } from './commands/run';

// ---------------------------------------------------------------------------
// Build the registry
// ---------------------------------------------------------------------------

function buildRegistry(): CommandRegistry {
  const registry = new CommandRegistry();
  registerConfigCommands(registry);
  registerMcpCommands(registry);
  registerModelCommands(registry);
  registerHookCommands(registry);
  registerPluginCommands(registry);
  registerSkillCommands(registry);
  registerSessionCommands(registry);
  registerAgentCommands(registry);
  registerDoctorCommands(registry);
  registerTuiCommands(registry);
  registerRunCommands(registry);
  return registry;
}

// ---------------------------------------------------------------------------
// Version
// ---------------------------------------------------------------------------

function getVersion(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const pkg = require('../../package.json');
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

// ---------------------------------------------------------------------------
// Lazy bootstrap
// ---------------------------------------------------------------------------

async function lazyBootstrap(level: 'none' | 'config' | 'full'): Promise<{
  config?: unknown;
}> {
  if (level === 'none') return {};

  if (level === 'config') {
    const { resolveConfig } = await import('../config');
    const config = await resolveConfig();
    return { config };
  }

  // full
  const { bootstrap } = await import('../bootstrap');
  const result = await bootstrap({ initialConsoleLevel: 'error' });
  return { config: result.config };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export async function main(argv?: string[]): Promise<number> {
  const rawArgs = argv ?? process.argv.slice(2);
  const parsed = parseArgv(rawArgs);
  const jsonMode = hasFlag(parsed.flags, 'json');

  const registry = buildRegistry();

  // --version / -v
  if (hasFlag(parsed.flags, 'version', 'v') && !parsed.group) {
    const version = getVersion();
    if (jsonMode) {
      process.stdout.write(formatJson({ version }) + '\n');
    } else {
      process.stdout.write(`agent-core v${version}\n`);
    }
    return 0;
  }

  // Root --help or no args
  if (!parsed.group || (hasFlag(parsed.flags, 'help', 'h') && !parsed.group)) {
    process.stdout.write(formatRootHelp(registry.list()) + '\n');
    return 0;
  }

  // Group-level --help (e.g., agent-core config --help)
  // For standalone commands (only a group-level entry, no actions), show command help.
  if (hasFlag(parsed.flags, 'help', 'h') && parsed.group && !parsed.action) {
    const cmds = registry.commandsInGroup(parsed.group);
    if (cmds.length === 0) {
      process.stderr.write(`Unknown command: ${parsed.group}\n`);
      return 1;
    }
    // Standalone command? (only one entry and it has empty action)
    const standalone = cmds.length === 1 && cmds[0].action === '';
    if (standalone) {
      process.stdout.write(formatCommandHelp(cmds[0]) + '\n');
    } else {
      process.stdout.write(formatGroupHelp(parsed.group, cmds) + '\n');
    }
    return 0;
  }

  // Find the exact command
  let cmd = registry.find(parsed.group, parsed.action);

  // If no action match, try group-level command (action='')
  if (!cmd && parsed.action) {
    cmd = registry.find(parsed.group, '');
    if (cmd) {
      // Push the action back as a positional
      parsed.positionals.unshift(parsed.action);
      parsed.action = '';
    }
  }

  if (!cmd) {
    // Check if group exists at all
    const cmds = registry.commandsInGroup(parsed.group);
    if (cmds.length > 0) {
      if (parsed.action) {
        process.stderr.write(`Unknown action: ${parsed.group} ${parsed.action}\n\n`);
      }
      process.stdout.write(formatGroupHelp(parsed.group, cmds) + '\n');
      return 1;
    }
    process.stderr.write(`Unknown command: ${parsed.group}\n`);
    process.stderr.write(`Run 'agent-core --help' to see available commands.\n`);
    return 1;
  }

  // Action-level --help
  if (hasFlag(parsed.flags, 'help', 'h')) {
    process.stdout.write(formatCommandHelp(cmd) + '\n');
    return 0;
  }

  // Bootstrap
  const level = cmd.requires ?? 'config';
  let ctx: CommandContext;
  try {
    const { config } = await lazyBootstrap(level);
    ctx = { cwd: process.cwd(), json: jsonMode, config };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (jsonMode) {
      process.stdout.write(formatJson({ error: msg }) + '\n');
    } else {
      process.stderr.write(`Bootstrap error: ${msg}\n`);
    }
    return 1;
  }

  // Execute
  let result: CLIResult;
  try {
    result = await cmd.execute(parsed, ctx);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (jsonMode) {
      process.stdout.write(formatJson({ error: msg }) + '\n');
    } else {
      process.stderr.write(`Error: ${msg}\n`);
    }
    return 1;
  }

  // Output
  if (jsonMode && result.data !== undefined) {
    process.stdout.write(formatJson(result.data) + '\n');
  } else if (result.text) {
    process.stdout.write(result.text + '\n');
  }

  return result.exitCode;
}

// Direct execution
if (require.main === module) {
  main().then((code) => process.exit(code)).catch((err) => {
    process.stderr.write(`Fatal: ${err}\n`);
    process.exit(1);
  });
}
