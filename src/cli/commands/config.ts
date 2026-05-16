/**
 * CLI Command: config
 *
 * Manage agent-core configuration.
 * Actions: list, get, set, reset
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

const HOME_CONFIG_DIR = '.agent-core';
const HOME_CONFIG_FILE = 'config.json';
const CWD_CONFIG_FILE = 'agent-core.json';

function getConfigPath(scope: string, cwd: string): string {
  if (scope === 'user') {
    return path.join(os.homedir(), HOME_CONFIG_DIR, HOME_CONFIG_FILE);
  }
  return path.join(cwd, CWD_CONFIG_FILE);
}

function readJsonFile(filePath: string): Record<string, unknown> {
  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(content) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function writeJsonFile(filePath: string, data: Record<string, unknown>): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf-8');
}

function getNestedValue(obj: Record<string, unknown>, keyPath: string): unknown {
  const parts = keyPath.split('.');
  let current: unknown = obj;
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function setNestedValue(obj: Record<string, unknown>, keyPath: string, value: unknown): void {
  const parts = keyPath.split('.');
  let current: Record<string, unknown> = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (!(part in current) || typeof current[part] !== 'object' || current[part] === null) {
      current[part] = {};
    }
    current = current[part] as Record<string, unknown>;
  }
  current[parts[parts.length - 1]] = value;
}

function parseValue(raw: string): unknown {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (raw === 'null') return null;
  const num = Number(raw);
  if (!isNaN(num) && raw.trim() !== '') return num;
  // Try JSON
  try { return JSON.parse(raw); } catch { /* not JSON */ }
  return raw;
}

function flattenConfig(
  obj: Record<string, unknown>,
  prefix = '',
): Array<{ key: string; value: string }> {
  const result: Array<{ key: string; value: string }> = [];
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      result.push(...flattenConfig(v as Record<string, unknown>, key));
    } else {
      result.push({ key, value: typeof v === 'string' ? v : JSON.stringify(v) });
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const configList: CLICommand = {
  group: 'config',
  action: 'list',
  description: 'List all resolved configuration values',
  execute: async (_args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const config = ctx.config as Record<string, unknown> | undefined;
    if (!config) {
      return { exitCode: 1, text: 'Failed to load configuration' };
    }
    const flat = flattenConfig(config);
    return {
      exitCode: 0,
      data: config,
      text: formatTable(flat, ['key', 'value']),
    };
  },
};

const configGet: CLICommand = {
  group: 'config',
  action: 'get',
  description: 'Get a specific configuration value',
  positionals: [{ name: 'key', description: 'Dotted config key path', required: true }],
  execute: async (args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const key = args.positionals[0];
    if (!key) {
      return { exitCode: 1, text: 'Usage: agent-core config get <key>' };
    }
    const config = ctx.config as Record<string, unknown> | undefined;
    if (!config) {
      return { exitCode: 1, text: 'Failed to load configuration' };
    }
    const value = getNestedValue(config, key);
    if (value === undefined) {
      return { exitCode: 1, data: { error: `Key not found: ${key}` }, text: `Key not found: ${key}` };
    }
    const display = typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
    return { exitCode: 0, data: { key, value }, text: display };
  },
};

const configSet: CLICommand = {
  group: 'config',
  action: 'set',
  description: 'Set a configuration value',
  positionals: [
    { name: 'key', description: 'Dotted config key path', required: true },
    { name: 'value', description: 'Value to set', required: true },
  ],
  options: [
    { name: 'scope', alias: 's', description: 'Config scope: user or project', type: 'string', default: 'project' },
  ],
  execute: async (args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const key = args.positionals[0];
    const rawValue = args.positionals[1];
    if (!key || rawValue === undefined) {
      return { exitCode: 1, text: 'Usage: agent-core config set <key> <value> [--scope user|project]' };
    }
    const scope = (args.flags['scope'] as string) ?? (args.flags['s'] as string) ?? 'project';
    const filePath = getConfigPath(scope, ctx.cwd);
    const existing = readJsonFile(filePath);
    const value = parseValue(rawValue);
    setNestedValue(existing, key, value);
    writeJsonFile(filePath, existing);
    return {
      exitCode: 0,
      data: { key, value, scope, file: filePath },
      text: `Set ${key} = ${JSON.stringify(value)} in ${scope} config (${filePath})`,
    };
  },
};

const configReset: CLICommand = {
  group: 'config',
  action: 'reset',
  description: 'Reset configuration to defaults',
  options: [
    { name: 'scope', alias: 's', description: 'Config scope: user or project', type: 'string', default: 'project' },
    { name: 'yes', alias: 'y', description: 'Skip confirmation', type: 'boolean' },
  ],
  execute: async (args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const scope = (args.flags['scope'] as string) ?? (args.flags['s'] as string) ?? 'project';
    const yes = args.flags['yes'] === true || args.flags['y'] === true;
    const filePath = getConfigPath(scope, ctx.cwd);

    if (!fs.existsSync(filePath)) {
      return { exitCode: 0, data: { reset: false, reason: 'no file' }, text: `No ${scope} config file found at ${filePath}` };
    }

    if (!yes) {
      return {
        exitCode: 1,
        data: { error: 'Confirmation required. Use --yes to confirm.' },
        text: `This will delete ${filePath}. Use --yes to confirm.`,
      };
    }

    fs.unlinkSync(filePath);
    return {
      exitCode: 0,
      data: { reset: true, scope, file: filePath },
      text: `Reset ${scope} config (deleted ${filePath})`,
    };
  },
};

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerConfigCommands(registry: CommandRegistry): void {
  registry.register([configList, configGet, configSet, configReset]);
}
