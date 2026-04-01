/**
 * Unit tests for the structured logger (src/logger.ts).
 *
 * Covers: log levels, child loggers, correlation IDs, file output,
 * singleton management (getLogger / configureLogger).
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { Logger, getLogger, configureLogger, LogLevel, LogEntry } from '../logger';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createTempLogDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agent-core-logger-test-'));
}

function captureStdout(fn: () => void): string {
  const chunks: string[] = [];
  const originalWrite = process.stdout.write;
  process.stdout.write = ((chunk: string) => {
    chunks.push(chunk);
    return true;
  }) as typeof process.stdout.write;

  try {
    fn();
  } finally {
    process.stdout.write = originalWrite;
  }
  return chunks.join('');
}

function captureStderr(fn: () => void): string {
  const chunks: string[] = [];
  const originalWrite = process.stderr.write;
  process.stderr.write = ((chunk: string) => {
    chunks.push(chunk);
    return true;
  }) as typeof process.stderr.write;

  try {
    fn();
  } finally {
    process.stderr.write = originalWrite;
  }
  return chunks.join('');
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Logger', () => {
  describe('log levels', () => {
    it('should respect log level filtering -- info level suppresses debug', () => {
      const logger = new Logger('Test', { level: 'info', fileOutput: false, color: false });

      const debugOutput = captureStdout(() => logger.debug('should not appear'));
      expect(debugOutput).toBe('');

      const infoOutput = captureStdout(() => logger.info('should appear'));
      expect(infoOutput).toContain('should appear');
    });

    it('should output debug when level is debug', () => {
      const logger = new Logger('Test', { level: 'debug', fileOutput: false, color: false });

      const output = captureStdout(() => logger.debug('debug message'));
      expect(output).toContain('debug message');
      expect(output).toContain('DEBUG');
    });

    it('should output warn and error at info level', () => {
      const logger = new Logger('Test', { level: 'info', fileOutput: false, color: false });

      const warnOutput = captureStdout(() => logger.warn('warning'));
      expect(warnOutput).toContain('WARN');

      const errOutput = captureStderr(() => logger.error('failure'));
      expect(errOutput).toContain('ERROR');
    });

    it('should output nothing at silent level', () => {
      const logger = new Logger('Test', { level: 'silent', fileOutput: false, color: false });

      const stdout = captureStdout(() => {
        logger.debug('nope');
        logger.info('nope');
        logger.warn('nope');
      });
      const stderr = captureStderr(() => logger.error('nope'));

      expect(stdout).toBe('');
      expect(stderr).toBe('');
    });

    it('should route error messages to stderr', () => {
      const logger = new Logger('Test', { level: 'error', fileOutput: false, color: false });

      const stdoutOutput = captureStdout(() => {
        // error goes to stderr, stdout should be empty during this call
      });
      const stderrOutput = captureStderr(() => logger.error('something broke'));

      expect(stderrOutput).toContain('something broke');
      expect(stderrOutput).toContain('[Test]');
    });
  });

  describe('namespace and child loggers', () => {
    it('should include namespace in output', () => {
      const logger = new Logger('MyModule', { level: 'info', fileOutput: false, color: false });
      const output = captureStdout(() => logger.info('hello'));
      expect(output).toContain('[MyModule]');
    });

    it('should create child with compound namespace', () => {
      const parent = new Logger('AgentCore', { level: 'info', fileOutput: false, color: false });
      const child = parent.child('Runner');

      const output = captureStdout(() => child.info('turn started'));
      expect(output).toContain('[AgentCore:Runner]');
    });

    it('should chain child namespaces', () => {
      const root = new Logger('A', { level: 'debug', fileOutput: false, color: false });
      const child = root.child('B').child('C');

      const output = captureStdout(() => child.info('deep'));
      expect(output).toContain('[A:B:C]');
    });

    it('child should inherit parent log level', () => {
      const parent = new Logger('P', { level: 'warn', fileOutput: false, color: false });
      const child = parent.child('C');

      const infoOutput = captureStdout(() => child.info('suppressed'));
      expect(infoOutput).toBe('');

      const warnOutput = captureStdout(() => child.warn('visible'));
      expect(warnOutput).toContain('visible');
    });
  });

  describe('correlation ID', () => {
    it('should include correlation ID in output when set', () => {
      const logger = new Logger('Test', { level: 'info', fileOutput: false, color: false });
      logger.setCorrelationId('req-123');

      const output = captureStdout(() => logger.info('with id'));
      expect(output).toContain('(req-123)');
    });

    it('should not include correlation ID when not set', () => {
      const logger = new Logger('Test', { level: 'info', fileOutput: false, color: false });

      const output = captureStdout(() => logger.info('no id'));
      expect(output).not.toContain('(');
    });

    it('child should inherit parent correlation ID', () => {
      const parent = new Logger('P', { level: 'info', fileOutput: false, color: false });
      parent.setCorrelationId('req-456');
      const child = parent.child('C');

      const output = captureStdout(() => child.info('child msg'));
      expect(output).toContain('(req-456)');
    });
  });

  describe('structured data', () => {
    it('should include JSON data in console output', () => {
      const logger = new Logger('Test', { level: 'info', fileOutput: false, color: false });

      const output = captureStdout(() => logger.info('event', { model: 'gpt-4', tokens: 100 }));
      expect(output).toContain('"model":"gpt-4"');
      expect(output).toContain('"tokens":100');
    });

    it('should not append data block when data is empty', () => {
      const logger = new Logger('Test', { level: 'info', fileOutput: false, color: false });

      const output = captureStdout(() => logger.info('clean'));
      // Should end with the message, not have trailing JSON
      expect(output.trim()).toMatch(/clean$/);
    });
  });

  describe('file output', () => {
    let tempDir: string;

    beforeEach(() => {
      tempDir = createTempLogDir();
    });

    afterEach(() => {
      // Clean up temp files
      try {
        const files = fs.readdirSync(tempDir);
        for (const file of files) {
          fs.unlinkSync(path.join(tempDir, file));
        }
        fs.rmdirSync(tempDir);
      } catch {
        // Ignore cleanup errors
      }
    });

    it('should write JSON lines to log file', (done) => {
      const logger = new Logger('FileTest', {
        level: 'info',
        fileOutput: true,
        logDir: tempDir,
        color: false,
      });

      // Suppress console output during test
      captureStdout(() => {
        logger.info('file log entry', { key: 'value' });
      });

      // Give the stream a moment to flush
      setTimeout(() => {
        logger.close();

        const files = fs.readdirSync(tempDir);
        expect(files.length).toBe(1);
        expect(files[0]).toMatch(/^agent-core-\d{4}-\d{2}-\d{2}\.jsonl$/);

        const content = fs.readFileSync(path.join(tempDir, files[0]), 'utf-8');
        const lines = content.trim().split('\n');
        expect(lines.length).toBe(1);

        const entry: LogEntry = JSON.parse(lines[0]);
        expect(entry.level).toBe('info');
        expect(entry.namespace).toBe('FileTest');
        expect(entry.message).toBe('file log entry');
        expect(entry.data).toEqual({ key: 'value' });
        expect(entry.timestamp).toBeDefined();

        done();
      }, 100);
    });

    it('should create log directory if it does not exist', (done) => {
      const nestedDir = path.join(tempDir, 'nested', 'logs');
      const logger = new Logger('DirTest', {
        level: 'info',
        fileOutput: true,
        logDir: nestedDir,
        color: false,
      });

      captureStdout(() => {
        logger.info('creates dir');
      });

      setTimeout(() => {
        logger.close();
        expect(fs.existsSync(nestedDir)).toBe(true);
        done();
      }, 100);
    });

    it('should not write to file when fileOutput is false', () => {
      const logger = new Logger('NoFile', {
        level: 'info',
        fileOutput: false,
        logDir: tempDir,
        color: false,
      });

      captureStdout(() => {
        logger.info('no file');
      });

      const files = fs.readdirSync(tempDir);
      expect(files.length).toBe(0);
    });
  });

  describe('singleton management', () => {
    it('getLogger() returns the same instance on repeated calls', () => {
      // Reset the singleton by reconfiguring
      configureLogger({ level: 'info', fileOutput: false });
      const a = getLogger();
      const b = getLogger();
      expect(a).toBe(b);
    });

    it('configureLogger() reconfigures the existing instance in-place', () => {
      const first = configureLogger({ level: 'info', fileOutput: false, namespace: 'First' });
      const second = configureLogger({ level: 'debug', fileOutput: false, namespace: 'Second' });

      // Now reconfigures in-place: same instance, updated settings
      expect(getLogger()).toBe(first);
      expect(getLogger()).toBe(second);
    });

    it('configureLogger() applies custom log level', () => {
      configureLogger({ level: 'error', consoleLevel: 'error', fileOutput: false, color: false });
      const logger = getLogger();

      // info should be suppressed when consoleLevel is error
      const output = captureStdout(() => logger.info('should-not-appear'));
      expect(output).toBe('');
    });
  });

  describe('color output', () => {
    it('should include ANSI codes when color is true', () => {
      const logger = new Logger('ColorTest', { level: 'info', fileOutput: false, color: true });
      const output = captureStdout(() => logger.info('colored'));
      // Should contain ANSI escape code for cyan (info)
      expect(output).toContain('\x1b[36m');
      expect(output).toContain('\x1b[0m');
    });

    it('should not include ANSI codes when color is false', () => {
      const logger = new Logger('NoColor', { level: 'info', fileOutput: false, color: false });
      const output = captureStdout(() => logger.info('plain'));
      expect(output).not.toContain('\x1b[');
    });
  });
});
