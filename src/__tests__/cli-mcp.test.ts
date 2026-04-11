/**
 * CLI MCP command tests
 */
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { CommandRegistry } from '../cli/registry';
import { registerMcpCommands } from '../cli/commands/mcp';
import type { ParsedArgs, CommandContext } from '../cli/types';

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cli-mcp-test-'));
}

function cleanDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

function makeArgs(overrides: Partial<ParsedArgs> = {}): ParsedArgs {
  return { group: 'mcp', action: '', positionals: [], flags: {}, ...overrides };
}

function makeCtx(cwd: string): CommandContext {
  return { cwd, json: false };
}

function writeMcpFile(dir: string, servers: Record<string, unknown>): void {
  fs.writeFileSync(
    path.join(dir, 'mcp.json'),
    JSON.stringify({ mcpServers: servers }, null, 2),
    'utf-8',
  );
}

function readMcpFile(dir: string): Record<string, unknown> {
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'mcp.json'), 'utf-8'));
  return raw.mcpServers ?? raw;
}

describe('mcp commands', () => {
  let registry: CommandRegistry;
  let tmpDir: string;

  beforeEach(() => {
    registry = new CommandRegistry();
    registerMcpCommands(registry);
    tmpDir = makeTmpDir();
  });

  afterEach(() => cleanDir(tmpDir));

  describe('mcp list', () => {
    it('lists configured servers', async () => {
      writeMcpFile(tmpDir, {
        myserver: { type: 'stdio', command: 'npx foo' },
      });
      const cmd = registry.find('mcp', 'list')!;
      const result = await cmd.execute(makeArgs({ action: 'list' }), makeCtx(tmpDir));
      expect(result.exitCode).toBe(0);
      expect(result.text).toContain('myserver');
      expect(result.text).toContain('stdio');
    });

    it('shows empty message when no servers in project dir (and no user config)', async () => {
      // Note: this test may see user-level MCP servers from ~/.agent-core/mcp.json
      // We just verify it returns exitCode 0 with some output
      const cmd = registry.find('mcp', 'list')!;
      const result = await cmd.execute(makeArgs({ action: 'list' }), makeCtx(tmpDir));
      expect(result.exitCode).toBe(0);
      expect(result.text).toBeDefined();
    });
  });

  describe('mcp add', () => {
    it('adds a stdio server', async () => {
      const cmd = registry.find('mcp', 'add')!;
      const result = await cmd.execute(
        makeArgs({ action: 'add', positionals: ['myserver', 'npx', 'some-mcp-server'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(0);
      const servers = readMcpFile(tmpDir);
      expect(servers['myserver']).toBeDefined();
      expect((servers['myserver'] as Record<string, unknown>).type).toBe('stdio');
    });

    it('adds an HTTP server', async () => {
      const cmd = registry.find('mcp', 'add')!;
      const result = await cmd.execute(
        makeArgs({ action: 'add', positionals: ['httpserver', 'https://example.com/mcp'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(0);
      const servers = readMcpFile(tmpDir);
      expect((servers['httpserver'] as Record<string, unknown>).type).toBe('streamable-http');
    });

    it('rejects duplicate name', async () => {
      writeMcpFile(tmpDir, { existing: { type: 'stdio', command: 'foo' } });
      const cmd = registry.find('mcp', 'add')!;
      const result = await cmd.execute(
        makeArgs({ action: 'add', positionals: ['existing', 'npx bar'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(1);
      expect(result.text).toContain('already exists');
    });

    it('returns error with missing arguments', async () => {
      const cmd = registry.find('mcp', 'add')!;
      const result = await cmd.execute(
        makeArgs({ action: 'add', positionals: [] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(1);
    });
  });

  describe('mcp remove', () => {
    it('removes an existing server', async () => {
      writeMcpFile(tmpDir, { myserver: { type: 'stdio', command: 'foo' } });
      const cmd = registry.find('mcp', 'remove')!;
      const result = await cmd.execute(
        makeArgs({ action: 'remove', positionals: ['myserver'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(0);
      const servers = readMcpFile(tmpDir);
      expect(servers['myserver']).toBeUndefined();
    });

    it('returns error for non-existent server', async () => {
      writeMcpFile(tmpDir, {});
      const cmd = registry.find('mcp', 'remove')!;
      const result = await cmd.execute(
        makeArgs({ action: 'remove', positionals: ['nonexistent'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(1);
    });
  });

  describe('mcp enable/disable', () => {
    it('disables a server', async () => {
      writeMcpFile(tmpDir, { myserver: { type: 'stdio', command: 'foo' } });
      const cmd = registry.find('mcp', 'disable')!;
      const result = await cmd.execute(
        makeArgs({ action: 'disable', positionals: ['myserver'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(0);
      const servers = readMcpFile(tmpDir);
      expect((servers['myserver'] as Record<string, unknown>).disabled).toBe(true);
    });

    it('enables a disabled server', async () => {
      writeMcpFile(tmpDir, { myserver: { type: 'stdio', command: 'foo', disabled: true } });
      const cmd = registry.find('mcp', 'enable')!;
      const result = await cmd.execute(
        makeArgs({ action: 'enable', positionals: ['myserver'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(0);
      const servers = readMcpFile(tmpDir);
      expect((servers['myserver'] as Record<string, unknown>).disabled).toBeUndefined();
    });

    it('returns error for non-existent server', async () => {
      writeMcpFile(tmpDir, {});
      const cmd = registry.find('mcp', 'disable')!;
      const result = await cmd.execute(
        makeArgs({ action: 'disable', positionals: ['nonexistent'] }),
        makeCtx(tmpDir),
      );
      expect(result.exitCode).toBe(1);
    });
  });
});
