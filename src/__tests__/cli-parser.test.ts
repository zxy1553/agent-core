/**
 * CLI Parser tests
 */
import { parseArgv, getFlag, hasFlag } from '../cli/parser';

describe('parseArgv', () => {
  it('parses group and action', () => {
    const result = parseArgv(['config', 'list']);
    expect(result.group).toBe('config');
    expect(result.action).toBe('list');
    expect(result.positionals).toEqual([]);
    expect(result.flags).toEqual({});
  });

  it('parses group only', () => {
    const result = parseArgv(['doctor']);
    expect(result.group).toBe('doctor');
    expect(result.action).toBe('');
    expect(result.positionals).toEqual([]);
  });

  it('parses empty args', () => {
    const result = parseArgv([]);
    expect(result.group).toBe('');
    expect(result.action).toBe('');
    expect(result.positionals).toEqual([]);
    expect(result.flags).toEqual({});
  });

  it('parses positional args after group and action', () => {
    const result = parseArgv(['config', 'set', 'provider', 'venus']);
    expect(result.group).toBe('config');
    expect(result.action).toBe('set');
    expect(result.positionals).toEqual(['provider', 'venus']);
  });

  it('parses long flags with values', () => {
    const result = parseArgv(['config', 'set', '--scope', 'user']);
    expect(result.flags['scope']).toBe('user');
  });

  it('parses boolean long flags', () => {
    const result = parseArgv(['config', 'list', '--json']);
    expect(result.flags['json']).toBe(true);
  });

  it('parses short flags with values', () => {
    const result = parseArgv(['config', 'set', '-s', 'user']);
    expect(result.flags['s']).toBe('user');
  });

  it('parses short boolean flags', () => {
    const result = parseArgv(['-h']);
    expect(result.flags['h']).toBe(true);
  });

  it('parses mixed flags and positionals', () => {
    const result = parseArgv(['mcp', 'add', 'myserver', 'npx', '--scope', 'user', '--json']);
    expect(result.group).toBe('mcp');
    expect(result.action).toBe('add');
    expect(result.positionals).toEqual(['myserver', 'npx']);
    expect(result.flags['scope']).toBe('user');
    expect(result.flags['json']).toBe(true);
  });

  it('treats everything after -- as positional', () => {
    const result = parseArgv(['config', 'set', '--', '--not-a-flag', 'value']);
    expect(result.positionals).toEqual(['--not-a-flag', 'value']);
    expect(result.flags).toEqual({});
  });

  it('handles --version at root level', () => {
    const result = parseArgv(['--version']);
    expect(result.group).toBe('');
    expect(result.flags['version']).toBe(true);
  });

  it('handles --help with a group', () => {
    const result = parseArgv(['config', '--help']);
    expect(result.group).toBe('config');
    expect(result.action).toBe('');
    expect(result.flags['help']).toBe(true);
  });
});

describe('getFlag', () => {
  it('returns flag value by long name', () => {
    expect(getFlag({ scope: 'user' }, 'scope')).toBe('user');
  });

  it('returns flag value by alias', () => {
    expect(getFlag({ s: 'user' }, 'scope', 's')).toBe('user');
  });

  it('returns undefined if not found', () => {
    expect(getFlag({}, 'scope', 's')).toBeUndefined();
  });

  it('prefers long name over alias', () => {
    expect(getFlag({ scope: 'project', s: 'user' }, 'scope', 's')).toBe('project');
  });
});

describe('hasFlag', () => {
  it('returns true for boolean flag', () => {
    expect(hasFlag({ json: true }, 'json')).toBe(true);
  });

  it('returns true for string flag', () => {
    expect(hasFlag({ scope: 'user' }, 'scope')).toBe(true);
  });

  it('returns false when missing', () => {
    expect(hasFlag({}, 'json')).toBe(false);
  });

  it('checks alias', () => {
    expect(hasFlag({ h: true }, 'help', 'h')).toBe(true);
  });
});
