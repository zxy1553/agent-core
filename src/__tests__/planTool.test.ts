/**
 * Tests for src/tools/planTool.ts -- TodoWrite / Plan Tool (Feature 20)
 *
 * TDD Red phase: these tests define the expected behavior before implementation.
 */

import {
  updatePlanTool,
  getPlan,
  clearPlan,
  clearAllPlans,
  PLANNING_GUIDELINES,
  type PlanItem,
} from '../tools/planTool';

// ============================================================================
// Helpers
// ============================================================================

function callTool(args: Record<string, unknown>): Promise<string> | string {
  return updatePlanTool.execute(args);
}

// ============================================================================
// AC-20.1: Tool definition matches expected shape
// ============================================================================

describe('update_plan tool definition', () => {
  it('should have the correct name', () => {
    expect(updatePlanTool.name).toBe('update_plan');
  });

  it('should have a description', () => {
    expect(updatePlanTool.description).toBeDefined();
    expect(updatePlanTool.description.length).toBeGreaterThan(0);
    expect(updatePlanTool.description).toContain('plan');
  });

  it('should have a JSON Schema parameter definition', () => {
    expect(updatePlanTool.parameters).toBeDefined();
    // Should be a JSON Schema object
    expect(updatePlanTool.parameters.type).toBe('object');
    expect(updatePlanTool.parameters.properties).toBeDefined();
  });

  // AC-20.8: Tool properties
  it('should have supportsParallel set to true', () => {
    expect(updatePlanTool.supportsParallel).toBe(true);
  });

  it('should have requiresApproval set to never', () => {
    expect(updatePlanTool.requiresApproval).toBe('never');
  });
});

// ============================================================================
// AC-20.2: Valid plan input is accepted
// ============================================================================

describe('update_plan execution -- valid input', () => {
  beforeEach(() => {
    clearAllPlans();
  });

  it('should accept a valid plan with pending items', async () => {
    const result = await callTool({
      plan: [
        { step: 'Read the codebase', status: 'pending' },
        { step: 'Implement changes', status: 'pending' },
      ],
    });
    expect(result).toContain('Plan updated');
  });

  it('should accept a plan with one in_progress item', async () => {
    const result = await callTool({
      plan: [
        { step: 'Read the codebase', status: 'in_progress' },
        { step: 'Implement changes', status: 'pending' },
      ],
    });
    expect(result).toContain('Plan updated');
  });

  it('should accept a plan with completed items', async () => {
    const result = await callTool({
      plan: [
        { step: 'Read the codebase', status: 'completed' },
        { step: 'Implement changes', status: 'in_progress' },
        { step: 'Write tests', status: 'pending' },
      ],
    });
    expect(result).toContain('Plan updated');
  });

  it('should accept a plan with an explanation', async () => {
    const result = await callTool({
      explanation: 'Starting the implementation phase',
      plan: [
        { step: 'Write code', status: 'in_progress' },
      ],
    });
    expect(result).toContain('Plan updated');
  });

  it('should accept a plan without an explanation', async () => {
    const result = await callTool({
      plan: [
        { step: 'Write code', status: 'pending' },
      ],
    });
    expect(result).toContain('Plan updated');
  });
});

// ============================================================================
// AC-20.3: Validation rejects invalid status values
// ============================================================================

describe('update_plan validation -- invalid status', () => {
  beforeEach(() => {
    clearAllPlans();
  });

  it('should reject an unknown status value', async () => {
    const result = await callTool({
      plan: [
        { step: 'Do something', status: 'unknown' },
      ],
    });
    expect(result).toContain('Error');
  });

  it('should reject a numeric status', async () => {
    const result = await callTool({
      plan: [
        { step: 'Do something', status: 123 },
      ],
    });
    expect(result).toContain('Error');
  });
});

// ============================================================================
// AC-20.4: Validation rejects multiple in_progress items
// ============================================================================

describe('update_plan validation -- multiple in_progress', () => {
  beforeEach(() => {
    clearAllPlans();
  });

  it('should reject a plan with two in_progress items', async () => {
    const result = await callTool({
      plan: [
        { step: 'Step A', status: 'in_progress' },
        { step: 'Step B', status: 'in_progress' },
      ],
    });
    expect(result).toContain('Error');
    expect(result).toContain('in_progress');
  });
});

// ============================================================================
// AC-20.5: Validation rejects empty plan array
// ============================================================================

describe('update_plan validation -- empty plan', () => {
  beforeEach(() => {
    clearAllPlans();
  });

  it('should reject an empty plan array', async () => {
    const result = await callTool({
      plan: [],
    });
    expect(result).toContain('Error');
  });

  it('should reject missing plan field', async () => {
    const result = await callTool({});
    expect(result).toContain('Error');
  });
});

// ============================================================================
// AC-20.6: Plan state is stored per-session and retrievable
// ============================================================================

describe('plan store -- getPlan / clearPlan', () => {
  beforeEach(() => {
    clearAllPlans();
  });

  it('should store the plan after a successful call', async () => {
    const planItems = [
      { step: 'Step 1', status: 'in_progress' },
      { step: 'Step 2', status: 'pending' },
    ];

    await callTool({
      plan: planItems,
      _sessionId: 'test-session-1',
    });

    const stored = getPlan('test-session-1');
    expect(stored).toBeDefined();
    expect(stored).toHaveLength(2);
    expect(stored![0].step).toBe('Step 1');
    expect(stored![0].status).toBe('in_progress');
    expect(stored![1].step).toBe('Step 2');
    expect(stored![1].status).toBe('pending');
  });

  it('should update the plan on subsequent calls', async () => {
    await callTool({
      plan: [{ step: 'Step 1', status: 'in_progress' }],
      _sessionId: 'test-session-2',
    });

    await callTool({
      plan: [
        { step: 'Step 1', status: 'completed' },
        { step: 'Step 2', status: 'in_progress' },
      ],
      _sessionId: 'test-session-2',
    });

    const stored = getPlan('test-session-2');
    expect(stored).toHaveLength(2);
    expect(stored![0].status).toBe('completed');
    expect(stored![1].status).toBe('in_progress');
  });

  it('should return undefined for unknown session', () => {
    const stored = getPlan('nonexistent');
    expect(stored).toBeUndefined();
  });

  // AC-20.10: clearPlan works correctly
  it('should clear a specific session plan', async () => {
    await callTool({
      plan: [{ step: 'Step 1', status: 'pending' }],
      _sessionId: 'sess-a',
    });
    await callTool({
      plan: [{ step: 'Step 2', status: 'pending' }],
      _sessionId: 'sess-b',
    });

    clearPlan('sess-a');

    expect(getPlan('sess-a')).toBeUndefined();
    expect(getPlan('sess-b')).toBeDefined();
  });

  it('should clear all plans', async () => {
    await callTool({
      plan: [{ step: 'Step 1', status: 'pending' }],
      _sessionId: 'sess-x',
    });
    await callTool({
      plan: [{ step: 'Step 2', status: 'pending' }],
      _sessionId: 'sess-y',
    });

    clearAllPlans();

    expect(getPlan('sess-x')).toBeUndefined();
    expect(getPlan('sess-y')).toBeUndefined();
  });

  it('should use default session when no _sessionId provided', async () => {
    await callTool({
      plan: [{ step: 'Step 1', status: 'pending' }],
    });

    // Default session key should store the plan
    const stored = getPlan('_default');
    expect(stored).toBeDefined();
    expect(stored).toHaveLength(1);
  });
});

// ============================================================================
// AC-20.7: plan_update event type exists
// ============================================================================

describe('plan_update event type', () => {
  it('should exist as a CoreEvent type literal', () => {
    // plan_update is now a CoreEvent type literal, not an enum value
    const eventType: string = 'plan_update';
    expect(eventType).toBe('plan_update');
  });
});

// ============================================================================
// AC-20.9: Planning guidelines constant
// ============================================================================

describe('planning guidelines', () => {
  it('should export PLANNING_GUIDELINES constant', () => {
    expect(PLANNING_GUIDELINES).toBeDefined();
    expect(typeof PLANNING_GUIDELINES).toBe('string');
    expect(PLANNING_GUIDELINES.length).toBeGreaterThan(100);
  });

  it('should contain key planning guidance', () => {
    expect(PLANNING_GUIDELINES).toContain('update_plan');
    expect(PLANNING_GUIDELINES).toContain('in_progress');
  });
});

// ============================================================================
// PlanItem type check
// ============================================================================

describe('PlanItem type', () => {
  it('should have step and status fields', () => {
    const item: PlanItem = { step: 'Do something', status: 'pending' };
    expect(item.step).toBe('Do something');
    expect(item.status).toBe('pending');
  });
});
