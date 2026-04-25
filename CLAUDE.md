# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

> Reference the implementation of codex, gemini cli, opencode, and aider in workspace when designing features.
> Reference all the other agents before making decisions, especially claude code.

---

## Build & Test Commands

```bash
npm run build          # TypeScript compilation (tsc)
npm run dev            # Watch mode (tsc --watch)
npm run lint           # ESLint on src/

# Testing -- ONLY run affected files, never the full suite unless asked
npx jest src/__tests__/specific.test.ts --no-coverage   # Single test file
npm run test:unit      # Full unit suite (only when explicitly asked)
npm run test:e2e       # E2E tests (PTY-based, uses --forceExit)

# Running
npm run chat           # Interactive CLI chat
npm run serve          # HTTP server
```

E2E debugging: `VERBOSE=true` for output, `KEEP_OUTPUT=true` to preserve temp dirs.

---

## Architecture Overview

agent-core is a provider-agnostic AI agent framework with a three-layer architecture:

### Layer 1: LLM Provider Abstraction (`src/llm/`)
`LLMProvider` interface with `complete()` and `stream()` methods. Concrete providers (TIMI, Venus) normalize all wire-format quirks internally -- upper layers never see raw API responses. Provider selection: `LLM_PROVIDER` env var or `initializeClient()` argument. The `src/http/` subsystem handles raw HTTP and SSE parsing.

### Layer 2: Agent Runtime (core loop)
- **`src/agent.ts`** -- Agent is a frozen config object (name, instructions, model, tools). Pure data, no SDK wrapper.
- **`src/runner.ts`** -- The execution loop. Drives Agent through multi-turn LLM calls: build LLMRequest -> call provider -> if tool_calls, check approval -> execute -> loop. Supports streaming and non-streaming via `options.stream`.
- **`src/session.ts`** -- `ConversationSession` manages message history, token tracking, compaction, and serialization/resume.
- **`src/contextRuntime.ts`** -- `ContextRuntime` manages token budgeting with stages (healthy -> warning -> compact_required -> compacting) and compaction decisions (prune/summarize/hybrid).
- **`src/bootstrap.ts`** -- `bootstrap()` unifies initialization: load .env -> resolve config -> init logger -> init provider -> create agent.

### Layer 3: Presentation Adapters (`src/adapters/`)
CLI and HTTP adapters that bridge the core engine to UIs. `AdapterManager` handles registration and lifecycle. Adapters consume `CoreEvent` and submit `CoreSubmission` via the event bridge.

### Cross-Cutting Systems

**Event Protocol (`src/events.ts`)**: Typed pub-sub between core and UI. `CoreEvent` (core -> UI) and `CoreSubmission` (UI -> core), modeled after Codex's SQ/EQ pattern. `CoreEventEmitter` with type-filtered subscriptions.

**Tool System (`src/tools/`)**: Each tool implements `ToolDefinition` with `execute()` returning `string | ToolResult`. `ToolResult` separates `llmContent` (sent to LLM) from `displayContent` (shown to user) with typed `ToolErrorType` classification. Tools declare `requiresApproval` and `supportsParallel` policies.

**Configuration (`src/config.ts`)**: Layered JSON config with Zod validation. Load order: defaults -> `~/.agent-core/config.json` -> `./agent-core.json` -> env vars -> runtime overrides. MCP config lives separately in `mcp.json`. Supports `{env:VAR}` substitution.

**Prompt Builder (`src/prompt.ts`)**: Composable system prompt from: base instructions -> environment context -> tool descriptions -> project instructions (AGENTS.md discovery) -> user instructions.

**RunHooks (`src/types.ts`)**: Extension API for harness/test/UI. Hooks: `onBeforeTurn`, `onAfterTurn`, `onBeforeToolExec`, `onAfterToolExec`, `onToolApproval`, `onRunComplete`. The hook system in `src/hooks/` adds declarative config-driven hooks (shell commands triggered on events).

**Sub-Agents (`src/subAgent.ts`)**: Parent agents spawn isolated sub-agents with depth limiting. Tools: spawn_agent, send_input, wait, close_agent.

**Team System (`src/team.ts`)**: Multi-agent collaboration with mailbox messaging and shared tasks.

**Plugins (`src/plugins/`)**: Discovers plugins from npm/local/builtin sources. Plugins contribute tools, hooks, skill directories, and system prompt sections via `agent-plugin.json` manifests.

**MCP Client (`src/mcp/`)**: Model Context Protocol integration. `McpConnectionManager` handles stdio/HTTP transports, tool discovery, and namespaced tool routing (separator: `__`).

**Repository Map (`src/repoMap/`)**: Tree-sitter parsing -> dependency graph -> PageRank ranking -> token-budgeted map rendering. Uses Merkle trees for incremental change detection.

**Workflow Engine (`src/workflow.ts`)**: Classifies user intent into workflow levels (trivial/standard/structured) and enforces observation-before-mutation discipline.

---

## Coding Standards

- TypeScript strict mode. Avoid `any`.
- Use `src/logger.ts` (structured logger). Never raw `console.log` in src/.
- No emoji in output, code, or commits.
- Run `npm run lint` before committing.

---

## Development Workflow (TDD, 5 Phases)

### Phase 0 -- Context Recovery
User-triggered via `/init` command. Not automatic on session start.

### Phase 1-2 -- Requirements
Register task in `.codebuddy/feature_list.json` (`passes: false`). Create `docs/specs/<id>.md` before code. Commit: `docs(<id>): add requirements for <title>`.

### Phase 3 -- TDD Implementation
Red -> Green -> Refactor. Run `npm run build` for type checking. Only run affected test files.

### Phase 4 -- Commit (separated)
- **Implementation commit**: `git add src/...` only (source + tests). Never mix with .codebuddy/ or docs/.
- **Status commit**: `git add .codebuddy/... docs/...` separately.
- Format: `<type>(<feature-id>): <description>` -- e.g. `feat(3): implement structured logger`.

### Phase 5 -- Bug Fix
Reference original feature: `fix(<original-id>): <description>`.

---

## Project Tracking

| File | Purpose |
|------|---------|
| `.codebuddy/feature_list.json` | `{id, title, dependencies, passes, priority, requirements_doc}` |
| `.codebuddy/progress.md` | Append `[YYYY-MM-DD HH:MM] Task ID: <id> - <title> - Status: <status>` |
| `docs/specs/<id>.md` | Requirement documents per feature |
| `docs/knowledge/` | Knowledge base and reference implementations |
