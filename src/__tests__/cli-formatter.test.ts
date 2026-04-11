/**
 * CLI Formatter tests
 */
import {
  formatTable,
  formatJson,
  formatRootHelp,
  formatGroupHelp,
  formatCommandHelp,
  formatCheck,
} from '../cli/formatter';
import type { CLICommand, ParsedArgs, CLIResult, CommandContext } from '../cli/types';

function makeCmd(group: string, action: string, desc: string): CLICommand {
  return {
    group,
    action,
    description: desc,
    execute: async (_args: ParsedArgs, _ctx: CommandContext): Promise<CLIResult> => ({ exitCode: 0 }),
  };
}

describe('formatTable', () => {
  it('formats rows as aligned columns', () => {
    const rows = [
      { name: 'foo', value: '123' },
      { name: 'barbaz', value: '4' },
    ];
    const result = formatTable(rows);
    const lines = result.split('\n');
    expect(lines[0]).toMatch(/NAME\s+VALUE/);
    expect(lines[1]).toMatch(/^-+\s+-+$/);
    expect(lines[2]).toMatch(/foo\s+123/);
    expect(lines[3]).toMatch(/barbaz\s+4/);
  });

  it('uses provided column order', () => {
    const rows = [{ b: '2', a: '1' }];
    const result = formatTable(rows, ['a', 'b']);
    expect(result.split('\n')[0]).toMatch(/^A\s+B$/);
  });

  it('returns "(no results)" for empty array', () => {
    expect(formatTable([])).toBe('(no results)');
  });

  it('handles missing values gracefully', () => {
    const rows = [{ name: 'foo' }];
    const result = formatTable(rows, ['name', 'missing']);
    expect(result).toContain('foo');
  });
});

describe('formatJson', () => {
  it('outputs indented JSON', () => {
    const data = { key: 'value', nested: { a: 1 } };
    const result = formatJson(data);
    expect(JSON.parse(result)).toEqual(data);
    expect(result).toContain('\n');
  });
});

describe('formatRootHelp', () => {
  it('lists command groups', () => {
    const commands = [
      makeCmd('config', 'list', 'List config'),
      makeCmd('config', 'get', 'Get value'),
      makeCmd('mcp', 'list', 'List MCP servers'),
    ];
    const result = formatRootHelp(commands);
    expect(result).toContain('config');
    expect(result).toContain('mcp');
    expect(result).toContain('agent-core');
    expect(result).toContain('--help');
    expect(result).toContain('--json');
  });

  it('deduplicates groups', () => {
    const commands = [
      makeCmd('config', 'list', 'List'),
      makeCmd('config', 'get', 'Get'),
    ];
    const result = formatRootHelp(commands);
    // Should only appear once in the command list
    const matches = result.match(/^\s+config\s/gm);
    expect(matches).toHaveLength(1);
  });
});

describe('formatGroupHelp', () => {
  it('lists actions for a group', () => {
    const commands = [
      makeCmd('config', 'list', 'List all config'),
      makeCmd('config', 'get', 'Get a value'),
      makeCmd('config', '', 'Config group'),
    ];
    const result = formatGroupHelp('config', commands);
    expect(result).toContain('list');
    expect(result).toContain('get');
    expect(result).toContain('agent-core config');
  });

  it('excludes group-level command (empty action) from actions list', () => {
    const commands = [
      makeCmd('doctor', '', 'Run diagnostics'),
    ];
    const result = formatGroupHelp('doctor', commands);
    // Empty action should not appear as a listed action
    expect(result).not.toMatch(/^\s{2}\s+Run diagnostics$/m);
  });
});

describe('formatCommandHelp', () => {
  it('shows usage, description, positionals and options', () => {
    const cmd: CLICommand = {
      group: 'config',
      action: 'set',
      description: 'Set a config value',
      positionals: [
        { name: 'key', description: 'Config key', required: true },
        { name: 'value', description: 'Config value', required: true },
      ],
      options: [
        { name: 'scope', alias: 's', description: 'Scope', type: 'string', default: 'project' },
      ],
      execute: async () => ({ exitCode: 0 }),
    };
    const result = formatCommandHelp(cmd);
    expect(result).toContain('Usage: agent-core config set');
    expect(result).toContain('Set a config value');
    expect(result).toContain('Arguments:');
    expect(result).toContain('key');
    expect(result).toContain('Options:');
    expect(result).toContain('--scope');
    expect(result).toContain('-s');
    expect(result).toContain('(default: project)');
  });

  it('omits sections when no positionals or options', () => {
    const cmd: CLICommand = {
      group: 'config',
      action: 'list',
      description: 'List config',
      execute: async () => ({ exitCode: 0 }),
    };
    const result = formatCommandHelp(cmd);
    expect(result).not.toContain('Arguments:');
    expect(result).not.toContain('Options:');
    expect(result).toContain('Global options:');
  });
});

describe('formatCheck', () => {
  it('formats OK check', () => {
    const result = formatCheck(true, 'Node.js', 'v20.0.0');
    expect(result).toContain('[OK]');
    expect(result).toContain('Node.js');
    expect(result).toContain('v20.0.0');
  });

  it('formats FAIL check', () => {
    const result = formatCheck(false, 'API key', 'missing');
    expect(result).toContain('[FAIL]');
    expect(result).toContain('API key');
    expect(result).toContain('missing');
  });

  it('works without detail', () => {
    const result = formatCheck(true, 'Check');
    expect(result).toContain('[OK]');
    expect(result).toContain('Check');
    expect(result).not.toContain('--');
  });
});
