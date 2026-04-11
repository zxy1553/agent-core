/**
 * CLI Command: mcp
 *
 * Manage MCP (Model Context Protocol) server configurations.
 * Actions: list, add, remove, enable, disable
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { CommandRegistry } from '../registry';
import type { CLICommand, ParsedArgs, CLIResult, CommandContext } from '../types';
import { formatTable } from '../formatter';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const MCP_FILENAMES = {
  user: path.join(os.homedir(), '.agent-core', 'mcp.json'),
  project: 'mcp.json', // relative to cwd
};

function getMcpPath(scope: string, cwd: string): string {
  if (scope === 'user') return MCP_FILENAMES.user;
  return path.join(cwd, MCP_FILENAMES.project);
}

function readMcpConfig(filePath: string): Record<string, Record<string, unknown>> {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return (raw?.mcpServers ?? raw) as Record<string, Record<string, unknown>>;
  } catch {
    return {};
  }
}

function writeMcpConfig(filePath: string, servers: Record<string, Record<string, unknown>>): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify({ mcpServers: servers }, null, 2) + '\n', 'utf-8');
}

function loadAllMcpServers(cwd: string): Record<string, Record<string, unknown>> {
  const userServers = readMcpConfig(MCP_FILENAMES.user);
  const projectServers = readMcpConfig(path.join(cwd, MCP_FILENAMES.project));
  return { ...userServers, ...projectServers };
}

function isHttpUrl(value: string): boolean {
  return value.startsWith('http://') || value.startsWith('https://');
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const mcpList: CLICommand = {
  group: 'mcp',
  action: 'list',
  description: 'List all configured MCP servers',
  execute: async (_args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const servers = loadAllMcpServers(ctx.cwd);
    const entries = Object.entries(servers);
    if (entries.length === 0) {
      return { exitCode: 0, data: [], text: 'No MCP servers configured.' };
    }
    const rows = entries.map(([name, cfg]) => ({
      name,
      transport: String(cfg.type ?? (cfg.command ? 'stdio' : cfg.url ? 'http' : 'unknown')),
      enabled: String(cfg.disabled !== true),
    }));
    return { exitCode: 0, data: servers, text: formatTable(rows, ['name', 'transport', 'enabled']) };
  },
};

const mcpAdd: CLICommand = {
  group: 'mcp',
  action: 'add',
  description: 'Add a new MCP server',
  positionals: [
    { name: 'name', description: 'Server name', required: true },
    { name: 'command_or_url', description: 'Command (stdio) or URL (http)', required: true },
  ],
  options: [
    { name: 'scope', alias: 's', description: 'Config scope: user or project', type: 'string', default: 'project' },
    { name: 'args', description: 'Additional command arguments (comma-separated)', type: 'string' },
    { name: 'env', description: 'Environment variables (KEY=VAL,KEY2=VAL2)', type: 'string' },
  ],
  execute: async (args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const name = args.positionals[0];
    const cmdOrUrl = args.positionals[1];
    if (!name || !cmdOrUrl) {
      return { exitCode: 1, text: 'Usage: agent-core mcp add <name> <command_or_url> [--scope user|project]' };
    }

    const scope = (args.flags['scope'] as string) ?? (args.flags['s'] as string) ?? 'project';
    const filePath = getMcpPath(scope, ctx.cwd);
    const servers = readMcpConfig(filePath);

    if (name in servers) {
      return { exitCode: 1, data: { error: `Server '${name}' already exists` }, text: `Server '${name}' already exists. Remove it first or use a different name.` };
    }

    let config: Record<string, unknown>;
    if (isHttpUrl(cmdOrUrl)) {
      config = { type: 'streamable-http', url: cmdOrUrl };
    } else {
      // Parse remaining positionals as args to the command
      const cmdArgs = args.positionals.slice(2);
      if (args.flags['args']) {
        cmdArgs.push(...String(args.flags['args']).split(','));
      }
      config = { type: 'stdio', command: cmdOrUrl, args: cmdArgs.length > 0 ? cmdArgs : undefined };
    }

    // Parse env vars
    if (args.flags['env']) {
      const envPairs = String(args.flags['env']).split(',');
      const env: Record<string, string> = {};
      for (const pair of envPairs) {
        const idx = pair.indexOf('=');
        if (idx > 0) {
          env[pair.slice(0, idx)] = pair.slice(idx + 1);
        }
      }
      if (Object.keys(env).length > 0) config.env = env;
    }

    servers[name] = config;
    writeMcpConfig(filePath, servers);
    return {
      exitCode: 0,
      data: { name, config, scope, file: filePath },
      text: `Added MCP server '${name}' (${isHttpUrl(cmdOrUrl) ? 'http' : 'stdio'}) to ${scope} config`,
    };
  },
};

const mcpRemove: CLICommand = {
  group: 'mcp',
  action: 'remove',
  description: 'Remove an MCP server',
  positionals: [{ name: 'name', description: 'Server name to remove', required: true }],
  options: [
    { name: 'scope', alias: 's', description: 'Config scope: user or project', type: 'string', default: 'project' },
  ],
  execute: async (args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const name = args.positionals[0];
    if (!name) return { exitCode: 1, text: 'Usage: agent-core mcp remove <name>' };

    const scope = (args.flags['scope'] as string) ?? (args.flags['s'] as string) ?? 'project';
    const filePath = getMcpPath(scope, ctx.cwd);
    const servers = readMcpConfig(filePath);

    if (!(name in servers)) {
      return { exitCode: 1, data: { error: `Server '${name}' not found` }, text: `Server '${name}' not found in ${scope} config` };
    }

    delete servers[name];
    writeMcpConfig(filePath, servers);
    return { exitCode: 0, data: { name, removed: true }, text: `Removed MCP server '${name}' from ${scope} config` };
  },
};

const mcpEnable: CLICommand = {
  group: 'mcp',
  action: 'enable',
  description: 'Enable a disabled MCP server',
  positionals: [{ name: 'name', description: 'Server name', required: true }],
  options: [
    { name: 'scope', alias: 's', description: 'Config scope', type: 'string', default: 'project' },
  ],
  execute: async (args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    return toggleMcpServer(args, ctx, false);
  },
};

const mcpDisable: CLICommand = {
  group: 'mcp',
  action: 'disable',
  description: 'Disable an MCP server without removing it',
  positionals: [{ name: 'name', description: 'Server name', required: true }],
  options: [
    { name: 'scope', alias: 's', description: 'Config scope', type: 'string', default: 'project' },
  ],
  execute: async (args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    return toggleMcpServer(args, ctx, true);
  },
};

async function toggleMcpServer(args: ParsedArgs, ctx: CommandContext, disabled: boolean): Promise<CLIResult> {
  const name = args.positionals[0];
  if (!name) return { exitCode: 1, text: `Usage: agent-core mcp ${disabled ? 'disable' : 'enable'} <name>` };

  const scope = (args.flags['scope'] as string) ?? (args.flags['s'] as string) ?? 'project';
  const filePath = getMcpPath(scope, ctx.cwd);
  const servers = readMcpConfig(filePath);

  if (!(name in servers)) {
    return { exitCode: 1, data: { error: `Server '${name}' not found` }, text: `Server '${name}' not found in ${scope} config` };
  }

  if (disabled) {
    servers[name].disabled = true;
  } else {
    delete servers[name].disabled;
  }

  writeMcpConfig(filePath, servers);
  const action = disabled ? 'Disabled' : 'Enabled';
  return { exitCode: 0, data: { name, disabled }, text: `${action} MCP server '${name}'` };
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerMcpCommands(registry: CommandRegistry): void {
  registry.register([mcpList, mcpAdd, mcpRemove, mcpEnable, mcpDisable]);
}
