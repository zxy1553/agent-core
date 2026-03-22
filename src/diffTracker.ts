/**
 * TurnDiffTracker -- Track file changes during each agent turn.
 *
 * Maintains before/after snapshots of files modified by tool calls,
 * produces unified diffs, and reports which files changed.
 *
 * Design reference: Codex turn_diff_tracker.rs (simplified for TypeScript)
 *
 * @module diffTracker
 */

import * as fs from 'fs/promises';
import * as crypto from 'crypto';
import { createTwoFilesPatch } from 'diff';
import { getLogger } from './logger';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Sentinel hash for non-existent files (64 hex zeros). */
export const ZERO_HASH = '0'.repeat(64);

/** Tool names that are known to mutate files. */
const FILE_MUTATING_TOOLS = new Set([
  'write_file',
  'edit_file',
  'delete_file',
  'apply_patch',
]);

/** Lazy logger accessor. */
function log() { return getLogger().child('DiffTracker'); }

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * A snapshot of a single file at a point in time.
 */
export interface FileSnapshot {
  /** Absolute file path. */
  filePath: string;
  /** SHA-256 hex hash of file content, or ZERO_HASH if file does not exist. */
  contentHash: string;
  /** Raw file content (string for text, null for non-existent or binary). */
  content: string | null;
  /** Whether the file exists on disk. */
  exists: boolean;
  /** Whether the content is binary (contains null bytes). */
  isBinary: boolean;
}

/**
 * Describes the change to a single file within one turn.
 */
export interface FileDiff {
  /** Absolute file path. */
  filePath: string;
  /** Type of change detected. */
  changeType: 'created' | 'modified' | 'deleted' | 'unchanged';
  /** SHA-256 hash before the change. */
  beforeHash: string;
  /** SHA-256 hash after the change. */
  afterHash: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Compute SHA-256 hex hash of a buffer.
 */
function sha256(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * Check if a buffer is likely binary (contains null bytes).
 */
function isBinaryBuffer(buf: Buffer): boolean {
  // Check the first 8KB for null bytes (common heuristic)
  const checkLen = Math.min(buf.length, 8192);
  for (let i = 0; i < checkLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

/**
 * Read a file from disk and create a snapshot.
 * Returns a snapshot with exists=false if the file doesn't exist.
 */
async function captureSnapshot(filePath: string): Promise<FileSnapshot> {
  try {
    const buf = await fs.readFile(filePath);
    const contentHash = sha256(buf);
    const binary = isBinaryBuffer(buf);
    return {
      filePath,
      contentHash,
      content: binary ? null : buf.toString('utf-8'),
      exists: true,
      isBinary: binary,
    };
  } catch (err) {
    const error = err as NodeJS.ErrnoException;
    if (error.code === 'ENOENT') {
      return {
        filePath,
        contentHash: ZERO_HASH,
        content: null,
        exists: false,
        isBinary: false,
      };
    }
    // For other errors (permission, etc.), treat as non-existent with a warning
    log().warn('Failed to snapshot file', { filePath, error: error.message });
    return {
      filePath,
      contentHash: ZERO_HASH,
      content: null,
      exists: false,
      isBinary: false,
    };
  }
}

// ---------------------------------------------------------------------------
// TurnDiffTracker
// ---------------------------------------------------------------------------

/**
 * Tracks file changes within a single agent turn.
 *
 * Usage:
 * 1. Before a file-mutating tool runs: `await tracker.snapshotBefore(path)`
 * 2. After the tool runs: `await tracker.snapshotAfter(path)`
 * 3. At end of turn: `tracker.getUnifiedDiff()` / `tracker.getChangedFiles()`
 * 4. Before next turn: `tracker.reset()`
 */
export class TurnDiffTracker {
  /** Baseline snapshots (before mutation). Keyed by absolute file path. */
  private _before: Map<string, FileSnapshot> = new Map();

  /** After-mutation snapshots. Keyed by absolute file path. */
  private _after: Map<string, FileSnapshot> = new Map();

  // -----------------------------------------------------------------------
  // Snapshot API
  // -----------------------------------------------------------------------

  /**
   * Snapshot a file's current state as the "before" baseline.
   *
   * Idempotent: if a baseline already exists for this path, the call is a no-op.
   * This preserves the original state even if the file is modified between calls.
   */
  async snapshotBefore(filePath: string): Promise<void> {
    if (this._before.has(filePath)) {
      log().debug('snapshotBefore skipped (idempotent)', { filePath });
      return;
    }
    const snapshot = await captureSnapshot(filePath);
    this._before.set(filePath, snapshot);
    log().debug('snapshotBefore captured', {
      filePath,
      exists: snapshot.exists,
      hash: snapshot.contentHash.substring(0, 12),
    });
  }

  /**
   * Snapshot a file's current state as the "after" state.
   *
   * Only records if a "before" snapshot exists for this path (otherwise no-op).
   */
  async snapshotAfter(filePath: string): Promise<void> {
    if (!this._before.has(filePath)) {
      log().debug('snapshotAfter skipped (no baseline)', { filePath });
      return;
    }
    const snapshot = await captureSnapshot(filePath);
    this._after.set(filePath, snapshot);
    log().debug('snapshotAfter captured', {
      filePath,
      exists: snapshot.exists,
      hash: snapshot.contentHash.substring(0, 12),
    });
  }

  // -----------------------------------------------------------------------
  // Diff API
  // -----------------------------------------------------------------------

  /**
   * Get the diff summary for all tracked files.
   *
   * Returns a FileDiff for every file that has both before and after snapshots.
   */
  getDiff(): FileDiff[] {
    const diffs: FileDiff[] = [];

    for (const [filePath, before] of this._before) {
      const after = this._after.get(filePath);
      if (!after) continue; // No after snapshot yet

      let changeType: FileDiff['changeType'];
      if (!before.exists && after.exists) {
        changeType = 'created';
      } else if (before.exists && !after.exists) {
        changeType = 'deleted';
      } else if (before.contentHash !== after.contentHash) {
        changeType = 'modified';
      } else {
        changeType = 'unchanged';
      }

      diffs.push({
        filePath,
        changeType,
        beforeHash: before.contentHash,
        afterHash: after.contentHash,
      });
    }

    return diffs;
  }

  /**
   * Get a list of file paths that actually changed (content hash differs or
   * file was created/deleted).
   */
  getChangedFiles(): string[] {
    return this.getDiff()
      .filter((d) => d.changeType !== 'unchanged')
      .map((d) => d.filePath);
  }

  /**
   * Returns true if any tracked file was modified, created, or deleted.
   */
  hasChanges(): boolean {
    return this.getChangedFiles().length > 0;
  }

  /**
   * Produce a unified diff string covering all changed files.
   *
   * Returns null if no changes exist.
   */
  getUnifiedDiff(): string | null {
    const diffs = this.getDiff().filter((d) => d.changeType !== 'unchanged');
    if (diffs.length === 0) return null;

    const parts: string[] = [];

    for (const diff of diffs) {
      const before = this._before.get(diff.filePath)!;
      const after = this._after.get(diff.filePath)!;

      // Check if either side is binary
      if (before.isBinary || after.isBinary) {
        parts.push(
          `diff --git a/${diff.filePath} b/${diff.filePath}\n` +
          `index ${diff.beforeHash.substring(0, 7)}..${diff.afterHash.substring(0, 7)}\n` +
          `Binary files differ\n`
        );
        continue;
      }

      const oldContent = before.content ?? '';
      const newContent = after.content ?? '';
      const oldHeader = before.exists ? `a/${diff.filePath}` : '/dev/null';
      const newHeader = after.exists ? `b/${diff.filePath}` : '/dev/null';

      const patch = createTwoFilesPatch(
        oldHeader,
        newHeader,
        oldContent,
        newContent,
        '', // old header annotation
        '', // new header annotation
        { context: 3 },
      );

      parts.push(patch);
    }

    const result = parts.join('\n');
    return result.trim().length > 0 ? result : null;
  }

  // -----------------------------------------------------------------------
  // Lifecycle
  // -----------------------------------------------------------------------

  /**
   * Clear all snapshots. Call at the start of each new turn.
   */
  reset(): void {
    this._before.clear();
    this._after.clear();
    log().debug('TurnDiffTracker reset');
  }

  // -----------------------------------------------------------------------
  // Static helpers
  // -----------------------------------------------------------------------

  /**
   * Extract file paths that a tool is likely to mutate, based on tool name
   * and arguments.
   *
   * Returns an empty array for tools that don't mutate files or where
   * paths cannot be determined (e.g. execute_command).
   */
  static extractFilePaths(
    toolName: string,
    args: Record<string, unknown>,
  ): string[] {
    if (!FILE_MUTATING_TOOLS.has(toolName)) {
      return [];
    }

    switch (toolName) {
      case 'write_file':
      case 'edit_file':
      case 'delete_file': {
        const filePath = args.file_path;
        if (typeof filePath === 'string' && filePath.length > 0) {
          return [filePath];
        }
        return [];
      }
      case 'apply_patch': {
        // Extract file paths from patch content
        // Patches contain lines like "--- a/path/to/file" and "+++ b/path/to/file"
        const patchContent = args.patch;
        if (typeof patchContent !== 'string') return [];
        const paths = new Set<string>();
        const lines = patchContent.split('\n');
        for (const line of lines) {
          // Match unified diff headers: --- a/path or +++ b/path
          const match = line.match(/^(?:---|\+\+\+)\s+(?:[ab]\/)?(.+)$/);
          if (match && match[1] && match[1] !== '/dev/null') {
            paths.add(match[1]);
          }
        }
        return [...paths];
      }
      default:
        return [];
    }
  }
}
