/**
 * CheckpointManager -- Save/restore snapshots of session state + file system state.
 *
 * Automatically creates checkpoints before file-modifying tool calls,
 * stores file snapshots and session state, and allows restoring to any
 * previous checkpoint for safe rollback.
 *
 * Design references:
 * - Gemini CLI: checkpointUtils.ts (processRestorableToolCalls, ToolCallData)
 * - Gemini CLI: gitService.ts (createFileSnapshot, restoreProjectFromSnapshot)
 * - Gemini CLI: restore.ts (performRestore)
 *
 * @module checkpoint
 */

import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { getLogger } from './logger';
import type { SessionSnapshot } from './session';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Default maximum number of checkpoints per session. */
const DEFAULT_MAX_CHECKPOINTS = 50;

/** Lazy logger accessor. */
function log() { return getLogger().child('Checkpoint'); }

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * A snapshot of a single file at checkpoint time.
 */
export interface FileCheckpoint {
  /** Absolute file path. */
  filePath: string;
  /** File content (UTF-8 string, or base64 for binary). null = file did not exist. */
  content: string | null;
  /** Whether the file existed on disk at checkpoint time. */
  exists: boolean;
  /** Whether the file is binary (content is base64-encoded). */
  isBinary: boolean;
}

/**
 * Full checkpoint record: file states + session state.
 */
export interface Checkpoint {
  /** Unique checkpoint ID (format: cp_<timestamp>_<counter>). */
  id: string;
  /** Session this checkpoint belongs to. */
  sessionId: string;
  /** Epoch milliseconds when the checkpoint was created. */
  createdAt: number;
  /** Human-readable label (e.g., "Before write_file: src/app.ts"). */
  label: string;
  /** Tool that triggered the checkpoint. */
  toolName: string;
  /** Tool arguments at checkpoint time. */
  toolArgs: Record<string, unknown>;
  /** Snapshotted file states. */
  files: FileCheckpoint[];
  /** Serialized session state. */
  session: SessionSnapshot;
}

/**
 * Options for creating a checkpoint.
 */
export interface CheckpointCreateOptions {
  /** Tool name that triggered the checkpoint. */
  toolName: string;
  /** Tool arguments. */
  toolArgs: Record<string, unknown>;
  /** File paths that the tool will modify. */
  filePaths: string[];
  /** Current session snapshot. */
  session: SessionSnapshot;
}

/**
 * Result of a checkpoint restore operation.
 */
export interface CheckpointRestoreResult {
  /** The restored session snapshot. */
  session: SessionSnapshot;
  /** Number of files restored. */
  filesRestored: number;
  /** Checkpoint ID that was restored. */
  checkpointId: string;
  /** Checkpoint label. */
  label: string;
}

/**
 * Configuration options for CheckpointManager.
 */
export interface CheckpointManagerOptions {
  /** Maximum number of checkpoints to keep. Oldest are pruned. Default: 50. */
  maxCheckpoints?: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Monotonically increasing counter for checkpoint IDs. */
let checkpointCounter = 0;

/**
 * Generate a unique checkpoint ID.
 */
function generateCheckpointId(): string {
  const ts = Date.now();
  const counter = String(++checkpointCounter).padStart(3, '0');
  return `cp_${ts}_${counter}`;
}

/**
 * Check if a buffer contains null bytes (binary heuristic).
 */
function isBinaryBuffer(buf: Buffer): boolean {
  const checkLen = Math.min(buf.length, 8192);
  for (let i = 0; i < checkLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

/**
 * Capture a file's current state as a FileCheckpoint.
 */
async function captureFileCheckpoint(filePath: string): Promise<FileCheckpoint> {
  try {
    const buf = await fsp.readFile(filePath);
    const binary = isBinaryBuffer(buf);
    return {
      filePath,
      content: binary ? buf.toString('base64') : buf.toString('utf-8'),
      exists: true,
      isBinary: binary,
    };
  } catch (err) {
    const error = err as NodeJS.ErrnoException;
    if (error.code === 'ENOENT') {
      return {
        filePath,
        content: null,
        exists: false,
        isBinary: false,
      };
    }
    // For other errors (permission, directory-as-file, etc.), log and treat as non-existent
    log().warn('Failed to capture file for checkpoint', { filePath, error: error.message });
    return {
      filePath,
      content: null,
      exists: false,
      isBinary: false,
    };
  }
}

/**
 * Generate a human-readable label for a checkpoint.
 */
function generateLabel(toolName: string, filePaths: string[]): string {
  if (filePaths.length === 0) {
    return `Before ${toolName}`;
  }
  if (filePaths.length === 1) {
    const basename = path.basename(filePaths[0]);
    return `Before ${toolName}: ${basename}`;
  }
  return `Before ${toolName}: ${filePaths.length} files`;
}

// ---------------------------------------------------------------------------
// CheckpointManager
// ---------------------------------------------------------------------------

/**
 * Manages checkpoint creation, listing, restoration, and cleanup.
 *
 * Checkpoints are stored as individual JSON files on disk under:
 *   `<baseDir>/<sessionId>/<checkpointId>.json`
 */
export class CheckpointManager {
  private readonly sessionId: string;
  private readonly baseDir: string;
  private readonly maxCheckpoints: number;

  constructor(
    sessionId: string,
    baseDir?: string,
    options?: CheckpointManagerOptions,
  ) {
    this.sessionId = sessionId;
    this.baseDir = baseDir ?? CheckpointManager.getDefaultDir();
    this.maxCheckpoints = options?.maxCheckpoints ?? DEFAULT_MAX_CHECKPOINTS;
  }

  // -----------------------------------------------------------------------
  // Static helpers
  // -----------------------------------------------------------------------

  /** Default directory for checkpoint storage: ~/.agent-core/checkpoints/ */
  static getDefaultDir(): string {
    return path.join(os.homedir(), '.agent-core', 'checkpoints');
  }

  // -----------------------------------------------------------------------
  // Session directory
  // -----------------------------------------------------------------------

  /** Get the checkpoint directory for this session. */
  private getSessionDir(): string {
    return path.join(this.baseDir, this.sessionId);
  }

  /** Ensure the session checkpoint directory exists. */
  private async ensureDir(): Promise<void> {
    fs.mkdirSync(this.getSessionDir(), { recursive: true });
  }

  // -----------------------------------------------------------------------
  // Create
  // -----------------------------------------------------------------------

  /**
   * Create a checkpoint before a file-modifying tool executes.
   *
   * Captures the current content of all specified files and the session state.
   * Persists the checkpoint to disk and prunes old checkpoints if needed.
   */
  async create(options: CheckpointCreateOptions): Promise<Checkpoint> {
    const { toolName, toolArgs, filePaths, session } = options;

    // Capture file states
    const files: FileCheckpoint[] = [];
    for (const filePath of filePaths) {
      const fileCheckpoint = await captureFileCheckpoint(filePath);
      files.push(fileCheckpoint);
    }

    const id = generateCheckpointId();
    const label = generateLabel(toolName, filePaths);

    const checkpoint: Checkpoint = {
      id,
      sessionId: this.sessionId,
      createdAt: Date.now(),
      label,
      toolName,
      toolArgs,
      files,
      session,
    };

    // Persist to disk
    await this.ensureDir();
    const filePath = path.join(this.getSessionDir(), `${id}.json`);
    const json = JSON.stringify(checkpoint, null, 2);

    try {
      fs.writeFileSync(filePath, json, 'utf-8');
      log().info('Checkpoint created', { id, label, fileCount: files.length });
    } catch (err) {
      const error = err as Error;
      log().warn('Failed to persist checkpoint', { id, error: error.message });
      // Still return the checkpoint even if disk write fails
    }

    // Prune if over limit
    await this.pruneOldCheckpoints();

    return checkpoint;
  }

  // -----------------------------------------------------------------------
  // List
  // -----------------------------------------------------------------------

  /**
   * List all checkpoints for this session, sorted most-recent-first.
   */
  async list(): Promise<Checkpoint[]> {
    const sessionDir = this.getSessionDir();

    if (!fs.existsSync(sessionDir)) {
      return [];
    }

    const files = fs.readdirSync(sessionDir).filter(f => f.endsWith('.json'));
    const checkpoints: Checkpoint[] = [];

    for (const file of files) {
      try {
        const filePath = path.join(sessionDir, file);
        const raw = fs.readFileSync(filePath, 'utf-8');
        const checkpoint = JSON.parse(raw) as Checkpoint;

        // Validate minimum required fields
        if (checkpoint.id && checkpoint.createdAt) {
          checkpoints.push(checkpoint);
        }
      } catch {
        // Skip malformed files
        log().warn('Skipping malformed checkpoint file', { file });
      }
    }

    // Sort by createdAt descending (most recent first)
    checkpoints.sort((a, b) => b.createdAt - a.createdAt);

    return checkpoints;
  }

  // -----------------------------------------------------------------------
  // Restore
  // -----------------------------------------------------------------------

  /**
   * Restore files and session state from a checkpoint.
   *
   * Writes each file back to its checkpoint state:
   * - If the file existed: write the original content back.
   * - If the file did not exist: delete it if it currently exists.
   *
   * Returns the saved session snapshot for the caller to resume.
   */
  async restore(checkpointId: string): Promise<CheckpointRestoreResult> {
    const filePath = path.join(this.getSessionDir(), `${checkpointId}.json`);

    if (!fs.existsSync(filePath)) {
      throw new Error(`Checkpoint "${checkpointId}" not found. Use list() to see available checkpoints.`);
    }

    let checkpoint: Checkpoint;
    try {
      const raw = fs.readFileSync(filePath, 'utf-8');
      checkpoint = JSON.parse(raw) as Checkpoint;
    } catch (err) {
      const wrapped = new Error(`Checkpoint "${checkpointId}" is corrupted or invalid: ${(err as Error).message}`);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (wrapped as any).cause = err;
      throw wrapped;
    }

    // Validate checkpoint structure
    if (!checkpoint.id || !checkpoint.files || !checkpoint.session) {
      throw new Error(`Checkpoint "${checkpointId}" is corrupted: missing required fields.`);
    }

    let filesRestored = 0;

    for (const fileEntry of checkpoint.files) {
      try {
        if (fileEntry.exists && fileEntry.content !== null) {
          // File existed at checkpoint time -- write content back
          fs.mkdirSync(path.dirname(fileEntry.filePath), { recursive: true });
          if (fileEntry.isBinary) {
            // Binary content stored as base64
            fs.writeFileSync(fileEntry.filePath, Buffer.from(fileEntry.content, 'base64'));
          } else {
            fs.writeFileSync(fileEntry.filePath, fileEntry.content, 'utf-8');
          }
          filesRestored++;
        } else {
          // File did not exist at checkpoint time -- delete if it exists now
          if (fs.existsSync(fileEntry.filePath)) {
            fs.unlinkSync(fileEntry.filePath);
            filesRestored++;
          }
        }
      } catch (err) {
        const error = err as Error;
        log().error('Failed to restore file', {
          filePath: fileEntry.filePath,
          error: error.message,
        });
        const wrapped = new Error(
          `Failed to restore file "${fileEntry.filePath}": ${error.message}`,
        );
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (wrapped as any).cause = err;
        throw wrapped;
      }
    }

    log().info('Checkpoint restored', {
      checkpointId,
      label: checkpoint.label,
      filesRestored,
    });

    return {
      session: checkpoint.session,
      filesRestored,
      checkpointId: checkpoint.id,
      label: checkpoint.label,
    };
  }

  // -----------------------------------------------------------------------
  // Delete
  // -----------------------------------------------------------------------

  /**
   * Delete a specific checkpoint.
   */
  async delete(checkpointId: string): Promise<void> {
    const filePath = path.join(this.getSessionDir(), `${checkpointId}.json`);

    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        log().info('Checkpoint deleted', { checkpointId });
      }
    } catch (err) {
      const error = err as Error;
      log().warn('Failed to delete checkpoint', { checkpointId, error: error.message });
    }
  }

  // -----------------------------------------------------------------------
  // Clear
  // -----------------------------------------------------------------------

  /**
   * Remove all checkpoints for this session.
   */
  async clear(): Promise<void> {
    const sessionDir = this.getSessionDir();

    if (!fs.existsSync(sessionDir)) {
      return;
    }

    try {
      fs.rmSync(sessionDir, { recursive: true, force: true });
      log().info('All checkpoints cleared', { sessionId: this.sessionId });
    } catch (err) {
      const error = err as Error;
      log().warn('Failed to clear checkpoints', { sessionId: this.sessionId, error: error.message });
    }
  }

  // -----------------------------------------------------------------------
  // Internal: pruning
  // -----------------------------------------------------------------------

  /**
   * Prune oldest checkpoints when count exceeds maxCheckpoints.
   */
  private async pruneOldCheckpoints(): Promise<void> {
    const checkpoints = await this.list();

    if (checkpoints.length <= this.maxCheckpoints) {
      return;
    }

    // Checkpoints are sorted most-recent-first, so prune from the end
    const toRemove = checkpoints.slice(this.maxCheckpoints);
    for (const cp of toRemove) {
      await this.delete(cp.id);
      log().debug('Pruned old checkpoint', { id: cp.id, label: cp.label });
    }
  }
}
