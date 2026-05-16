/**
 * Worktree module barrel export.
 *
 * @module worktree
 */

export {
  WorktreeService,
  type WorktreeInfo,
  type WorktreeChanges,
} from './service';

export {
  getCurrentWorktreeSession,
  setCurrentWorktreeSession,
  isInWorktree,
  type WorktreeSessionState,
} from './session';
