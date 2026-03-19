/**
 * Structured Logger for agent-core.
 *
 * Features:
 * - Log levels: debug, info, warn, error
 * - Namespaced child loggers (e.g. logger.child('Runner'))
 * - File output to logs/ directory (JSON lines)
 * - Console output with colored prefixes
 * - Request-scoped correlation IDs
 * - Zero external dependencies
 */

import * as fs from 'fs';
import * as path from 'path';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  namespace: string;
  message: string;
  correlationId?: string;
  data?: Record<string, unknown>;
}

export interface LoggerOptions {
  /** Minimum level to output. Default: 'info' */
  level?: LogLevel;
  /** Write JSON logs to file. Default: true in non-test env */
  fileOutput?: boolean;
  /** Directory for log files. Default: 'logs' relative to project root */
  logDir?: string;
  /** Enable colored console output. Default: true */
  color?: boolean;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
  silent: 4,
};

const LEVEL_COLORS: Record<string, string> = {
  debug: '\x1b[90m',   // gray
  info: '\x1b[36m',    // cyan
  warn: '\x1b[33m',    // yellow
  error: '\x1b[31m',   // red
};

const RESET = '\x1b[0m';

// ---------------------------------------------------------------------------
// Logger Implementation
// ---------------------------------------------------------------------------

export class Logger {
  private level: LogLevel;
  private namespace: string;
  private fileOutput: boolean;
  private logDir: string;
  private color: boolean;
  private correlationId?: string;
  private fileStream: fs.WriteStream | null = null;

  constructor(namespace: string = 'AgentCore', options: LoggerOptions = {}) {
    this.namespace = namespace;
    this.level = options.level ?? (process.env.LOG_LEVEL as LogLevel) ?? 'info';
    this.fileOutput = options.fileOutput ?? (process.env.NODE_ENV !== 'test');
    this.logDir = options.logDir ?? path.resolve(process.cwd(), 'logs');
    this.color = options.color ?? true;

    if (this.fileOutput) {
      this._ensureLogDir();
    }
  }

  // -- Public API -----------------------------------------------------------

  debug(message: string, data?: Record<string, unknown>): void {
    this._log('debug', message, data);
  }

  info(message: string, data?: Record<string, unknown>): void {
    this._log('info', message, data);
  }

  warn(message: string, data?: Record<string, unknown>): void {
    this._log('warn', message, data);
  }

  error(message: string, data?: Record<string, unknown>): void {
    this._log('error', message, data);
  }

  /**
   * Create a child logger with a sub-namespace.
   * e.g. logger.child('Runner') => namespace "AgentCore:Runner"
   */
  child(subNamespace: string): Logger {
    const child = new Logger(`${this.namespace}:${subNamespace}`, {
      level: this.level,
      fileOutput: this.fileOutput,
      logDir: this.logDir,
      color: this.color,
    });
    child.correlationId = this.correlationId;
    // Share the same file stream to avoid multiple handles
    child.fileStream = this.fileStream;
    return child;
  }

  /**
   * Set a correlation ID for request tracing.
   */
  setCorrelationId(id: string): void {
    this.correlationId = id;
  }

  /**
   * Flush and close the file stream.
   */
  close(): void {
    if (this.fileStream) {
      this.fileStream.end();
      this.fileStream = null;
    }
  }

  // -- Private --------------------------------------------------------------

  private _log(level: LogLevel, message: string, data?: Record<string, unknown>): void {
    if (LEVEL_PRIORITY[level] < LEVEL_PRIORITY[this.level]) {
      return;
    }

    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      namespace: this.namespace,
      message,
      ...(this.correlationId ? { correlationId: this.correlationId } : {}),
      ...(data ? { data } : {}),
    };

    // Console output
    this._writeConsole(entry);

    // File output
    if (this.fileOutput) {
      this._writeFile(entry);
    }
  }

  private _writeConsole(entry: LogEntry): void {
    const levelTag = entry.level.toUpperCase().padEnd(5);
    const prefix = `[${entry.namespace}]`;
    const corrId = entry.correlationId ? ` (${entry.correlationId})` : '';

    let line: string;
    if (this.color) {
      const c = LEVEL_COLORS[entry.level] || '';
      line = `${c}${levelTag}${RESET} ${prefix}${corrId} ${entry.message}`;
    } else {
      line = `${levelTag} ${prefix}${corrId} ${entry.message}`;
    }

    if (entry.data && Object.keys(entry.data).length > 0) {
      line += ' ' + JSON.stringify(entry.data);
    }

    if (entry.level === 'error') {
      process.stderr.write(line + '\n');
    } else {
      process.stdout.write(line + '\n');
    }
  }

  private _writeFile(entry: LogEntry): void {
    if (!this.fileStream) {
      this._openFileStream();
    }
    if (this.fileStream) {
      this.fileStream.write(JSON.stringify(entry) + '\n');
    }
  }

  private _ensureLogDir(): void {
    try {
      if (!fs.existsSync(this.logDir)) {
        fs.mkdirSync(this.logDir, { recursive: true });
      }
    } catch {
      // Silently fall back -- file logging will be skipped
      this.fileOutput = false;
    }
  }

  private _openFileStream(): void {
    try {
      const date = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
      const logFile = path.join(this.logDir, `agent-core-${date}.jsonl`);
      this.fileStream = fs.createWriteStream(logFile, { flags: 'a' });
      this.fileStream.on('error', () => {
        this.fileOutput = false;
        this.fileStream = null;
      });
    } catch {
      this.fileOutput = false;
    }
  }
}

// ---------------------------------------------------------------------------
// Singleton default logger
// ---------------------------------------------------------------------------

let _defaultLogger: Logger | null = null;

/**
 * Get the default project-wide logger instance.
 * Call configureLogger() first to customize, otherwise uses defaults.
 */
export function getLogger(): Logger {
  if (!_defaultLogger) {
    _defaultLogger = new Logger('AgentCore');
  }
  return _defaultLogger;
}

/**
 * Configure the default logger. Must be called before getLogger() for settings to take effect.
 */
export function configureLogger(options: LoggerOptions & { namespace?: string }): Logger {
  _defaultLogger = new Logger(options.namespace ?? 'AgentCore', options);
  return _defaultLogger;
}
