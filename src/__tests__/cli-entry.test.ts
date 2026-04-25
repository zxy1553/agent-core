/**
 * CLI Entry point tests
 */
import { main } from '../cli/index';

// Capture stdout/stderr
let stdoutData: string;
let stderrData: string;
const originalStdoutWrite = process.stdout.write;
const originalStderrWrite = process.stderr.write;

function captureOutput(): void {
  stdoutData = '';
  stderrData = '';
  process.stdout.write = ((chunk: string | Buffer) => {
    stdoutData += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Buffer) => {
    stderrData += String(chunk);
    return true;
  }) as typeof process.stderr.write;
}

function restoreOutput(): void {
  process.stdout.write = originalStdoutWrite;
  process.stderr.write = originalStderrWrite;
}

describe('CLI main()', () => {
  beforeEach(() => captureOutput());
  afterEach(() => restoreOutput());

  it('shows help with no arguments', async () => {
    const code = await main([]);
    expect(code).toBe(0);
    expect(stdoutData).toContain('Usage: agent-core');
    expect(stdoutData).toContain('Commands:');
  });

  it('shows help with --help flag', async () => {
    const code = await main(['--help']);
    expect(code).toBe(0);
    expect(stdoutData).toContain('Usage: agent-core');
  });

  it('shows help with -h flag', async () => {
    const code = await main(['-h']);
    expect(code).toBe(0);
    expect(stdoutData).toContain('Usage: agent-core');
  });

  it('shows version with --version flag', async () => {
    const code = await main(['--version']);
    expect(code).toBe(0);
    expect(stdoutData).toMatch(/agent-core v\d+\.\d+\.\d+/);
  });

  it('shows version as JSON', async () => {
    const code = await main(['--version', '--json']);
    expect(code).toBe(0);
    const data = JSON.parse(stdoutData);
    expect(data).toHaveProperty('version');
  });

  it('shows group help for known group', async () => {
    const code = await main(['config', '--help']);
    expect(code).toBe(0);
    expect(stdoutData).toContain('agent-core config');
    expect(stdoutData).toContain('list');
    expect(stdoutData).toContain('get');
    expect(stdoutData).toContain('set');
  });

  it('returns error for unknown command', async () => {
    const code = await main(['nonexistent']);
    expect(code).toBe(1);
    expect(stderrData).toContain('Unknown command');
  });

  it('returns error for unknown action in known group', async () => {
    const code = await main(['config', 'nonexistent']);
    expect(code).toBe(1);
    expect(stderrData).toContain('Unknown action');
  });

  it('lists all expected command groups in help', async () => {
    await main([]);
    const groups = ['config', 'mcp', 'model', 'hook', 'plugin', 'skill', 'session', 'agent', 'doctor', 'tui', 'run'];
    for (const g of groups) {
      expect(stdoutData).toContain(g);
    }
  });
});
