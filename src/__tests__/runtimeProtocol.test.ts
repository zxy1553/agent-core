/**
 * Tests for Runtime Event Protocol (Feature #81)
 *
 * Covers:
 * - Event family type aliases and classification helpers
 * - Outcome type definitions
 * - isTerminalEvent, getEventFamily, getEventOutcome helpers
 * - Every CoreEvent type maps to exactly one family
 */

import {
  getEventFamily,
  getEventOutcome,
  isRunEvent,
  isTurnEvent,
  isContentEvent,
  isToolEvent,
  isTaskEvent,
  isAgentEvent,
  isDiagnosticEvent,
  isTerminalEvent,
  ALL_EVENT_TYPES,
  type EventFamily,
} from '../runtimeProtocol';
import type { CoreEvent } from '../events';

// ---------------------------------------------------------------------------
// Family classification
// ---------------------------------------------------------------------------

describe('Event family classification', () => {
  it('classifies run lifecycle events', () => {
    expect(isRunEvent({ type: 'run_start' } as CoreEvent)).toBe(true);
    expect(isRunEvent({ type: 'run_complete', result: {} as any, outcome: 'completed' } as CoreEvent)).toBe(true);
    expect(isRunEvent({ type: 'run_error', error: new Error('x'), partial: false, outcome: 'failed' } as CoreEvent)).toBe(true);
    expect(isRunEvent({ type: 'run_interrupted', outcome: 'interrupted', turnIndex: 0 } as CoreEvent)).toBe(true);
    expect(isRunEvent({ type: 'content_delta', text: '' } as CoreEvent)).toBe(false);
  });

  it('classifies turn lifecycle events', () => {
    expect(isTurnEvent({ type: 'turn_start', turnIndex: 0, model: 'gpt-4o' } as CoreEvent)).toBe(true);
    expect(isTurnEvent({ type: 'turn_complete', turnIndex: 0, output: '', usage: {} as any, outcome: 'completed' } as CoreEvent)).toBe(true);
    expect(isTurnEvent({ type: 'run_start' } as CoreEvent)).toBe(false);
  });

  it('classifies content stream events', () => {
    expect(isContentEvent({ type: 'content_delta', text: 'hi' } as CoreEvent)).toBe(true);
    expect(isContentEvent({ type: 'content_done' } as CoreEvent)).toBe(true);
    expect(isContentEvent({ type: 'thinking_delta', text: 'hmm' } as CoreEvent)).toBe(true);
    expect(isContentEvent({ type: 'tool_call_start', toolName: 'x', args: {}, callId: '' } as CoreEvent)).toBe(false);
  });

  it('classifies tool lifecycle events', () => {
    expect(isToolEvent({ type: 'tool_call_start', toolName: 'x', args: {}, callId: '' } as CoreEvent)).toBe(true);
    expect(isToolEvent({ type: 'tool_call_done', toolName: 'x', result: '', duration: 0 } as CoreEvent)).toBe(true);
    expect(isToolEvent({ type: 'tool_approval_request', toolName: 'x', args: {}, requestId: '' } as CoreEvent)).toBe(true);
    expect(isToolEvent({ type: 'tool_approval_resolved', outcome: 'approved', requestId: '', toolName: '' } as CoreEvent)).toBe(true);
  });

  it('classifies task lifecycle events', () => {
    expect(isTaskEvent({ type: 'background_task_spawned', taskId: 'x', label: 'y' } as CoreEvent)).toBe(true);
    expect(isTaskEvent({ type: 'background_task_completed', taskId: 'x', label: 'y', result: '', elapsedMs: 0, outcome: 'completed' } as CoreEvent)).toBe(true);
    expect(isTaskEvent({ type: 'background_task_failed', taskId: 'x', label: 'y', error: '', elapsedMs: 0, outcome: 'failed' } as CoreEvent)).toBe(true);
    expect(isTaskEvent({ type: 'background_task_aborted', taskId: 'x', label: 'y', outcome: 'aborted' } as CoreEvent)).toBe(true);
    expect(isTaskEvent({ type: 'background_task_progress', taskId: 'x', message: '' } as CoreEvent)).toBe(true);
  });

  it('classifies agent lifecycle events', () => {
    expect(isAgentEvent({ type: 'subagent_spawned', agentId: 'x' } as CoreEvent)).toBe(true);
    expect(isAgentEvent({ type: 'subagent_completed', agentId: 'x', outcome: 'completed' } as CoreEvent)).toBe(true);
    expect(isAgentEvent({ type: 'run_start' } as CoreEvent)).toBe(false);
  });

  it('classifies diagnostic events', () => {
    expect(isDiagnosticEvent({ type: 'usage', turn: {} as any, cumulative: {} as any, totalCost: 0 } as CoreEvent)).toBe(true);
    expect(isDiagnosticEvent({ type: 'status', message: '' } as CoreEvent)).toBe(true);
    expect(isDiagnosticEvent({ type: 'lint_error', toolName: '', output: '' } as CoreEvent)).toBe(true);
    expect(isDiagnosticEvent({ type: 'checkpoint_created', checkpointId: '', label: '', fileCount: 0 } as CoreEvent)).toBe(true);
    expect(isDiagnosticEvent({ type: 'tool_surface_changed', diagnostics: {} as any } as CoreEvent)).toBe(true);
    expect(isDiagnosticEvent({ type: 'runtime_recovery', result: {} as any, turnIndex: 0 } as CoreEvent)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// getEventFamily
// ---------------------------------------------------------------------------

describe('getEventFamily', () => {
  it('returns correct family for every known event type', () => {
    const expectedFamilies: Record<string, EventFamily> = {
      run_start: 'run',
      run_complete: 'run',
      run_error: 'run',
      run_interrupted: 'run',
      turn_start: 'turn',
      turn_complete: 'turn',
      content_delta: 'content',
      content_done: 'content',
      thinking_delta: 'content',
      tool_call_start: 'tool',
      tool_call_done: 'tool',
      tool_approval_request: 'tool',
      tool_approval_resolved: 'tool',
      background_task_spawned: 'task',
      background_task_progress: 'task',
      background_task_completed: 'task',
      background_task_failed: 'task',
      background_task_aborted: 'task',
      subagent_spawned: 'agent',
      subagent_completed: 'agent',
      usage: 'diagnostic',
      turn_diff: 'diagnostic',
      lint_error: 'diagnostic',
      compaction_start: 'diagnostic',
      compaction_done: 'diagnostic',
      plan_update: 'diagnostic',
      checkpoint_created: 'diagnostic',
      checkpoint_restored: 'diagnostic',
      status: 'diagnostic',
      error: 'diagnostic',
      runtime_recovery: 'diagnostic',
      tool_surface_changed: 'diagnostic',
    };

    for (const [type, family] of Object.entries(expectedFamilies)) {
      expect(getEventFamily({ type } as CoreEvent)).toBe(family);
    }
  });

  it('every ALL_EVENT_TYPES member has a family', () => {
    for (const type of ALL_EVENT_TYPES) {
      expect(getEventFamily({ type } as CoreEvent)).toBeDefined();
    }
  });
});

// ---------------------------------------------------------------------------
// Terminal events
// ---------------------------------------------------------------------------

describe('isTerminalEvent', () => {
  it('identifies run terminal events', () => {
    expect(isTerminalEvent({ type: 'run_complete', result: {} as any, outcome: 'completed' } as CoreEvent)).toBe(true);
    expect(isTerminalEvent({ type: 'run_error', error: new Error('x'), partial: false, outcome: 'failed' } as CoreEvent)).toBe(true);
    expect(isTerminalEvent({ type: 'run_interrupted', outcome: 'interrupted', turnIndex: 0 } as CoreEvent)).toBe(true);
  });

  it('identifies task terminal events', () => {
    expect(isTerminalEvent({ type: 'background_task_completed', taskId: '', label: '', result: '', elapsedMs: 0, outcome: 'completed' } as CoreEvent)).toBe(true);
    expect(isTerminalEvent({ type: 'background_task_failed', taskId: '', label: '', error: '', elapsedMs: 0, outcome: 'failed' } as CoreEvent)).toBe(true);
    expect(isTerminalEvent({ type: 'background_task_aborted', taskId: '', label: '', outcome: 'aborted' } as CoreEvent)).toBe(true);
  });

  it('identifies agent terminal events', () => {
    expect(isTerminalEvent({ type: 'subagent_completed', agentId: '', outcome: 'completed' } as CoreEvent)).toBe(true);
  });

  it('does NOT mark non-terminal events', () => {
    expect(isTerminalEvent({ type: 'run_start' } as CoreEvent)).toBe(false);
    expect(isTerminalEvent({ type: 'content_delta', text: '' } as CoreEvent)).toBe(false);
    expect(isTerminalEvent({ type: 'tool_call_start', toolName: '', args: {}, callId: '' } as CoreEvent)).toBe(false);
    expect(isTerminalEvent({ type: 'background_task_spawned', taskId: '', label: '' } as CoreEvent)).toBe(false);
    expect(isTerminalEvent({ type: 'subagent_spawned', agentId: '' } as CoreEvent)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// getEventOutcome
// ---------------------------------------------------------------------------

describe('getEventOutcome', () => {
  it('extracts outcome from terminal events', () => {
    expect(getEventOutcome({ type: 'run_complete', result: {} as any, outcome: 'completed' } as CoreEvent)).toBe('completed');
    expect(getEventOutcome({ type: 'run_error', error: new Error('x'), partial: false, outcome: 'failed' } as CoreEvent)).toBe('failed');
    expect(getEventOutcome({ type: 'run_interrupted', outcome: 'interrupted', turnIndex: 0 } as CoreEvent)).toBe('interrupted');
    expect(getEventOutcome({ type: 'background_task_completed', taskId: '', label: '', result: '', elapsedMs: 0, outcome: 'completed' } as CoreEvent)).toBe('completed');
    expect(getEventOutcome({ type: 'tool_approval_resolved', outcome: 'approved', requestId: '', toolName: '' } as CoreEvent)).toBe('approved');
  });

  it('returns undefined for non-terminal events', () => {
    expect(getEventOutcome({ type: 'run_start' } as CoreEvent)).toBeUndefined();
    expect(getEventOutcome({ type: 'content_delta', text: '' } as CoreEvent)).toBeUndefined();
    expect(getEventOutcome({ type: 'status', message: '' } as CoreEvent)).toBeUndefined();
  });
});
