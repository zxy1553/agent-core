/**
 * E2E Test Example -- Agent Interactive Session
 *
 * This is a placeholder for future E2E tests that will exercise the full
 * agent-core CLI via PTY. These tests require API credentials and are
 * run separately via `npm run test:e2e`.
 *
 * Example usage:
 *
 *   const rig = new TestRig();
 *   rig.setup('agent-hello-world', {
 *     config: { provider: 'timi', model: 'your-model' },
 *     env: { TIMI_API_KEY: 'your-key' },
 *   });
 *
 *   const run = rig.runInteractive();
 *   await run.expectText('agent-core Interactive Chat', 30000);
 *   await run.sendLine('Say hello');
 *   await run.expectText('Agent>', 60000);
 *   await run.sendLine('exit');
 *   await run.expectExit();
 *   await rig.cleanup();
 */

import { TestRig } from '../../test-utils';

describe('E2E: Agent Interactive Session', () => {
  const rig = new TestRig();

  afterEach(async () => {
    await rig.cleanup();
  });

  // This test is skipped by default -- requires real API credentials.
  // Remove .skip and configure env vars to run.
  it.skip('should start the CLI and respond to a message', async () => {
    rig.setup('agent-e2e-hello', {
      env: {
        TIMI_API_KEY: process.env['TIMI_API_KEY'] || '',
        TIMI_BASE_URL: process.env['TIMI_BASE_URL'] || '',
      },
    });

    const run = rig.runInteractive();
    await run.expectText('agent-core Interactive Chat', 30000);
    await run.sendLine('Say "E2E_SUCCESS" and nothing else.');
    await run.expectText('E2E_SUCCESS', 60000);
    await run.sendLine('exit');
    const exitCode = await run.expectExit(10000);
    expect(exitCode).toBe(0);
  }, 120000);
});
