/**
 * CLI Skill command tests
 */
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { CommandRegistry } from '../cli/registry';
import { registerSkillCommands } from '../cli/commands/skill';
import type { ParsedArgs, CommandContext } from '../cli/types';

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cli-skill-test-'));
}

function cleanDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

function makeArgs(overrides: Partial<ParsedArgs> = {}): ParsedArgs {
  return { group: 'skill', action: '', positionals: [], flags: {}, ...overrides };
}

function makeCtx(cwd: string): CommandContext {
  return { cwd, json: false };
}

describe('skill commands', () => {
  let registry: CommandRegistry;
  let tmpDir: string;

  beforeEach(() => {
    registry = new CommandRegistry();
    registerSkillCommands(registry);
    tmpDir = makeTmpDir();
  });

  afterEach(() => cleanDir(tmpDir));

  describe('skill list', () => {
    it('returns empty when no skills directory', async () => {
      const cmd = registry.find('skill', 'list')!;
      const result = await cmd.execute(makeArgs({ action: 'list' }), makeCtx(tmpDir));
      expect(result.exitCode).toBe(0);
      expect(result.text).toContain('No skills');
    });

    it('discovers skills from .agent-core/skills/', async () => {
      const skillDir = path.join(tmpDir, '.agent-core', 'skills');
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(
        path.join(skillDir, 'my-skill.md'),
        '---\nname: my-skill\ndescription: A test skill\n---\nContent here',
        'utf-8',
      );

      const cmd = registry.find('skill', 'list')!;
      const result = await cmd.execute(makeArgs({ action: 'list' }), makeCtx(tmpDir));
      expect(result.exitCode).toBe(0);
      expect(result.text).toContain('my-skill');
      expect(result.text).toContain('A test skill');
    });
  });

  describe('skill show', () => {
    it('shows skill content', async () => {
      const skillDir = path.join(tmpDir, '.agent-core', 'skills');
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(
        path.join(skillDir, 'my-skill.md'),
        '---\nname: my-skill\ndescription: Test\n---\nSkill body content',
        'utf-8',
      );

      const cmd = registry.find('skill', 'show')!;
      const result = await cmd.execute(
        makeArgs({ action: 'show', positionals: ['my-skill'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(0);
      expect(result.text).toContain('my-skill');
      expect(result.text).toContain('Skill body content');
    });

    it('returns error for non-existent skill', async () => {
      const cmd = registry.find('skill', 'show')!;
      const result = await cmd.execute(
        makeArgs({ action: 'show', positionals: ['nonexistent'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(1);
      expect(result.text).toContain('not found');
    });
  });
});
