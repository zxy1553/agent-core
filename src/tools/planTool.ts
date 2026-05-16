/**
 * Plan Tool (Feature 20) -- TodoWrite / update_plan
 *
 * A "plan-before-execute" tool that lets the LLM create, update, and track
 * a structured task checklist. The plan is stored per-session and emitted
 * as a stream event for UI rendering.
 *
 * The tool itself performs no external side-effects. Its value comes from:
 *   (a) Forcing the LLM to structure its thinking into explicit steps
 *   (b) Emitting plan state to the UI for user visibility
 *
 * Reference: codex plan_tool.rs, codex system prompt ## Planning section
 */

import type { ToolDefinition } from '../types';
import { getLogger } from '../logger';

function log() { return getLogger().child('PlanTool'); }

// ============================================================================
// Types
// ============================================================================

/** Valid step statuses for plan items. */
export type StepStatus = 'pending' | 'in_progress' | 'completed';

/** A single plan item with a step description and status. */
export interface PlanItem {
  step: string;
  status: StepStatus;
}

/** Arguments for the update_plan tool. */
export interface UpdatePlanArgs {
  explanation?: string;
  plan: PlanItem[];
}

// ============================================================================
// Plan store (session-scoped, module-level)
// ============================================================================

const planStore = new Map<string, PlanItem[]>();

const DEFAULT_SESSION_KEY = '_default';

/**
 * Get the current plan for a session.
 * Returns undefined if no plan exists for the session.
 */
export function getPlan(sessionId: string): PlanItem[] | undefined {
  return planStore.get(sessionId);
}

/**
 * Clear the plan for a specific session.
 */
export function clearPlan(sessionId: string): void {
  planStore.delete(sessionId);
}

/**
 * Clear all plans (all sessions).
 */
export function clearAllPlans(): void {
  planStore.clear();
}

// ============================================================================
// Validation
// ============================================================================

const VALID_STATUSES: ReadonlySet<string> = new Set(['pending', 'in_progress', 'completed']);

/**
 * Validate the plan items.
 * Returns null if valid, or an error message string if invalid.
 */
function validatePlan(plan: unknown[]): string | null {
  if (plan.length === 0) {
    return 'Error: plan array must contain at least one item.';
  }

  let inProgressCount = 0;

  for (let i = 0; i < plan.length; i++) {
    const item = plan[i] as Record<string, unknown>;

    if (!item || typeof item !== 'object') {
      return `Error: plan item at index ${i} is not an object.`;
    }

    if (!item.step || typeof item.step !== 'string' || item.step.trim().length === 0) {
      return `Error: plan item at index ${i} has an invalid or empty "step" field.`;
    }

    if (!item.status || typeof item.status !== 'string' || !VALID_STATUSES.has(item.status)) {
      return `Error: plan item at index ${i} has invalid status "${String(item.status)}". Must be one of: pending, in_progress, completed.`;
    }

    if (item.status === 'in_progress') {
      inProgressCount++;
    }
  }

  if (inProgressCount > 1) {
    return `Error: at most one plan item can be in_progress at a time (found ${inProgressCount}).`;
  }

  return null;
}

// ============================================================================
// Planning guidelines (for system prompt injection)
// ============================================================================

/**
 * Planning guidelines text to be injected into the system prompt when
 * the update_plan tool is available. Adapted from Codex system prompt.
 */
export const PLANNING_GUIDELINES = `You have access to an \`update_plan\` tool which tracks steps and progress and renders them to the user. Using the tool helps demonstrate that you've understood the task and convey how you're approaching it. Plans can help to make complex, ambiguous, or multi-phase work clearer and more collaborative for the user. A good plan should break the task into meaningful, logically ordered steps that are easy to verify as you go.

Note that plans are not for padding out simple work with filler steps or stating the obvious. The content of your plan should not involve doing anything that you aren't capable of doing. Do not use plans for simple or single-step queries that you can just do or answer immediately.

Do not repeat the full contents of the plan after an \`update_plan\` call -- the harness already displays it. Instead, summarize the change made and highlight any important context or next step.

Before running a command, consider whether or not you have completed the previous step, and make sure to mark it as completed before moving on to the next step. Sometimes, you may need to change plans in the middle of a task: call \`update_plan\` with the updated plan and make sure to provide an \`explanation\` of the rationale when doing so.

Maintain statuses in the tool: exactly one item in_progress at a time; mark items complete when done; post timely status transitions. Do not jump an item from pending to completed: always set it to in_progress first. Do not batch-complete multiple items after the fact. Finish with all items completed or explicitly canceled/deferred before ending the turn.

Use a plan when:
- The task is non-trivial and will require multiple actions over a long time horizon.
- There are logical phases or dependencies where sequencing matters.
- The work has ambiguity that benefits from outlining high-level goals.
- You want intermediate checkpoints for feedback and validation.
- When the user asked you to do more than one thing in a single prompt.
- The user has asked you to use the plan tool (aka "TODOs").
- You generate additional steps while working, and plan to do them before yielding to the user.`;

// ============================================================================
// Tool definition
// ============================================================================

/** JSON Schema for the update_plan tool parameters. */
const updatePlanSchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    explanation: { type: 'string', description: 'Optional explanation for the plan update' },
    plan: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          step: { type: 'string', description: 'Description of this step' },
          status: { type: 'string', description: 'One of: pending, in_progress, completed' },
        },
        required: ['step', 'status'],
      },
      description: 'The list of plan steps with their statuses',
    },
    _sessionId: { type: 'string', description: 'Internal: session ID for plan storage' },
  },
  required: ['plan'],
};

/**
 * The update_plan tool definition.
 *
 * When the LLM calls this tool, the plan is validated, stored per-session,
 * and a confirmation message is returned. The runner emits a plan_update
 * stream event for UI rendering.
 */
export const updatePlanTool: ToolDefinition = {
  name: 'update_plan',
  description:
    'Updates the task plan. Provide an optional explanation and a list of plan items, ' +
    'each with a step description and status (pending, in_progress, completed). ' +
    'At most one step can be in_progress at a time.',
  parameters: updatePlanSchema,
  requiresApproval: 'never',
  supportsParallel: true,

  execute: (args: Record<string, unknown>): string => {
    const plan = args.plan as unknown[];
    const explanation = args.explanation as string | undefined;
    const sessionId = (args._sessionId as string) || DEFAULT_SESSION_KEY;

    // Validate plan presence
    if (!plan || !Array.isArray(plan)) {
      return 'Error: "plan" field is required and must be an array.';
    }

    // Validate plan items
    const validationError = validatePlan(plan);
    if (validationError) {
      return validationError;
    }

    // Store the plan
    const planItems: PlanItem[] = plan.map((item) => {
      const obj = item as Record<string, unknown>;
      return {
        step: String(obj.step),
        status: String(obj.status) as StepStatus,
      };
    });

    planStore.set(sessionId, planItems);

    log().info('Plan updated', {
      sessionId,
      explanation: explanation ?? '(none)',
      itemCount: planItems.length,
      inProgress: planItems.filter((i) => i.status === 'in_progress').length,
      completed: planItems.filter((i) => i.status === 'completed').length,
      pending: planItems.filter((i) => i.status === 'pending').length,
    });

    return 'Plan updated successfully.';
  },
};

/**
 * All plan tools (array for consistency with other tool modules).
 */
export const planTools: ToolDefinition[] = [updatePlanTool];
