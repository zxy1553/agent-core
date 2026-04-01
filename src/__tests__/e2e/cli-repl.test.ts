/**
 * E2E Test -- CLI REPL via CLIAdapter
 *
 * Tests the full interactive CLI experience via PTY:
 * - REPL starts and shows prompt
 * - Slash commands work (/help, /mode, /exit)
 * - Agent responds to messages (requires API credentials)
 * - Markdown rendering in output
 * - Tool approval interaction
 *
 * Run: npm run test:e2e
 * Requires: agent-core.json with valid provider config, or env vars.
 * Use VERBOSE=true to see PTY output in real time.
 */

import { TestRig } from '../../test-utils';

describe('E2E: CLI REPL', () => {
  const rig = new TestRig();

  afterEach(async () => {
    await rig.cleanup();
  });

  it('should start REPL and show the prompt', async () => {
    rig.setup('cli-repl-start', {
      env: {
        LOG_LEVEL: 'error',
        CONSOLE_LOG_LEVEL: 'silent',
      },
    });

    const run = rig.runInteractive();

    // CLIAdapter prints "agent-core interactive REPL"
    await run.expectText('interactive REPL', 30000);

    // Should show the prompt
    await run.expectText(']>', 10000);

    // Exit cleanly
    run.sendLine('/exit');
    const exitCode = await run.expectExit(10000);
    expect(exitCode).toBe(0);
  }, 60000);

  it('should handle /help command', async () => {
    rig.setup('cli-repl-help', {
      env: {
        LOG_LEVEL: 'error',
        CONSOLE_LOG_LEVEL: 'silent',
      },
    });

    const run = rig.runInteractive();
    await run.expectText(']>', 30000);

    run.sendLine('/help');
    await run.expectText('/help', 10000);
    await run.expectText('/mode', 10000);

    run.sendLine('/exit');
    await run.expectExit(10000);
  }, 60000);

  it('should switch modes via /mode', async () => {
    rig.setup('cli-repl-mode', {
      env: {
        LOG_LEVEL: 'error',
        CONSOLE_LOG_LEVEL: 'silent',
      },
    });

    const run = rig.runInteractive();
    await run.expectText(']>', 30000);

    run.sendLine('/mode plan');
    await run.expectText('plan', 10000);

    // Prompt should now show (plan)
    await run.expectText('(plan)', 10000);

    run.sendLine('/exit');
    await run.expectExit(10000);
  }, 60000);

  // This test requires real API credentials.
  // Remove .skip to run it.
  it.skip('should send a message and get a rendered response', async () => {
    rig.setup('cli-repl-chat', {
      env: {
        TIMI_API_KEY: process.env['TIMI_API_KEY'] || '',
        TIMI_BASE_URL: process.env['TIMI_BASE_URL'] || '',
        VENUS_API_KEY: process.env['VENUS_API_KEY'] || '',
        VENUS_BASE_URL: process.env['VENUS_BASE_URL'] || '',
        LOG_LEVEL: 'error',
        CONSOLE_LOG_LEVEL: 'silent',
      },
    });

    const run = rig.runInteractive();
    await run.expectText(']>', 30000);

    run.sendLine('Say exactly: E2E_OK');
    // Should see Agent> prefix and the response
    await run.expectText('Agent>', 60000);
    await run.expectText('E2E_OK', 60000);

    // Wait for next prompt
    await run.expectText(']>', 30000);

    run.sendLine('/exit');
    const exitCode = await run.expectExit(10000);
    expect(exitCode).toBe(0);
  }, 120000);
});
