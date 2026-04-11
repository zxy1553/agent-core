/**
 * CLI Registry tests
 */
import { CommandRegistry } from '../cli/registry';
import type { CLICommand, ParsedArgs, CLIResult, CommandContext } from '../cli/types';

function makeCmd(group: string, action: string, desc = 'test'): CLICommand {
  return {
    group,
    action,
    description: desc,
    execute: async (_args: ParsedArgs, _ctx: CommandContext): Promise<CLIResult> => ({
      exitCode: 0,
      text: `${group} ${action}`,
    }),
  };
}

describe('CommandRegistry', () => {
  let registry: CommandRegistry;

  beforeEach(() => {
    registry = new CommandRegistry();
  });

  describe('register', () => {
    it('registers a single command', () => {
      registry.register(makeCmd('config', 'list'));
      expect(registry.size).toBe(1);
    });

    it('registers an array of commands', () => {
      registry.register([
        makeCmd('config', 'list'),
        makeCmd('config', 'get'),
        makeCmd('config', 'set'),
      ]);
      expect(registry.size).toBe(3);
    });

    it('prevents duplicate registration', () => {
      registry.register(makeCmd('config', 'list'));
      registry.register(makeCmd('config', 'list'));
      expect(registry.size).toBe(1);
    });
  });

  describe('find', () => {
    it('finds a command by group and action', () => {
      registry.register(makeCmd('config', 'list'));
      const cmd = registry.find('config', 'list');
      expect(cmd).toBeDefined();
      expect(cmd!.group).toBe('config');
      expect(cmd!.action).toBe('list');
    });

    it('returns undefined for unknown group', () => {
      expect(registry.find('unknown', 'list')).toBeUndefined();
    });

    it('returns undefined for unknown action', () => {
      registry.register(makeCmd('config', 'list'));
      expect(registry.find('config', 'unknown')).toBeUndefined();
    });

    it('finds root-level commands (empty action)', () => {
      registry.register(makeCmd('doctor', ''));
      const cmd = registry.find('doctor', '');
      expect(cmd).toBeDefined();
    });
  });

  describe('list', () => {
    it('returns all registered commands', () => {
      registry.register([makeCmd('config', 'list'), makeCmd('mcp', 'add')]);
      expect(registry.list()).toHaveLength(2);
    });

    it('returns empty array when no commands registered', () => {
      expect(registry.list()).toHaveLength(0);
    });
  });

  describe('groups', () => {
    it('returns unique group names sorted', () => {
      registry.register([
        makeCmd('mcp', 'list'),
        makeCmd('config', 'list'),
        makeCmd('config', 'get'),
        makeCmd('mcp', 'add'),
      ]);
      expect(registry.groups()).toEqual(['config', 'mcp']);
    });

    it('excludes empty group names', () => {
      registry.register(makeCmd('', 'help'));
      expect(registry.groups()).toEqual([]);
    });
  });

  describe('commandsInGroup', () => {
    it('returns commands for a specific group', () => {
      registry.register([
        makeCmd('config', 'list'),
        makeCmd('config', 'get'),
        makeCmd('mcp', 'list'),
      ]);
      const cmds = registry.commandsInGroup('config');
      expect(cmds).toHaveLength(2);
      expect(cmds.every((c) => c.group === 'config')).toBe(true);
    });

    it('returns empty array for unknown group', () => {
      expect(registry.commandsInGroup('unknown')).toEqual([]);
    });
  });
});
