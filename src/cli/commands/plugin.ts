/**
 * CLI Command: plugin
 *
 * Manage agent-core plugins.
 * Actions: list, install, uninstall, enable, disable
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execSync } from 'child_process';
import type { CommandRegistry } from '../registry';
import type { CLICommand, ParsedArgs, CLIResult, CommandContext } from '../types';
import { formatTable } from '../formatter';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getConfigPath(scope: string, cwd: string): string {
  if (scope === 'user') return path.join(os.homedir(), '.agent-core', 'config.json');
  return path.join(cwd, 'agent-core.json');
}

function readConfig(filePath: string): Record<string, unknown> {
  try { return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, unknown>; }
  catch { return {}; }
}

function writeConfig(filePath: string, data: Record<string, unknown>): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf-8');
}

/** Discover plugins from known directories. */
function discoverPlugins(cwd: string): Array<Record<string, string>> {
  const results: Array<Record<string, string>> = [];
  const dirs = [
    { source: 'project', dir: path.join(cwd, '.agent-core', 'plugins') },
    { source: 'user', dir: path.join(os.homedir(), '.agent-core', 'plugins') },
    { source: 'builtin', dir: path.join(__dirname, '..', '..', 'plugins') },
  ];

  for (const { source, dir } of dirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const manifestPath = path.join(dir, entry.name, 'agent-plugin.json');
        if (fs.existsSync(manifestPath)) {
          try {
            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
            results.push({
              name: manifest.name ?? entry.name,
              version: manifest.version ?? '-',
              source,
              enabled: 'true',
            });
          } catch {
            results.push({ name: entry.name, version: '-', source, enabled: 'true' });
          }
        }
      }
    } catch { /* skip unreadable dirs */ }
  }

  return results;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const pluginList: CLICommand = {
  group: 'plugin',
  action: 'list',
  description: 'List all discovered plugins',
  execute: async (_args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const plugins = discoverPlugins(ctx.cwd);
    if (plugins.length === 0) {
      return { exitCode: 0, data: [], text: 'No plugins found.' };
    }
    return {
      exitCode: 0,
      data: plugins,
      text: formatTable(plugins, ['name', 'version', 'source', 'enabled']),
    };
  },
};

const pluginInstall: CLICommand = {
  group: 'plugin',
  action: 'install',
  description: 'Install a plugin from npm',
  positionals: [{ name: 'name', description: 'Plugin package name', required: true }],
  options: [
    { name: 'scope', alias: 's', description: 'Install scope: user or project', type: 'string', default: 'project' },
  ],
  execute: async (args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const name = args.positionals[0];
    if (!name) return { exitCode: 1, text: 'Usage: agent-core plugin install <name>' };

    const scope = (args.flags['scope'] as string) ?? (args.flags['s'] as string) ?? 'project';
    const installDir = scope === 'user'
      ? path.join(os.homedir(), '.agent-core', 'plugins')
      : path.join(ctx.cwd, '.agent-core', 'plugins');

    if (!fs.existsSync(installDir)) fs.mkdirSync(installDir, { recursive: true });

    try {
      execSync(`npm install ${name}`, { cwd: installDir, stdio: 'pipe' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { exitCode: 1, data: { error: msg }, text: `Failed to install '${name}': ${msg}` };
    }

    return {
      exitCode: 0,
      data: { name, scope, dir: installDir },
      text: `Installed plugin '${name}' to ${scope} directory`,
    };
  },
};

const pluginUninstall: CLICommand = {
  group: 'plugin',
  action: 'uninstall',
  description: 'Uninstall a plugin',
  positionals: [{ name: 'name', description: 'Plugin name', required: true }],
  options: [
    { name: 'scope', alias: 's', description: 'Scope', type: 'string', default: 'project' },
  ],
  execute: async (args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const name = args.positionals[0];
    if (!name) return { exitCode: 1, text: 'Usage: agent-core plugin uninstall <name>' };

    const scope = (args.flags['scope'] as string) ?? (args.flags['s'] as string) ?? 'project';
    const pluginDir = scope === 'user'
      ? path.join(os.homedir(), '.agent-core', 'plugins', name)
      : path.join(ctx.cwd, '.agent-core', 'plugins', name);

    if (!fs.existsSync(pluginDir)) {
      return { exitCode: 1, text: `Plugin '${name}' not found in ${scope} directory` };
    }

    fs.rmSync(pluginDir, { recursive: true, force: true });
    return { exitCode: 0, data: { name, removed: true }, text: `Uninstalled plugin '${name}'` };
  },
};

const pluginEnable: CLICommand = {
  group: 'plugin',
  action: 'enable',
  description: 'Enable a disabled plugin',
  positionals: [{ name: 'name', description: 'Plugin name', required: true }],
  options: [{ name: 'scope', alias: 's', description: 'Config scope', type: 'string', default: 'project' }],
  execute: async (args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    return togglePlugin(args, ctx, true);
  },
};

const pluginDisable: CLICommand = {
  group: 'plugin',
  action: 'disable',
  description: 'Disable a plugin without uninstalling',
  positionals: [{ name: 'name', description: 'Plugin name', required: true }],
  options: [{ name: 'scope', alias: 's', description: 'Config scope', type: 'string', default: 'project' }],
  execute: async (args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    return togglePlugin(args, ctx, false);
  },
};

async function togglePlugin(args: ParsedArgs, ctx: CommandContext, enable: boolean): Promise<CLIResult> {
  const name = args.positionals[0];
  if (!name) return { exitCode: 1, text: `Usage: agent-core plugin ${enable ? 'enable' : 'disable'} <name>` };

  const scope = (args.flags['scope'] as string) ?? (args.flags['s'] as string) ?? 'project';
  const filePath = getConfigPath(scope, ctx.cwd);
  const config = readConfig(filePath);

  if (!config.plugins) config.plugins = {};
  const plugins = config.plugins as Record<string, unknown>;
  if (!plugins.disabled) plugins.disabled = [];

  const disabled = plugins.disabled as string[];
  if (enable) {
    const idx = disabled.indexOf(name);
    if (idx >= 0) disabled.splice(idx, 1);
  } else {
    if (!disabled.includes(name)) disabled.push(name);
  }

  writeConfig(filePath, config);
  return {
    exitCode: 0,
    data: { name, enabled: enable },
    text: `${enable ? 'Enabled' : 'Disabled'} plugin '${name}'`,
  };
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerPluginCommands(registry: CommandRegistry): void {
  registry.register([pluginList, pluginInstall, pluginUninstall, pluginEnable, pluginDisable]);
}
