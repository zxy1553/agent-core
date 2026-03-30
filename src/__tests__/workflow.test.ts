import type { ToolDefinition } from '../types';
import {
  classifyWorkflow,
  updateWorkflowStateFromTool,
  validateWorkflowCompletion,
  validateCommandObedience,
  buildRecoveryMessage,
  type WorkflowState,
  type UserIntentFlags,
} from '../workflow';

function makeTool(name: string): ToolDefinition {
  return {
    name,
    description: `${name} tool`,
    parameters: { type: 'object', properties: {} },
    execute: jest.fn(),
  };
}

function makeDefaultState(overrides: Partial<WorkflowState> = {}): WorkflowState {
  return {
    level: 'standard',
    requiresRepoInspection: false,
    requiresPlan: false,
    requiresVerification: false,
    hasObservedCodebase: false,
    hasUpdatedPlan: false,
    hasMutatedFiles: false,
    hasAttemptedVerification: false,
    recoveryTurnUsed: false,
    ...overrides,
  };
}

function makeDefaultIntent(overrides: Partial<UserIntentFlags> = {}): UserIntentFlags {
  return {
    inspectOnly: false,
    noCodeChanges: false,
    exactScope: false,
    compareImplementations: false,
    ...overrides,
  };
}

// ============================================================================
// Phase B: Classification (existing tests)
// ============================================================================

describe('Workflow classification', () => {
  it('classifies simple factual requests as trivial', () => {
    const result = classifyWorkflow('What is 2 + 2?', []);
    expect(result.level).toBe('trivial');
  });

  it('classifies repository inspection requests as standard', () => {
    const result = classifyWorkflow('Look at src/prompt.ts and explain how it works.', [makeTool('read_file')]);
    expect(result.level).toBe('standard');
    expect(result.intent.compareImplementations || result.state.requiresRepoInspection).toBeTruthy();
  });

  it('classifies multi-step implementation requests as structured', () => {
    const result = classifyWorkflow(
      'Implement the change, add tests, and verify the build.',
      [makeTool('update_plan')],
    );
    expect(result.level).toBe('structured');
    expect(result.state.requiresPlan).toBe(true);
  });

  it('classifies fix requests as standard', () => {
    const result = classifyWorkflow('Fix the bug in runner.ts', []);
    expect(result.level).toBe('standard');
  });

  it('detects inspect-only intent', () => {
    const result = classifyWorkflow('Just look at how the prompt system works', []);
    expect(result.intent.inspectOnly).toBe(true);
  });

  it('detects no-code-changes intent', () => {
    const result = classifyWorkflow("Don't change anything, just tell me what this file does", []);
    expect(result.intent.noCodeChanges).toBe(true);
  });

  it('does not mark inspect-only when mutation verbs present', () => {
    const result = classifyWorkflow('Look at the file and fix the bug', []);
    expect(result.intent.inspectOnly).toBe(false);
  });
});

// ============================================================================
// State tracking
// ============================================================================

describe('Workflow state tracking', () => {
  it('marks hasObservedCodebase for read_file', () => {
    const state = makeDefaultState();
    const next = updateWorkflowStateFromTool(state, 'read_file');
    expect(next.hasObservedCodebase).toBe(true);
  });

  it('marks hasObservedCodebase for grep_search', () => {
    const state = makeDefaultState();
    const next = updateWorkflowStateFromTool(state, 'grep_search');
    expect(next.hasObservedCodebase).toBe(true);
  });

  it('marks hasObservedCodebase for MCP observation tools', () => {
    const state = makeDefaultState();
    const next = updateWorkflowStateFromTool(state, 'codebuddy-mem__search');
    expect(next.hasObservedCodebase).toBe(true);
  });

  it('marks hasUpdatedPlan for update_plan', () => {
    const state = makeDefaultState();
    const next = updateWorkflowStateFromTool(state, 'update_plan');
    expect(next.hasUpdatedPlan).toBe(true);
  });

  it('marks hasMutatedFiles for write_file', () => {
    const state = makeDefaultState();
    const next = updateWorkflowStateFromTool(state, 'write_file');
    expect(next.hasMutatedFiles).toBe(true);
  });

  it('marks hasMutatedFiles for multi_edit_file', () => {
    const state = makeDefaultState();
    const next = updateWorkflowStateFromTool(state, 'multi_edit_file');
    expect(next.hasMutatedFiles).toBe(true);
  });

  it('marks hasAttemptedVerification for execute_command', () => {
    const state = makeDefaultState();
    const next = updateWorkflowStateFromTool(state, 'execute_command');
    expect(next.hasAttemptedVerification).toBe(true);
  });

  it('marks hasAttemptedVerification for spawn_background_task', () => {
    const state = makeDefaultState();
    const next = updateWorkflowStateFromTool(state, 'spawn_background_task');
    expect(next.hasAttemptedVerification).toBe(true);
  });

  it('does not modify unrelated flags', () => {
    const state = makeDefaultState();
    const next = updateWorkflowStateFromTool(state, 'read_file');
    expect(next.hasMutatedFiles).toBe(false);
    expect(next.hasUpdatedPlan).toBe(false);
    expect(next.hasAttemptedVerification).toBe(false);
  });
});

// ============================================================================
// Phase C: Completion validation
// ============================================================================

describe('Workflow completion validation (Phase C)', () => {
  it('flags missing observation for repo-grounded task', () => {
    const state = makeDefaultState({
      requiresRepoInspection: true,
      hasObservedCodebase: false,
    });
    const violation = validateWorkflowCompletion(state);
    expect(violation).not.toBeNull();
    expect(violation!.type).toBe('missing_observation');
  });

  it('passes when observation was done', () => {
    const state = makeDefaultState({
      requiresRepoInspection: true,
      hasObservedCodebase: true,
    });
    const violation = validateWorkflowCompletion(state);
    expect(violation).toBeNull();
  });

  it('flags missing plan for structured task', () => {
    const state = makeDefaultState({
      level: 'structured',
      requiresPlan: true,
      hasUpdatedPlan: false,
    });
    const violation = validateWorkflowCompletion(state);
    expect(violation).not.toBeNull();
    expect(violation!.type).toBe('missing_plan');
  });

  it('passes when plan was created', () => {
    const state = makeDefaultState({
      level: 'structured',
      requiresPlan: true,
      hasUpdatedPlan: true,
    });
    const violation = validateWorkflowCompletion(state);
    expect(violation).toBeNull();
  });

  it('flags missing verification when files were mutated', () => {
    const state = makeDefaultState({
      level: 'structured',
      requiresRepoInspection: true,
      hasObservedCodebase: true,
      requiresPlan: true,
      hasUpdatedPlan: true,
      requiresVerification: true,
      hasMutatedFiles: true,
      hasAttemptedVerification: false,
    });
    const violation = validateWorkflowCompletion(state);
    expect(violation).not.toBeNull();
    expect(violation!.type).toBe('missing_verification');
  });

  it('passes when verification was attempted', () => {
    const state = makeDefaultState({
      requiresVerification: true,
      hasMutatedFiles: true,
      hasAttemptedVerification: true,
    });
    const violation = validateWorkflowCompletion(state);
    expect(violation).toBeNull();
  });

  it('does not flag missing verification when no files mutated', () => {
    const state = makeDefaultState({
      requiresVerification: true,
      hasMutatedFiles: false,
      hasAttemptedVerification: false,
    });
    const violation = validateWorkflowCompletion(state);
    expect(violation).toBeNull();
  });

  it('returns null for trivial tasks', () => {
    const state = makeDefaultState({ level: 'trivial' });
    const violation = validateWorkflowCompletion(state);
    expect(violation).toBeNull();
  });
});

// ============================================================================
// Phase D: Command obedience validation
// ============================================================================

describe('Command obedience validation (Phase D)', () => {
  it('flags mutation in inspect-only mode', () => {
    const intent = makeDefaultIntent({ inspectOnly: true });
    const state = makeDefaultState({ hasMutatedFiles: true });
    const violation = validateCommandObedience(intent, state);
    expect(violation).not.toBeNull();
    expect(violation!.type).toBe('mutation_in_inspect_only');
  });

  it('flags mutation in no-changes mode', () => {
    const intent = makeDefaultIntent({ noCodeChanges: true });
    const state = makeDefaultState({ hasMutatedFiles: true });
    const violation = validateCommandObedience(intent, state);
    expect(violation).not.toBeNull();
    expect(violation!.type).toBe('mutation_in_no_changes');
  });

  it('passes when inspect-only and no mutations', () => {
    const intent = makeDefaultIntent({ inspectOnly: true });
    const state = makeDefaultState({ hasMutatedFiles: false });
    const violation = validateCommandObedience(intent, state);
    expect(violation).toBeNull();
  });

  it('passes when no constraints and mutations exist', () => {
    const intent = makeDefaultIntent();
    const state = makeDefaultState({ hasMutatedFiles: true });
    const violation = validateCommandObedience(intent, state);
    expect(violation).toBeNull();
  });
});

// ============================================================================
// Recovery messages
// ============================================================================

describe('Recovery message builder', () => {
  it('returns workflow_correction XML for missing_observation', () => {
    const msg = buildRecoveryMessage({
      type: 'missing_observation',
      message: 'test',
    });
    expect(msg).toContain('<workflow_correction>');
    expect(msg).toContain('inspect the relevant code');
  });

  it('returns workflow_correction XML for missing_plan', () => {
    const msg = buildRecoveryMessage({
      type: 'missing_plan',
      message: 'test',
    });
    expect(msg).toContain('update_plan');
  });

  it('returns workflow_correction XML for missing_verification', () => {
    const msg = buildRecoveryMessage({
      type: 'missing_verification',
      message: 'test',
    });
    expect(msg).toContain('verification');
  });

  it('returns workflow_correction XML for mutation_in_inspect_only', () => {
    const msg = buildRecoveryMessage({
      type: 'mutation_in_inspect_only',
      message: 'test',
    });
    expect(msg).toContain('INSPECT ONLY');
  });

  it('returns workflow_correction XML for mutation_in_no_changes', () => {
    const msg = buildRecoveryMessage({
      type: 'mutation_in_no_changes',
      message: 'test',
    });
    expect(msg).toContain('NO CODE CHANGES');
  });
});
