/**
 * WorktreeService -- Manage git worktrees for task isolation.
 *
 * Provides create/remove/list/cleanup operations for git worktrees,
 * storing them under a configurable base directory (default: .agent-core/worktrees/).
 *
 * @module worktree/service
 */

import * as fs from 'fs';
import * as path from 'path';
import { execFile as execFileCb } from 'child_process';
import { promisify } from 'util';
import { getLogger } from '../logger';

const execFile = promisify(execFileCb);

function log() { return getLogger().child('Worktree'); }

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SLUG_MAX_LENGTH = 64;
const SLUG_PATTERN = /^[a-zA-Z0-9._\/-]+$/;
const MAX_BUFFER = 10 * 1024 * 1024; // 10 MB
const META_FILENAME = '.worktree-meta.json';
const DEFAULT_STALE_DAYS = 30;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface WorktreeInfo {
  name: string;
  path: string;
  branch: string;
  gitRoot: string;
  originalHeadCommit: string;
  createdAt: number;
}

export interface WorktreeChanges {
  files: number;
  commits: number;
}

// ---------------------------------------------------------------------------
// WorktreeService
// ---------------------------------------------------------------------------

export class WorktreeService {
  readonly gitRoot: string;
  readonly baseDir: string;

  constructor(gitRoot: string, baseDir?: string) {
    this.gitRoot = gitRoot;
    this.baseDir = baseDir ?? path.join(gitRoot, '.agent-core', 'worktrees');
  }

  // -----------------------------------------------------------------------
  // Static helpers
  // -----------------------------------------------------------------------

  static validateSlug(slug: string): void {
    if (!slug || slug.length === 0) {
      throw new Error('Slug must not be empty');
    }
    if (slug.length > SLUG_MAX_LENGTH) {
      throw new Error(`Slug must not exceed ${SLUG_MAX_LENGTH} characters`);
    }
    if (!SLUG_PATTERN.test(slug)) {
      throw new Error(`Slug contains invalid characters: ${slug}`);
    }
    if (slug.includes('..')) {
      throw new Error('Slug must not contain path traversal (..) sequences');
    }
    if (slug.startsWith('/')) {
      throw new Error('Slug must not have a leading slash');
    }
  }

  static branchName(slug: string): string {
    return `worktree-${slug.replace(/\//g, '+')}`;
  }

  getWorktreePath(slug: string): string {
    return path.join(this.baseDir, slug);
  }

  // -----------------------------------------------------------------------
  // Git helpers
  // -----------------------------------------------------------------------

  async git(args: string[], cwd?: string): Promise<string> {
    const { stdout } = await execFile('git', args, {
      cwd: cwd ?? this.gitRoot,
      maxBuffer: MAX_BUFFER,
    });
    return stdout;
  }

  async gitSafe(args: string[], cwd?: string): Promise<string | null> {
    try {
      return await this.git(args, cwd);
    } catch {
      return null;
    }
  }

  // -----------------------------------------------------------------------
  // Core operations
  // -----------------------------------------------------------------------

  async create(slug: string): Promise<WorktreeInfo> {
    WorktreeService.validateSlug(slug);

    const wtPath = this.getWorktreePath(slug);
    if (fs.existsSync(wtPath)) {
      throw new Error(`Worktree path already exists: ${wtPath}`);
    }

    // Capture HEAD before creating worktree
    const head = (await this.git(['rev-parse', 'HEAD'])).trim();

    const branch = WorktreeService.branchName(slug);

    // Ensure base directory exists
    fs.mkdirSync(this.baseDir, { recursive: true });

    // Create worktree with new branch
    await this.git(['worktree', 'add', '-b', branch, wtPath]);

    const info: WorktreeInfo = {
      name: slug,
      path: wtPath,
      branch,
      gitRoot: this.gitRoot,
      originalHeadCommit: head,
      createdAt: Date.now(),
    };

    // Write metadata, commit it so it doesn't appear as untracked,
    // then update originalHeadCommit to point AFTER the meta commit.
    fs.writeFileSync(
      path.join(wtPath, META_FILENAME),
      JSON.stringify(info, null, 2),
    );
    await this.git(['add', META_FILENAME], wtPath);
    await this.git(['commit', '-m', `worktree: initialize ${slug}`], wtPath);

    // Update originalHeadCommit to the worktree's HEAD (after meta commit)
    const wtHead = (await this.git(['rev-parse', 'HEAD'], wtPath)).trim();
    info.originalHeadCommit = wtHead;

    // Re-write and amend metadata with updated originalHeadCommit
    fs.writeFileSync(
      path.join(wtPath, META_FILENAME),
      JSON.stringify(info, null, 2),
    );
    await this.git(['add', META_FILENAME], wtPath);
    await this.git(['commit', '--amend', '--no-edit'], wtPath);

    // Final HEAD after amend
    info.originalHeadCommit = (await this.git(['rev-parse', 'HEAD'], wtPath)).trim();

    log().info(`Created worktree "${slug}" at ${wtPath}`);
    return info;
  }

  async remove(name: string, force?: boolean): Promise<void> {
    const wtPath = this.getWorktreePath(name);
    const branch = WorktreeService.branchName(name);

    try {
      const args = ['worktree', 'remove', wtPath];
      if (force) args.push('--force');
      await this.git(args);
    } catch (err) {
      if (force) {
        // Forceful fallback: rm -rf then prune
        if (fs.existsSync(wtPath)) {
          fs.rmSync(wtPath, { recursive: true, force: true });
        }
        await this.gitSafe(['worktree', 'prune']);
      } else {
        throw err;
      }
    }

    // Clean up branch
    await this.gitSafe(['branch', '-D', branch]);

    log().info(`Removed worktree "${name}"`);
  }

  async list(): Promise<WorktreeInfo[]> {
    if (!fs.existsSync(this.baseDir)) {
      return [];
    }

    const entries = fs.readdirSync(this.baseDir, { withFileTypes: true });
    const results: WorktreeInfo[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const metaPath = path.join(this.baseDir, entry.name, META_FILENAME);
      if (!fs.existsSync(metaPath)) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
        results.push(meta as WorktreeInfo);
      } catch {
        // Skip malformed metadata
      }
    }

    return results;
  }

  async countChanges(info: WorktreeInfo): Promise<WorktreeChanges | null> {
    // Fail-closed: return null on any error
    try {
      const statusOut = await this.git(
        ['-C', info.path, 'status', '--porcelain'],
        info.path,
      );
      const files = statusOut
        .split('\n')
        .filter(line => line.trim().length > 0)
        .length;

      const countOut = await this.git(
        ['-C', info.path, 'rev-list', '--count', `${info.originalHeadCommit}..HEAD`],
        info.path,
      );
      const commits = parseInt(countOut.trim(), 10) || 0;

      return { files, commits };
    } catch {
      return null;
    }
  }

  async cleanupStale(maxAgeDays?: number): Promise<string[]> {
    const maxAge = (maxAgeDays ?? DEFAULT_STALE_DAYS) * 24 * 60 * 60 * 1000;
    const now = Date.now();
    const removed: string[] = [];

    const worktrees = await this.list();
    for (const wt of worktrees) {
      // Only target agent- prefixed worktrees
      if (!wt.name.startsWith('agent-')) continue;
      if ((now - wt.createdAt) <= maxAge) continue;

      try {
        await this.remove(wt.name, true);
        removed.push(wt.name);
      } catch (err) {
        log().warn(`Failed to cleanup stale worktree "${wt.name}": ${err}`);
      }
    }

    return removed;
  }
}
