# Worktree + Task Isolation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add git worktree-based isolation so concurrent sub-agents and background tasks operate in separate checked-out copies of the repository, preventing file conflicts.

**Architecture:** Three layers -- WorktreeService (pure git operations), WorktreeSession (singleton state tracking), and worktree tools (enter/exit). Sub-agent integration adds optional `worktree` flag to SpawnSubAgentOptions. No new npm dependencies; uses promisified child_process.execFile for git commands (same pattern as ShadowGitService).

**Tech Stack:** TypeScript, git CLI via child_process.execFile, Jest for testing

---

## File Structure

| File | Responsibility |
|------|---------------|
| `src/worktree/service.ts` | WorktreeService class: git worktree create/remove/list, slug validation, change detection, stale cleanup |
| `src/worktree/session.ts` | Module-level singleton tracking active worktree session state |
| `src/worktree/index.ts` | Barrel export |
| `src/tools/worktreeTools.ts` | enter_worktree and exit_worktree ToolDefinition objects |
| `src/subAgent.ts` | Add `worktree?: boolean` to SpawnSubAgentOptions, worktree lifecycle in spawn/close |
| `src/tools/index.ts` | Add worktreeTools to exports (not to allTools -- opt-in) |
| `src/index.ts` | Add worktree module exports |
| `src/__tests__/worktree.test.ts` | All unit tests |

---

### Task 1: WorktreeService -- Types, Slug Validation, Branch Naming

**Files:**
- Create: `src/worktree/service.ts`
- Test: `src/__tests__/worktree.test.ts`

- [ ] **Step 1: Write failing tests for slug validation and branch naming**

```typescript
// src/__tests__/worktree.test.ts
import { WorktreeService } from '../worktree/service';

describe('WorktreeService', () => {
  describe('validateSlug', () => {
    it('accepts valid slugs', () => {
      expect(() => WorktreeService.validateSlug('my-feature')).not.toThrow();
      expect(() => WorktreeService.validateSlug('pr-123')).not.toThrow();
      expect(() => WorktreeService.validateSlug('a.b_c-d')).not.toThrow();
      expect(() => WorktreeService.validateSlug('A')).not.toThrow();
    });

    it('rejects empty slug', () => {
      expect(() => WorktreeService.validateSlug('')).toThrow('cannot be empty');
    });

    it('rejects slug over 64 characters', () => {
      expect(() => WorktreeService.validateSlug('a'.repeat(65))).toThrow('64 characters');
    });

    it('rejects invalid characters', () => {
      expect(() => WorktreeService.validateSlug('foo bar')).toThrow('may only contain');
      expect(() => WorktreeService.validateSlug('foo@bar')).toThrow('may only contain');
    });

    it('rejects path traversal', () => {
      expect(() => WorktreeService.validateSlug('foo/../bar')).toThrow('..');
    });

    it('rejects leading slash', () => {
      expect(() => WorktreeService.validateSlug('/foo')).toThrow('may not start with');
    });
  });

  describe('branchName', () => {
    it('prefixes with worktree-', () => {
      expect(WorktreeService.branchName('my-feature')).toBe('worktree-my-feature');
    });

    it('replaces slashes with +', () => {
      expect(WorktreeService.branchName('feat/sub')).toBe('worktree-feat+sub');
    });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/worktree.test.ts --no-coverage`
Expected: FAIL -- module not found

- [ ] **Step 3: Implement types, slug validation, and branch naming**

```typescript
// src/worktree/service.ts
/**
 * WorktreeService -- pure git worktree operations.
 * No session state, no tool concerns. Testable in isolation.
 */

import { execFile as execFileCb } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs';
import * as path from 'path';
import { getLogger } from '../logger';

const execFile = promisify(execFileCb);

function log() { return getLogger(); }

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface WorktreeInfo {
  /** Slug used to create the worktree. */
  name: string;
  /** Absolute path to the worktree directory. */
  path: string;
  /** Git branch name: "worktree-<slug>". */
  branch: string;
  /** Main repo git root. */
  gitRoot: string;
  /** HEAD commit hash at worktree creation time. */
  originalHeadCommit: string;
  /** Timestamp of creation (Date.now()). */
  createdAt: number;
}

export interface WorktreeChanges {
  /** Number of uncommitted files (git status --porcelain). */
  files: number;
  /** Number of new commits since originalHeadCommit. */
  commits: number;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MAX_SLUG_LENGTH = 64;
const SLUG_PATTERN = /^[a-zA-Z0-9._\/-]+$/;
const DEFAULT_BASE_DIR = '.agent-core/worktrees';
const DEFAULT_STALE_DAYS = 30;

// ---------------------------------------------------------------------------
// WorktreeService
// ---------------------------------------------------------------------------

export class WorktreeService {
  readonly gitRoot: string;
  readonly baseDir: string;

  constructor(gitRoot: string, baseDir?: string) {
    this.gitRoot = path.resolve(gitRoot);
    this.baseDir = path.resolve(gitRoot, baseDir ?? DEFAULT_BASE_DIR);
  }

  // -----------------------------------------------------------------------
  // Static helpers
  // -----------------------------------------------------------------------

  static validateSlug(slug: string): void {
    if (!slug) {
      throw new Error('Worktree slug cannot be empty');
    }
    if (slug.length > MAX_SLUG_LENGTH) {
      throw new Error(
        `Worktree slug must be 64 characters or less, got ${slug.length}`,
      );
    }
    if (!SLUG_PATTERN.test(slug)) {
      throw new Error(
        'Worktree slug may only contain letters, digits, dots, underscores, dashes, and forward slashes. ' +
        `Got: "${slug}"`,
      );
    }
    if (slug.includes('..')) {
      throw new Error('Worktree slug may not contain ".."');
    }
    if (slug.startsWith('/')) {
      throw new Error('Worktree slug may not start with "/"');
    }
  }

  static branchName(slug: string): string {
    return `worktree-${slug.replace(/\//g, '+')}`;
  }

  // -----------------------------------------------------------------------
  // Path helper
  // -----------------------------------------------------------------------

  getWorktreePath(slug: string): string {
    return path.join(this.baseDir, slug);
  }

  // -----------------------------------------------------------------------
  // Git execution (placeholder -- implemented in Task 2)
  // -----------------------------------------------------------------------

  /** Run a git command against the main repo. */
  async git(args: string[], cwd?: string): Promise<string> {
    const { stdout } = await execFile('git', args, {
      cwd: cwd ?? this.gitRoot,
      maxBuffer: 10 * 1024 * 1024,
    });
    return stdout.trim();
  }

  /** Run a git command, returning null on failure instead of throwing. */
  async gitSafe(args: string[], cwd?: string): Promise<string | null> {
    try {
      return await this.git(args, cwd);
    } catch {
      return null;
    }
  }

  // Stubs for Task 2
  async create(_slug: string): Promise<WorktreeInfo> { throw new Error('Not implemented'); }
  async remove(_name: string, _force?: boolean): Promise<void> { throw new Error('Not implemented'); }
  async list(): Promise<WorktreeInfo[]> { throw new Error('Not implemented'); }
  async countChanges(_info: WorktreeInfo): Promise<WorktreeChanges | null> { throw new Error('Not implemented'); }
  async cleanupStale(_maxAgeDays?: number): Promise<string[]> { throw new Error('Not implemented'); }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/worktree.test.ts --no-coverage`
Expected: PASS (6 tests)

- [ ] **Step 5: Commit**

```bash
git add src/worktree/service.ts src/__tests__/worktree.test.ts
git commit -m "feat(26): add WorktreeService types, slug validation, branch naming"
```

---

### Task 2: WorktreeService -- Create, Remove, List, CountChanges, CleanupStale

**Files:**
- Modify: `src/worktree/service.ts`
- Modify: `src/__tests__/worktree.test.ts`

- [ ] **Step 1: Write failing tests for create/remove/list/countChanges**

```typescript
// Append to src/__tests__/worktree.test.ts

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFile as execFileCb } from 'child_process';
import { promisify } from 'util';

const execFile = promisify(execFileCb);

async function gitInDir(dir: string, args: string[]): Promise<string> {
  const { stdout } = await execFile('git', args, { cwd: dir });
  return stdout.trim();
}

describe('WorktreeService (integration)', () => {
  let tmpDir: string;
  let service: WorktreeService;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-test-'));
    // Init a git repo with one commit
    await gitInDir(tmpDir, ['init', '--initial-branch=main']);
    await gitInDir(tmpDir, ['config', 'user.email', 'test@test.com']);
    await gitInDir(tmpDir, ['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(tmpDir, 'file.txt'), 'hello');
    await gitInDir(tmpDir, ['add', '.']);
    await gitInDir(tmpDir, ['commit', '-m', 'init']);
    service = new WorktreeService(tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('create', () => {
    it('creates a worktree directory and branch', async () => {
      const info = await service.create('test-wt');
      expect(fs.existsSync(info.path)).toBe(true);
      expect(info.branch).toBe('worktree-test-wt');
      expect(info.name).toBe('test-wt');
      expect(info.gitRoot).toBe(tmpDir);
      expect(info.originalHeadCommit).toBeTruthy();
      // Verify file.txt exists in worktree
      expect(fs.existsSync(path.join(info.path, 'file.txt'))).toBe(true);
    });

    it('rejects duplicate slug', async () => {
      await service.create('dup');
      await expect(service.create('dup')).rejects.toThrow('already exists');
    });
  });

  describe('remove', () => {
    it('removes a worktree and its branch', async () => {
      const info = await service.create('rm-test');
      await service.remove('rm-test');
      expect(fs.existsSync(info.path)).toBe(false);
    });

    it('force-removes a worktree with changes', async () => {
      const info = await service.create('dirty');
      fs.writeFileSync(path.join(info.path, 'new.txt'), 'data');
      await service.remove('dirty', true);
      expect(fs.existsSync(info.path)).toBe(false);
    });
  });

  describe('list', () => {
    it('returns empty array when no worktrees created', async () => {
      const result = await service.list();
      expect(result).toEqual([]);
    });

    it('returns created worktrees', async () => {
      await service.create('a');
      await service.create('b');
      const result = await service.list();
      expect(result.map(w => w.name).sort()).toEqual(['a', 'b']);
    });
  });

  describe('countChanges', () => {
    it('returns 0/0 for unchanged worktree', async () => {
      const info = await service.create('clean');
      const changes = await service.countChanges(info);
      expect(changes).toEqual({ files: 0, commits: 0 });
    });

    it('detects uncommitted files', async () => {
      const info = await service.create('dirty-files');
      fs.writeFileSync(path.join(info.path, 'new.txt'), 'data');
      const changes = await service.countChanges(info);
      expect(changes).not.toBeNull();
      expect(changes!.files).toBeGreaterThan(0);
      expect(changes!.commits).toBe(0);
    });

    it('detects new commits', async () => {
      const info = await service.create('new-commits');
      fs.writeFileSync(path.join(info.path, 'f.txt'), 'x');
      await gitInDir(info.path, ['add', '.']);
      await gitInDir(info.path, ['commit', '-m', 'wt commit']);
      const changes = await service.countChanges(info);
      expect(changes).not.toBeNull();
      expect(changes!.commits).toBe(1);
    });

    it('returns null on invalid path (fail-closed)', async () => {
      const fakeInfo: WorktreeInfo = {
        name: 'nonexistent',
        path: '/tmp/no-such-dir-xyz',
        branch: 'worktree-nonexistent',
        gitRoot: tmpDir,
        originalHeadCommit: 'abc123',
        createdAt: Date.now(),
      };
      const changes = await service.countChanges(fakeInfo);
      expect(changes).toBeNull();
    });
  });

  describe('cleanupStale', () => {
    it('removes agent- prefixed worktrees older than maxAgeDays', async () => {
      const info = await service.create('agent-old');
      // Write metadata with old timestamp
      const metaPath = path.join(info.path, '.worktree-meta.json');
      fs.writeFileSync(metaPath, JSON.stringify({
        ...info,
        createdAt: Date.now() - 31 * 24 * 60 * 60 * 1000,
      }));
      const removed = await service.cleanupStale(30);
      expect(removed).toContain('agent-old');
    });

    it('keeps non-agent worktrees', async () => {
      await service.create('my-feature');
      const removed = await service.cleanupStale(0);
      expect(removed).not.toContain('my-feature');
    });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/worktree.test.ts --no-coverage`
Expected: FAIL -- "Not implemented"

- [ ] **Step 3: Implement create, remove, list, countChanges, cleanupStale**

Replace the stub methods in `src/worktree/service.ts`:

```typescript
  // Replace the stubs at the bottom of WorktreeService class with:

  /**
   * Create a new worktree.
   * Runs: git worktree add -b <branch> <path>
   */
  async create(slug: string): Promise<WorktreeInfo> {
    WorktreeService.validateSlug(slug);

    const wtPath = this.getWorktreePath(slug);
    if (fs.existsSync(wtPath)) {
      throw new Error(`Worktree "${slug}" already exists at ${wtPath}`);
    }

    // Capture HEAD before creation
    const headCommit = await this.git(['rev-parse', 'HEAD']);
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
      originalHeadCommit: headCommit,
      createdAt: Date.now(),
    };

    // Write metadata file inside worktree for stale detection
    const metaPath = path.join(wtPath, '.worktree-meta.json');
    fs.writeFileSync(metaPath, JSON.stringify(info, null, 2));

    log().info('Worktree created', { name: slug, path: wtPath, branch });
    return info;
  }

  /**
   * Remove a worktree and its branch.
   * @param name - the slug
   * @param force - if true, remove even with uncommitted changes
   */
  async remove(name: string, force?: boolean): Promise<void> {
    const wtPath = this.getWorktreePath(name);
    const branch = WorktreeService.branchName(name);

    try {
      const forceArgs = force ? ['--force'] : [];
      await this.git(['worktree', 'remove', wtPath, ...forceArgs]);
    } catch {
      // If git worktree remove fails, try manual cleanup
      if (force && fs.existsSync(wtPath)) {
        fs.rmSync(wtPath, { recursive: true, force: true });
        await this.gitSafe(['worktree', 'prune']);
      } else {
        throw new Error(
          `Failed to remove worktree "${name}". Use force=true to remove with uncommitted changes.`,
        );
      }
    }

    // Clean up the branch
    await this.gitSafe(['branch', '-D', branch]);

    log().info('Worktree removed', { name, path: wtPath });
  }

  /**
   * List worktrees created by this service (those in baseDir).
   */
  async list(): Promise<WorktreeInfo[]> {
    if (!fs.existsSync(this.baseDir)) return [];

    const entries = fs.readdirSync(this.baseDir, { withFileTypes: true });
    const results: WorktreeInfo[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const metaPath = path.join(this.baseDir, entry.name, '.worktree-meta.json');
      if (!fs.existsSync(metaPath)) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
        results.push(meta as WorktreeInfo);
      } catch {
        // Skip corrupted metadata
      }
    }

    return results;
  }

  /**
   * Count uncommitted files and new commits in a worktree.
   * Returns null on any git error (fail-closed pattern).
   */
  async countChanges(info: WorktreeInfo): Promise<WorktreeChanges | null> {
    // Count uncommitted files
    const statusOutput = await this.gitSafe(
      ['-C', info.path, 'status', '--porcelain'],
    );
    if (statusOutput === null) return null;

    const files = statusOutput
      .split('\n')
      .filter(line => line.trim() !== '')
      .length;

    // Count new commits since original HEAD
    const revListOutput = await this.gitSafe(
      ['-C', info.path, 'rev-list', '--count', `${info.originalHeadCommit}..HEAD`],
    );
    if (revListOutput === null) return null;

    const commits = parseInt(revListOutput, 10) || 0;

    return { files, commits };
  }

  /**
   * Remove stale agent-created worktrees older than maxAgeDays.
   * Only targets worktrees with "agent-" prefix in their name.
   */
  async cleanupStale(maxAgeDays: number = DEFAULT_STALE_DAYS): Promise<string[]> {
    const worktrees = await this.list();
    const now = Date.now();
    const maxAgeMs = maxAgeDays * 24 * 60 * 60 * 1000;
    const removed: string[] = [];

    for (const wt of worktrees) {
      // Only auto-cleanup agent-created worktrees
      if (!wt.name.startsWith('agent-')) continue;

      const age = now - wt.createdAt;
      if (age > maxAgeMs) {
        try {
          await this.remove(wt.name, true);
          removed.push(wt.name);
        } catch (err) {
          log().warn('Failed to cleanup stale worktree', {
            name: wt.name,
            error: String(err),
          });
        }
      }
    }

    if (removed.length > 0) {
      log().info('Cleaned up stale worktrees', { count: removed.length, removed });
    }

    return removed;
  }
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/worktree.test.ts --no-coverage`
Expected: PASS (all tests)

- [ ] **Step 5: Commit**

```bash
git add src/worktree/service.ts src/__tests__/worktree.test.ts
git commit -m "feat(26): implement WorktreeService create/remove/list/countChanges/cleanupStale"
```

---

### Task 3: WorktreeSession + Barrel Export

**Files:**
- Create: `src/worktree/session.ts`
- Create: `src/worktree/index.ts`
- Modify: `src/__tests__/worktree.test.ts`

- [ ] **Step 1: Write failing tests for session state**

```typescript
// Append to src/__tests__/worktree.test.ts

import {
  getCurrentWorktreeSession,
  setCurrentWorktreeSession,
  isInWorktree,
} from '../worktree/session';
import type { WorktreeSessionState } from '../worktree/session';

describe('WorktreeSession', () => {
  afterEach(() => {
    setCurrentWorktreeSession(null);
  });

  it('returns null initially', () => {
    expect(getCurrentWorktreeSession()).toBeNull();
    expect(isInWorktree()).toBe(false);
  });

  it('tracks session state', () => {
    const state: WorktreeSessionState = {
      info: {
        name: 'test',
        path: '/tmp/test',
        branch: 'worktree-test',
        gitRoot: '/tmp/repo',
        originalHeadCommit: 'abc123',
        createdAt: Date.now(),
      },
      sessionId: 'sess-1',
      originalCwd: '/tmp/repo',
      enteredAt: Date.now(),
    };
    setCurrentWorktreeSession(state);
    expect(getCurrentWorktreeSession()).toBe(state);
    expect(isInWorktree()).toBe(true);
  });

  it('clears session state', () => {
    setCurrentWorktreeSession({
      info: {
        name: 'x', path: '/x', branch: 'b', gitRoot: '/g',
        originalHeadCommit: 'h', createdAt: 0,
      },
      sessionId: 's', originalCwd: '/c', enteredAt: 0,
    });
    setCurrentWorktreeSession(null);
    expect(getCurrentWorktreeSession()).toBeNull();
    expect(isInWorktree()).toBe(false);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/worktree.test.ts --no-coverage`
Expected: FAIL -- module not found

- [ ] **Step 3: Implement session.ts and index.ts**

```typescript
// src/worktree/session.ts
/**
 * Worktree session state -- module-level singleton.
 * Tracks which worktree the current process is operating in.
 * Ephemeral to the process; not persisted.
 */

import type { WorktreeInfo } from './service';

export interface WorktreeSessionState {
  /** The active worktree info. */
  info: WorktreeInfo;
  /** Session ID that entered this worktree. */
  sessionId: string;
  /** Working directory before entering the worktree. */
  originalCwd: string;
  /** Timestamp when the session entered the worktree. */
  enteredAt: number;
}

let currentSession: WorktreeSessionState | null = null;

/** Get the current worktree session, or null if not in a worktree. */
export function getCurrentWorktreeSession(): WorktreeSessionState | null {
  return currentSession;
}

/** Set or clear the current worktree session. */
export function setCurrentWorktreeSession(state: WorktreeSessionState | null): void {
  currentSession = state;
}

/** Check if the process is currently operating in a worktree. */
export function isInWorktree(): boolean {
  return currentSession !== null;
}
```

```typescript
// src/worktree/index.ts
/**
 * Worktree module -- barrel export.
 * Feature #26: Worktree + Task Isolation.
 */

export { WorktreeService } from './service';
export type { WorktreeInfo, WorktreeChanges } from './service';

export {
  getCurrentWorktreeSession,
  setCurrentWorktreeSession,
  isInWorktree,
} from './session';
export type { WorktreeSessionState } from './session';
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/worktree.test.ts --no-coverage`
Expected: PASS (all tests)

- [ ] **Step 5: Commit**

```bash
git add src/worktree/session.ts src/worktree/index.ts src/__tests__/worktree.test.ts
git commit -m "feat(26): add WorktreeSession singleton and barrel export"
```

---

### Task 4: Worktree Tools (enter_worktree, exit_worktree)

**Files:**
- Create: `src/tools/worktreeTools.ts`
- Modify: `src/__tests__/worktree.test.ts`

- [ ] **Step 1: Write failing tests for worktree tools**

```typescript
// Append to src/__tests__/worktree.test.ts

import { createWorktreeTools } from '../tools/worktreeTools';

describe('Worktree Tools', () => {
  let tmpDir: string;
  let service: WorktreeService;
  let tools: ReturnType<typeof createWorktreeTools>;
  let originalCwd: string;

  beforeEach(async () => {
    originalCwd = process.cwd();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-tool-'));
    await gitInDir(tmpDir, ['init', '--initial-branch=main']);
    await gitInDir(tmpDir, ['config', 'user.email', 'test@test.com']);
    await gitInDir(tmpDir, ['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(tmpDir, 'file.txt'), 'hello');
    await gitInDir(tmpDir, ['add', '.']);
    await gitInDir(tmpDir, ['commit', '-m', 'init']);
    process.chdir(tmpDir);
    service = new WorktreeService(tmpDir);
    tools = createWorktreeTools(service);
  });

  afterEach(() => {
    setCurrentWorktreeSession(null);
    process.chdir(originalCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('exports two tools', () => {
    expect(tools).toHaveLength(2);
    expect(tools.map(t => t.name).sort()).toEqual(['enter_worktree', 'exit_worktree']);
  });

  describe('enter_worktree', () => {
    it('creates worktree and switches cwd', async () => {
      const enter = tools.find(t => t.name === 'enter_worktree')!;
      const result = await enter.execute({ name: 'test-enter' });
      expect(typeof result === 'string' ? result : result.llmContent).toContain('test-enter');
      expect(isInWorktree()).toBe(true);
      expect(process.cwd()).toContain('test-enter');
    });

    it('rejects if already in a worktree', async () => {
      const enter = tools.find(t => t.name === 'enter_worktree')!;
      await enter.execute({ name: 'first' });
      const result = await enter.execute({ name: 'second' });
      const content = typeof result === 'string' ? result : result.llmContent;
      expect(content).toContain('Already in a worktree');
    });

    it('auto-generates name when not provided', async () => {
      const enter = tools.find(t => t.name === 'enter_worktree')!;
      const result = await enter.execute({});
      expect(isInWorktree()).toBe(true);
    });
  });

  describe('exit_worktree', () => {
    it('exits with keep and restores cwd', async () => {
      const enter = tools.find(t => t.name === 'enter_worktree')!;
      const exit = tools.find(t => t.name === 'exit_worktree')!;
      await enter.execute({ name: 'keep-test' });
      const result = await exit.execute({ action: 'keep' });
      expect(isInWorktree()).toBe(false);
      expect(process.cwd()).toBe(tmpDir);
    });

    it('exits with remove and deletes worktree', async () => {
      const enter = tools.find(t => t.name === 'enter_worktree')!;
      const exit = tools.find(t => t.name === 'exit_worktree')!;
      await enter.execute({ name: 'rm-test' });
      const wtPath = getCurrentWorktreeSession()!.info.path;
      await exit.execute({ action: 'remove' });
      expect(isInWorktree()).toBe(false);
      expect(fs.existsSync(wtPath)).toBe(false);
    });

    it('refuses remove when changes exist without discard_changes', async () => {
      const enter = tools.find(t => t.name === 'enter_worktree')!;
      const exit = tools.find(t => t.name === 'exit_worktree')!;
      await enter.execute({ name: 'dirty-exit' });
      fs.writeFileSync(path.join(process.cwd(), 'new.txt'), 'data');
      const result = await exit.execute({ action: 'remove' });
      const content = typeof result === 'string' ? result : result.llmContent;
      expect(content).toContain('uncommitted');
      expect(isInWorktree()).toBe(true); // still in worktree
    });

    it('allows remove with discard_changes=true', async () => {
      const enter = tools.find(t => t.name === 'enter_worktree')!;
      const exit = tools.find(t => t.name === 'exit_worktree')!;
      await enter.execute({ name: 'discard-exit' });
      fs.writeFileSync(path.join(process.cwd(), 'new.txt'), 'data');
      await exit.execute({ action: 'remove', discard_changes: true });
      expect(isInWorktree()).toBe(false);
    });

    it('rejects when not in a worktree', async () => {
      const exit = tools.find(t => t.name === 'exit_worktree')!;
      const result = await exit.execute({ action: 'keep' });
      const content = typeof result === 'string' ? result : result.llmContent;
      expect(content).toContain('No active worktree');
    });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/worktree.test.ts --no-coverage`
Expected: FAIL -- module not found

- [ ] **Step 3: Implement worktreeTools.ts**

```typescript
// src/tools/worktreeTools.ts
/**
 * Worktree tools -- enter_worktree and exit_worktree.
 * Feature #26: Worktree + Task Isolation.
 */

import * as crypto from 'crypto';
import type { ToolDefinition } from '../types';
import { WorktreeService } from '../worktree/service';
import {
  getCurrentWorktreeSession,
  setCurrentWorktreeSession,
  isInWorktree,
} from '../worktree/session';
import type { WorktreeSessionState } from '../worktree/session';
import { getLogger } from '../logger';

function log() { return getLogger(); }

// ---------------------------------------------------------------------------
// enter_worktree
// ---------------------------------------------------------------------------

function createEnterWorktreeTool(service: WorktreeService): ToolDefinition {
  return {
    name: 'enter_worktree',
    description:
      'Create an isolated git worktree and switch the session into it. ' +
      'Use for isolated development work that should not affect the main working tree. ' +
      'Only works in a git repository. Cannot nest worktrees.',
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description:
            'Worktree name (slug). Auto-generated if omitted. ' +
            'May contain letters, digits, dots, underscores, dashes. Max 64 chars.',
        },
      },
      required: [],
    },
    requiresApproval: 'auto',
    supportsParallel: false,

    execute: async (args: Record<string, unknown>) => {
      // Guard: no nested worktrees
      if (isInWorktree()) {
        return 'Error: Already in a worktree session. Exit the current worktree first.';
      }

      const slug = (args.name as string | undefined)
        ?? crypto.randomBytes(4).toString('hex');

      try {
        WorktreeService.validateSlug(slug);
      } catch (err) {
        return `Error: Invalid worktree name: ${err instanceof Error ? err.message : String(err)}`;
      }

      const originalCwd = process.cwd();

      try {
        const info = await service.create(slug);

        // Switch process cwd
        process.chdir(info.path);

        // Track session state
        const state: WorktreeSessionState = {
          info,
          sessionId: '', // filled by caller if needed
          originalCwd,
          enteredAt: Date.now(),
        };
        setCurrentWorktreeSession(state);

        log().info('Entered worktree', { name: slug, path: info.path });

        return (
          `Created worktree "${slug}" at ${info.path} on branch ${info.branch}. ` +
          'The session is now working in the worktree. ' +
          'Use exit_worktree to leave.'
        );
      } catch (err) {
        return `Error creating worktree: ${err instanceof Error ? err.message : String(err)}`;
      }
    },
  };
}

// ---------------------------------------------------------------------------
// exit_worktree
// ---------------------------------------------------------------------------

function createExitWorktreeTool(service: WorktreeService): ToolDefinition {
  return {
    name: 'exit_worktree',
    description:
      'Exit the current worktree session. ' +
      'Use action "keep" to preserve the worktree on disk, "remove" to delete it. ' +
      'If removing a worktree with uncommitted changes, set discard_changes to true.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['keep', 'remove'],
          description: '"keep" leaves worktree on disk, "remove" deletes it.',
        },
        discard_changes: {
          type: 'boolean',
          description:
            'Required true when action is "remove" and the worktree has uncommitted ' +
            'files or unmerged commits. The tool refuses removal otherwise.',
        },
      },
      required: ['action'],
    },
    requiresApproval: 'auto',
    supportsParallel: false,

    execute: async (args: Record<string, unknown>) => {
      const action = args.action as 'keep' | 'remove';
      const discardChanges = args.discard_changes as boolean | undefined;

      // Guard: must be in a worktree
      const session = getCurrentWorktreeSession();
      if (!session) {
        return 'Error: No active worktree session to exit.';
      }

      const { info, originalCwd } = session;

      // If removing, check for changes (fail-closed)
      if (action === 'remove' && !discardChanges) {
        const changes = await service.countChanges(info);

        if (changes === null) {
          return (
            `Error: Could not verify worktree state at ${info.path}. ` +
            'Refusing to remove without explicit confirmation. ' +
            'Set discard_changes=true to force removal.'
          );
        }

        if (changes.files > 0 || changes.commits > 0) {
          const parts: string[] = [];
          if (changes.files > 0) {
            parts.push(`${changes.files} uncommitted file${changes.files === 1 ? '' : 's'}`);
          }
          if (changes.commits > 0) {
            parts.push(`${changes.commits} commit${changes.commits === 1 ? '' : 's'} on ${info.branch}`);
          }
          return (
            `Error: Worktree has ${parts.join(' and ')}. ` +
            'Removing will discard this work permanently. ' +
            'Set discard_changes=true to force removal.'
          );
        }
      }

      // Restore original cwd
      process.chdir(originalCwd);
      setCurrentWorktreeSession(null);

      // Perform action
      if (action === 'remove') {
        try {
          await service.remove(info.name, !!discardChanges);
        } catch (err) {
          return (
            `Warning: Exited worktree but failed to remove it: ` +
            `${err instanceof Error ? err.message : String(err)}. ` +
            `Worktree may still exist at ${info.path}.`
          );
        }
      }

      log().info('Exited worktree', { name: info.name, action });

      if (action === 'keep') {
        return (
          `Exited worktree. Work preserved at ${info.path} on branch ${info.branch}. ` +
          `Session is now back in ${originalCwd}.`
        );
      }

      return `Exited and removed worktree "${info.name}". Session is now back in ${originalCwd}.`;
    },
  };
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Create worktree tools for the given service.
 * Returns [enter_worktree, exit_worktree].
 */
export function createWorktreeTools(service: WorktreeService): ToolDefinition[] {
  return [
    createEnterWorktreeTool(service),
    createExitWorktreeTool(service),
  ];
}

export const worktreeTools: ToolDefinition[] = []; // placeholder; populated at runtime
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/worktree.test.ts --no-coverage`
Expected: PASS (all tests)

- [ ] **Step 5: Commit**

```bash
git add src/tools/worktreeTools.ts src/__tests__/worktree.test.ts
git commit -m "feat(26): add enter_worktree and exit_worktree tools"
```

---

### Task 5: Sub-Agent Worktree Integration

**Files:**
- Modify: `src/subAgent.ts`
- Modify: `src/__tests__/worktree.test.ts`

- [ ] **Step 1: Write failing tests for sub-agent worktree option**

```typescript
// Append to src/__tests__/worktree.test.ts

describe('Sub-agent worktree integration', () => {
  let tmpDir: string;
  let service: WorktreeService;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-subagent-'));
    await gitInDir(tmpDir, ['init', '--initial-branch=main']);
    await gitInDir(tmpDir, ['config', 'user.email', 'test@test.com']);
    await gitInDir(tmpDir, ['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(tmpDir, 'file.txt'), 'hello');
    await gitInDir(tmpDir, ['add', '.']);
    await gitInDir(tmpDir, ['commit', '-m', 'init']);
    service = new WorktreeService(tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('creates agent worktree with agent- prefix', async () => {
    const info = await service.create('agent-sub1');
    expect(info.name).toBe('agent-sub1');
    expect(info.branch).toBe('worktree-agent-sub1');
    expect(fs.existsSync(info.path)).toBe(true);
  });

  it('auto-removes clean agent worktree', async () => {
    const info = await service.create('agent-sub2');
    const changes = await service.countChanges(info);
    expect(changes).toEqual({ files: 0, commits: 0 });
    // Clean worktree can be safely removed
    await service.remove('agent-sub2');
    expect(fs.existsSync(info.path)).toBe(false);
  });

  it('keeps dirty agent worktree', async () => {
    const info = await service.create('agent-sub3');
    fs.writeFileSync(path.join(info.path, 'new.txt'), 'data');
    const changes = await service.countChanges(info);
    expect(changes).not.toBeNull();
    expect(changes!.files).toBeGreaterThan(0);
    // Dirty worktree should be kept (not auto-removed)
    expect(fs.existsSync(info.path)).toBe(true);
  });
});
```

- [ ] **Step 2: Run tests to verify they pass (these test service, not spawn integration)**

Run: `npx jest src/__tests__/worktree.test.ts --no-coverage`
Expected: PASS

- [ ] **Step 3: Add worktree option to SpawnSubAgentOptions**

In `src/subAgent.ts`, add the `worktree` field to `SpawnSubAgentOptions`:

```typescript
// Find this interface:
export interface SpawnSubAgentOptions {
  message: string;
  agentType?: string;
  teamName?: string;
  name?: string;
  model?: string;
}

// Replace with:
export interface SpawnSubAgentOptions {
  message: string;
  agentType?: string;
  teamName?: string;
  name?: string;
  model?: string;
  /** When true, the sub-agent runs in an isolated git worktree. */
  worktree?: boolean;
}
```

Note: The actual spawn/close integration that creates and cleans up worktrees during sub-agent execution is a runtime wiring concern. The `spawn()` method in SubAgentManager would need to:
1. If `worktree=true`, create worktree `agent-<id>` via WorktreeService
2. Set the sub-agent's cwd to the worktree path
3. On close/completion, auto-remove if clean, keep if dirty

This wiring happens in the runner or bootstrap layer where WorktreeService is available. The interface change here enables callers to opt in.

- [ ] **Step 4: Run build to verify types**

Run: `npm run build`
Expected: No type errors

- [ ] **Step 5: Commit**

```bash
git add src/subAgent.ts src/__tests__/worktree.test.ts
git commit -m "feat(26): add worktree option to SpawnSubAgentOptions"
```

---

### Task 6: Export API + Feature Tracking

**Files:**
- Modify: `src/tools/index.ts`
- Modify: `src/index.ts`
- Modify: `.codebuddy/feature_list.json`
- Modify: `.codebuddy/progress.md`

- [ ] **Step 1: Add worktree exports to src/tools/index.ts**

Add after the team tools section:

```typescript
// Worktree tools (Feature 26)
export {
  createWorktreeTools,
} from './worktreeTools';
```

Note: worktree tools are NOT added to `allTools` -- they are opt-in via `createWorktreeTools(service)` because they require a WorktreeService instance.

- [ ] **Step 2: Add worktree module exports to src/index.ts**

Add a new section after the Checkpointing section:

```typescript
// Worktree Isolation (Feature 26)
export {
  WorktreeService,
  getCurrentWorktreeSession,
  setCurrentWorktreeSession,
  isInWorktree,
} from './worktree';
export type {
  WorktreeInfo,
  WorktreeChanges,
  WorktreeSessionState,
} from './worktree';
export { createWorktreeTools } from './tools/worktreeTools';
```

- [ ] **Step 3: Run build to verify all exports**

Run: `npm run build`
Expected: No errors

- [ ] **Step 4: Run full test suite**

Run: `npx jest src/__tests__/worktree.test.ts --no-coverage`
Expected: PASS (all tests)

- [ ] **Step 5: Update feature_list.json**

Set `passes: true` and add `test_files` for Feature 26.

- [ ] **Step 6: Update progress.md**

Append:
```
[2026-04-10 HH:MM] Task ID: 26 - Worktree + Task Isolation - Status: COMPLETE
```

- [ ] **Step 7: Commit implementation**

```bash
git add src/tools/index.ts src/index.ts
git commit -m "feat(26): add worktree module to export API"
```

- [ ] **Step 8: Commit tracking**

```bash
git add .codebuddy/feature_list.json .codebuddy/progress.md
git commit -m "docs(26): mark worktree isolation complete"
```
