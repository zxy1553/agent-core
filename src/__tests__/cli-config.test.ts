/**
 * CLI Config command tests
 */
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { CommandRegistry } from '../cli/registry';
import { registerConfigCommands } from '../cli/commands/config';
import type { ParsedArgs, CommandContext } from '../cli/types';

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cli-config-test-'));
}

function cleanDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

function makeArgs(overrides: Partial<ParsedArgs> = {}): ParsedArgs {
  return {
    group: 'config',
    action: '',
    positionals: [],
    flags: {},
    ...overrides,
  };
}

function makeCtx(cwd: string, config?: Record<string, unknown>): CommandContext {
  return {
    cwd,
    json: false,
    config: config ?? { provider: 'venus', model: 'test-model' },
  };
}

describe('config commands', () => {
  let registry: CommandRegistry;
  let tmpDir: string;

  beforeEach(() => {
    registry = new CommandRegistry();
    registerConfigCommands(registry);
    tmpDir = makeTmpDir();
  });

  afterEach(() => cleanDir(tmpDir));

  describe('config list', () => {
    it('returns resolved config as text', async () => {
      const cmd = registry.find('config', 'list')!;
      const result = await cmd.execute(
        makeArgs({ action: 'list' }),
        makeCtx(tmpDir, { provider: 'venus', model: 'claude' }),
      );
      expect(result.exitCode).toBe(0);
      expect(result.text).toContain('provider');
      expect(result.text).toContain('venus');
      expect(result.data).toEqual({ provider: 'venus', model: 'claude' });
    });

    it('returns error when config is missing', async () => {
      const cmd = registry.find('config', 'list')!;
      const result = await cmd.execute(makeArgs({ action: 'list' }), { cwd: tmpDir, json: false });
      expect(result.exitCode).toBe(1);
    });
  });

  describe('config get', () => {
    it('gets a top-level key', async () => {
      const cmd = registry.find('config', 'get')!;
      const result = await cmd.execute(
        makeArgs({ action: 'get', positionals: ['provider'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(0);
      expect(result.text).toBe('venus');
    });

    it('gets a nested key', async () => {
      const cmd = registry.find('config', 'get')!;
      const result = await cmd.execute(
        makeArgs({ action: 'get', positionals: ['nested.key'] }),
        makeCtx(tmpDir, { nested: { key: 'deep-value' } }),
      );
      expect(result.exitCode).toBe(0);
      expect(result.text).toBe('deep-value');
    });

    it('returns error for non-existent key', async () => {
      const cmd = registry.find('config', 'get')!;
      const result = await cmd.execute(
        makeArgs({ action: 'get', positionals: ['nonexistent'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(1);
      expect(result.text).toContain('not found');
    });

    it('returns error with no key argument', async () => {
      const cmd = registry.find('config', 'get')!;
      const result = await cmd.execute(
        makeArgs({ action: 'get', positionals: [] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(1);
    });
  });

  describe('config set', () => {
    it('sets a value to project config', async () => {
      const cmd = registry.find('config', 'set')!;
      const result = await cmd.execute(
        makeArgs({ action: 'set', positionals: ['model', 'new-model'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(0);

      const written = JSON.parse(fs.readFileSync(path.join(tmpDir, 'agent-core.json'), 'utf-8'));
      expect(written.model).toBe('new-model');
    });

    it('sets a nested value', async () => {
      const cmd = registry.find('config', 'set')!;
      await cmd.execute(
        makeArgs({ action: 'set', positionals: ['context.maxTokens', '5000'] }),
        makeCtx(tmpDir),
      );
      const written = JSON.parse(fs.readFileSync(path.join(tmpDir, 'agent-core.json'), 'utf-8'));
      expect(written.context.maxTokens).toBe(5000);
    });

    it('parses boolean values', async () => {
      const cmd = registry.find('config', 'set')!;
      await cmd.execute(
        makeArgs({ action: 'set', positionals: ['enabled', 'true'] }),
        makeCtx(tmpDir),
      );
      const written = JSON.parse(fs.readFileSync(path.join(tmpDir, 'agent-core.json'), 'utf-8'));
      expect(written.enabled).toBe(true);
    });

    it('returns error with missing arguments', async () => {
      const cmd = registry.find('config', 'set')!;
      const result = await cmd.execute(
        makeArgs({ action: 'set', positionals: [] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(1);
    });
  });

  describe('config reset', () => {
    it('requires --yes confirmation', async () => {
      fs.writeFileSync(path.join(tmpDir, 'agent-core.json'), '{}', 'utf-8');
      const cmd = registry.find('config', 'reset')!;
      const result = await cmd.execute(
        makeArgs({ action: 'reset' }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(1);
      expect(result.text).toContain('--yes');
      expect(fs.existsSync(path.join(tmpDir, 'agent-core.json'))).toBe(true);
    });

    it('deletes config file with --yes', async () => {
      fs.writeFileSync(path.join(tmpDir, 'agent-core.json'), '{}', 'utf-8');
      const cmd = registry.find('config', 'reset')!;
      const result = await cmd.execute(
        makeArgs({ action: 'reset', flags: { yes: true } }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(0);
      expect(fs.existsSync(path.join(tmpDir, 'agent-core.json'))).toBe(false);
    });

    it('reports no file when config does not exist', async () => {
      const cmd = registry.find('config', 'reset')!;
      const result = await cmd.execute(
        makeArgs({ action: 'reset', flags: { yes: true } }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(0);
      expect(result.text).toContain('No');
    });
  });
});
