/**
 * Tests for Task Family types (Feature #82)
 *
 * Covers:
 * - TaskFamilyKind enum values
 * - toTaskFamilyState() mapping from each manager's state type
 * - toTaskFamilyResult() mapping from each manager's result type
 * - Edge cases: unknown states default to 'failed'
 */

import {
  toTaskFamilyState,
  toTaskFamilyResult,
  TASK_FAMILY_KINDS,
  TASK_FAMILY_TERMINAL_STATES,
  isTerminalTaskState,
  type TaskFamilyKind,
  type TaskFamilyState,
  type TaskFamilyResult,
} from '../taskFamily';

describe('TaskFamilyKind', () => {
  it('includes all three execution families', () => {
    expect(TASK_FAMILY_KINDS).toEqual(['foreground', 'background_shell', 'subagent']);
  });
});

describe('toTaskFamilyState', () => {
  it('maps TaskManager states (Feature 21)', () => {
    expect(toTaskFamilyState('pending')).toBe('pending');
    expect(toTaskFamilyState('running')).toBe('running');
    expect(toTaskFamilyState('completed')).toBe('completed');
    expect(toTaskFamilyState('failed')).toBe('failed');
    expect(toTaskFamilyState('aborted')).toBe('aborted');
    expect(toTaskFamilyState('aborting')).toBe('aborted');
  });

  it('maps BackgroundTaskManager states (Feature 22)', () => {
    expect(toTaskFamilyState('pending')).toBe('pending');
    expect(toTaskFamilyState('running')).toBe('running');
    expect(toTaskFamilyState('completed')).toBe('completed');
    expect(toTaskFamilyState('failed')).toBe('failed');
    expect(toTaskFamilyState('aborted')).toBe('aborted');
  });

  it('maps SubAgentManager states (Feature 18)', () => {
    expect(toTaskFamilyState('running')).toBe('running');
    expect(toTaskFamilyState('completed')).toBe('completed');
    expect(toTaskFamilyState('failed')).toBe('failed');
    expect(toTaskFamilyState('aborted')).toBe('aborted');
  });

  it('defaults unknown states to failed', () => {
    expect(toTaskFamilyState('unknown_state' as any)).toBe('failed');
  });
});

describe('toTaskFamilyResult', () => {
  it('maps a success result', () => {
    const result = toTaskFamilyResult({ success: true, output: 'done' });
    expect(result).toEqual({ success: true, output: 'done', error: undefined, elapsedMs: undefined });
  });

  it('maps a failure result', () => {
    const result = toTaskFamilyResult({ success: false, error: 'boom' });
    expect(result).toEqual({ success: false, output: undefined, error: 'boom', elapsedMs: undefined });
  });

  it('includes elapsedMs when provided', () => {
    const result = toTaskFamilyResult({ success: true, output: 'ok', elapsedMs: 1234 });
    expect(result.elapsedMs).toBe(1234);
  });

  it('handles minimal input (success only)', () => {
    const result = toTaskFamilyResult({ success: true });
    expect(result.success).toBe(true);
    expect(result.output).toBeUndefined();
  });
});

describe('isTerminalTaskState', () => {
  it('identifies terminal states', () => {
    expect(isTerminalTaskState('completed')).toBe(true);
    expect(isTerminalTaskState('failed')).toBe(true);
    expect(isTerminalTaskState('aborted')).toBe(true);
  });

  it('identifies non-terminal states', () => {
    expect(isTerminalTaskState('pending')).toBe(false);
    expect(isTerminalTaskState('running')).toBe(false);
  });
});

describe('TASK_FAMILY_TERMINAL_STATES', () => {
  it('contains exactly the 3 terminal states', () => {
    expect(TASK_FAMILY_TERMINAL_STATES).toEqual(new Set(['completed', 'failed', 'aborted']));
  });
});
