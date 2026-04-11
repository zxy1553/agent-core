/**
 * CLI Command: session
 *
 * Manage saved conversation sessions.
 * Actions: list, show, delete, export
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { CommandRegistry } from '../registry';
import type { CLICommand, ParsedArgs, CLIResult } from '../types';
import { formatTable } from '../formatter';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const SESSIONS_DIR = path.join(os.homedir(), '.agent-core', 'sessions');

interface SessionSummary {
  id: string;
  model: string;
  createdAt: string;
  updatedAt: string;
  turnCount: number;
  filePath: string;
}

function listSessionFiles(): SessionSummary[] {
  if (!fs.existsSync(SESSIONS_DIR)) return [];
  const files = fs.readdirSync(SESSIONS_DIR).filter((f) => f.endsWith('.json'));
  const sessions: SessionSummary[] = [];

  for (const file of files) {
    const filePath = path.join(SESSIONS_DIR, file);
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      sessions.push({
        id: raw.id ?? file.replace(/\.json$/, ''),
        model: raw.model ?? '-',
        createdAt: raw.createdAt ?? '-',
        updatedAt: raw.updatedAt ?? '-',
        turnCount: Array.isArray(raw.messages) ? Math.floor(raw.messages.length / 2) : 0,
        filePath,
      });
    } catch { /* skip corrupt files */ }
  }

  // Sort newest first
  sessions.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
  return sessions;
}

function loadSession(id: string): Record<string, unknown> | null {
  const filePath = path.join(SESSIONS_DIR, `${id}.json`);
  if (!fs.existsSync(filePath)) return null;
  try { return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, unknown>; }
  catch { return null; }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const sessionList: CLICommand = {
  group: 'session',
  action: 'list',
  description: 'List saved conversation sessions',
  execute: async (_args: ParsedArgs): Promise<CLIResult> => {
    const sessions = listSessionFiles();
    if (sessions.length === 0) {
      return { exitCode: 0, data: [], text: 'No saved sessions found.' };
    }
    const rows = sessions.map((s) => ({
      id: s.id.slice(0, 12) + (s.id.length > 12 ? '...' : ''),
      model: s.model,
      created: String(s.createdAt ?? '-').slice(0, 19),
      turns: String(s.turnCount),
    }));
    return { exitCode: 0, data: sessions, text: formatTable(rows, ['id', 'model', 'created', 'turns']) };
  },
};

const sessionShow: CLICommand = {
  group: 'session',
  action: 'show',
  description: 'Show details of a session',
  positionals: [{ name: 'id', description: 'Session ID', required: true }],
  execute: async (args: ParsedArgs): Promise<CLIResult> => {
    const id = args.positionals[0];
    if (!id) return { exitCode: 1, text: 'Usage: agent-core session show <id>' };

    const session = loadSession(id);
    if (!session) return { exitCode: 1, data: { error: `Session '${id}' not found` }, text: `Session '${id}' not found` };

    const messages = session.messages as Array<Record<string, unknown>> | undefined;
    const usage = session.usage as Record<string, unknown> | undefined;
    const text = [
      `ID:        ${session.id ?? id}`,
      `Model:     ${session.model ?? '-'}`,
      `Created:   ${session.createdAt ?? '-'}`,
      `Updated:   ${session.updatedAt ?? '-'}`,
      `Messages:  ${messages?.length ?? 0}`,
      `Tokens:    ${usage?.totalTokens ?? '-'}`,
    ].join('\n');

    return { exitCode: 0, data: session, text };
  },
};

const sessionDelete: CLICommand = {
  group: 'session',
  action: 'delete',
  description: 'Delete a saved session',
  positionals: [{ name: 'id', description: 'Session ID', required: true }],
  options: [{ name: 'yes', alias: 'y', description: 'Skip confirmation', type: 'boolean' }],
  execute: async (args: ParsedArgs): Promise<CLIResult> => {
    const id = args.positionals[0];
    if (!id) return { exitCode: 1, text: 'Usage: agent-core session delete <id>' };
    const yes = args.flags['yes'] === true || args.flags['y'] === true;

    const filePath = path.join(SESSIONS_DIR, `${id}.json`);
    if (!fs.existsSync(filePath)) {
      return { exitCode: 1, data: { error: `Session '${id}' not found` }, text: `Session '${id}' not found` };
    }

    if (!yes) {
      return { exitCode: 1, text: `This will permanently delete session '${id}'. Use --yes to confirm.` };
    }

    fs.unlinkSync(filePath);
    return { exitCode: 0, data: { id, deleted: true }, text: `Deleted session '${id}'` };
  },
};

const sessionExport: CLICommand = {
  group: 'session',
  action: 'export',
  description: 'Export a session as JSON or Markdown',
  positionals: [{ name: 'id', description: 'Session ID', required: true }],
  options: [
    { name: 'format', alias: 'f', description: 'Output format: json or md', type: 'string', default: 'json' },
    { name: 'output', alias: 'o', description: 'Output file path', type: 'string' },
  ],
  execute: async (args: ParsedArgs): Promise<CLIResult> => {
    const id = args.positionals[0];
    if (!id) return { exitCode: 1, text: 'Usage: agent-core session export <id> [--format json|md]' };

    const session = loadSession(id);
    if (!session) return { exitCode: 1, text: `Session '${id}' not found` };

    const format = (args.flags['format'] as string) ?? (args.flags['f'] as string) ?? 'json';
    const output = (args.flags['output'] as string) ?? (args.flags['o'] as string);

    let content: string;
    if (format === 'md') {
      const messages = (session.messages as Array<{ role: string; content: string }>) ?? [];
      content = messages.map((m) => `## ${m.role}\n\n${m.content}\n`).join('\n---\n\n');
    } else {
      content = JSON.stringify(session, null, 2);
    }

    if (output) {
      fs.writeFileSync(output, content, 'utf-8');
      return { exitCode: 0, data: { id, format, output }, text: `Exported session '${id}' to ${output}` };
    }

    return { exitCode: 0, data: session, text: content };
  },
};

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerSessionCommands(registry: CommandRegistry): void {
  registry.register([sessionList, sessionShow, sessionDelete, sessionExport]);
}
