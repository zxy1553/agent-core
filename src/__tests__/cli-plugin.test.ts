/**
 * CLI Plugin command tests
 */
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { CommandRegistry } from '../cli/registry';
import { registerPluginCommands } from '../cli/commands/plugin';
import type { ParsedArgs, CommandContext } from '../cli/types';

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cli-plugin-test-'));
}

function cleanDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

function makeArgs(overrides: Partial<ParsedArgs> = {}): ParsedArgs {
  return { group: 'plugin', action: '', positionals: [], flags: {}, ...overrides };
}

function makeCtx(cwd: string): CommandContext {
  return { cwd, json: false };
}

describe('plugin commands', () => {
  let registry: CommandRegistry;
  let tmpDir: string;

  beforeEach(() => {
    registry = new CommandRegistry();
    registerPluginCommands(registry);
    tmpDir = makeTmpDir();
  });

  afterEach(() => cleanDir(tmpDir));

  describe('plugin list', () => {
    it('returns results when scanning directories (may find builtins)', async () => {
      const cmd = registry.find('plugin', 'list')!;
      const result = await cmd.execute(makeArgs({ action: 'list' }), makeCtx(tmpDir));
      expect(result.exitCode).toBe(0);
      expect(result.text).toBeDefined();
    });

    it('discovers plugins with agent-plugin.json manifest', async () => {
      const pluginDir = path.join(tmpDir, '.agent-core', 'plugins', 'test-plugin');
      fs.mkdirSync(pluginDir, { recursive: true });
      fs.writeFileSync(
        path.join(pluginDir, 'agent-plugin.json'),
        JSON.stringify({ name: 'test-plugin', version: '1.0.0' }),
        'utf-8',
      );

      const cmd = registry.find('plugin', 'list')!;
      const result = await cmd.execute(makeArgs({ action: 'list' }), makeCtx(tmpDir));
      expect(result.exitCode).toBe(0);
      expect(result.text).toContain('test-plugin');
      expect(result.text).toContain('1.0.0');
    });
  });

  describe('plugin uninstall', () => {
    it('removes plugin directory', async () => {
      const pluginDir = path.join(tmpDir, '.agent-core', 'plugins', 'test-plugin');
      fs.mkdirSync(pluginDir, { recursive: true });
      fs.writeFileSync(path.join(pluginDir, 'index.js'), 'module.exports = {};', 'utf-8');

      const cmd = registry.find('plugin', 'uninstall')!;
      const result = await cmd.execute(
        makeArgs({ action: 'uninstall', positionals: ['test-plugin'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(0);
      expect(fs.existsSync(pluginDir)).toBe(false);
    });

    it('returns error for non-existent plugin', async () => {
      const cmd = registry.find('plugin', 'uninstall')!;
      const result = await cmd.execute(
        makeArgs({ action: 'uninstall', positionals: ['nonexistent'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(1);
    });
  });

  describe('plugin enable/disable', () => {
    it('disables a plugin by adding to disabled list', async () => {
      const cmd = registry.find('plugin', 'disable')!;
      const result = await cmd.execute(
        makeArgs({ action: 'disable', positionals: ['my-plugin'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(0);

      const config = JSON.parse(fs.readFileSync(path.join(tmpDir, 'agent-core.json'), 'utf-8'));
      expect((config.plugins.disabled as string[]).includes('my-plugin')).toBe(true);
    });

    it('enables a plugin by removing from disabled list', async () => {
      // Pre-write config with disabled plugin
      fs.writeFileSync(
        path.join(tmpDir, 'agent-core.json'),
        JSON.stringify({ plugins: { disabled: ['my-plugin'] } }),
        'utf-8',
      );

      const cmd = registry.find('plugin', 'enable')!;
      const result = await cmd.execute(
        makeArgs({ action: 'enable', positionals: ['my-plugin'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(0);

      const config = JSON.parse(fs.readFileSync(path.join(tmpDir, 'agent-core.json'), 'utf-8'));
      expect((config.plugins.disabled as string[]).includes('my-plugin')).toBe(false);
    });
  });
});
