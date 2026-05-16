/**
 * CLI Command Framework -- Registry
 *
 * Central registry for all CLI commands. Commands self-register,
 * and the dispatcher looks them up by (group, action) tuple.
 */

import type { CLICommand } from './types';

export class CommandRegistry {
  private _commands: CLICommand[] = [];

  /** Register a command (or array of commands). */
  register(cmd: CLICommand | CLICommand[]): void {
    const cmds = Array.isArray(cmd) ? cmd : [cmd];
    for (const c of cmds) {
      // Prevent duplicate registration
      const exists = this._commands.some(
        (e) => e.group === c.group && e.action === c.action,
      );
      if (!exists) {
        this._commands.push(c);
      }
    }
  }

  /** Find a command by group and action. Returns undefined if not found. */
  find(group: string, action: string): CLICommand | undefined {
    return this._commands.find(
      (c) => c.group === group && c.action === action,
    );
  }

  /** List all registered commands. */
  list(): readonly CLICommand[] {
    return this._commands;
  }

  /** List unique group names (for help display). */
  groups(): string[] {
    const set = new Set<string>();
    for (const c of this._commands) {
      if (c.group) set.add(c.group);
    }
    return [...set].sort();
  }

  /** List all commands in a specific group. */
  commandsInGroup(group: string): CLICommand[] {
    return this._commands.filter((c) => c.group === group);
  }

  /** Total number of registered commands. */
  get size(): number {
    return this._commands.length;
  }
}
