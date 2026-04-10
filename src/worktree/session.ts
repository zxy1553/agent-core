/**
 * WorktreeSessionState -- Module-level singleton tracking the active worktree session.
 *
 * @module worktree/session
 */

import type { WorktreeInfo } from './service';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface WorktreeSessionState {
  info: WorktreeInfo;
  sessionId: string;
  originalCwd: string;
  enteredAt: number;
}

// ---------------------------------------------------------------------------
// Module-level singleton
// ---------------------------------------------------------------------------

let currentSession: WorktreeSessionState | null = null;

export function getCurrentWorktreeSession(): WorktreeSessionState | null {
  return currentSession;
}

export function setCurrentWorktreeSession(state: WorktreeSessionState | null): void {
  currentSession = state;
}

export function isInWorktree(): boolean {
  return currentSession !== null;
}
