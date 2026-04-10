# Feature 26: Worktree + Task Isolation -- Design

> Status: DESIGN
> Feature: 26
> Dependencies: 18 (Sub-Agent), 22 (Background Tasks), 37 (Checkpointing)
> Priority: 3
> Reference: Claude Code worktree implementation (EnterWorktreeTool, ExitWorktreeTool, worktree.ts)

---

## 1. Problem

When sub-agents or background tasks run concurrently, they share the same working directory. Two agents editing the same file simultaneously corrupt each other's work. There is no isolation boundary between concurrent execution contexts.

## 2. Objective

Add git worktree-based isolation so each concurrent execution context (sub-agent, background task, daemon task) can operate on its own checked-out copy of the repository. Provide interactive tools for users to manually enter/exit worktrees mid-session.

## 3. Non-Goals

- Tmux integration (agent-core has no terminal multiplexer)
- Non-git VCS hook fallback (git only)
- Sparse checkout optimization
- `.worktreeinclude` file support
- CLI `--worktree` flag (tools are sufficient; can add later)
- Worktree persistence across process restarts (stale cleanup handles orphans)

## 4. Design

### 4.1 WorktreeService

Pure git operations layer. No session state, no tool concerns. Testable in isolation.

```typescript
interface WorktreeInfo {
  name: string;           // slug used to create
  path: string;           // absolute path to worktree directory
  branch: string;         // git branch name: "worktree-<slug>"
  gitRoot: string;        // main repo git root
  originalHeadCommit: string; // HEAD at creation time, for change detection
  createdAt: number;      // Date.now() at creation
}

interface WorktreeChanges {
  files: number;          // uncommitted file count
  commits: number;        // commits since originalHeadCommit
}

class WorktreeService {
  constructor(gitRoot: string, baseDir?: string);

  async create(slug: string): Promise<WorktreeInfo>;
  async remove(name: string, force?: boolean): Promise<void>;
  async list(): Promise<WorktreeInfo[]>;
  async countChanges(info: WorktreeInfo): Promise<WorktreeChanges | null>;
  async cleanupStale(maxAgeDays?: number): Promise<string[]>;

  getWorktreePath(slug: string): string;
  static validateSlug(slug: string): void;
  static branchName(slug: string): string;
}
```

**Directory layout:**

```
<gitRoot>/
  .agent-core/
    worktrees/
      my-feature/       -- worktree checkout
      agent-sub1/       -- sub-agent worktree
      agent-sub2/       -- another sub-agent worktree
```

**Slug validation rules** (matching Claude Code):

- Non-empty, max 64 characters
- Characters: `[a-zA-Z0-9._-]` and `/` for hierarchical names
- No `..` (path traversal prevention)
- No leading `/`

**Branch naming:**

`worktree-<slug>` where `/` in slug becomes `+` in branch name.

Example: slug `pr-123` produces branch `worktree-pr-123`.

**create() implementation:**

1. Validate slug
2. Check worktree path doesn't already exist
3. Capture current HEAD commit hash
4. Run `git worktree add -b <branch> <path>` from gitRoot
5. Return WorktreeInfo

**remove() implementation:**

1. Run `git worktree remove <path>` (with `--force` if force=true)
2. Run `git branch -D <branch>` to clean up branch
3. If git worktree remove fails and force=true, rm -rf the directory then `git worktree prune`

**countChanges() -- fail-closed pattern:**

Returns `null` on any git error. Callers must treat null as "unknown, assume unsafe."

1. Run `git -C <path> status --porcelain` -- count non-empty lines = files
2. Run `git -C <path> rev-list --count <originalHeadCommit>..HEAD` = commits
3. If either command fails, return null

**cleanupStale():**

1. List all directories in baseDir
2. For each with `agent-` prefix, check creation time from stored metadata
3. If older than maxAgeDays (default: 30), remove
4. Return list of removed names

### 4.2 WorktreeSession

Module-level singleton tracking the active worktree for the current process. Mirrors Claude Code's `currentWorktreeSession` pattern.

```typescript
interface WorktreeSessionState {
  info: WorktreeInfo;
  sessionId: string;
  originalCwd: string;   // cwd before entering worktree
  enteredAt: number;
}

function getCurrentWorktreeSession(): WorktreeSessionState | null;
function setCurrentWorktreeSession(state: WorktreeSessionState | null): void;
function isInWorktree(): boolean;
```

No persistence -- the state is ephemeral to the process. If the process dies, `cleanupStale()` handles orphaned worktrees on next startup.

### 4.3 Tools

Two tools following existing `ToolDefinition` pattern in `src/tools/worktreeTools.ts`.

#### enter_worktree

```typescript
{
  name: 'enter_worktree',
  description: 'Create an isolated git worktree and switch the session into it. '
    + 'Use for isolated development work that should not affect the main working tree.',
  parameters: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description: 'Worktree name (slug). Auto-generated if omitted. '
          + 'May contain letters, digits, dots, underscores, dashes. Max 64 chars.',
      },
    },
    required: [],
  },
  requiresApproval: 'auto',
  supportsParallel: false,
}
```

**execute() logic:**

1. Guard: if `isInWorktree()`, return error "Already in a worktree session"
2. Guard: if not in a git repo, return error
3. Resolve gitRoot (navigate to canonical root if inside a nested worktree)
4. Generate slug if not provided (random 8-char hex)
5. Call `service.create(slug)`
6. `process.chdir(worktreeInfo.path)`
7. Set session state via `setCurrentWorktreeSession()`
8. Return success with worktree path and branch name

#### exit_worktree

```typescript
{
  name: 'exit_worktree',
  description: 'Exit the current worktree session. '
    + 'Use action "keep" to preserve work, "remove" to clean up.',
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
        description: 'Required true when action is "remove" and worktree has '
          + 'uncommitted files or unmerged commits. Tool refuses otherwise.',
      },
    },
    required: ['action'],
  },
  requiresApproval: 'auto',
  supportsParallel: false,
}
```

**execute() logic:**

1. Guard: if `!isInWorktree()`, return error "No active worktree session"
2. Get current session state
3. If action is `remove` and `!discard_changes`:
   a. Call `service.countChanges(info)`
   b. If null (git error), refuse: "Could not verify worktree state, refusing to remove"
   c. If files > 0 or commits > 0, refuse with details, ask to set `discard_changes: true`
4. `process.chdir(originalCwd)`
5. Clear session state via `setCurrentWorktreeSession(null)`
6. If action is `remove`: call `service.remove(name, discard_changes)`
7. Return success with action taken and any discard info

#### Tool factory

```typescript
function createWorktreeTools(service: WorktreeService): ToolDefinition[];
```

Returns `[enterWorktreeTool, exitWorktreeTool]`.

### 4.4 Sub-Agent Integration

Modify `SpawnSubAgentOptions` in `src/subAgent.ts`:

```typescript
interface SpawnSubAgentOptions {
  // ... existing fields ...
  worktree?: boolean;  // default: false. When true, isolate in worktree.
}
```

**Spawn flow when worktree=true:**

1. Create worktree via service: slug `agent-<agentId>`
2. Set sub-agent's working directory to worktree path
3. Run sub-agent normally (it operates in isolated checkout)

**Cleanup on sub-agent completion:**

1. Call `service.countChanges()`
2. If no changes (files=0, commits=0), auto-remove worktree
3. If changes exist, keep worktree and include path in SubAgentInfo result
4. If countChanges returns null, keep worktree (fail-closed)

This is transparent to the sub-agent -- it doesn't know it's in a worktree.

### 4.5 Headless/Daemon Integration

`runHeadless()` can accept optional `worktree?: boolean` in HeadlessOptions (or HeadlessArgs). When true, the headless run operates in a fresh worktree named `job-<timestamp>`. Auto-removed on completion if no changes.

This prevents daemon tasks from modifying the user's working tree directly.

### 4.6 Event Emissions

Using existing CoreEvent types where possible. No new event types needed -- use `status` events:

- On worktree enter: emit `status` event with message "Entered worktree <name>"
- On worktree exit: emit `status` event with message "Exited worktree <name>"

Sub-agent worktree creation/cleanup emits via `subagent_spawned` / `subagent_completed` events (already have `metadata` fields).

## 5. Module Structure

```
src/worktree/
  service.ts        -- WorktreeService: git operations, slug validation
  session.ts        -- WorktreeSessionState: singleton tracking
  index.ts          -- barrel export
src/tools/
  worktreeTools.ts  -- enter_worktree, exit_worktree tool definitions
src/__tests__/
  worktree.test.ts  -- unit tests for service, session, tools
```

## 6. Safety

| Concern | Mitigation |
|---------|-----------|
| Path traversal | Slug validation rejects `..` and leading `/` |
| Nested worktrees | Guard in enter_worktree rejects if already in worktree |
| Data loss on remove | Fail-closed: countChanges returns null on git error, refuses removal |
| Orphaned worktrees | cleanupStale() removes agent-* worktrees older than 30 days |
| Concurrent creation | git worktree add is atomic per branch name |

## 7. Testing

- WorktreeService: create, remove, list, countChanges, cleanupStale (mock git commands)
- Slug validation: valid slugs, invalid chars, path traversal, length limits
- Branch name generation from slugs
- enter_worktree tool: happy path, already-in-worktree guard, non-git guard
- exit_worktree tool: keep action, remove action, remove with changes (refused), remove with discard_changes
- Fail-closed: countChanges returns null when git errors
- Sub-agent worktree integration: spawn with worktree=true, auto-cleanup on no changes, keep on changes

## 8. Dependencies

No new npm dependencies. Uses `child_process.execFile` for git commands (same as ShadowGitService in checkpoint module).

## 9. Exports

```typescript
// From src/worktree/index.ts
export { WorktreeService } from './service';
export type { WorktreeInfo, WorktreeChanges } from './service';
export {
  getCurrentWorktreeSession,
  setCurrentWorktreeSession,
  isInWorktree,
} from './session';
export type { WorktreeSessionState } from './session';

// From src/tools/worktreeTools.ts
export { createWorktreeTools } from './tools/worktreeTools';

// Added to src/index.ts barrel
```

## 10. Backward Compatibility

Fully additive. No existing behavior changes:
- Worktree tools are opt-in (not included in allTools by default until explicitly added)
- Sub-agent worktree flag defaults to false
- No config schema changes required
