/**
 * CLI Command Framework -- Output Formatter
 *
 * Utilities for formatting CLI output: tables, JSON, plain text,
 * and auto-generated help text.
 */

import type { CLICommand, CLIOption } from './types';

// ---------------------------------------------------------------------------
// Table formatting
// ---------------------------------------------------------------------------

/**
 * Format an array of objects as an aligned text table.
 * Columns are inferred from the first object's keys (or provided explicitly).
 */
export function formatTable(
  rows: Record<string, string>[],
  columns?: string[],
): string {
  if (rows.length === 0) return '(no results)';

  const cols = columns ?? Object.keys(rows[0]);
  const widths: Record<string, number> = {};

  // Calculate column widths (header vs content)
  for (const col of cols) {
    widths[col] = col.length;
    for (const row of rows) {
      const val = row[col] ?? '';
      widths[col] = Math.max(widths[col], val.length);
    }
  }

  // Header
  const header = cols.map((c) => c.toUpperCase().padEnd(widths[c])).join('  ');
  const separator = cols.map((c) => '-'.repeat(widths[c])).join('  ');

  // Rows
  const lines = rows.map((row) =>
    cols.map((c) => (row[c] ?? '').padEnd(widths[c])).join('  '),
  );

  return [header, separator, ...lines].join('\n');
}

// ---------------------------------------------------------------------------
// JSON output
// ---------------------------------------------------------------------------

/** Format data as indented JSON. */
export function formatJson(data: unknown): string {
  return JSON.stringify(data, null, 2);
}

// ---------------------------------------------------------------------------
// Help text generation
// ---------------------------------------------------------------------------

const BINARY_NAME = 'agent-core';

/** Generate root-level help listing all command groups. */
export function formatRootHelp(commands: readonly CLICommand[]): string {
  const groups = new Map<string, string>();

  for (const cmd of commands) {
    if (!cmd.group) continue;
    // Use the first command's description as group description
    if (!groups.has(cmd.group)) {
      // Find the group-level command (action='') or use first action
      const groupCmd = commands.find(
        (c) => c.group === cmd.group && c.action === '',
      );
      groups.set(cmd.group, groupCmd?.description ?? cmd.description);
    }
  }

  // Also include root commands (group-level with no action)
  const rootCmds = commands.filter((c) => c.group && c.action === '' && !groups.has(c.group));
  for (const cmd of rootCmds) {
    groups.set(cmd.group, cmd.description);
  }

  const lines: string[] = [
    `Usage: ${BINARY_NAME} <command> [action] [options]`,
    '',
    'Commands:',
  ];

  const maxLen = Math.max(...[...groups.keys()].map((k) => k.length), 0);
  for (const [name, desc] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    lines.push(`  ${name.padEnd(maxLen + 2)}${desc}`);
  }

  lines.push('');
  lines.push(`Run '${BINARY_NAME} <command> --help' for more information on a command.`);
  lines.push('');
  lines.push('Global options:');
  lines.push('  --help, -h       Show help');
  lines.push('  --version, -v    Show version');
  lines.push('  --json           Output as JSON');

  return lines.join('\n');
}

/** Generate help for a command group listing its actions. */
export function formatGroupHelp(
  group: string,
  commands: CLICommand[],
): string {
  const lines: string[] = [
    `Usage: ${BINARY_NAME} ${group} <action> [options]`,
    '',
    'Actions:',
  ];

  const maxLen = Math.max(...commands.map((c) => c.action.length), 0);
  for (const cmd of commands.filter((c) => c.action !== '')) {
    lines.push(`  ${cmd.action.padEnd(maxLen + 2)}${cmd.description}`);
  }

  lines.push('');
  lines.push(`Run '${BINARY_NAME} ${group} <action> --help' for details on a specific action.`);

  return lines.join('\n');
}

/** Generate help for a specific command action. */
export function formatCommandHelp(cmd: CLICommand): string {
  const usage = buildUsageLine(cmd);
  const lines: string[] = [usage, '', cmd.description];

  if (cmd.positionals && cmd.positionals.length > 0) {
    lines.push('', 'Arguments:');
    const maxLen = Math.max(...cmd.positionals.map((p) => p.name.length), 0);
    for (const p of cmd.positionals) {
      const req = p.required ? ' (required)' : '';
      lines.push(`  ${p.name.padEnd(maxLen + 2)}${p.description}${req}`);
    }
  }

  if (cmd.options && cmd.options.length > 0) {
    lines.push('', 'Options:');
    const optLines = cmd.options.map((o) => formatOptionLine(o));
    const maxLen = Math.max(...optLines.map((l) => l.flag.length), 0);
    for (const o of optLines) {
      lines.push(`  ${o.flag.padEnd(maxLen + 2)}${o.desc}`);
    }
  }

  lines.push('', 'Global options:');
  lines.push('  --help, -h       Show help');
  lines.push('  --json           Output as JSON');

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Status indicators
// ---------------------------------------------------------------------------

/** Format a check result line for doctor output. */
export function formatCheck(ok: boolean, label: string, detail?: string): string {
  const icon = ok ? '[OK]' : '[FAIL]';
  const suffix = detail ? ` -- ${detail}` : '';
  return `  ${icon} ${label}${suffix}`;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildUsageLine(cmd: CLICommand): string {
  const parts = [`Usage: ${BINARY_NAME}`];
  if (cmd.group) parts.push(cmd.group);
  if (cmd.action) parts.push(cmd.action);

  if (cmd.positionals) {
    for (const p of cmd.positionals) {
      parts.push(p.required ? `<${p.name}>` : `[${p.name}]`);
    }
  }

  parts.push('[options]');
  return parts.join(' ');
}

function formatOptionLine(opt: CLIOption): { flag: string; desc: string } {
  const alias = opt.alias ? `-${opt.alias}, ` : '    ';
  const flag = `${alias}--${opt.name}`;
  const def = opt.default !== undefined ? ` (default: ${opt.default})` : '';
  const req = opt.required ? ' (required)' : '';
  return { flag, desc: `${opt.description}${def}${req}` };
}
