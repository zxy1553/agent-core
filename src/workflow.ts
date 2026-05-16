import type { ToolDefinition } from './types';

export type WorkflowLevel = 'trivial' | 'standard' | 'structured';

export interface UserIntentFlags {
  inspectOnly: boolean;
  noCodeChanges: boolean;
  exactScope: boolean;
  compareImplementations: boolean;
}

export interface WorkflowState {
  level: WorkflowLevel;
  requiresRepoInspection: boolean;
  requiresPlan: boolean;
  requiresVerification: boolean;
  hasObservedCodebase: boolean;
  hasUpdatedPlan: boolean;
  hasMutatedFiles: boolean;
  hasAttemptedVerification: boolean;
  recoveryTurnUsed: boolean;
}

export type WorkflowViolationType =
  | 'missing_observation'
  | 'missing_plan'
  | 'missing_verification'
  | 'mutation_in_inspect_only'
  | 'mutation_in_no_changes';

export interface WorkflowViolation {
  type: WorkflowViolationType;
  message: string;
}

export interface WorkflowBootstrap {
  level: WorkflowLevel;
  intent: UserIntentFlags;
  state: WorkflowState;
}

// ---------------------------------------------------------------------------
// Read-only tool names that count as codebase observation
// ---------------------------------------------------------------------------
const OBSERVATION_TOOLS = new Set([
  'read_file', 'list_dir', 'search_files', 'grep_search',
  'file_exists', 'view_image',
]);

// MCP tools that look like file exploration (server__tool pattern)
function isMcpObservationTool(toolName: string): boolean {
  const lower = toolName.toLowerCase();
  return lower.includes('search') || lower.includes('read') || lower.includes('list')
    || lower.includes('get') || lower.includes('find');
}

// Tools that mutate the filesystem
const MUTATION_TOOLS = new Set([
  'write_file', 'edit_file', 'apply_patch', 'multi_edit_file', 'multi_edit', 'delete_file',
]);

// Tools that constitute a verification attempt
const VERIFICATION_TOOLS = new Set([
  'execute_command', 'spawn_background_task',
]);

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

function inferUserIntentFlags(input: string): UserIntentFlags {
  const text = input.toLowerCase();
  return {
    inspectOnly: /(look at|inspect|analyze|review|compare|tell me how|explain how|check |examine)/.test(text)
      && !/(fix|implement|change|edit|write|modify|patch|refactor|create|add |update )/.test(text),
    noCodeChanges: /(don't change|do not change|no code changes|read[- ]only|inspect only|don't modify|do not modify|don't edit|do not edit)/.test(text),
    exactScope: /(only |just |do not refactor|don't refactor|don't touch|do not touch|nothing else)/.test(text),
    compareImplementations: /compare|implementation|how .* implemented|look at .* and tell me why/.test(text),
  };
}

export function classifyWorkflow(input: string, tools: ToolDefinition[]): WorkflowBootstrap {
  const text = input.toLowerCase();
  const intent = inferUserIntentFlags(input);
  const hasPlanTool = tools.some((t) => t.name === 'update_plan');

  const structuredSignals = [
    /add tests?/.test(text),
    /verify|build|lint|typecheck/.test(text),
    /implement/.test(text),
    /refactor/.test(text),
    /\b(and|then)\b/.test(text),
  ].filter(Boolean).length;

  const repoSignals = /(src\/|src\\|file|codebase|implementation|prompt\.ts|runner\.ts|bug|repo|component|project)/.test(text)
    || intent.compareImplementations
    || intent.inspectOnly;

  let level: WorkflowLevel = 'trivial';
  if (structuredSignals >= 2 || (hasPlanTool && /implement/.test(text) && /test/.test(text))) {
    level = 'structured';
  } else if (repoSignals || /fix|change|edit|modify|write|patch/.test(text)) {
    level = 'standard';
  }

  const state: WorkflowState = {
    level,
    requiresRepoInspection: level !== 'trivial' && (repoSignals || intent.compareImplementations),
    requiresPlan: level === 'structured' && hasPlanTool,
    requiresVerification: level === 'structured' || /test|verify|build|lint|typecheck/.test(text),
    hasObservedCodebase: false,
    hasUpdatedPlan: false,
    hasMutatedFiles: false,
    hasAttemptedVerification: false,
    recoveryTurnUsed: false,
  };

  return { level, intent, state };
}

// ---------------------------------------------------------------------------
// State tracking
// ---------------------------------------------------------------------------

export function updateWorkflowStateFromTool(
  state: WorkflowState,
  toolName: string,
): WorkflowState {
  const next = { ...state };

  if (OBSERVATION_TOOLS.has(toolName) || isMcpObservationTool(toolName)) {
    next.hasObservedCodebase = true;
  }

  if (toolName === 'update_plan') {
    next.hasUpdatedPlan = true;
  }

  if (MUTATION_TOOLS.has(toolName)) {
    next.hasMutatedFiles = true;
  }

  if (VERIFICATION_TOOLS.has(toolName)) {
    next.hasAttemptedVerification = true;
  }

  return next;
}

// ---------------------------------------------------------------------------
// Completion validation (Phase C)
// ---------------------------------------------------------------------------

export function validateWorkflowCompletion(state: WorkflowState): WorkflowViolation | null {
  if (state.requiresRepoInspection && !state.hasObservedCodebase) {
    return {
      type: 'missing_observation',
      message: 'Repository-grounded task attempted completion without observation.',
    };
  }

  if (state.requiresPlan && !state.hasUpdatedPlan) {
    return {
      type: 'missing_plan',
      message: 'Structured task attempted completion without a plan update.',
    };
  }

  if (state.requiresVerification && state.hasMutatedFiles && !state.hasAttemptedVerification) {
    return {
      type: 'missing_verification',
      message: 'Mutating task attempted completion without verification.',
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Command obedience validation (Phase D)
// ---------------------------------------------------------------------------

export function validateCommandObedience(
  intent: UserIntentFlags,
  state: WorkflowState,
): WorkflowViolation | null {
  if (intent.inspectOnly && state.hasMutatedFiles) {
    return {
      type: 'mutation_in_inspect_only',
      message: 'The user asked for inspection only, but files were modified.',
    };
  }

  if (intent.noCodeChanges && state.hasMutatedFiles) {
    return {
      type: 'mutation_in_no_changes',
      message: 'The user explicitly requested no code changes, but files were modified.',
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Recovery turn message (Phase C)
// ---------------------------------------------------------------------------

const RECOVERY_MESSAGES: Record<string, string> = {
  missing_observation: `<workflow_correction>
You are attempting to finish too early.
Before completing this task, you MUST first inspect the relevant code/files using read_file, grep_search, or similar tools.
Then continue the task based on what you find.
Do NOT answer from memory -- use tools to observe the actual codebase first.
</workflow_correction>`,

  missing_plan: `<workflow_correction>
You are attempting to finish a complex multi-step task without creating a plan.
Before completing, call update_plan to outline your steps, then execute them.
Break the work into clear steps and track your progress.
</workflow_correction>`,

  missing_verification: `<workflow_correction>
You modified files but have not verified the changes.
Before completing, run an appropriate verification step:
- For code changes: run tests, type checker, or build command via execute_command
- If no verification tool is available, explain why verification was skipped.
Do NOT claim success without attempting verification.
</workflow_correction>`,

  mutation_in_inspect_only: `<workflow_correction>
The user asked you to INSPECT ONLY, but you modified files.
This violates the user's explicit instruction.
Undo any changes and provide only the requested analysis/information.
</workflow_correction>`,

  mutation_in_no_changes: `<workflow_correction>
The user explicitly asked for NO CODE CHANGES, but you modified files.
This violates the user's explicit instruction.
Undo any changes and provide only the requested information.
</workflow_correction>`,
};

/**
 * Build a recovery turn message for a workflow violation.
 * Returns null if no recovery message exists for the violation type.
 */
export function buildRecoveryMessage(violation: WorkflowViolation): string {
  return RECOVERY_MESSAGES[violation.type] || violation.message;
}
