/**
 * CLI Model command tests
 */
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { CommandRegistry } from '../cli/registry';
import { registerModelCommands } from '../cli/commands/model';
import type { ParsedArgs, CommandContext } from '../cli/types';

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cli-model-test-'));
}

function cleanDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

function makeArgs(overrides: Partial<ParsedArgs> = {}): ParsedArgs {
  return { group: 'model', action: '', positionals: [], flags: {}, ...overrides };
}

function makeCtx(cwd: string, config?: Record<string, unknown>): CommandContext {
  return {
    cwd,
    json: false,
    config: config ?? {
      provider: 'venus',
      model: 'claude-sonnet',
      providers: {
        venus: {
          displayLabel: 'Venus',
          models: {
            'claude-sonnet': { name: 'Claude Sonnet', contextWindow: 200000 },
            'claude-opus': { name: 'Claude Opus', contextWindow: 200000 },
          },
        },
      },
    },
  };
}

describe('model commands', () => {
  let registry: CommandRegistry;
  let tmpDir: string;

  beforeEach(() => {
    registry = new CommandRegistry();
    registerModelCommands(registry);
    tmpDir = makeTmpDir();
  });

  afterEach(() => cleanDir(tmpDir));

  describe('model list', () => {
    it('lists models across providers', async () => {
      const cmd = registry.find('model', 'list')!;
      const result = await cmd.execute(makeArgs({ action: 'list' }), makeCtx(tmpDir));
      expect(result.exitCode).toBe(0);
      expect(result.text).toContain('claude-sonnet');
      expect(result.text).toContain('claude-opus');
      expect(result.text).toContain('Venus');
    });

    it('returns empty when no providers configured', async () => {
      const cmd = registry.find('model', 'list')!;
      const result = await cmd.execute(makeArgs({ action: 'list' }), makeCtx(tmpDir, {}));
      expect(result.exitCode).toBe(0);
      expect(result.text).toContain('No providers');
    });
  });

  describe('model get', () => {
    it('shows current model and provider', async () => {
      const cmd = registry.find('model', 'get')!;
      const result = await cmd.execute(makeArgs({ action: 'get' }), makeCtx(tmpDir));
      expect(result.exitCode).toBe(0);
      expect(result.text).toContain('Venus');
      expect(result.text).toContain('claude-sonnet');
    });
  });

  describe('model set', () => {
    it('sets model in project config', async () => {
      const cmd = registry.find('model', 'set')!;
      const result = await cmd.execute(
        makeArgs({ action: 'set', positionals: ['claude-opus'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(0);
      const written = JSON.parse(fs.readFileSync(path.join(tmpDir, 'agent-core.json'), 'utf-8'));
      expect(written.model).toBe('claude-opus');
    });

    it('sets model and provider together', async () => {
      const cmd = registry.find('model', 'set')!;
      const result = await cmd.execute(
        makeArgs({ action: 'set', positionals: ['gpt-4'], flags: { provider: 'openai' } }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(0);
      const written = JSON.parse(fs.readFileSync(path.join(tmpDir, 'agent-core.json'), 'utf-8'));
      expect(written.model).toBe('gpt-4');
      expect(written.provider).toBe('openai');
    });

    it('returns error with no model argument', async () => {
      const cmd = registry.find('model', 'set')!;
      const result = await cmd.execute(
        makeArgs({ action: 'set', positionals: [] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(1);
    });
  });
});
