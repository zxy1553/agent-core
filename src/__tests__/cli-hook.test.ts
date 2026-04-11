/**
 * CLI Hook command tests
 */
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { CommandRegistry } from '../cli/registry';
import { registerHookCommands } from '../cli/commands/hook';
import type { ParsedArgs, CommandContext } from '../cli/types';

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cli-hook-test-'));
}

function cleanDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

function makeArgs(overrides: Partial<ParsedArgs> = {}): ParsedArgs {
  return { group: 'hook', action: '', positionals: [], flags: {}, ...overrides };
}

function makeCtx(cwd: string, config?: Record<string, unknown>): CommandContext {
  return { cwd, json: false, config: config ?? {} };
}

function readConfig(dir: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(dir, 'agent-core.json'), 'utf-8'));
}

describe('hook commands', () => {
  let registry: CommandRegistry;
  let tmpDir: string;

  beforeEach(() => {
    registry = new CommandRegistry();
    registerHookCommands(registry);
    tmpDir = makeTmpDir();
  });

  afterEach(() => cleanDir(tmpDir));

  describe('hook list', () => {
    it('shows no hooks when none configured', async () => {
      const cmd = registry.find('hook', 'list')!;
      const result = await cmd.execute(makeArgs({ action: 'list' }), makeCtx(tmpDir));
      expect(result.exitCode).toBe(0);
      expect(result.text).toContain('No hooks');
    });

    it('lists configured hooks', async () => {
      const config = {
        hooks: {
          AfterTool: [{ hooks: [{ type: 'command', command: 'npm run lint' }] }],
        },
      };
      const cmd = registry.find('hook', 'list')!;
      const result = await cmd.execute(makeArgs({ action: 'list' }), makeCtx(tmpDir, config));
      expect(result.exitCode).toBe(0);
      expect(result.text).toContain('AfterTool');
      expect(result.text).toContain('npm run lint');
    });
  });

  describe('hook add', () => {
    it('adds a hook to config file', async () => {
      const cmd = registry.find('hook', 'add')!;
      const result = await cmd.execute(
        makeArgs({ action: 'add', positionals: ['AfterTool', 'npm run lint'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(0);
      const config = readConfig(tmpDir);
      const hooks = config.hooks as Record<string, unknown[]>;
      expect(hooks.AfterTool).toHaveLength(1);
    });

    it('adds hook with matcher', async () => {
      const cmd = registry.find('hook', 'add')!;
      await cmd.execute(
        makeArgs({ action: 'add', positionals: ['AfterTool', 'npm run lint'], flags: { match: 'write_file' } }),
        makeCtx(tmpDir),
      );
      const config = readConfig(tmpDir);
      const hooks = config.hooks as Record<string, unknown[]>;
      const def = hooks.AfterTool[0] as Record<string, unknown>;
      expect(def.matcher).toBe('write_file');
    });

    it('rejects invalid event', async () => {
      const cmd = registry.find('hook', 'add')!;
      const result = await cmd.execute(
        makeArgs({ action: 'add', positionals: ['InvalidEvent', 'cmd'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(1);
      expect(result.text).toContain('Invalid event');
    });
  });

  describe('hook remove', () => {
    it('removes a hook by index', async () => {
      // Pre-write config with a hook
      const config = {
        hooks: {
          AfterTool: [{ hooks: [{ type: 'command', command: 'npm run lint' }] }],
        },
      };
      fs.writeFileSync(path.join(tmpDir, 'agent-core.json'), JSON.stringify(config), 'utf-8');

      const cmd = registry.find('hook', 'remove')!;
      const result = await cmd.execute(
        makeArgs({ action: 'remove', positionals: ['0'] }),
        makeCtx(tmpDir, config),
      );
      expect(result.exitCode).toBe(0);
    });

    it('returns error for invalid index', async () => {
      const cmd = registry.find('hook', 'remove')!;
      const result = await cmd.execute(
        makeArgs({ action: 'remove', positionals: ['99'] }),
        makeCtx(tmpDir, { hooks: {} }),
      );
      expect(result.exitCode).toBe(1);
    });
  });

  describe('hook enable/disable', () => {
    it('disables a hook by index', async () => {
      const config = {
        hooks: {
          AfterTool: [{ hooks: [{ type: 'command', command: 'npm run lint' }] }],
        },
      };
      fs.writeFileSync(path.join(tmpDir, 'agent-core.json'), JSON.stringify(config), 'utf-8');

      const cmd = registry.find('hook', 'disable')!;
      const result = await cmd.execute(
        makeArgs({ action: 'disable', positionals: ['0'] }),
        makeCtx(tmpDir, config),
      );
      expect(result.exitCode).toBe(0);
      const updated = readConfig(tmpDir);
      const hooks = updated.hooks as Record<string, Array<Record<string, unknown>>>;
      const hookCmd = (hooks.AfterTool[0].hooks as Array<Record<string, unknown>>)[0];
      expect(hookCmd.disabled).toBe(true);
    });
  });
});
