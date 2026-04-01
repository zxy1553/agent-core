/**
 * Tests for Feature 72: Standalone Hooks Configuration
 *
 * Tests cover:
 * - Hook types and matcher patterns
 * - Hook command execution
 * - Config-based hooks creation and integration
 * - Config schema validation (hooks + hooksConfig in agent-core.json)
 */

import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { matchesPattern } from '../hooks/types';
import { executeHookCommand } from '../hooks/executor';
import { createConfigHooks } from '../hooks/configHooks';
import type { HookCommand, HooksConfig, ToolHookInput, TurnHookInput } from '../hooks/types';
import type { TurnContext, TurnResult, AgentRunResult } from '../types';
import { loadConfig, resetConfig } from '../config';

// ============================================================================
// Test Helpers
// ============================================================================

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-test-'));
}

function cleanDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

function writeConfig(dir: string, filename: string, data: unknown): void {
  fs.writeFileSync(path.join(dir, filename), JSON.stringify(data, null, 2));
}

// Helper to create a temp JS script that outputs JSON
function createHookScript(dir: string, output: Record<string, unknown>): string {
  const scriptPath = path.join(dir, `hook-${Date.now()}-${Math.random().toString(36).slice(2)}.js`);
  fs.writeFileSync(scriptPath, `process.stdout.write(JSON.stringify(${JSON.stringify(output)}));`);
  return `node "${scriptPath}"`;
}

function makeTurnCtx(overrides?: Partial<TurnContext>): TurnContext {
  return {
    turnIndex: 0,
    agentName: 'test-agent',
    model: 'test-model',
    toolCallCount: 0,
    ...overrides,
  };
}

// ============================================================================
// matchesPattern
// ============================================================================

describe('matchesPattern', () => {
  test('undefined pattern matches everything', () => {
    expect(matchesPattern(undefined, 'anything')).toBe(true);
  });

  test('wildcard "*" matches everything', () => {
    expect(matchesPattern('*', 'execute_command')).toBe(true);
    expect(matchesPattern('*', 'read_file')).toBe(true);
  });

  test('exact match', () => {
    expect(matchesPattern('execute_command', 'execute_command')).toBe(true);
    expect(matchesPattern('execute_command', 'read_file')).toBe(false);
  });

  test('pipe-separated alternatives', () => {
    expect(matchesPattern('write_file|edit_file', 'write_file')).toBe(true);
    expect(matchesPattern('write_file|edit_file', 'edit_file')).toBe(true);
    expect(matchesPattern('write_file|edit_file', 'read_file')).toBe(false);
  });

  test('regex pattern', () => {
    expect(matchesPattern('/^mcp_/', 'mcp_server__tool')).toBe(true);
    expect(matchesPattern('/^mcp_/', 'execute_command')).toBe(false);
  });

  test('invalid regex falls back to exact match', () => {
    expect(matchesPattern('/[invalid/', 'anything')).toBe(false);
    expect(matchesPattern('/[invalid/', '/[invalid/')).toBe(true);
  });
});

// ============================================================================
// executeHookCommand
// ============================================================================

describe('executeHookCommand', () => {
  let hookScriptDir: string;

  beforeEach(() => {
    hookScriptDir = makeTmpDir();
  });

  afterEach(() => {
    cleanDir(hookScriptDir);
  });

  test('executes a simple echo command', async () => {
    const hookConfig: HookCommand = {
      type: 'command',
      command: 'echo "hello"',
    };
    const input: ToolHookInput = {
      session_id: 'test',
      hook_event_name: 'BeforeTool',
      cwd: process.cwd(),
      timestamp: new Date().toISOString(),
      tool_name: 'test_tool',
      tool_input: {},
    };

    const result = await executeHookCommand(hookConfig, input, process.cwd());
    expect(result.success).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toContain('hello');
  });

  test('parses JSON stdout as output', async () => {
    const scriptPath = path.join(hookScriptDir, 'json-output.js');
    fs.writeFileSync(scriptPath, 'process.stdout.write(JSON.stringify({continue:false,reason:"blocked"}));');
    const hookConfig: HookCommand = {
      type: 'command',
      command: `node "${scriptPath}"`,
    };    const input: ToolHookInput = {
      session_id: 'test',
      hook_event_name: 'BeforeTool',
      cwd: process.cwd(),
      timestamp: new Date().toISOString(),
      tool_name: 'test_tool',
      tool_input: {},
    };

    const result = await executeHookCommand(hookConfig, input, process.cwd());
    expect(result.success).toBe(true);
    expect(result.output).toBeDefined();
    expect(result.output?.continue).toBe(false);
    expect(result.output?.reason).toBe('blocked');
  });

  test('handles command failure gracefully', async () => {
    const hookConfig: HookCommand = {
      type: 'command',
      command: 'exit 1',
    };
    const input: ToolHookInput = {
      session_id: 'test',
      hook_event_name: 'BeforeTool',
      cwd: process.cwd(),
      timestamp: new Date().toISOString(),
      tool_name: 'test_tool',
      tool_input: {},
    };

    const result = await executeHookCommand(hookConfig, input, process.cwd());
    expect(result.success).toBe(false);
  });

  test('respects timeout', async () => {
    const hookConfig: HookCommand = {
      type: 'command',
      command: process.platform === 'win32'
        ? 'ping -n 10 127.0.0.1'
        : 'sleep 10',
      timeout: 500,
    };
    const input: ToolHookInput = {
      session_id: 'test',
      hook_event_name: 'BeforeTool',
      cwd: process.cwd(),
      timestamp: new Date().toISOString(),
      tool_name: 'test_tool',
      tool_input: {},
    };

    const result = await executeHookCommand(hookConfig, input, process.cwd());
    expect(result.success).toBe(false);
    expect(result.error).toContain('timed out');
  }, 10000);

  test('passes environment variables', async () => {
    const hookConfig: HookCommand = {
      type: 'command',
      command: process.platform === 'win32'
        ? 'echo %HOOK_TEST_VAR%'
        : 'echo $HOOK_TEST_VAR',
      env: { HOOK_TEST_VAR: 'hook_value_123' },
    };
    const input: ToolHookInput = {
      session_id: 'test',
      hook_event_name: 'BeforeTool',
      cwd: process.cwd(),
      timestamp: new Date().toISOString(),
      tool_name: 'test_tool',
      tool_input: {},
    };

    const result = await executeHookCommand(hookConfig, input, process.cwd());
    expect(result.success).toBe(true);
    expect(result.stdout.trim()).toContain('hook_value_123');
  });

  test('receives JSON input via stdin', async () => {
    // Use node script to read stdin and echo it back
    const scriptPath = path.join(hookScriptDir, 'stdin-echo.js');
    fs.writeFileSync(scriptPath, `
const chunks = [];
process.stdin.on('data', c => chunks.push(c));
process.stdin.on('end', () => {
  const j = JSON.parse(Buffer.concat(chunks).toString());
  process.stdout.write(JSON.stringify({ tool: j.tool_name }));
});
`);
    const hookConfig: HookCommand = {
      type: 'command',
      command: `node "${scriptPath}"`,
    };    const input: ToolHookInput = {
      session_id: 'test-session',
      hook_event_name: 'BeforeTool',
      cwd: process.cwd(),
      timestamp: new Date().toISOString(),
      tool_name: 'my_tool',
      tool_input: { arg1: 'value1' },
    };

    const result = await executeHookCommand(hookConfig, input, process.cwd());
    expect(result.success).toBe(true);
    expect(result.output).toBeDefined();
    expect((result.output as Record<string, unknown>)?.tool).toBe('my_tool');
  });
});

// ============================================================================
// createConfigHooks
// ============================================================================

describe('createConfigHooks', () => {
  let hookScriptDir: string;

  beforeEach(() => {
    hookScriptDir = makeTmpDir();
  });

  afterEach(() => {
    cleanDir(hookScriptDir);
  });

  test('returns undefined when hooks system is disabled', () => {
    const result = createConfigHooks({
      hooks: {
        BeforeTool: [{ hooks: [{ type: 'command', command: 'echo test' }] }],
      },
      hooksConfig: { enabled: false },
    });
    expect(result).toBeUndefined();
  });

  test('returns undefined when no hooks are configured', () => {
    const result = createConfigHooks({
      hooks: {},
    });
    expect(result).toBeUndefined();
  });

  test('creates onBeforeToolExec hook from BeforeTool config', () => {
    const result = createConfigHooks({
      hooks: {
        BeforeTool: [
          {
            matcher: 'execute_command',
            hooks: [{ type: 'command', command: 'echo test' }],
          },
        ],
      },
    });
    expect(result).toBeDefined();
    expect(result?.onBeforeToolExec).toBeDefined();
  });

  test('creates onAfterToolExec hook from AfterTool config', () => {
    const result = createConfigHooks({
      hooks: {
        AfterTool: [
          {
            matcher: '*',
            hooks: [{ type: 'command', command: 'echo test' }],
          },
        ],
      },
    });
    expect(result).toBeDefined();
    expect(result?.onAfterToolExec).toBeDefined();
  });

  test('creates onBeforeTurn hook from BeforeTurn config', () => {
    const result = createConfigHooks({
      hooks: {
        BeforeTurn: [
          {
            hooks: [{ type: 'command', command: 'echo turn' }],
          },
        ],
      },
    });
    expect(result).toBeDefined();
    expect(result?.onBeforeTurn).toBeDefined();
  });

  test('creates onRunComplete hook from RunComplete config', () => {
    const result = createConfigHooks({
      hooks: {
        RunComplete: [
          {
            hooks: [{ type: 'command', command: 'echo done' }],
          },
        ],
      },
    });
    expect(result).toBeDefined();
    expect(result?.onRunComplete).toBeDefined();
  });

  test('BeforeTool hook blocks execution when command returns continue=false', async () => {
    const cmd = createHookScript(hookScriptDir, { continue: false, reason: 'blocked by test' });
    const hooks = createConfigHooks({
      hooks: {
        BeforeTool: [
          {
            matcher: '*',
            hooks: [{
              type: 'command',
              command: cmd,
            }],
          },
        ],
      },
    });

    expect(hooks?.onBeforeToolExec).toBeDefined();
    const shouldProceed = await hooks!.onBeforeToolExec!(
      'execute_command',
      { command: 'rm -rf /' },
      makeTurnCtx(),
    );
    expect(shouldProceed).toBe(false);
  });

  test('BeforeTool hook allows execution when command succeeds', async () => {
    const hooks = createConfigHooks({
      hooks: {
        BeforeTool: [
          {
            matcher: '*',
            hooks: [{
              type: 'command',
              command: 'echo ok',
            }],
          },
        ],
      },
    });

    const shouldProceed = await hooks!.onBeforeToolExec!(
      'read_file',
      { path: '/foo.ts' },
      makeTurnCtx(),
    );
    expect(shouldProceed).toBe(true);
  });

  test('BeforeTool hook respects matcher -- non-matching tool is not blocked', async () => {
    const cmd = createHookScript(hookScriptDir, { continue: false });
    const hooks = createConfigHooks({
      hooks: {
        BeforeTool: [
          {
            matcher: 'execute_command',
            hooks: [{
              type: 'command',
              command: cmd,
            }],
          },
        ],
      },
    });

    // read_file does not match "execute_command" matcher
    const shouldProceed = await hooks!.onBeforeToolExec!(
      'read_file',
      { path: '/foo.ts' },
      makeTurnCtx(),
    );
    expect(shouldProceed).toBe(true);
  });

  test('disabled commands are skipped', async () => {
    const cmd = createHookScript(hookScriptDir, { continue: false });
    const hooks = createConfigHooks({
      hooks: {
        BeforeTool: [
          {
            matcher: '*',
            hooks: [{
              type: 'command',
              command: cmd,
            }],
          },
        ],
      },
      hooksConfig: {
        disabled: [cmd],
      },
    });

    // Hook is disabled, so it should not block
    const shouldProceed = await hooks!.onBeforeToolExec!(
      'execute_command',
      { command: 'test' },
      makeTurnCtx(),
    );
    expect(shouldProceed).toBe(true);
  });

  test('AfterTool hook can transform result', async () => {
    const cmd = createHookScript(hookScriptDir, { transformedResult: 'modified output' });
    const hooks = createConfigHooks({
      hooks: {
        AfterTool: [
          {
            matcher: '*',
            hooks: [{
              type: 'command',
              command: cmd,
            }],
          },
        ],
      },
    });

    const transformed = await hooks!.onAfterToolExec!(
      'read_file',
      { path: '/foo.ts' },
      'original output',
      makeTurnCtx(),
    );
    expect(transformed).toBe('modified output');
  });
});

// ============================================================================
// Config Schema Integration
// ============================================================================

describe('hooks in config schema', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
    resetConfig();
  });

  afterEach(() => {
    cleanDir(tmpDir);
    resetConfig();
  });

  test('hooks and hooksConfig are accepted in agent-core.json', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      hooksConfig: {
        enabled: true,
        disabled: ['some-hook-command'],
      },
      hooks: {
        BeforeTool: [
          {
            matcher: 'execute_command',
            hooks: [
              {
                type: 'command',
                command: 'node validate.js',
                timeout: 5000,
              },
            ],
          },
        ],
        AfterTool: [
          {
            matcher: '*',
            hooks: [
              {
                type: 'command',
                command: 'echo done',
              },
            ],
          },
        ],
      },
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    expect(config.hooksConfig).toBeDefined();
    expect(config.hooksConfig?.enabled).toBe(true);
    expect(config.hooksConfig?.disabled).toEqual(['some-hook-command']);
    expect(config.hooks).toBeDefined();
    expect(config.hooks?.BeforeTool).toHaveLength(1);
    expect(config.hooks?.AfterTool).toHaveLength(1);
  });

  test('empty hooks config is valid', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      hooks: {},
      hooksConfig: {},
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    // Should not throw
    expect(config).toBeDefined();
  });

  test('hooks config is optional (backward compatible)', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      model: 'test-model',
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    expect(config.hooks).toBeUndefined();
    expect(config.hooksConfig).toBeUndefined();
  });

  test('invalid hook event name is rejected', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      hooks: {
        InvalidEvent: [
          {
            hooks: [{ type: 'command', command: 'echo test' }],
          },
        ],
      },
    });

    await expect(loadConfig({ cwd: tmpDir, homeDir: tmpDir })).rejects.toThrow();
  });

  test('hooks from home config are merged with project config', async () => {
    // Home config has BeforeTurn hooks
    fs.mkdirSync(path.join(tmpDir, '.agent-core'), { recursive: true });
    writeConfig(path.join(tmpDir, '.agent-core'), 'config.json', {
      hooks: {
        BeforeTurn: [
          {
            hooks: [{ type: 'command', command: 'echo home-hook' }],
          },
        ],
      },
    });

    // Project config has BeforeTool hooks
    writeConfig(tmpDir, 'agent-core.json', {
      hooks: {
        BeforeTool: [
          {
            matcher: '*',
            hooks: [{ type: 'command', command: 'echo project-hook' }],
          },
        ],
      },
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    // Both should be present (deep merge)
    expect(config.hooks?.BeforeTurn).toHaveLength(1);
    expect(config.hooks?.BeforeTool).toHaveLength(1);
  });
});
