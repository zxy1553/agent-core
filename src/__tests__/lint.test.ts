/**
 * Tests for src/lint.ts -- Lint-after-Edit (Feature 30)
 *
 * TDD Red phase: these tests define the expected behavior before implementation.
 */

import {
  LintRunner,
  FILE_EDITING_TOOLS,
  isFileEditingTool,
  DEFAULT_LINT_COMMAND,
  DEFAULT_LINT_TIMEOUT,
  MAX_LINT_OUTPUT_LINES,
  MAX_LINT_OUTPUT_BYTES,
  formatLintErrors,
} from '../lint';
import type { LintResult, LintConfig } from '../lint';

// ============================================================================
// Helpers
// ============================================================================

/**
 * Create a LintConfig with defaults overridden.
 */
function makeLintConfig(overrides?: Partial<LintConfig>): LintConfig {
  return {
    enabled: true,
    command: 'echo "no errors"',
    timeout: 5000,
    ...overrides,
  };
}

// ============================================================================
// AC-30.5: FILE_EDITING_TOOLS set
// ============================================================================

describe('FILE_EDITING_TOOLS', () => {
  it('should contain write_file', () => {
    expect(FILE_EDITING_TOOLS.has('write_file')).toBe(true);
  });

  it('should contain edit_file', () => {
    expect(FILE_EDITING_TOOLS.has('edit_file')).toBe(true);
  });

  it('should contain apply_patch', () => {
    expect(FILE_EDITING_TOOLS.has('apply_patch')).toBe(true);
  });

  it('should NOT contain read_file', () => {
    expect(FILE_EDITING_TOOLS.has('read_file')).toBe(false);
  });

  it('should NOT contain list_dir', () => {
    expect(FILE_EDITING_TOOLS.has('list_dir')).toBe(false);
  });

  it('should NOT contain execute_command', () => {
    expect(FILE_EDITING_TOOLS.has('execute_command')).toBe(false);
  });
});

describe('isFileEditingTool', () => {
  it('should return true for write_file', () => {
    expect(isFileEditingTool('write_file')).toBe(true);
  });

  it('should return false for grep_search', () => {
    expect(isFileEditingTool('grep_search')).toBe(false);
  });
});

// ============================================================================
// AC-30.10, AC-30.11: Defaults
// ============================================================================

describe('defaults', () => {
  it('should have default lint command as "npx tsc --noEmit"', () => {
    expect(DEFAULT_LINT_COMMAND).toBe('npx tsc --noEmit');
  });

  it('should have default lint timeout as 30000ms', () => {
    expect(DEFAULT_LINT_TIMEOUT).toBe(30000);
  });
});

// ============================================================================
// AC-30.1: LintRunner.run() returns a LintResult
// ============================================================================

describe('LintRunner', () => {
  describe('run()', () => {
    it('should return success=true when lint command exits 0', async () => {
      const runner = new LintRunner();
      const config = makeLintConfig({
        // Use a command that always succeeds
        command: process.platform === 'win32' ? 'cmd /c "echo ok"' : 'echo ok',
      });

      const result = await runner.run(config);

      expect(result.success).toBe(true);
      expect(result.exitCode).toBe(0);
      expect(typeof result.output).toBe('string');
    });

    it('should return success=false when lint command exits non-zero', async () => {
      const runner = new LintRunner();
      const config = makeLintConfig({
        command: process.platform === 'win32' ? 'cmd /c "exit 1"' : 'false',
      });

      const result = await runner.run(config);

      expect(result.success).toBe(false);
      expect(result.exitCode).not.toBe(0);
    });

    it('should capture stdout in output', async () => {
      const runner = new LintRunner();
      const config = makeLintConfig({
        command: process.platform === 'win32'
          ? 'cmd /c "echo lint-output-marker"'
          : 'echo lint-output-marker',
      });

      const result = await runner.run(config);

      expect(result.output).toContain('lint-output-marker');
    });

    it('should capture stderr in output', async () => {
      const runner = new LintRunner();
      const config = makeLintConfig({
        command: process.platform === 'win32'
          ? 'cmd /c "echo error-marker 1>&2 && exit 1"'
          : 'echo error-marker >&2 && exit 1',
      });

      const result = await runner.run(config);

      expect(result.output).toContain('error-marker');
    });

    // AC-30.2: Timeout
    it('should respect timeout and kill long-running process', async () => {
      const runner = new LintRunner();
      const config = makeLintConfig({
        command: process.platform === 'win32'
          ? 'cmd /c "ping -n 30 127.0.0.1"'
          : 'sleep 30',
        timeout: 500, // 500ms timeout
      });

      const start = Date.now();
      const result = await runner.run(config);
      const elapsed = Date.now() - start;

      expect(result.success).toBe(false);
      expect(result.output).toContain('timed out');
      // Should complete well before the 30s sleep
      expect(elapsed).toBeLessThan(5000);
    });

    // AC-30.9: Graceful handling of command not found
    it('should handle command-not-found gracefully', async () => {
      const runner = new LintRunner();
      const config = makeLintConfig({
        command: 'nonexistent_command_xyz_12345',
      });

      const result = await runner.run(config);

      expect(result.success).toBe(false);
      expect(result.output.length).toBeGreaterThan(0);
      // Should not throw, just return a failure result
    });

    // AC-30.1: cwd support
    it('should execute in specified cwd', async () => {
      const runner = new LintRunner();
      const cwd = process.platform === 'win32' ? 'C:\\' : '/tmp';
      const config = makeLintConfig({
        command: process.platform === 'win32' ? 'cmd /c "cd"' : 'pwd',
        cwd,
      });

      const result = await runner.run(config);

      expect(result.success).toBe(true);
      // Output should reflect the cwd
      expect(result.output.trim()).toContain(cwd.replace(/\\/g, '\\'));
    });
  });
});

// ============================================================================
// AC-30.4: formatLintErrors wraps output in XML tags
// ============================================================================

describe('formatLintErrors', () => {
  it('should wrap lint output in <lint_errors> XML tags', () => {
    const formatted = formatLintErrors('error TS2304: Cannot find name "foo".');

    expect(formatted).toContain('<lint_errors>');
    expect(formatted).toContain('</lint_errors>');
    expect(formatted).toContain('error TS2304');
  });

  it('should include a header message', () => {
    const formatted = formatLintErrors('some error');

    expect(formatted).toContain('Lint errors detected');
  });

  // AC-30.12: Truncation of lint output
  it('should truncate long output', () => {
    // Generate long output
    const lines = Array.from({ length: 200 }, (_, i) => `error on line ${i + 1}`);
    const longOutput = lines.join('\n');

    const formatted = formatLintErrors(longOutput);

    // Should be truncated
    const lineCount = formatted.split('\n').length;
    // Should have fewer lines than original (MAX_LINT_OUTPUT_LINES + overhead)
    expect(lineCount).toBeLessThan(200);
    expect(formatted).toContain('truncated');
  });

  it('should not truncate short output', () => {
    const shortOutput = 'error TS2304: line 1\nerror TS2304: line 2';
    const formatted = formatLintErrors(shortOutput);

    expect(formatted).not.toContain('truncated');
    expect(formatted).toContain('line 1');
    expect(formatted).toContain('line 2');
  });
});

// ============================================================================
// AC-30.8: LintConfig schema validation (tested via config.ts integration)
// ============================================================================

describe('LintConfig type', () => {
  it('should accept valid config with all fields', () => {
    const config: LintConfig = {
      enabled: true,
      command: 'npx tsc --noEmit',
      cwd: '/project',
      timeout: 10000,
    };
    expect(config.enabled).toBe(true);
    expect(config.command).toBe('npx tsc --noEmit');
    expect(config.cwd).toBe('/project');
    expect(config.timeout).toBe(10000);
  });

  it('should accept minimal config with only enabled', () => {
    const config: LintConfig = {
      enabled: true,
    };
    expect(config.enabled).toBe(true);
    expect(config.command).toBeUndefined();
  });
});
