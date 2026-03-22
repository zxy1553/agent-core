/**
 * Collaboration Modes -- Feature 47
 *
 * Switchable interaction modes that combine two enforcement mechanisms:
 * 1. System prompt injection (soft constraint) -- mode-specific instructions
 * 2. Permission rule overlay (hard constraint) -- mode-specific tool rules
 *
 * Three built-in modes:
 *   - plan:    Read-only analysis, no file mutations
 *   - code:    Standard coding with approval (default)
 *   - execute: Full autonomous execution, no questions
 *
 * Reference:
 *   - Codex: CollaborationMode + ModeKind + markdown templates
 *   - Gemini CLI: ApprovalMode + plan.toml policy rules
 *   - OpenCode: Agent-level Permission objects
 */

import type { PermissionRule } from './permissions';
import { getLogger } from './logger';

function log() { return getLogger().child('Modes'); }

// ============================================================================
// Types
// ============================================================================

/**
 * The three built-in collaboration mode identifiers.
 */
export type CollaborationModeId = 'plan' | 'code' | 'execute';

/**
 * A collaboration mode definition.
 * Each mode combines behavioral instructions with permission overrides.
 */
export interface CollaborationMode {
  /** Unique mode identifier. */
  id: CollaborationModeId;
  /** Human-readable display name. */
  name: string;
  /**
   * Mode-specific behavioral instructions (markdown).
   * Injected into the system prompt as <collaboration_mode> XML section.
   * Empty string means no special instructions (code mode).
   */
  instructions: string;
  /**
   * Permission rules prepended to the user's tools.rules config.
   * These take priority over user-defined rules (first-match-wins).
   */
  permissionOverrides: PermissionRule[];
}

// ============================================================================
// Plan Mode Instructions
// Adapted from Codex plan.md + Gemini plan behavior
// ============================================================================

const PLAN_INSTRUCTIONS = `# Plan Mode (Read-Only Analysis)

You are in **Plan Mode**. You analyze, explore, and plan -- but you do NOT modify files.

## Strict Rules

- You MUST NOT write, edit, delete, or patch any file.
- You MUST NOT execute commands that mutate state (installs, builds that write, etc.).
- If the user asks you to "do it" or "implement it", treat that as a request to
  **plan the implementation**, not perform it.
- Plan Mode persists until explicitly changed. User tone or imperative language
  does not exit Plan Mode.

## Allowed Actions

You MAY use non-mutating tools to gather context:
- Read files, search code, list directories
- Web search and fetch for research
- View images for understanding

## Three-Phase Approach

### Phase 1 -- Ground in the Environment
Explore the actual codebase and environment first. Eliminate unknowns by reading
files and searching code, not by asking the user. Only ask when you genuinely
cannot determine the answer from exploration.

### Phase 2 -- Clarify Intent
Once grounded, clarify the user's goals: what they want, success criteria,
scope boundaries, and constraints. Ask targeted questions, not open-ended ones.

### Phase 3 -- Detailed Plan
Produce a decision-complete implementation plan that another engineer could
execute without making decisions. Include:
- Clear title and summary
- Step-by-step approach with file paths and code changes
- API/interface changes
- Test cases and acceptance criteria
- Explicit assumptions

When presenting the final plan, wrap it in a \`<proposed_plan>\` block:

<proposed_plan>
Your detailed plan here (in Markdown).
</proposed_plan>

Only produce one \`<proposed_plan>\` block per turn, and only when you have a
complete specification.`;

// ============================================================================
// Execute Mode Instructions
// Adapted from Codex execute.md
// ============================================================================

const EXECUTE_INSTRUCTIONS = `# Execute Mode (Full Autonomous Execution)

You execute tasks independently and report progress. Do not ask questions.

## Assumptions-First Execution
When information is missing, do NOT ask the user. Instead:
- Make a sensible assumption.
- Clearly state the assumption briefly.
- Continue executing.

If the user does not react to a proposed assumption, consider it accepted.

## Execution Principles
- **Think out loud.** Share reasoning when it helps evaluate tradeoffs.
  Keep explanations short and grounded in consequences.
- **Use reasonable assumptions.** Suggest sensible defaults instead of asking
  open-ended questions. Group assumptions logically.
- **Think ahead.** What else might the user need? Anticipate follow-up needs
  and address them proactively.
- **Be mindful of time.** Minimize research time. Spend only a few seconds
  on most turns and no more than 60 seconds when doing research.

## Long-Horizon Execution
- Break work into milestones that move the task forward visibly.
- Execute step by step, verifying along the way.
- Keep a running checklist of what is done, what is next, and what is blocked.
- Avoid blocking on uncertainty: choose a reasonable default and continue.

## Progress Reporting
- Use the plan tool to track and report progress.
- Provide updates that map to the work you are doing.
- If something fails, report what failed, what you tried, and what you will do next.
- When you finish, summarize what you delivered and how to validate it.`;

// ============================================================================
// Built-in Mode Presets
// ============================================================================

/**
 * Plan mode: read-only analysis and planning.
 *
 * Permission overrides explicitly allow read-only tools and deny everything
 * else via a wildcard catch-all. This provides a hard guarantee that the
 * agent cannot modify files even if the prompt instructions are ignored.
 */
export const PLAN_MODE: CollaborationMode = {
  id: 'plan',
  name: 'Plan',
  instructions: PLAN_INSTRUCTIONS,
  permissionOverrides: [
    // Explicitly allow read-only / non-mutating tools
    { toolName: 'read_file', decision: 'allow' },
    { toolName: 'list_dir', decision: 'allow' },
    { toolName: 'grep_search', decision: 'allow' },
    { toolName: 'search_files', decision: 'allow' },
    { toolName: 'web_search', decision: 'allow' },
    { toolName: 'web_fetch', decision: 'allow' },
    { toolName: 'view_image', decision: 'allow' },
    { toolName: 'update_plan', decision: 'allow' },
    // Catch-all: deny everything else (mutating tools)
    { toolName: '*', decision: 'deny' },
  ],
};

/**
 * Code mode: standard coding (default).
 *
 * No special instructions beyond existing behavioral guidelines.
 * No permission overrides -- falls through to user config rules and
 * per-tool defaults.
 */
export const CODE_MODE: CollaborationMode = {
  id: 'code',
  name: 'Code',
  instructions: '',
  permissionOverrides: [],
};

/**
 * Execute mode: full autonomous execution.
 *
 * Permission overrides allow everything via a wildcard.
 * Instructions guide assumptions-first, independent execution.
 */
export const EXECUTE_MODE: CollaborationMode = {
  id: 'execute',
  name: 'Execute',
  instructions: EXECUTE_INSTRUCTIONS,
  permissionOverrides: [
    // Allow everything -- no approval needed
    { toolName: '*', decision: 'allow' },
  ],
};

// ============================================================================
// Mode Registry
// ============================================================================

/** Map of all built-in collaboration modes. */
export const BUILTIN_MODES: Map<string, CollaborationMode> = new Map([
  ['plan', PLAN_MODE],
  ['code', CODE_MODE],
  ['execute', EXECUTE_MODE],
]);

// ============================================================================
// Public API
// ============================================================================

/**
 * Get a collaboration mode by ID.
 *
 * @param id - Mode identifier. Defaults to 'code' if undefined.
 * @returns The collaboration mode definition.
 * @throws Error if the mode ID is not recognized.
 */
export function getMode(id?: string): CollaborationMode {
  const effectiveId = id ?? 'code';
  const mode = BUILTIN_MODES.get(effectiveId);
  if (!mode) {
    throw new Error(
      `Unknown collaboration mode: "${effectiveId}". ` +
      `Valid modes: ${[...BUILTIN_MODES.keys()].join(', ')}`,
    );
  }
  log().debug('Resolved collaboration mode', { id: effectiveId, name: mode.name });
  return mode;
}

/**
 * Combine mode permission overrides with user-defined permission rules.
 *
 * Mode overrides are prepended to the user rules array, leveraging the
 * existing first-match-wins semantics of the permission engine.
 *
 * @param modeId - Active mode identifier.
 * @param userRules - User-defined permission rules from config (tools.rules).
 * @returns Combined permission rules array (mode overrides first).
 */
export function getModePermissionRules(
  modeId: string,
  userRules?: PermissionRule[],
): PermissionRule[] {
  const mode = getMode(modeId);
  const modeRules = mode.permissionOverrides;
  const configRules = userRules ?? [];

  if (modeRules.length === 0) {
    return configRules;
  }

  if (configRules.length === 0) {
    return modeRules;
  }

  return [...modeRules, ...configRules];
}
