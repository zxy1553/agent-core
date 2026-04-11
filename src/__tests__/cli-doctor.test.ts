/**
 * CLI Doctor command tests
 */
import { CommandRegistry } from '../cli/registry';
import { registerDoctorCommands } from '../cli/commands/doctor';
import type { ParsedArgs, CommandContext } from '../cli/types';

function makeArgs(): ParsedArgs {
  return { group: 'doctor', action: '', positionals: [], flags: {} };
}

function makeCtx(config?: Record<string, unknown>): CommandContext {
  return { cwd: process.cwd(), json: false, config: config ?? { provider: 'venus' } };
}

describe('doctor command', () => {
  let registry: CommandRegistry;

  beforeEach(() => {
    registry = new CommandRegistry();
    registerDoctorCommands(registry);
  });

  it('runs all checks and returns results', async () => {
    const cmd = registry.find('doctor', '')!;
    expect(cmd).toBeDefined();

    const result = await cmd.execute(makeArgs(), makeCtx());
    // Should always return some text with check results
    expect(result.text).toContain('agent-core doctor');
    expect(result.text).toContain('Node.js version');
    expect(result.text).toContain('Configuration files');
    expect(result.text).toContain('Project structure');
  });

  it('returns structured data with checks array', async () => {
    const cmd = registry.find('doctor', '')!;
    const result = await cmd.execute(makeArgs(), makeCtx());
    const data = result.data as { checks: Array<{ name: string; ok: boolean; detail: string }>; allOk: boolean };
    expect(Array.isArray(data.checks)).toBe(true);
    expect(data.checks.length).toBeGreaterThan(0);
    for (const check of data.checks) {
      expect(check).toHaveProperty('name');
      expect(check).toHaveProperty('ok');
      expect(check).toHaveProperty('detail');
    }
  });

  it('passes Node.js version check (we are running >= 18)', async () => {
    const cmd = registry.find('doctor', '')!;
    const result = await cmd.execute(makeArgs(), makeCtx());
    const data = result.data as { checks: Array<{ name: string; ok: boolean }> };
    const nodeCheck = data.checks.find((c) => c.name === 'Node.js version');
    expect(nodeCheck?.ok).toBe(true);
  });

  it('passes project structure check in repo root', async () => {
    const cmd = registry.find('doctor', '')!;
    const result = await cmd.execute(makeArgs(), makeCtx());
    const data = result.data as { checks: Array<{ name: string; ok: boolean }> };
    const projectCheck = data.checks.find((c) => c.name === 'Project structure');
    expect(projectCheck?.ok).toBe(true);
  });
});
