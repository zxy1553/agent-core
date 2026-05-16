/**
 * CLI Command: hook
 *
 * Manage declarative hooks (event-based command execution).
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

const HOOK_EVENTS = [
  'BeforeTurn', 'AfterTurn', 'BeforeTool', 'AfterTool',
  'SessionStart', 'RunComplete',
];

interface HookEntry {
  event: string;
  index: number;
  matcher?: string;
  command: string;
  disabled?: boolean;
}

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

function extractHooks(config: Record<string, unknown>): HookEntry[] {
  const hooks = config.hooks as Record<string, unknown[]> | undefined;
  if (!hooks) return [];
  const entries: HookEntry[] = [];
  let idx = 0;
  for (const [event, defs] of Object.entries(hooks)) {
    if (!Array.isArray(defs)) continue;
    for (const def of defs) {
      const d = def as Record<string, unknown>;
      const hooksList = d.hooks as Array<Record<string, unknown>> | undefined;
      if (!hooksList) continue;
      for (const h of hooksList) {
        entries.push({
          event,
          index: idx++,
          matcher: d.matcher as string | undefined,
          command: String(h.command ?? ''),
          disabled: h.disabled as boolean | undefined,
        });
      }
    }
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const hookList: CLICommand = {
  group: 'hook',
  action: 'list',
  description: 'List all configured hooks',
  execute: async (_args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const config = ctx.config as Record<string, unknown> | undefined;
    if (!config) return { exitCode: 1, text: 'Failed to load configuration' };

    const entries = extractHooks(config);
    if (entries.length === 0) {
      return { exitCode: 0, data: [], text: 'No hooks configured.' };
    }

    const rows = entries.map((e) => ({
      index: String(e.index),
      event: e.event,
      matcher: e.matcher ?? '*',
      command: e.command,
      enabled: String(!e.disabled),
    }));

    return { exitCode: 0, data: entries, text: formatTable(rows, ['index', 'event', 'matcher', 'command', 'enabled']) };
  },
};

const hookAdd: CLICommand = {
  group: 'hook',
  action: 'add',
  description: 'Add a new hook',
  positionals: [
    { name: 'event', description: `Hook event (${HOOK_EVENTS.join(', ')})`, required: true },
    { name: 'command', description: 'Shell command to execute', required: true },
  ],
  options: [
    { name: 'match', alias: 'm', description: 'Matcher pattern for tool events', type: 'string' },
    { name: 'scope', alias: 's', description: 'Config scope', type: 'string', default: 'project' },
  ],
  execute: async (args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const event = args.positionals[0];
    const command = args.positionals[1];
    if (!event || !command) return { exitCode: 1, text: 'Usage: agent-core hook add <event> <command>' };

    if (!HOOK_EVENTS.includes(event)) {
      return { exitCode: 1, text: `Invalid event '${event}'. Valid: ${HOOK_EVENTS.join(', ')}` };
    }

    const scope = (args.flags['scope'] as string) ?? (args.flags['s'] as string) ?? 'project';
    const matcher = args.flags['match'] as string | undefined ?? args.flags['m'] as string | undefined;
    const filePath = getConfigPath(scope, ctx.cwd);
    const config = readConfig(filePath);

    if (!config.hooks) config.hooks = {};
    const hooks = config.hooks as Record<string, unknown[]>;
    if (!hooks[event]) hooks[event] = [];

    const def: Record<string, unknown> = {
      hooks: [{ type: 'command', command }],
    };
    if (matcher) def.matcher = matcher;

    (hooks[event] as unknown[]).push(def);
    writeConfig(filePath, config);

    return {
      exitCode: 0,
      data: { event, command, matcher },
      text: `Added hook: ${event}${matcher ? ` (match: ${matcher})` : ''} -> ${command}`,
    };
  },
};

const hookRemove: CLICommand = {
  group: 'hook',
  action: 'remove',
  description: 'Remove a hook by index',
  positionals: [{ name: 'index', description: 'Hook index (from hook list)', required: true }],
  options: [
    { name: 'scope', alias: 's', description: 'Config scope', type: 'string', default: 'project' },
  ],
  execute: async (args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const indexStr = args.positionals[0];
    if (indexStr === undefined) return { exitCode: 1, text: 'Usage: agent-core hook remove <index>' };
    const targetIdx = parseInt(indexStr, 10);

    const scope = (args.flags['scope'] as string) ?? (args.flags['s'] as string) ?? 'project';
    const filePath = getConfigPath(scope, ctx.cwd);
    const config = readConfig(filePath);
    const hooks = config.hooks as Record<string, unknown[]> | undefined;
    if (!hooks) return { exitCode: 1, text: 'No hooks configured' };

    // Walk through to find the matching global index
    let idx = 0;
    for (const [event, defs] of Object.entries(hooks)) {
      if (!Array.isArray(defs)) continue;
      for (let di = 0; di < defs.length; di++) {
        const d = defs[di] as Record<string, unknown>;
        const hooksList = d.hooks as unknown[] | undefined;
        if (!hooksList) continue;
        for (let hi = 0; hi < hooksList.length; hi++) {
          if (idx === targetIdx) {
            hooksList.splice(hi, 1);
            if (hooksList.length === 0) defs.splice(di, 1);
            if (defs.length === 0) delete hooks[event];
            writeConfig(filePath, config);
            return { exitCode: 0, data: { removed: targetIdx }, text: `Removed hook at index ${targetIdx}` };
          }
          idx++;
        }
      }
    }

    return { exitCode: 1, text: `Hook index ${targetIdx} not found` };
  },
};

const hookEnable: CLICommand = {
  group: 'hook',
  action: 'enable',
  description: 'Enable a disabled hook',
  positionals: [{ name: 'index', description: 'Hook index', required: true }],
  options: [{ name: 'scope', alias: 's', description: 'Config scope', type: 'string', default: 'project' }],
  execute: async (args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    return toggleHook(args, ctx, false);
  },
};

const hookDisable: CLICommand = {
  group: 'hook',
  action: 'disable',
  description: 'Disable a hook without removing it',
  positionals: [{ name: 'index', description: 'Hook index', required: true }],
  options: [{ name: 'scope', alias: 's', description: 'Config scope', type: 'string', default: 'project' }],
  execute: async (args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    return toggleHook(args, ctx, true);
  },
};

async function toggleHook(args: ParsedArgs, ctx: CommandContext, disabled: boolean): Promise<CLIResult> {
  const indexStr = args.positionals[0];
  if (indexStr === undefined) return { exitCode: 1, text: `Usage: agent-core hook ${disabled ? 'disable' : 'enable'} <index>` };
  const targetIdx = parseInt(indexStr, 10);

  const scope = (args.flags['scope'] as string) ?? (args.flags['s'] as string) ?? 'project';
  const filePath = getConfigPath(scope, ctx.cwd);
  const config = readConfig(filePath);
  const hooks = config.hooks as Record<string, unknown[]> | undefined;
  if (!hooks) return { exitCode: 1, text: 'No hooks configured' };

  let idx = 0;
  for (const [, defs] of Object.entries(hooks)) {
    if (!Array.isArray(defs)) continue;
    for (const def of defs) {
      const d = def as Record<string, unknown>;
      const hooksList = d.hooks as Array<Record<string, unknown>> | undefined;
      if (!hooksList) continue;
      for (const h of hooksList) {
        if (idx === targetIdx) {
          if (disabled) h.disabled = true;
          else delete h.disabled;
          writeConfig(filePath, config);
          return { exitCode: 0, data: { index: targetIdx, disabled }, text: `${disabled ? 'Disabled' : 'Enabled'} hook at index ${targetIdx}` };
        }
        idx++;
      }
    }
  }

  return { exitCode: 1, text: `Hook index ${targetIdx} not found` };
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerHookCommands(registry: CommandRegistry): void {
  registry.register([hookList, hookAdd, hookRemove, hookEnable, hookDisable]);
}
