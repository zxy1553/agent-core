/**
 * CLI Session command tests
 */
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { CommandRegistry } from '../cli/registry';
import { registerSessionCommands } from '../cli/commands/session';
import type { ParsedArgs } from '../cli/types';

function makeArgs(overrides: Partial<ParsedArgs> = {}): ParsedArgs {
  return { group: 'session', action: '', positionals: [], flags: {}, ...overrides };
}

// We test session commands by mocking the sessions directory
const SESSIONS_DIR = path.join(os.homedir(), '.agent-core', 'sessions');

describe('session commands', () => {
  let registry: CommandRegistry;

  beforeEach(() => {
    registry = new CommandRegistry();
    registerSessionCommands(registry);
  });

  describe('session list', () => {
    it('returns results (may be empty)', async () => {
      const cmd = registry.find('session', 'list')!;
      expect(cmd).toBeDefined();
      const result = await cmd.execute(makeArgs({ action: 'list' }));
      expect(result.exitCode).toBe(0);
      // Either shows sessions or "No saved sessions"
      expect(result.text).toBeDefined();
    });
  });

  describe('session show', () => {
    it('returns error for non-existent session', async () => {
      const cmd = registry.find('session', 'show')!;
      const result = await cmd.execute(
        makeArgs({ action: 'show', positionals: ['nonexistent-id-12345'] }),
      );
      expect(result.exitCode).toBe(1);
      expect(result.text).toContain('not found');
    });

    it('returns error with no id', async () => {
      const cmd = registry.find('session', 'show')!;
      const result = await cmd.execute(
        makeArgs({ action: 'show', positionals: [] }),
      );
      expect(result.exitCode).toBe(1);
    });
  });

  describe('session delete', () => {
    it('requires --yes confirmation', async () => {
      // Create a temporary session file
      if (!fs.existsSync(SESSIONS_DIR)) {
        fs.mkdirSync(SESSIONS_DIR, { recursive: true });
      }
      const testId = `test-session-${Date.now()}`;
      const testFile = path.join(SESSIONS_DIR, `${testId}.json`);
      fs.writeFileSync(testFile, JSON.stringify({ id: testId, model: 'test' }), 'utf-8');

      try {
        const cmd = registry.find('session', 'delete')!;
        const result = await cmd.execute(
          makeArgs({ action: 'delete', positionals: [testId] }),
        );
        expect(result.exitCode).toBe(1);
        expect(result.text).toContain('--yes');
        expect(fs.existsSync(testFile)).toBe(true);
      } finally {
        if (fs.existsSync(testFile)) fs.unlinkSync(testFile);
      }
    });

    it('deletes with --yes', async () => {
      if (!fs.existsSync(SESSIONS_DIR)) {
        fs.mkdirSync(SESSIONS_DIR, { recursive: true });
      }
      const testId = `test-session-del-${Date.now()}`;
      const testFile = path.join(SESSIONS_DIR, `${testId}.json`);
      fs.writeFileSync(testFile, JSON.stringify({ id: testId, model: 'test' }), 'utf-8');

      const cmd = registry.find('session', 'delete')!;
      const result = await cmd.execute(
        makeArgs({ action: 'delete', positionals: [testId], flags: { yes: true } }),
      );
      expect(result.exitCode).toBe(0);
      expect(fs.existsSync(testFile)).toBe(false);
    });
  });

  describe('session export', () => {
    it('returns error for non-existent session', async () => {
      const cmd = registry.find('session', 'export')!;
      const result = await cmd.execute(
        makeArgs({ action: 'export', positionals: ['nonexistent-id-12345'] }),
      );
      expect(result.exitCode).toBe(1);
    });
  });
});
