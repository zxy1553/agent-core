# Phase 1: System Prompt Builder

> Feature ID: 5 | Priority: P3 | Dependencies: none

## Background

Every reference project (Codex, OpenCode, Gemini CLI, Aider) has a sophisticated system prompt
pipeline. Currently agent-core passes `agent.instructions` as a flat string with zero awareness
of environment, tools, or project context. The LLM needs to know where it is, what it can do,
and how to behave.

## Objective

Build a composable prompt construction pipeline that assembles the final system prompt from
multiple sources, following Codex's multi-section injection model (separate messages with XML tags).

## Design Choice

**Codex model**: inject sections as separate user messages with XML tag wrappers.

Rationale:
- Clean, debuggable, no single massive string
- Section-based approach maps to our needs (environment, instructions, tools, project docs)
- XML wrapping gives the LLM clear section boundaries

## Feature Description

### Sections (in priority order)

1. **Base instructions** -- `agent.instructions` or loaded from a template file
2. **Environment context** -- OS, CWD, shell, Node.js version (XML: `<environment_context>`)
3. **Tool descriptions** -- auto-generated from tool registry (XML: `<available_tools>`)
4. **Project instructions** -- AGENTS.md discovery by walking from CWD to root (XML: `<project_instructions>`)
5. **User instructions** -- custom per-run instructions from config (XML: `<user_instructions>`)

### API Surface

```typescript
// src/prompt.ts

interface PromptSection {
  tag: string;           // XML tag name
  content: string;       // section content
  priority: number;      // ordering (lower = earlier)
}

interface PromptContext {
  cwd: string;
  os: string;
  shell: string;
  nodeVersion: string;
  tools: ToolDefinition[];
  customInstructions?: string;
  projectInstructions?: string;
}

function buildEnvironmentContext(ctx: PromptContext): string;
function buildToolDescriptions(tools: ToolDefinition[]): string;
async function discoverProjectInstructions(cwd: string): Promise<string | null>;
function assemblePromptMessages(baseInstructions: string, ctx: PromptContext): LLMMessage[];
```

### Integration

- Runner calls `assemblePromptMessages()` before the first LLM call
- Returned messages are prepended to conversation history
- `agent.instructions` becomes the `baseInstructions` input

## Acceptance Criteria

| # | Criterion | Verification |
|---|---|---|
| AC-1.1 | `assemblePromptMessages()` returns LLM messages containing: base instructions, environment context, tool descriptions, user instructions (if provided) | Unit test: mock PromptContext, assert all sections present with correct XML tags |
| AC-1.2 | Environment context is dynamically detected (not hardcoded): OS, shell, CWD, Node.js version | Unit test: assert values match `process.platform`, `process.cwd()`, etc. |
| AC-1.3 | Tool descriptions are auto-generated from the tool registry | Unit test: register 3 tools, assert all 3 appear in output |
| AC-1.4 | `discoverProjectInstructions()` walks from CWD to filesystem root, finds and concatenates all AGENTS.md files | Integration test: temp dir structure with AGENTS.md at two levels |
| AC-1.5 | If no AGENTS.md exists, prompt assembles correctly without project instructions | Unit test: no project instructions, no error, no empty XML tag |
| AC-1.6 | Runner uses `assemblePromptMessages()` output as system prompt prefix | Integration test: inspect messages sent to LLM provider |

## Technical Approach

- New module: `src/prompt.ts`
- Modified: `src/runner.ts` (prepend prompt messages before first LLM call)
- No new dependencies required
