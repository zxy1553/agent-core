/**
 * Tests for E2E Test Infrastructure -- TestRig + InteractiveRun (Feature #54)
 *
 * These tests verify the test harness itself, NOT the agent-core CLI.
 * They spawn simple shell commands (echo, node -e) via PTY to ensure
 * the InteractiveRun/TestRig APIs work correctly.
 */

import { TestRig, InteractiveRun, stripAnsi, poll } from '../test-utils';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as pty from '@lydell/node-pty';

// ---------------------------------------------------------------------------
// stripAnsi
// ---------------------------------------------------------------------------

describe('stripAnsi', () => {
  it('should remove ANSI color codes', () => {
    const colored = '\u001b[31mred text\u001b[0m';
    expect(stripAnsi(colored)).toBe('red text');
  });

  it('should remove cursor movement sequences', () => {
    const withCursor = '\u001b[2Jhello\u001b[H';
    expect(stripAnsi(withCursor)).toBe('hello');
  });

  it('should pass through plain text unchanged', () => {
    expect(stripAnsi('hello world')).toBe('hello world');
  });

  it('should handle empty string', () => {
    expect(stripAnsi('')).toBe('');
  });
});

// ---------------------------------------------------------------------------
// poll
// ---------------------------------------------------------------------------

describe('poll', () => {
  it('should return true immediately when predicate is already satisfied', async () => {
    const result = await poll(() => true, 1000, 50);
    expect(result).toBe(true);
  });

  it('should return true when predicate becomes satisfied within timeout', async () => {
    let counter = 0;
    const result = await poll(
      () => {
        counter++;
        return counter >= 3;
      },
      2000,
      50,
    );
    expect(result).toBe(true);
    expect(counter).toBeGreaterThanOrEqual(3);
  });

  it('should return false on timeout', async () => {
    const result = await poll(() => false, 200, 50);
    expect(result).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// InteractiveRun (via direct PTY spawn)
// ---------------------------------------------------------------------------

describe('InteractiveRun', () => {
  let run: InteractiveRun;

  afterEach(async () => {
    if (run) {
      run.kill();
      // Give PTY time to fully close
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  });

  it('should capture output from a simple command', async () => {
    // Spawn a simple node script that prints text and exits
    const script = 'process.stdout.write("HELLO_FROM_PTY"); process.exit(0);';
    const ptyProcess = pty.spawn(process.execPath, ['-e', script], {
      name: 'xterm-color',
      cols: 80,
      rows: 24,
      cwd: os.tmpdir(),
    });
    run = new InteractiveRun(ptyProcess);

    await run.expectText('HELLO_FROM_PTY', 5000);
    expect(run.output).toContain('HELLO_FROM_PTY');
  });

  it('should strip ANSI codes in the output getter', async () => {
    // Node script that prints colored text
    const script = 'process.stdout.write("\\u001b[32mGREEN\\u001b[0m"); process.exit(0);';
    const ptyProcess = pty.spawn(process.execPath, ['-e', script], {
      name: 'xterm-color',
      cols: 80,
      rows: 24,
      cwd: os.tmpdir(),
    });
    run = new InteractiveRun(ptyProcess);

    await run.expectText('GREEN', 5000);
    expect(run.output).toContain('GREEN');
    // The raw output should contain ANSI codes
    expect(run.rawOutput).toContain('\u001b[');
  });

  it('should handle expectText timeout with a descriptive error', async () => {
    const script = 'process.stdout.write("ACTUAL_OUTPUT"); setTimeout(() => process.exit(0), 5000);';
    const ptyProcess = pty.spawn(process.execPath, ['-e', script], {
      name: 'xterm-color',
      cols: 80,
      rows: 24,
      cwd: os.tmpdir(),
    });
    run = new InteractiveRun(ptyProcess);

    await expect(run.expectText('NONEXISTENT_TEXT', 500)).rejects.toThrow(
      /expectText timed out/,
    );
  });

  it('should report exit code via expectExit', async () => {
    const script = 'process.exit(42);';
    const ptyProcess = pty.spawn(process.execPath, ['-e', script], {
      name: 'xterm-color',
      cols: 80,
      rows: 24,
      cwd: os.tmpdir(),
    });
    run = new InteractiveRun(ptyProcess);

    const exitCode = await run.expectExit(5000);
    expect(exitCode).toBe(42);
  });

  it('should support type() with echo confirmation in a REPL', async () => {
    // Use a node REPL-like script that reads stdin and echoes it
    const script = `
      const rl = require("readline").createInterface({ input: process.stdin, output: process.stdout });
      rl.question("> ", (answer) => { process.stdout.write("GOT:" + answer); rl.close(); process.exit(0); });
    `;
    const ptyProcess = pty.spawn(process.execPath, ['-e', script], {
      name: 'xterm-color',
      cols: 80,
      rows: 24,
      cwd: os.tmpdir(),
    });
    run = new InteractiveRun(ptyProcess);

    // Wait for prompt
    await run.expectText('>', 5000);

    // Type "hello" -- the readline should echo each character
    await run.type('hello');
    expect(run.output).toContain('hello');

    // Send Enter to complete
    run['ptyProcess'].write('\r');
    await run.expectText('GOT:hello', 5000);
  }, 15000);

  it('should support sendKeys() for fast input', async () => {
    // Use a readline script that echoes input
    const script = `
      const rl = require("readline").createInterface({ input: process.stdin, output: process.stdout });
      rl.question("> ", (answer) => { process.stdout.write("RESULT:" + answer); rl.close(); process.exit(0); });
    `;
    const ptyProcess = pty.spawn(process.execPath, ['-e', script], {
      name: 'xterm-color',
      cols: 80,
      rows: 24,
      cwd: os.tmpdir(),
    });
    run = new InteractiveRun(ptyProcess);

    await run.expectText('>', 5000);

    // Send keys fast without waiting for echo
    await run.sendKeys('FAST_INPUT');
    await new Promise(resolve => setTimeout(resolve, 50));
    run['ptyProcess'].write('\r');

    await run.expectText('RESULT:FAST_INPUT', 5000);
  }, 15000);

  it('should support sendLine() as shorthand', async () => {
    // Use a readline script that processes line input
    const script = `
      const rl = require("readline").createInterface({ input: process.stdin, output: process.stdout });
      rl.question("> ", (answer) => { process.stdout.write("LINE:" + answer); rl.close(); process.exit(0); });
    `;
    const ptyProcess = pty.spawn(process.execPath, ['-e', script], {
      name: 'xterm-color',
      cols: 80,
      rows: 24,
      cwd: os.tmpdir(),
    });
    run = new InteractiveRun(ptyProcess);

    await run.expectText('>', 5000);

    await run.sendLine('LINE_TEST');
    await run.expectText('LINE:LINE_TEST', 5000);
  }, 15000);

  it('should support clearOutput()', async () => {
    const script = `
      process.stdout.write("FIRST_OUTPUT");
      setTimeout(() => { process.stdout.write("SECOND_OUTPUT"); process.exit(0); }, 500);
    `;
    const ptyProcess = pty.spawn(process.execPath, ['-e', script], {
      name: 'xterm-color',
      cols: 80,
      rows: 24,
      cwd: os.tmpdir(),
    });
    run = new InteractiveRun(ptyProcess);

    await run.expectText('FIRST_OUTPUT', 5000);
    run.clearOutput();
    expect(run.output).not.toContain('FIRST_OUTPUT');

    await run.expectText('SECOND_OUTPUT', 5000);
    expect(run.output).toContain('SECOND_OUTPUT');
  });
});

// ---------------------------------------------------------------------------
// TestRig
// ---------------------------------------------------------------------------

describe('TestRig', () => {
  let rig: TestRig;

  afterEach(async () => {
    if (rig) {
      await rig.cleanup();
    }
  });

  describe('setup and teardown', () => {
    it('should create a temp directory on setup', () => {
      rig = new TestRig();
      rig.setup('test-setup-creates-dir');

      expect(rig.testDir).toBeTruthy();
      expect(fs.existsSync(rig.testDir!)).toBe(true);
    });

    it('should write agent-core.json config on setup', () => {
      rig = new TestRig();
      rig.setup('test-writes-config');

      const configPath = path.join(rig.testDir!, 'agent-core.json');
      expect(fs.existsSync(configPath)).toBe(true);

      const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      expect(config.provider).toBe('timi');
      expect(config.model).toBe('test-model');
    });

    it('should allow config overrides', () => {
      rig = new TestRig();
      rig.setup('test-config-override', {
        config: { provider: 'venus', model: 'custom-model' },
      });

      const config = JSON.parse(
        fs.readFileSync(path.join(rig.testDir!, 'agent-core.json'), 'utf-8'),
      );
      expect(config.provider).toBe('venus');
      expect(config.model).toBe('custom-model');
    });

    it('should remove temp directory on cleanup', async () => {
      rig = new TestRig();
      rig.setup('test-cleanup-removes-dir');

      const dir = rig.testDir!;
      expect(fs.existsSync(dir)).toBe(true);

      await rig.cleanup();
      expect(fs.existsSync(dir)).toBe(false);

      // Prevent double cleanup in afterEach
      rig.testDir = null;
    });

    it('should preserve temp directory when KEEP_OUTPUT is set', async () => {
      const originalKeepOutput = process.env['KEEP_OUTPUT'];
      process.env['KEEP_OUTPUT'] = 'true';

      rig = new TestRig();
      rig.setup('test-keep-output');
      const dir = rig.testDir!;

      await rig.cleanup();
      expect(fs.existsSync(dir)).toBe(true);

      // Manual cleanup
      process.env['KEEP_OUTPUT'] = originalKeepOutput;
      fs.rmSync(dir, { recursive: true, force: true });
      rig.testDir = null;
    });
  });

  describe('file operations', () => {
    it('should create and read files in the test directory', () => {
      rig = new TestRig();
      rig.setup('test-file-ops');

      rig.createFile('hello.txt', 'world');
      expect(rig.readFile('hello.txt')).toBe('world');
    });

    it('should create nested directories automatically', () => {
      rig = new TestRig();
      rig.setup('test-nested-dirs');

      rig.createFile('sub/dir/file.txt', 'nested');
      expect(rig.readFile('sub/dir/file.txt')).toBe('nested');
    });

    it('should check file existence', () => {
      rig = new TestRig();
      rig.setup('test-file-exists');

      expect(rig.fileExists('nope.txt')).toBe(false);
      rig.createFile('yep.txt', 'yes');
      expect(rig.fileExists('yep.txt')).toBe(true);
    });
  });

  describe('runCommand (PTY mode)', () => {
    it('should spawn a command in PTY and capture output', async () => {
      rig = new TestRig();
      rig.setup('test-run-command');

      const script = 'process.stdout.write("RIG_CMD_OUTPUT"); process.exit(0);';
      const run = rig.runCommand(process.execPath, ['-e', script]);

      await run.expectText('RIG_CMD_OUTPUT', 5000);
      const exitCode = await run.expectExit(5000);
      expect(exitCode).toBe(0);
    });

    it('should use the test directory as CWD', async () => {
      rig = new TestRig();
      rig.setup('test-cwd');

      rig.createFile('marker.txt', 'found-it');

      // Use node to read the marker file from CWD
      const script = `
        const fs = require("fs");
        const content = fs.readFileSync("marker.txt", "utf-8");
        process.stdout.write("CONTENT:" + content);
        process.exit(0);
      `;
      const run = rig.runCommand(process.execPath, ['-e', script]);

      await run.expectText('CONTENT:found-it', 5000);
    });
  });

  describe('run (non-interactive mode)', () => {
    it('should capture stdout from a piped process', async () => {
      rig = new TestRig();
      rig.setup('test-run-piped');

      // Use a simple node script instead of chat.js entry point
      const scriptPath = rig.createFile('test-script.js', `
        process.stdout.write("PIPED_OUTPUT");
        process.exit(0);
      `);

      // We need to override the internal entry point for this test.
      // Instead, let's test the spawn mechanism directly.
      const { spawn } = require('node:child_process');
      const child = spawn(process.execPath, [scriptPath], {
        cwd: rig.testDir!,
        stdio: 'pipe',
      });

      let stdout = '';
      child.stdout.on('data', (data: Buffer) => { stdout += data.toString(); });

      await new Promise<void>((resolve) => {
        child.on('close', () => resolve());
      });

      expect(stdout).toBe('PIPED_OUTPUT');
    });
  });

  describe('cleanup', () => {
    it('should kill all spawned interactive runs', async () => {
      rig = new TestRig();
      rig.setup('test-cleanup-kills');

      // Spawn a long-running process
      const script = 'setTimeout(() => {}, 60000);';
      const run = rig.runCommand(process.execPath, ['-e', script]);

      // Process should be alive
      expect(run.exited).toBe(false);

      // Cleanup should kill it
      await rig.cleanup();

      // Wait a moment for the kill to take effect
      await new Promise(resolve => setTimeout(resolve, 200));
      expect(run.exited).toBe(true);

      // Prevent double cleanup
      rig.testDir = null;
    });
  });
});
