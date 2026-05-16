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
  /** Minimum level to output (applies to file; also applies to console unless consoleLevel is set). Default: 'info' */
  level?: LogLevel;
  /** Minimum level for console output. Default: same as level */
  consoleLevel?: LogLevel;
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
// Timezone Helpers
// ---------------------------------------------------------------------------

/**
 * Return an ISO-8601-style timestamp string in local time (UTC+8 for Asia/Shanghai).
 * Example: "2026-03-19T22:29:21.989+08:00"
 */
function localISOString(date: Date = new Date()): string {
  const offset = -date.getTimezoneOffset(); // minutes east of UTC
  const sign = offset >= 0 ? '+' : '-';
  const absOff = Math.abs(offset);
  const hh = String(Math.floor(absOff / 60)).padStart(2, '0');
  const mm = String(absOff % 60).padStart(2, '0');

  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `.${pad(date.getMilliseconds(), 3)}${sign}${hh}:${mm}`
  );
}

/**
 * Return local date string "YYYY-MM-DD" for log file naming.
 */
function localDateString(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// ---------------------------------------------------------------------------
// Logger Implementation
// ---------------------------------------------------------------------------

export class Logger {
  private level: LogLevel;
  private consoleLevel: LogLevel;
  private namespace: string;
  private fileOutput: boolean;
  private logDir: string;
  private color: boolean;
  private correlationId?: string;
  private fileStream: fs.WriteStream | null = null;
  private _parent: Logger | null = null;

  /** Buffer for log entries emitted before final configuration. */
  private _pendingBuffer: LogEntry[] | null = null;

  /** Effective console level: reads from parent if this is a child logger. */
  private get _effectiveConsoleLevel(): LogLevel {
    return this._parent ? this._parent._effectiveConsoleLevel : this.consoleLevel;
  }

  /** Effective file level: reads from parent if this is a child logger. */
  private get _effectiveLevel(): LogLevel {
    return this._parent ? this._parent._effectiveLevel : this.level;
  }

  constructor(namespace: string = 'AgentCore', options: LoggerOptions = {}) {
    this.namespace = namespace;
    this.level = options.level ?? (process.env.LOG_LEVEL as LogLevel) ?? 'info';
    this.consoleLevel = options.consoleLevel ?? (process.env.CONSOLE_LOG_LEVEL as LogLevel) ?? this.level;
    this.fileOutput = options.fileOutput ?? (process.env.NODE_ENV !== 'test');
    this.logDir = options.logDir ?? path.resolve(process.cwd(), 'logs');
    this.color = options.color ?? true;

    if (this.fileOutput) {
      this._ensureLogDir();
    }
  }

  /**
   * Enable buffered mode: log entries are stored in memory instead of
   * being written to console/file. Call reconfigure() to flush them
   * with the final log level settings.
   */
  enableBuffer(): void {
    this._pendingBuffer = [];
  }

  /**
   * Re-configure the logger with final settings and flush any buffered entries.
   * Entries below the new level thresholds are silently dropped.
   */
  reconfigure(options: LoggerOptions): void {
    this.level = options.level ?? this.level;
    this.consoleLevel = options.consoleLevel ?? this.consoleLevel;
    if (options.fileOutput !== undefined) this.fileOutput = options.fileOutput;
    if (options.logDir) {
      this.logDir = options.logDir;
      if (this.fileOutput) this._ensureLogDir();
    }
    if (options.color !== undefined) this.color = options.color;

    // Flush pending buffer with new settings
    if (this._pendingBuffer) {
      const pending = this._pendingBuffer;
      this._pendingBuffer = null;
      for (const entry of pending) {
        const levelPriority = LEVEL_PRIORITY[entry.level];
        const shouldConsole = levelPriority >= LEVEL_PRIORITY[this.consoleLevel];
        const shouldFile = this.fileOutput && levelPriority >= LEVEL_PRIORITY[this.level];
        if (shouldConsole) this._writeConsole(entry);
        if (shouldFile) this._writeFile(entry);
      }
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
      consoleLevel: this.consoleLevel,
      fileOutput: this.fileOutput,
      logDir: this.logDir,
      color: this.color,
    });
    child._parent = this;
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
    const entry: LogEntry = {
      timestamp: localISOString(),
      level,
      namespace: this.namespace,
      message,
      ...(this.correlationId ? { correlationId: this.correlationId } : {}),
      ...(data ? { data } : {}),
    };

    // If buffering, store and return
    if (this._pendingBuffer) {
      this._pendingBuffer.push(entry);
      return;
    }

    const levelPriority = LEVEL_PRIORITY[level];
    const shouldConsole = levelPriority >= LEVEL_PRIORITY[this._effectiveConsoleLevel];
    const shouldFile = this.fileOutput && levelPriority >= LEVEL_PRIORITY[this._effectiveLevel];

    if (!shouldConsole && !shouldFile) {
      return;
    }

    // Console output (respects consoleLevel)
    if (shouldConsole) {
      this._writeConsole(entry);
    }

    // File output (respects level)
    if (shouldFile) {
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
      const date = localDateString();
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
 * Configure the default logger. If a logger already exists (e.g. created by
 * early getLogger() calls from module-level code), reconfigure it in-place
 * so that existing child loggers also pick up the new settings.
 */
export function configureLogger(options: LoggerOptions & { namespace?: string }): Logger {
  if (_defaultLogger) {
    _defaultLogger.reconfigure(options);
  } else {
    _defaultLogger = new Logger(options.namespace ?? 'AgentCore', options);
  }
  return _defaultLogger;
}
