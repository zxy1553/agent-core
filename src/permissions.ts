/**
 * Tool Permission System -- Feature 13
 *
 * Configurable, rule-based permission evaluation for tool calls.
 * Rules are defined in agent-core.json under tools.rules and evaluated
 * at tool-call time to produce an allow / deny / ask decision.
 *
 * Design:
 *   - First-match-wins: rules are evaluated in array order.
 *   - toolName: "*" is a wildcard that matches any tool.
 *   - commandPrefix (string | string[]): only applies to execute_command;
 *     checks if the command arg starts with the given prefix(es).
 *   - If no rule matches, returns null (fall through to global / per-tool defaults).
 *
 * Reference:
 *   - Codex: prefix_rule with pattern + decision (allow / prompt / forbidden)
 *   - Gemini CLI: PolicyEngine with toolName + commandPrefix + argsPattern + priority
 */

import { z } from 'zod';
import { getLogger } from './logger';

function log() { return getLogger().child('Permissions'); }

// ============================================================================
// Types
// ============================================================================

/**
 * Permission decision for a tool call.
 *
 * - 'allow' -- execute immediately, skip approval.
 * - 'deny'  -- block execution, return error to LLM.
 * - 'ask'   -- trigger the onToolApproval hook.
 */
export type PermissionDecision = 'allow' | 'deny' | 'ask';

/**
 * A single permission rule as stored in config.
 */
export interface PermissionRule {
  /** Tool name to match. Use "*" for wildcard (matches any tool). */
  toolName: string;
  /** For execute_command only: match if command arg starts with prefix. */
  commandPrefix?: string | string[];
  /** Decision when this rule matches. */
  decision: PermissionDecision;
}

// ============================================================================
// Zod schema (used by config validation)
// ============================================================================

export const PermissionRuleSchema = z.object({
  toolName: z.string().min(1),
  commandPrefix: z.union([z.string(), z.array(z.string())]).optional(),
  decision: z.enum(['allow', 'deny', 'ask']),
});

// ============================================================================
// Matching logic
// ============================================================================

/**
 * Check whether a single rule matches the given tool call.
 *
 * Matching criteria:
 * 1. toolName must equal the call's tool name, or be "*".
 * 2. If commandPrefix is set AND the tool is "execute_command":
 *    the command argument must start with at least one of the prefixes.
 * 3. If commandPrefix is set but tool is NOT "execute_command":
 *    commandPrefix is ignored (rule matches on toolName alone).
 * 4. If commandPrefix is set, tool IS "execute_command", but the command
 *    arg is missing/empty: the rule does NOT match.
 */
export function matchesRule(
  rule: PermissionRule,
  toolName: string,
  args: Record<string, unknown>,
): boolean {
  // Step 1: toolName match
  if (rule.toolName !== '*' && rule.toolName !== toolName) {
    return false;
  }

  // Step 2: commandPrefix check (only for execute_command)
  if (rule.commandPrefix !== undefined && toolName === 'execute_command') {
    const command = typeof args.command === 'string' ? args.command : '';
    if (!command) {
      return false;
    }

    const prefixes = Array.isArray(rule.commandPrefix)
      ? rule.commandPrefix
      : [rule.commandPrefix];

    const hasMatch = prefixes.some((prefix) => command.startsWith(prefix));
    if (!hasMatch) {
      return false;
    }
  }

  return true;
}

// ============================================================================
// Evaluate permission
// ============================================================================

/**
 * Evaluate the permission rules against a tool call.
 *
 * Returns the decision from the first matching rule, or null if no rule
 * matches (indicating the caller should fall through to global / per-tool
 * defaults).
 *
 * @param toolName - The name of the tool being called.
 * @param args     - The parsed arguments for the tool call.
 * @param rules    - The permission rules from config (tools.rules).
 * @returns The permission decision, or null if no rule matched.
 */
export function evaluatePermission(
  toolName: string,
  args: Record<string, unknown>,
  rules: PermissionRule[] | undefined | null,
): PermissionDecision | null {
  if (!rules || rules.length === 0) {
    return null;
  }

  for (const rule of rules) {
    if (matchesRule(rule, toolName, args)) {
      log().debug('Permission rule matched', {
        toolName,
        ruleToolName: rule.toolName,
        decision: rule.decision,
        commandPrefix: rule.commandPrefix,
      });
      return rule.decision;
    }
  }

  return null;
}
