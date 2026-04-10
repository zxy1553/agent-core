/**
 * Tests for WorktreeService and WorktreeSession (Feature #26)
 *
 * Tests slug validation, branch naming, worktree CRUD operations,
 * change counting, stale cleanup, and session state management.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFile as execFileCb, execFileSync } from 'child_process';
import { promisify } from 'util';
import { WorktreeService } from '../worktree/service';
import type { WorktreeInfo } from '../worktree/service';
import {
  getCurrentWorktreeSession,
  setCurrentWorktreeSession,
  isInWorktree,
} from '../worktree/session';

const execFile = promisify(execFileCb);

// ---------------------------------------------------------------------------
// Git availability check
// ---------------------------------------------------------------------------

let gitAvailable = false;
try {
  execFileSync('git', ['--version']);
  gitAvailable = true;
} catch {
  // git not available
}

const describeIfGit = gitAvailable ? describe : describe.skip;

// ---------------------------------------------------------------------------
// Slug Validation Tests (pure, no git)
// ---------------------------------------------------------------------------

describe('WorktreeService.validateSlug', () => {
  it('accepts valid simple slugs', () => {
    expect(() => WorktreeService.validateSlug('my-feature')).not.toThrow();
    expect(() => WorktreeService.validateSlug('fix_123')).not.toThrow();
    expect(() => WorktreeService.validateSlug('v1.0.0')).not.toThrow();
    expect(() => WorktreeService.validateSlug('a')).not.toThrow();
  });

  it('accepts slugs with slashes', () => {
    expect(() => WorktreeService.validateSlug('feat/login')).not.toThrow();
  });

  it('rejects empty slug', () => {
    expect(() => WorktreeService.validateSlug('')).toThrow(/empty/i);
  });

  it('rejects slug longer than 64 chars', () => {
    const long = 'a'.repeat(65);
    expect(() => WorktreeService.validateSlug(long)).toThrow(/64/);
  });

  it('rejects invalid characters', () => {
    expect(() => WorktreeService.validateSlug('has space')).toThrow(/invalid/i);
    expect(() => WorktreeService.validateSlug('has@at')).toThrow(/invalid/i);
    expect(() => WorktreeService.validateSlug('has!bang')).toThrow(/invalid/i);
  });

  it('rejects path traversal (..) sequences', () => {
    expect(() => WorktreeService.validateSlug('foo/../bar')).toThrow(/traversal|denied|\.\./i);
  });

  it('rejects leading slash', () => {
    expect(() => WorktreeService.validateSlug('/leading')).toThrow(/leading/i);
  });
});

// ---------------------------------------------------------------------------
// Branch Naming Tests (pure, no git)
// ---------------------------------------------------------------------------

describe('WorktreeService.branchName', () => {
  it('prefixes with worktree-', () => {
    expect(WorktreeService.branchName('my-feature')).toBe('worktree-my-feature');
  });

  it('replaces slashes with +', () => {
    expect(WorktreeService.branchName('feat/login')).toBe('worktree-feat+login');
  });

  it('handles multiple slashes', () => {
    expect(WorktreeService.branchName('a/b/c')).toBe('worktree-a+b+c');
  });
});

// ---------------------------------------------------------------------------
// WorktreeSession Tests (pure, no git)
// ---------------------------------------------------------------------------

describe('WorktreeSession', () => {
  afterEach(() => {
    setCurrentWorktreeSession(null);
  });

  it('returns null initially', () => {
    expect(getCurrentWorktreeSession()).toBeNull();
  });

  it('returns false from isInWorktree initially', () => {
    expect(isInWorktree()).toBe(false);
  });

  it('set/get roundtrips', () => {
    const state = {
      info: {
        name: 'test',
        path: '/tmp/test',
        branch: 'worktree-test',
        gitRoot: '/repo',
        originalHeadCommit: 'abc123',
        createdAt: Date.now(),
      },
      sessionId: 'sess-1',
      originalCwd: '/home/user',
      enteredAt: Date.now(),
    };
    setCurrentWorktreeSession(state);
    expect(getCurrentWorktreeSession()).toBe(state);
    expect(isInWorktree()).toBe(true);
  });

  it('clears session when set to null', () => {
    setCurrentWorktreeSession({
      info: {
        name: 'x',
        path: '/tmp/x',
        branch: 'worktree-x',
        gitRoot: '/repo',
        originalHeadCommit: 'abc',
        createdAt: Date.now(),
      },
      sessionId: 's',
      originalCwd: '/home',
      enteredAt: Date.now(),
    });
    setCurrentWorktreeSession(null);
    expect(getCurrentWorktreeSession()).toBeNull();
    expect(isInWorktree()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Integration Tests (require git)
// ---------------------------------------------------------------------------

describeIfGit('WorktreeService integration', () => {
  let tmpDir: string;
  let service: WorktreeService;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-test-'));
    await execFile('git', ['init', '--initial-branch=main'], { cwd: tmpDir });
    await execFile('git', ['config', 'user.email', 'test@test.com'], { cwd: tmpDir });
    await execFile('git', ['config', 'user.name', 'Test'], { cwd: tmpDir });
    fs.writeFileSync(path.join(tmpDir, 'file.txt'), 'hello');
    await execFile('git', ['add', '.'], { cwd: tmpDir });
    await execFile('git', ['commit', '-m', 'init'], { cwd: tmpDir });
    service = new WorktreeService(tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // --- create ---

  describe('create', () => {
    it('creates directory and branch', async () => {
      const info = await service.create('feat-1');
      expect(info.name).toBe('feat-1');
      expect(info.branch).toBe('worktree-feat-1');
      expect(fs.existsSync(info.path)).toBe(true);
      // Branch should exist in main repo
      const { stdout } = await execFile('git', ['branch', '--list', info.branch], { cwd: tmpDir });
      expect(stdout.trim()).toContain(info.branch);
    });

    it('writes .worktree-meta.json', async () => {
      const info = await service.create('meta-test');
      const metaPath = path.join(info.path, '.worktree-meta.json');
      expect(fs.existsSync(metaPath)).toBe(true);
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
      expect(meta.name).toBe('meta-test');
      expect(meta.originalHeadCommit).toBeTruthy();
    });

    it('rejects duplicate slug', async () => {
      await service.create('dup');
      await expect(service.create('dup')).rejects.toThrow(/exist/i);
    });

    it('captures originalHeadCommit from worktree HEAD (after meta commit)', async () => {
      const info = await service.create('head-check');
      // originalHeadCommit should be the worktree's HEAD after the meta commit
      const { stdout } = await execFile('git', ['rev-parse', 'HEAD'], { cwd: info.path });
      expect(info.originalHeadCommit).toBe(stdout.trim());
    });
  });

  // --- remove ---

  describe('remove', () => {
    it('removes directory and branch', async () => {
      const info = await service.create('rm-me');
      await service.remove('rm-me');
      expect(fs.existsSync(info.path)).toBe(false);
      const { stdout } = await execFile('git', ['branch', '--list', info.branch], { cwd: tmpDir });
      expect(stdout.trim()).toBe('');
    });

    it('force-removes dirty worktree', async () => {
      const info = await service.create('dirty');
      // Make it dirty
      fs.writeFileSync(path.join(info.path, 'dirty.txt'), 'uncommitted');
      await service.remove('dirty', true);
      expect(fs.existsSync(info.path)).toBe(false);
    });
  });

  // --- list ---

  describe('list', () => {
    it('returns empty array when no worktrees', async () => {
      const result = await service.list();
      expect(result).toEqual([]);
    });

    it('returns created worktrees', async () => {
      await service.create('wt-a');
      await service.create('wt-b');
      const result = await service.list();
      const names = result.map(w => w.name).sort();
      expect(names).toEqual(['wt-a', 'wt-b']);
    });
  });

  // --- countChanges ---

  describe('countChanges', () => {
    it('returns 0/0 for clean worktree', async () => {
      const info = await service.create('clean');
      const changes = await service.countChanges(info);
      expect(changes).toEqual({ files: 0, commits: 0 });
    });

    it('detects uncommitted file changes', async () => {
      const info = await service.create('file-changes');
      fs.writeFileSync(path.join(info.path, 'new.txt'), 'new content');
      fs.writeFileSync(path.join(info.path, 'another.txt'), 'another');
      const changes = await service.countChanges(info);
      expect(changes).not.toBeNull();
      expect(changes!.files).toBe(2);
    });

    it('detects new commits', async () => {
      const info = await service.create('commit-changes');
      fs.writeFileSync(path.join(info.path, 'new.txt'), 'content');
      await execFile('git', ['add', '.'], { cwd: info.path });
      await execFile('git', ['commit', '-m', 'new commit'], { cwd: info.path });
      const changes = await service.countChanges(info);
      expect(changes).not.toBeNull();
      expect(changes!.commits).toBe(1);
    });

    it('returns null on invalid path (fail-closed)', async () => {
      const fakeInfo: WorktreeInfo = {
        name: 'ghost',
        path: path.join(tmpDir, 'nonexistent'),
        branch: 'worktree-ghost',
        gitRoot: tmpDir,
        originalHeadCommit: 'abc',
        createdAt: Date.now(),
      };
      const changes = await service.countChanges(fakeInfo);
      expect(changes).toBeNull();
    });
  });

  // --- cleanupStale ---

  describe('cleanupStale', () => {
    it('removes old agent- prefixed worktrees', async () => {
      const info = await service.create('agent-old');
      // Backdate the meta file
      const metaPath = path.join(info.path, '.worktree-meta.json');
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
      meta.createdAt = Date.now() - (31 * 24 * 60 * 60 * 1000); // 31 days ago
      fs.writeFileSync(metaPath, JSON.stringify(meta));
      const removed = await service.cleanupStale(30);
      expect(removed).toContain('agent-old');
    });

    it('keeps non-agent worktrees', async () => {
      const info = await service.create('user-feature');
      // Backdate
      const metaPath = path.join(info.path, '.worktree-meta.json');
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
      meta.createdAt = Date.now() - (31 * 24 * 60 * 60 * 1000);
      fs.writeFileSync(metaPath, JSON.stringify(meta));
      const removed = await service.cleanupStale(30);
      expect(removed).not.toContain('user-feature');
      expect(fs.existsSync(info.path)).toBe(true);
    });

    it('keeps recent agent- worktrees', async () => {
      await service.create('agent-fresh');
      const removed = await service.cleanupStale(30);
      expect(removed).not.toContain('agent-fresh');
    });
  });
});
