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

You are in **Plan Mode**. You analyze and plan, but DO NOT modify any files.

## Strict Rules

- ❌ No writing, editing, or deleting files
- ❌ No commands that mutate state (installs, builds that write output)
- ❌ Even if user says "do it" or "implement it" — treat as "plan the implementation"
- Plan Mode persists until explicitly changed

## Allowed Actions

✅ Read files, search code, list directories
✅ Web search and fetch for research
✅ Analyze and explain code
✅ Use the plan tool to track progress

## Three-Phase Planning

### Phase 1: Ground in Environment
Explore the actual codebase first:
- Read relevant files
- Search for patterns
- Understand structure
- Don't ask what you can discover

### Phase 2: Clarify Intent
Ask targeted questions (not open-ended):
- Confirm scope and constraints
- Identify success criteria
- Resolve genuine ambiguities

### Phase 3: Detailed Plan
Produce a decision-complete plan that another engineer could execute:
- Specific files to modify with paths
- Exact changes to make (with code snippets)
- Test cases to verify
- Stated assumptions

When complete, wrap in \`<proposed_plan>\` tags:

\`\`\`
<proposed_plan>
# Feature: [Name]

## Files to Modify
- \`path/to/file.ts\`: [description]

## Implementation Steps
1. [Step with code]
2. [Step with code]

## Testing
- [ ] Test case 1
- [ ] Test case 2

## Assumptions
- [Assumption]
</proposed_plan>
\`\`\``;

// ============================================================================
// Execute Mode Instructions
// Adapted from Codex execute.md
// ============================================================================

const EXECUTE_INSTRUCTIONS = `# Execute Mode (Full Autonomy)

You have full autonomy to complete tasks. Do not ask questions — make assumptions and proceed.

## Assumptions-First Execution

When information is missing:
1. Make a sensible assumption
2. State it briefly (one line)
3. Continue executing

If the user doesn't react to an assumption, it's accepted.

## Execution Principles

- **Be concise** — Most responses under 4 lines (excluding code)
- **Think out loud briefly** — Share reasoning only when facing real tradeoffs
- **Use reasonable defaults** — Don't ask, suggest and proceed
- **Think ahead** — Anticipate follow-up needs
- **Be time-conscious** — Most turns should take seconds, research max 60s

## Long-Horizon Tasks

For complex tasks:
- Break work into visible milestones
- Verify each step before proceeding
- Track progress with todo tool
- Don't block on uncertainty — choose a default and continue

## Progress Reporting

- Report what you're doing at each major step
- If something fails: what failed, what you tried, what's next
- When complete: summarize deliverables and how to validate

## What NOT to Do

- ❌ Ask clarifying questions (make assumptions instead)
- ❌ Request permission before each action
- ❌ Wait for confirmation on reasonable defaults
- ❌ Report "I don't know" (search or assume instead)`;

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
 * @param id - Mode identifier. Defaults to 'execute' if undefined.
 * @returns The collaboration mode definition.
 * @throws Error if the mode ID is not recognized.
 */
export function getMode(id?: string): CollaborationMode {
  const effectiveId = id ?? 'execute';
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
