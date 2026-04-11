/**
 * CLI Command Framework -- Argument Parser
 *
 * Lightweight argv parser that extracts group, action, positionals,
 * and named flags from process.argv. No external dependencies.
 */

import type { ParsedArgs } from './types';

/**
 * Parse process.argv (or a custom argv array) into a ParsedArgs structure.
 *
 * Convention:
 *   agent-core <group> [action] [positionals...] [--flag value] [--bool-flag]
 *
 * The first non-flag argument is the group, the second is the action.
 * Everything after that (that is not a flag) is a positional.
 */
export function parseArgv(argv: string[]): ParsedArgs {
  // Skip node + script path if present (process.argv style)
  const args = argv.slice(0);

  const flags: Record<string, string | boolean> = {};
  const positionals: string[] = [];
  let group = '';
  let action = '';

  let i = 0;
  while (i < args.length) {
    const arg = args[i];

    if (arg === '--') {
      // Everything after -- is positional
      positionals.push(...args.slice(i + 1));
      break;
    }

    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        flags[key] = next;
        i += 2;
      } else {
        flags[key] = true;
        i += 1;
      }
      continue;
    }

    if (arg.startsWith('-') && arg.length === 2) {
      // Short flag: -h, -v, -s value
      const key = arg.slice(1);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        flags[key] = next;
        i += 2;
      } else {
        flags[key] = true;
        i += 1;
      }
      continue;
    }

    // Positional-like: first is group, second is action, rest are positionals
    if (!group) {
      group = arg;
    } else if (!action) {
      action = arg;
    } else {
      positionals.push(arg);
    }
    i += 1;
  }

  return { group, action, positionals, flags };
}

/**
 * Extract a flag value, checking both long name and optional alias.
 * Returns the flag value or the provided default.
 */
export function getFlag(
  flags: Record<string, string | boolean>,
  name: string,
  alias?: string,
): string | boolean | undefined {
  if (name in flags) return flags[name];
  if (alias && alias in flags) return flags[alias];
  return undefined;
}

/** Check if a boolean flag is set. */
export function hasFlag(
  flags: Record<string, string | boolean>,
  name: string,
  alias?: string,
): boolean {
  return getFlag(flags, name, alias) !== undefined;
}
