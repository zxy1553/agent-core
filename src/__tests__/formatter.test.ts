/**
 * Formatter Integration Tests -- Feature 53
 *
 * Tests for the FormatterRunner, built-in formatters, and auto-detection.
 */

import {
  FormatterRunner,
  BUILTIN_FORMATTERS,
  isFileFormattingTool,
  FILE_FORMATTING_TOOLS,
  DEFAULT_FORMATTER_TIMEOUT,
} from '../formatter';
import type { FormatterResult } from '../formatter';
import * as childProcess from 'child_process';

// Mock child_process exec
jest.mock('child_process', () => ({
  exec: jest.fn(),
}));

// Mock fs
jest.mock('fs', () => ({
  existsSync: jest.fn(() => false),
}));

jest.mock('fs/promises', () => ({
  readFile: jest.fn(),
}));

describe('Formatter Integration (Feature 53)', () => {
  let runner: FormatterRunner;
  let mockExec: jest.MockedFunction<typeof childProcess.exec>;

  beforeEach(() => {
    runner = new FormatterRunner();
    mockExec = jest.mocked(childProcess.exec);
    mockExec.mockReset();
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  // ===========================================================================
  // Constants
  // ===========================================================================

  describe('FILE_FORMATTING_TOOLS', () => {
    it('should include write_file, edit_file, apply_patch, and multi_edit_file', () => {
      expect(FILE_FORMATTING_TOOLS.has('write_file')).toBe(true);
      expect(FILE_FORMATTING_TOOLS.has('edit_file')).toBe(true);
      expect(FILE_FORMATTING_TOOLS.has('apply_patch')).toBe(true);
      expect(FILE_FORMATTING_TOOLS.has('multi_edit_file')).toBe(true);
    });

    it('should not include read-only tools', () => {
      expect(FILE_FORMATTING_TOOLS.has('read_file')).toBe(false);
      expect(FILE_FORMATTING_TOOLS.has('grep_search')).toBe(false);
      expect(FILE_FORMATTING_TOOLS.has('codebase_search')).toBe(false);
    });
  });

  describe('isFileFormattingTool', () => {
    it('should return true for file-editing tools', () => {
      expect(isFileFormattingTool('write_file')).toBe(true);
      expect(isFileFormattingTool('edit_file')).toBe(true);
      expect(isFileFormattingTool('apply_patch')).toBe(true);
      expect(isFileFormattingTool('multi_edit_file')).toBe(true);
    });

    it('should return false for non-editing tools', () => {
      expect(isFileFormattingTool('read_file')).toBe(false);
      expect(isFileFormattingTool('bash')).toBe(false);
      expect(isFileFormattingTool('unknown_tool')).toBe(false);
    });
  });

  describe('DEFAULT_FORMATTER_TIMEOUT', () => {
    it('should be 10000ms (10 seconds)', () => {
      expect(DEFAULT_FORMATTER_TIMEOUT).toBe(10000);
    });
  });

  // ===========================================================================
  // FormatterRunner
  // ===========================================================================

  describe('FormatterRunner', () => {
    describe('init', () => {
      it('should disable all formatters when enabled: false', async () => {
        await runner.init({ enabled: false });
        const status = await runner.getStatus();
        expect(status.length).toBe(0);
      });

      it('should add custom formatters with force enabled', async () => {
        await runner.init({
          custom: {
            myFormatter: {
              extensions: ['.custom'],
              command: ['my-format', '$FILE'],
              force: true,
            },
          },
        });
        // Custom formatter is added at the front of the list
        const formatter = await runner.getFormatterForExtension('.custom');
        expect(formatter).not.toBeNull();
        expect(formatter?.name).toBe('myFormatter');
      });
    });

    describe('getFormatterForExtension', () => {
      it('should return null when no formatter matches', async () => {
        await runner.init();
        const formatter = await runner.getFormatterForExtension('.unknown');
        expect(formatter).toBeNull();
      });

      it('should return null when all formatters are disabled', async () => {
        await runner.init({ enabled: false });
        const formatter = await runner.getFormatterForExtension('.ts');
        expect(formatter).toBeNull();
      });
    });

    describe('formatFile', () => {
      it('should return success when no formatter found', async () => {
        await runner.init();
        const result = await runner.formatFile('/path/to/file.unknown');
        expect(result.success).toBe(true);
        expect(result.formatterName).toBe('none');
      });

      it('should run formatter command with $FILE placeholder replaced', async () => {
        mockExec.mockImplementation((_cmd: string, _opts: any, callback: any) => {
          callback(null, '', '');
          return { on: jest.fn() } as any;
        });

        await runner.init({
          custom: {
            testFormatter: {
              extensions: ['.ts'],
              command: ['test-format', '--file', '$FILE'],
              force: true,
            },
          },
        });

        const result = await runner.formatFile('/path/to/file.ts');

        expect(mockExec).toHaveBeenCalled();
        const callArgs = mockExec.mock.calls[0];
        expect(callArgs[0]).toContain('/path/to/file.ts');
        expect(result.success).toBe(true);
      });

      it('should handle formatter timeout', async () => {
        mockExec.mockImplementation((_cmd: string, opts: any, callback: any) => {
          // Return a mock child process
          const child = { on: jest.fn() } as any;
          // Simulate timeout by triggering the callback after a delay
          setTimeout(() => {
            const error = new Error('Timeout') as any;
            error.killed = true;
            error.signal = 'SIGTERM';
            callback(error, '', '');
          }, 5);
          return child;
        });

        await runner.init({
          custom: {
            testFormatter: {
              extensions: ['.ts'],
              command: ['test-format', '$FILE'],
              force: true,
            },
          },
        });

        const result = await runner.formatFile('/path/to/file.ts', undefined, 10);

        expect(result.success).toBe(false);
        expect(result.exitCode).toBe(-1);
        expect(result.output).toContain('timed out');
      });

      it('should handle formatter failure (non-zero exit)', async () => {
        mockExec.mockImplementation((_cmd: string, _opts: any, callback: any) => {
          const error = new Error('Formatter failed') as any;
          error.code = 1;
          callback(error, '', 'Syntax error in file');
          return { on: jest.fn() } as any;
        });

        await runner.init({
          custom: {
            testFormatter: {
              extensions: ['.ts'],
              command: ['test-format', '$FILE'],
              force: true,
            },
          },
        });

        const result = await runner.formatFile('/path/to/file.ts');

        expect(result.success).toBe(false);
        expect(result.exitCode).toBe(1);
        expect(result.output).toContain('Syntax error');
      });

      it('should handle spawn errors', async () => {
        mockExec.mockImplementation((_cmd: string, _opts: any, callback: any) => {
          // Emit error immediately
          setImmediate(() => {
            callback(new Error('Command not found'), '', '');
          });
          return { on: jest.fn() } as any;
        });

        await runner.init({
          custom: {
            testFormatter: {
              extensions: ['.ts'],
              command: ['test-format', '$FILE'],
              force: true,
            },
          },
        });

        const result = await runner.formatFile('/path/to/file.ts');

        expect(result.success).toBe(false);
      });
    });
  });

  // ===========================================================================
  // Built-in formatters
  // ===========================================================================

  describe('BUILTIN_FORMATTERS', () => {
    it('should include common formatters', () => {
      const names = BUILTIN_FORMATTERS.map((f) => f.name);
      expect(names).toContain('prettier');
      expect(names).toContain('biome');
      expect(names).toContain('ruff');
      expect(names).toContain('black');
      expect(names).toContain('gofmt');
      expect(names).toContain('rustfmt');
      expect(names).toContain('shfmt');
      expect(names).toContain('dart');
      expect(names).toContain('clang-format');
    });

    it('each formatter should have required properties', () => {
      for (const formatter of BUILTIN_FORMATTERS) {
        expect(formatter.name).toBeTruthy();
        expect(Array.isArray(formatter.command)).toBe(true);
        expect(formatter.command.length).toBeGreaterThan(0);
        expect(Array.isArray(formatter.extensions)).toBe(true);
        expect(formatter.extensions.length).toBeGreaterThan(0);
        expect(typeof formatter.enabled).toBe('function');
      }
    });

    it('prettier should handle JS/TS extensions', () => {
      const prettier = BUILTIN_FORMATTERS.find((f) => f.name === 'prettier');
      expect(prettier).toBeDefined();
      expect(prettier?.extensions).toContain('.ts');
      expect(prettier?.extensions).toContain('.tsx');
      expect(prettier?.extensions).toContain('.js');
      expect(prettier?.extensions).toContain('.json');
      expect(prettier?.extensions).toContain('.md');
    });

    it('ruff should handle Python extensions', () => {
      const ruff = BUILTIN_FORMATTERS.find((f) => f.name === 'ruff');
      expect(ruff).toBeDefined();
      expect(ruff?.extensions).toContain('.py');
      expect(ruff?.extensions).toContain('.pyi');
    });

    it('gofmt should handle Go extensions', () => {
      const gofmt = BUILTIN_FORMATTERS.find((f) => f.name === 'gofmt');
      expect(gofmt).toBeDefined();
      expect(gofmt?.extensions).toContain('.go');
    });

    it('rustfmt should handle Rust extensions', () => {
      const rustfmt = BUILTIN_FORMATTERS.find((f) => f.name === 'rustfmt');
      expect(rustfmt).toBeDefined();
      expect(rustfmt?.extensions).toContain('.rs');
    });
  });
});
