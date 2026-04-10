/**
 * Worktree Tools -- enter_worktree and exit_worktree tools for task isolation.
 *
 * These tools allow the agent to create and manage isolated git worktrees,
 * switching the session CWD into them for safe, parallel development.
 *
 * @module tools/worktreeTools
 */

import * as crypto from 'crypto';
import type { ToolDefinition } from '../types';
import { WorktreeService } from '../worktree/service';
import {
  getCurrentWorktreeSession,
  setCurrentWorktreeSession,
  isInWorktree,
} from '../worktree/session';

/**
 * Create the enter_worktree and exit_worktree tool definitions bound to a
 * given WorktreeService instance.
 */
export function createWorktreeTools(service: WorktreeService): ToolDefinition[] {
  // -------------------------------------------------------------------------
  // enter_worktree
  // -------------------------------------------------------------------------

  const enterWorktree: ToolDefinition = {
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

    execute: async (args: Record<string, unknown>): Promise<string> => {
      // Guard: no nesting
      if (isInWorktree()) {
        return 'Error: Already in a worktree session. Exit the current worktree before entering a new one.';
      }

      // Generate or use provided slug
      const slug = typeof args.name === 'string' && args.name.length > 0
        ? args.name
        : crypto.randomBytes(4).toString('hex');

      // Validate slug
      try {
        WorktreeService.validateSlug(slug);
      } catch (err) {
        return `Error: Invalid worktree name: ${(err as Error).message}`;
      }

      // Save original CWD before switching
      const originalCwd = process.cwd();

      // Create worktree
      let info;
      try {
        info = await service.create(slug);
      } catch (err) {
        return `Error: Failed to create worktree: ${(err as Error).message}`;
      }

      // Switch CWD
      process.chdir(info.path);

      // Register session
      setCurrentWorktreeSession({
        info,
        sessionId: '',
        originalCwd,
        enteredAt: Date.now(),
      });

      return `Entered worktree "${info.name}" at ${info.path} (branch: ${info.branch}).`;
    },
  };

  // -------------------------------------------------------------------------
  // exit_worktree
  // -------------------------------------------------------------------------

  const exitWorktree: ToolDefinition = {
    name: 'exit_worktree',
    description:
      'Exit the current worktree session. Use action "keep" to preserve work, "remove" to delete.',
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
            'Required true when action is "remove" and worktree has uncommitted files. Tool refuses otherwise.',
        },
      },
      required: ['action'],
    },
    requiresApproval: 'auto',
    supportsParallel: false,

    execute: async (args: Record<string, unknown>): Promise<string> => {
      const session = getCurrentWorktreeSession();
      if (!session) {
        return 'Error: No active worktree session to exit.';
      }

      const action = args.action as string;
      const discardChanges = args.discard_changes === true;
      const { info, originalCwd } = session;

      // Safety check for remove without discard
      if (action === 'remove' && !discardChanges) {
        const changes = await service.countChanges(info);
        if (changes === null) {
          return 'Error: Could not determine worktree state. Refusing to remove (fail-closed). Pass discard_changes=true to force.';
        }
        if (changes.files > 0 || changes.commits > 0) {
          return (
            `Error: Worktree has uncommitted changes (${changes.files} file(s), ${changes.commits} commit(s)). ` +
            'Pass discard_changes=true to force removal, or use action="keep".'
          );
        }
      }

      // Restore original CWD
      process.chdir(originalCwd);

      // Clear session state
      setCurrentWorktreeSession(null);

      // Remove worktree if requested
      if (action === 'remove') {
        try {
          await service.remove(info.name, discardChanges);
        } catch (err) {
          return `Exited worktree session, but failed to remove worktree: ${(err as Error).message}`;
        }
        return `Exited and removed worktree "${info.name}".`;
      }

      return `Exited worktree "${info.name}" (kept on disk at ${info.path}).`;
    },
  };

  return [enterWorktree, exitWorktree];
}
