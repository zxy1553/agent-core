/**
 * CheckpointManager -- Save/restore snapshots of session state + file system state.
 *
 * Uses a **shadow Git repository** to efficiently store file snapshots as Git
 * commits. Only checkpoint metadata (session state, labels, tool info) is stored
 * as JSON files. File content is managed entirely by Git, which provides:
 * - Incremental storage (only diffs, not full copies)
 * - Compression via packfiles
 * - Atomic snapshots of the entire working tree
 *
 * Design references:
 * - Gemini CLI: gitService.ts (shadow Git with simple-git)
 * - OpenCode: snapshot/index.ts (shadow Git with raw git commands)
 *
 * @module checkpoint
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFile as execFileCb } from 'child_process';
import { promisify } from 'util';
import { getLogger } from './logger';
import type { SessionSnapshot } from './session';

const execFile = promisify(execFileCb);

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_MAX_CHECKPOINTS = 50;

function log() { return getLogger().child('Checkpoint'); }

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Checkpoint metadata stored as JSON (no file content -- that lives in Git).
 */
export interface Checkpoint {
  /** Unique checkpoint ID (format: cp_<timestamp>_<counter>). */
  id: string;
  /** Session this checkpoint belongs to. */
  sessionId: string;
  /** Epoch milliseconds when the checkpoint was created. */
  createdAt: number;
  /** Human-readable label (e.g., "Before write_file: app.ts"). */
  label: string;
  /** Tool that triggered the checkpoint. */
  toolName: string;
  /** Tool arguments at checkpoint time. */
  toolArgs: Record<string, unknown>;
  /** Git commit hash in the shadow repository. */
  commitHash: string;
  /** List of file paths that were tracked in this checkpoint. */
  trackedPaths: string[];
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
  /** Project root / working tree directory. Default: process.cwd(). */
  projectRoot?: string;
}

// ---------------------------------------------------------------------------
// Kept for backward compatibility with index.ts exports
// ---------------------------------------------------------------------------

/** @deprecated Shadow Git no longer stores individual file content. */
export interface FileCheckpoint {
  filePath: string;
  content: string | null;
  exists: boolean;
  isBinary: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let checkpointCounter = 0;

function generateCheckpointId(): string {
  const ts = Date.now();
  const counter = String(++checkpointCounter).padStart(3, '0');
  return `cp_${ts}_${counter}`;
}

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
// ShadowGitService -- manages the shadow Git repository
// ---------------------------------------------------------------------------

/**
 * A lightweight service that manages a shadow Git repository for file snapshots.
 *
 * The shadow repo uses GIT_DIR / GIT_WORK_TREE environment variables to operate
 * on the user's project files without interfering with the user's own Git repo.
 *
 * Reference: Gemini CLI gitService.ts, OpenCode snapshot/index.ts
 */
export class ShadowGitService {
  /** The user's project root (working tree). */
  private readonly projectRoot: string;
  /** Path to the shadow .git directory. */
  private readonly gitDir: string;
  /** Whether the shadow repo has been initialized. */
  private initialized = false;

  constructor(projectRoot: string, shadowRepoDir: string) {
    this.projectRoot = path.resolve(projectRoot);
    this.gitDir = path.join(shadowRepoDir, '.git');
  }

  /** Verify that git is available on the system. */
  static async verifyGitAvailability(): Promise<boolean> {
    try {
      await execFile('git', ['--version']);
      return true;
    } catch {
      return false;
    }
  }

  /** Environment variables for running git commands against the shadow repo. */
  private gitEnv(): Record<string, string> {
    return {
      ...process.env as Record<string, string>,
      GIT_DIR: this.gitDir,
      GIT_WORK_TREE: this.projectRoot,
      // Prevent inheriting user's global git config (gpgsign, hooks, etc.)
      GIT_CONFIG_GLOBAL: path.join(path.dirname(this.gitDir), '.gitconfig'),
      GIT_CONFIG_SYSTEM: path.join(path.dirname(this.gitDir), '.gitconfig_system_empty'),
    };
  }

  /** Run a git command in the shadow repo context. */
  private async git(args: string[]): Promise<string> {
    const { stdout } = await execFile('git', args, {
      cwd: this.projectRoot,
      env: this.gitEnv(),
      maxBuffer: 50 * 1024 * 1024, // 50MB buffer for large repos
    });
    return stdout.trim();
  }

  /**
   * Initialize the shadow Git repository.
   *
   * Creates the shadow .git dir, writes a minimal gitconfig (no gpgsign, no hooks),
   * copies the user's .gitignore to the shadow repo, and creates an initial empty commit.
   */
  async initialize(): Promise<void> {
    if (this.initialized) return;

    const shadowRepoDir = path.dirname(this.gitDir);
    fs.mkdirSync(shadowRepoDir, { recursive: true });

    // Write a minimal gitconfig to avoid inheriting user settings
    const gitConfigPath = path.join(shadowRepoDir, '.gitconfig');
    const gitConfigContent =
      '[user]\n  name = agent-core\n  email = agent-core@local\n[commit]\n  gpgsign = false\n[core]\n  autocrlf = false\n  longpaths = true\n  symlinks = true\n  fsmonitor = false\n';
    fs.writeFileSync(gitConfigPath, gitConfigContent, 'utf-8');

    // Write empty system config
    const systemConfigPath = path.join(shadowRepoDir, '.gitconfig_system_empty');
    fs.writeFileSync(systemConfigPath, '', 'utf-8');

    // Check if already initialized
    let isRepo: boolean;
    try {
      await this.git(['rev-parse', '--is-inside-work-tree']);
      isRepo = true;
    } catch {
      isRepo = false;
    }

    if (!isRepo) {
      // Initialize with an initial empty commit
      await this.git(['init', '--initial-branch=main']);
      await this.git(['commit', '--allow-empty', '-m', 'Initial checkpoint commit']);
      log().info('Shadow Git repository initialized', { gitDir: this.gitDir });
    }

    // Sync .gitignore from user's project
    await this.syncGitignore();

    this.initialized = true;
  }

  /**
   * Copy the user's .gitignore into the shadow repo so that the same
   * files are excluded from checkpoint snapshots.
   */
  private async syncGitignore(): Promise<void> {
    const userGitIgnorePath = path.join(this.projectRoot, '.gitignore');
    const shadowGitIgnorePath = path.join(path.dirname(this.gitDir), '.gitignore');

    let content = '';
    try {
      content = fs.readFileSync(userGitIgnorePath, 'utf-8');
    } catch {
      // No .gitignore in user project -- that's fine
    }

    fs.writeFileSync(shadowGitIgnorePath, content, 'utf-8');
  }

  /**
   * Create a snapshot of the current working tree state.
   *
   * Stages all files (git add .) and commits. If nothing changed since the
   * last commit, returns the current HEAD hash without creating a new commit.
   *
   * @returns The commit hash of the snapshot.
   */
  async createSnapshot(message: string): Promise<string> {
    await this.initialize();
    await this.syncGitignore();

    // Stage everything
    await this.git(['add', '.']);

    // Check if there are changes to commit
    let hasChanges: boolean;
    try {
      await this.git(['diff', '--cached', '--quiet']);
      // If diff --cached --quiet exits without error, there are no staged changes
      hasChanges = false;
    } catch {
      // Non-zero exit = there are staged changes
      hasChanges = true;
    }

    if (!hasChanges) {
      // No changes -- return current HEAD
      return await this.getCurrentCommitHash();
    }

    // Commit the snapshot
    await this.git(['commit', '-m', message, '--no-verify']);
    return await this.getCurrentCommitHash();
  }

  /** Get the current HEAD commit hash. */
  async getCurrentCommitHash(): Promise<string> {
    return await this.git(['rev-parse', 'HEAD']);
  }

  /**
   * Restore the working tree to the state at a given commit hash.
   *
   * Strategy:
   * 1. Reset HEAD to the target commit (moves index to match that commit)
   * 2. Checkout all files from that commit into the working tree
   * 3. Clean untracked files (files that exist in working tree but not in target)
   *
   * This handles all cases:
   * - Modified files: restored to original content
   * - Deleted files: recreated from the commit
   * - Added files: removed (they become untracked after reset, then cleaned)
   */
  async restoreFromSnapshot(commitHash: string): Promise<void> {
    await this.initialize();

    // 1. Reset HEAD and index to the target commit.
    //    This makes the index match the target commit exactly.
    //    Files added in later commits become "untracked" in the index.
    await this.git(['reset', commitHash]);

    // 2. Checkout all files from the target commit to restore working tree.
    //    This handles modified files and recreates deleted files.
    await this.git(['checkout', commitHash, '--', '.']);

    // 3. Remove untracked files -- these are files that were added after
    //    the target commit and are now not in the index after reset.
    await this.git(['clean', '-fd']);
  }

  /**
   * Get the list of changed files between a commit and the current working tree.
   */
  async getChangedFiles(commitHash: string): Promise<string[]> {
    try {
      await this.git(['add', '.']);
      const output = await this.git([
        'diff', '--name-only', commitHash, '--', '.',
      ]);
      return output.split('\n').filter(Boolean).map(f => path.join(this.projectRoot, f));
    } catch {
      return [];
    }
  }

  /** Check if the shadow repo is initialized. */
  isInitialized(): boolean {
    return this.initialized;
  }
}

// ---------------------------------------------------------------------------
// CheckpointManager
// ---------------------------------------------------------------------------

/**
 * Manages checkpoint creation, listing, restoration, and cleanup.
 *
 * File snapshots are stored in a shadow Git repository (incremental, compressed).
 * Checkpoint metadata (session, labels, tool info) is stored as JSON files under:
 *   `<baseDir>/<sessionId>/<checkpointId>.json`
 */
export class CheckpointManager {
  private readonly sessionId: string;
  private readonly baseDir: string;
  private readonly maxCheckpoints: number;
  private readonly projectRoot: string;
  private shadowGit: ShadowGitService | null = null;
  private initPromise: Promise<void> | null = null;

  constructor(
    sessionId: string,
    baseDir?: string,
    options?: CheckpointManagerOptions,
  ) {
    this.sessionId = sessionId;
    this.baseDir = baseDir ?? CheckpointManager.getDefaultDir();
    this.maxCheckpoints = options?.maxCheckpoints ?? DEFAULT_MAX_CHECKPOINTS;
    this.projectRoot = options?.projectRoot ?? process.cwd();
  }

  // -----------------------------------------------------------------------
  // Static helpers
  // -----------------------------------------------------------------------

  static getDefaultDir(): string {
    return path.join(os.homedir(), '.agent-core', 'checkpoints');
  }

  // -----------------------------------------------------------------------
  // Shadow Git lifecycle
  // -----------------------------------------------------------------------

  /** Get or create the ShadowGitService for this session. */
  private async getShadowGit(): Promise<ShadowGitService> {
    if (this.shadowGit) return this.shadowGit;

    // Ensure only one initialization runs
    if (!this.initPromise) {
      this.initPromise = this.initShadowGit();
    }
    await this.initPromise;
    return this.shadowGit!;
  }

  private async initShadowGit(): Promise<void> {
    const shadowRepoDir = path.join(this.baseDir, this.sessionId, '_shadow');
    this.shadowGit = new ShadowGitService(this.projectRoot, shadowRepoDir);
    await this.shadowGit.initialize();
  }

  // -----------------------------------------------------------------------
  // Session directory (for metadata JSON files)
  // -----------------------------------------------------------------------

  private getSessionDir(): string {
    return path.join(this.baseDir, this.sessionId);
  }

  private ensureDir(): void {
    fs.mkdirSync(this.getSessionDir(), { recursive: true });
  }

  // -----------------------------------------------------------------------
  // Create
  // -----------------------------------------------------------------------

  /**
   * Create a checkpoint before a file-modifying tool executes.
   *
   * Creates a Git commit in the shadow repository to snapshot all tracked files,
   * then stores checkpoint metadata (session state, label, commit hash) as JSON.
   */
  async create(options: CheckpointCreateOptions): Promise<Checkpoint> {
    const { toolName, toolArgs, filePaths, session } = options;

    const id = generateCheckpointId();
    const label = generateLabel(toolName, filePaths);

    // Create a git snapshot in the shadow repository
    const shadowGit = await this.getShadowGit();
    const commitHash = await shadowGit.createSnapshot(`Checkpoint ${id}: ${label}`);

    const checkpoint: Checkpoint = {
      id,
      sessionId: this.sessionId,
      createdAt: Date.now(),
      label,
      toolName,
      toolArgs,
      commitHash,
      trackedPaths: filePaths,
      session,
    };

    // Persist metadata to disk
    this.ensureDir();
    const metaPath = path.join(this.getSessionDir(), `${id}.json`);
    const json = JSON.stringify(checkpoint, null, 2);

    try {
      fs.writeFileSync(metaPath, json, 'utf-8');
      log().info('Checkpoint created (shadow git)', {
        id, label, commitHash, fileCount: filePaths.length,
      });
    } catch (err) {
      const error = err as Error;
      log().warn('Failed to persist checkpoint metadata', { id, error: error.message });
    }

    await this.pruneOldCheckpoints();

    return checkpoint;
  }

  // -----------------------------------------------------------------------
  // List
  // -----------------------------------------------------------------------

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

        if (checkpoint.id && checkpoint.createdAt) {
          checkpoints.push(checkpoint);
        }
      } catch {
        log().warn('Skipping malformed checkpoint file', { file });
      }
    }

    checkpoints.sort((a, b) => b.createdAt - a.createdAt);
    return checkpoints;
  }

  // -----------------------------------------------------------------------
  // Restore
  // -----------------------------------------------------------------------

  /**
   * Restore files from a checkpoint using the shadow Git repository.
   *
   * Uses `git restore --source <commitHash> .` to efficiently restore all
   * tracked files to their checkpoint state, then returns the saved session
   * snapshot for the caller to resume.
   */
  async restore(checkpointId: string): Promise<CheckpointRestoreResult> {
    const metaPath = path.join(this.getSessionDir(), `${checkpointId}.json`);

    if (!fs.existsSync(metaPath)) {
      throw new Error(
        `Checkpoint "${checkpointId}" not found. Use list() to see available checkpoints.`,
      );
    }

    let checkpoint: Checkpoint;
    try {
      const raw = fs.readFileSync(metaPath, 'utf-8');
      checkpoint = JSON.parse(raw) as Checkpoint;
    } catch (err) {
      const wrapped = new Error(
        `Checkpoint "${checkpointId}" is corrupted or invalid: ${(err as Error).message}`,
      );
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (wrapped as any).cause = err;
      throw wrapped;
    }

    if (!checkpoint.id || !checkpoint.commitHash || !checkpoint.session) {
      throw new Error(
        `Checkpoint "${checkpointId}" is corrupted: missing required fields.`,
      );
    }

    // Restore files via shadow Git
    const shadowGit = await this.getShadowGit();

    // Get the list of changed files before restore (for reporting)
    const changedFiles = await shadowGit.getChangedFiles(checkpoint.commitHash);
    const filesRestored = changedFiles.length;

    // Perform the restore
    await shadowGit.restoreFromSnapshot(checkpoint.commitHash);

    log().info('Checkpoint restored (shadow git)', {
      checkpointId,
      label: checkpoint.label,
      commitHash: checkpoint.commitHash,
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

  async delete(checkpointId: string): Promise<void> {
    const metaPath = path.join(this.getSessionDir(), `${checkpointId}.json`);

    try {
      if (fs.existsSync(metaPath)) {
        fs.unlinkSync(metaPath);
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
      log().warn('Failed to clear checkpoints', {
        sessionId: this.sessionId,
        error: error.message,
      });
    }

    // Reset shadow git reference so it gets re-initialized on next use
    this.shadowGit = null;
    this.initPromise = null;
  }

  // -----------------------------------------------------------------------
  // Internal: pruning
  // -----------------------------------------------------------------------

  private async pruneOldCheckpoints(): Promise<void> {
    const checkpoints = await this.list();

    if (checkpoints.length <= this.maxCheckpoints) {
      return;
    }

    const toRemove = checkpoints.slice(this.maxCheckpoints);
    for (const cp of toRemove) {
      await this.delete(cp.id);
      log().debug('Pruned old checkpoint', { id: cp.id, label: cp.label });
    }
  }
}
