# Phase 7: TodoWrite / Plan Tool

> Feature ID: 20 | Priority: P3 | Dependencies: none

## Background

Codex provides an `update_plan` tool that lets the LLM create, update, and track a structured
task checklist during complex, multi-step work. The plan is rendered to the user, giving
visibility into the agent's approach and progress. This is a "plan-before-execute" capability
that improves transparency and task management.

The plan tool is notable because it does not perform any external side-effects. Its value
comes entirely from (a) forcing the LLM to structure its thinking into explicit steps, and
(b) emitting plan state to the UI so the user can follow along.

## Objective

Implement an `update_plan` tool that:
1. Accepts a list of plan items (step + status) and an optional explanation
2. Validates the input (at most one item in_progress at a time)
3. Stores the current plan state in session-scoped storage
4. Emits a `plan_update` event through the streaming event system
5. Injects planning guidelines into the system prompt

## Reference

- Codex: `codex-rs/core/src/tools/handlers/plan.rs` -- PLAN_TOOL spec + PlanHandler
- Codex: `codex-rs/protocol/src/plan_tool.rs` -- StepStatus, PlanItemArg, UpdatePlanArgs
- Codex: system prompt `## Planning` section in `prompt.md` / `gpt_5_1_prompt.md`

## Feature Description

### Tool Definition

```typescript
// Tool name: "update_plan"
// Parameters:
{
  explanation?: string;  // Optional rationale for plan changes
  plan: Array<{
    step: string;        // Description of the step
    status: string;      // "pending" | "in_progress" | "completed"
  }>;
}
```

### Validation Rules

- `plan` array is required and must have at least one item
- Each item must have `step` (non-empty string) and `status`
- `status` must be one of: `pending`, `in_progress`, `completed`
- At most one item can have `status: "in_progress"` at any time

### Execution Behavior

1. Parse and validate the input arguments
2. Store the plan items in a session-scoped plan store (Map keyed by session ID)
3. Emit a `plan_update` stream event with the full plan state
4. Return a confirmation string to the LLM: "Plan updated successfully."
5. If validation fails, return an error message describing the issue

### Stream Event

A new `plan_update` event type is added to `AgentStreamEventType`:

```typescript
// In types.ts AgentStreamEventType enum:
plan_update = 'plan_update'

// Event data shape:
{
  type: AgentStreamEventType.plan_update,
  message: 'Plan updated',
  data: {
    explanation?: string,
    plan: Array<{ step: string; status: string }>
  }
}
```

### System Prompt Integration

A `<planning_guidelines>` section is injected into the system prompt via `assemblePromptMessages`
when the `update_plan` tool is included in the agent's tool set. Content adapted from Codex:

- When to use plans (non-trivial multi-step tasks, logical phases, ambiguity)
- When NOT to use plans (simple single-step queries)
- Status management rules (one in_progress at a time, no skipping pending->completed)
- Plan update etiquette (don't repeat full plan, summarize changes)

### Session-Scoped Storage

Plans are stored per-session in a module-level Map:
- Key: session ID (string)
- Value: current plan items array
- Cleared when session ends (via cleanup function)

## Acceptance Criteria

| # | Criterion | Verification |
|---|---|---|
| AC-20.1 | `update_plan` tool is registered with correct name, description, and Zod parameter schema | Unit test: tool definition matches expected shape |
| AC-20.2 | Valid plan input is accepted and returns success message | Unit test: call execute with valid args, assert "Plan updated" |
| AC-20.3 | Validation rejects invalid status values | Unit test: status "unknown" -> error message |
| AC-20.4 | Validation rejects multiple in_progress items | Unit test: two in_progress -> error message |
| AC-20.5 | Validation rejects empty plan array | Unit test: empty array -> error message |
| AC-20.6 | Plan state is stored per-session and retrievable | Unit test: set plan, get plan, verify match |
| AC-20.7 | `plan_update` event type exists in AgentStreamEventType | Unit test: enum value exists |
| AC-20.8 | Tool has `supportsParallel: true` and `requiresApproval: 'never'` | Unit test: check tool properties |
| AC-20.9 | Planning guidelines are injected when update_plan tool is present | Unit test: assemblePromptMessages with plan tool -> contains planning_guidelines |
| AC-20.10 | `getPlan` / `clearPlan` helpers work correctly | Unit test: CRUD operations on plan store |

## Technical Approach

### New Files
- `src/tools/planTool.ts` -- Tool definition, validation, plan store, guidelines

### Modified Files
- `src/tools/index.ts` -- Add planTool to exports and allTools
- `src/types.ts` -- Add `plan_update` to AgentStreamEventType enum
- `src/prompt.ts` -- Inject `<planning_guidelines>` section when plan tool is present
- `src/index.ts` -- Export plan tool and related types

### No New Dependencies
- Uses existing Zod for schema validation
- Uses existing AgentStreamEvent system for event emission
