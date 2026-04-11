/**
 * CLI Agent command tests
 */
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { CommandRegistry } from '../cli/registry';
import { registerAgentCommands } from '../cli/commands/agent';
import type { ParsedArgs, CommandContext } from '../cli/types';

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cli-agent-test-'));
}

function cleanDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

function makeArgs(overrides: Partial<ParsedArgs> = {}): ParsedArgs {
  return { group: 'agent', action: '', positionals: [], flags: {}, ...overrides };
}

function makeCtx(cwd: string): CommandContext {
  return { cwd, json: false };
}

describe('agent commands', () => {
  let registry: CommandRegistry;
  let tmpDir: string;

  beforeEach(() => {
    registry = new CommandRegistry();
    registerAgentCommands(registry);
    tmpDir = makeTmpDir();
  });

  afterEach(() => cleanDir(tmpDir));

  describe('agent list', () => {
    it('returns empty when no agents directory', async () => {
      const cmd = registry.find('agent', 'list')!;
      const result = await cmd.execute(makeArgs({ action: 'list' }), makeCtx(tmpDir));
      expect(result.exitCode).toBe(0);
      expect(result.text).toContain('No agent');
    });

    it('discovers agents from .agent-core/agents/', async () => {
      const agentDir = path.join(tmpDir, '.agent-core', 'agents');
      fs.mkdirSync(agentDir, { recursive: true });
      fs.writeFileSync(
        path.join(agentDir, 'code-reviewer.md'),
        '---\nname: code-reviewer\ndescription: Reviews code\nmodel: claude-opus\n---\nYou are a code reviewer.',
        'utf-8',
      );

      const cmd = registry.find('agent', 'list')!;
      const result = await cmd.execute(makeArgs({ action: 'list' }), makeCtx(tmpDir));
      expect(result.exitCode).toBe(0);
      expect(result.text).toContain('code-reviewer');
      expect(result.text).toContain('claude-opus');
    });
  });

  describe('agent show', () => {
    it('shows agent definition content', async () => {
      const agentDir = path.join(tmpDir, '.agent-core', 'agents');
      fs.mkdirSync(agentDir, { recursive: true });
      fs.writeFileSync(
        path.join(agentDir, 'my-agent.md'),
        '---\nname: my-agent\ndescription: Test agent\nmodel: test\n---\nAgent instructions here.',
        'utf-8',
      );

      const cmd = registry.find('agent', 'show')!;
      const result = await cmd.execute(
        makeArgs({ action: 'show', positionals: ['my-agent'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(0);
      expect(result.text).toContain('my-agent');
      expect(result.text).toContain('Agent instructions here');
    });

    it('returns error for non-existent agent', async () => {
      const cmd = registry.find('agent', 'show')!;
      const result = await cmd.execute(
        makeArgs({ action: 'show', positionals: ['nonexistent'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(1);
      expect(result.text).toContain('not found');
    });

    it('returns error with no name', async () => {
      const cmd = registry.find('agent', 'show')!;
      const result = await cmd.execute(
        makeArgs({ action: 'show', positionals: [] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(1);
    });
  });
});
