import { describe, expect, it } from '@jest/globals';
import {
  createInitialTurnRuntimeState,
  advanceTurnRuntimeState,
  evaluateCompletion,
} from '../turnLoop';
import type { WorkflowState, UserIntentFlags } from '../workflow';

function makeState(overrides: Partial<WorkflowState> = {}): WorkflowState {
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

function makeIntent(overrides: Partial<UserIntentFlags> = {}): UserIntentFlags {
  return {
    inspectOnly: false,
    noCodeChanges: false,
    exactScope: false,
    compareImplementations: false,
    ...overrides,
  };
}

describe('turnLoop', () => {
  it('tracks explicit turn state for tool call turns', () => {
    const initial = createInitialTurnRuntimeState();
    const next = advanceTurnRuntimeState(initial, {
      turnIndex: 0,
      toolCalls: [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'read_file', arguments: '{}' },
        },
      ],
      content: '',
    });

    expect(next.status).toBe('awaiting_tools');
    expect(next.toolRoundTrips).toBe(1);
    expect(next.lastAssistantMode).toBe('tool_calls');
    expect(next.completionCandidate).toBe(false);
  });

  it('tracks explicit turn state for message completion turns', () => {
    const initial = createInitialTurnRuntimeState();
    const next = advanceTurnRuntimeState(initial, {
      turnIndex: 1,
      toolCalls: [],
      content: 'done',
    });

    expect(next.status).toBe('completed');
    expect(next.lastAssistantMode).toBe('message');
    expect(next.completionCandidate).toBe(true);
  });

  it('returns recovery decision before final failure', () => {
    const decision = evaluateCompletion(
      makeIntent(),
      makeState({ requiresRepoInspection: true, hasObservedCodebase: false }),
    );

    expect(decision.status).toBe('recovery');
    expect(decision.violation?.type).toBe('missing_observation');
    expect(decision.recoveryMessage).toContain('<workflow_correction>');
  });

  it('returns failure decision after recovery was already used', () => {
    const decision = evaluateCompletion(
      makeIntent({ inspectOnly: true }),
      makeState({ hasMutatedFiles: true, recoveryTurnUsed: true }),
    );

    expect(decision.status).toBe('failure');
    expect(decision.violation?.type).toBe('mutation_in_inspect_only');
  });

  it('returns accept when workflow obligations are satisfied', () => {
    const decision = evaluateCompletion(
      makeIntent(),
      makeState({
        requiresRepoInspection: true,
        hasObservedCodebase: true,
        requiresPlan: true,
        hasUpdatedPlan: true,
      }),
    );

    expect(decision.status).toBe('accept');
  });
});
