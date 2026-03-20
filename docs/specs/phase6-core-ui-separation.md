# Phase 6: Core-UI Separation & CLI

> **SUPERSEDED** by [architecture-monorepo-separation.md](./architecture-monorepo-separation.md)
> -- this document assumed a single src/ structure. The new architecture doc defines a
> monorepo package split. Kept here for historical reference.

> Feature IDs: 10 (Event Protocol), 11 (CLI Adapter), 12 (HTTP/SSE Adapter)
> Priority: P7/P8 | Dependencies: Feature 5 (System Prompt Builder)

## Background

The engine (agent loop, tools, session) must be fully decoupled from any specific UI. This is
the most important architectural decision for long-term flexibility. A clean separation enables
multiple frontends (CLI, TUI, Web, IDE extension) without duplicating logic.

## Objective

Define a typed event protocol (Codex SQ/EQ pattern), rewrite CLI adapter as Claude Code-style
REPL, and upgrade HTTP adapter with SSE event streaming.

## Design Choice

**Codex typed event protocol + Gemini CLI package split.**

Rationale:
- Typed, extensible event protocol decouples without over-engineering
- Discriminated union types let us add new event types without breaking UIs
- Correlation IDs track which events belong to which request
- Works in-process (CLI), over HTTP/SSE (HTTP adapter), and over IPC (future IDE)
- OpenCode's full SDK server is over-engineered for current needs
- Aider's monolithic design is a dead end

## Feature Description

### Feature 10: Core-UI Event Protocol

```typescript
// src/events.ts

// Core -> UI (Event Queue)
type CoreEvent =
  | { type: 'turn.start'; turnIndex: number }
  | { type: 'content.delta'; text: string }
  | { type: 'thinking.delta'; text: string }
  | { type: 'tool.start'; toolName: string; args: Record<string, unknown> }
  | { type: 'tool.output'; toolName: string; output: string; duration: number }
  | { type: 'tool.approval'; toolName: string; args: Record<string, unknown>; requestId: string }
  | { type: 'turn.complete'; output: string; usage: LLMUsage }
  | { type: 'run.complete'; result: AgentRunResult }
  | { type: 'error'; error: Error }
  | { type: 'compaction.start' }
  | { type: 'compaction.complete'; freedTokens: number };

// UI -> Core (Submission Queue)
type CoreSubmission =
  | { type: 'user.message'; content: string; options?: Partial<RunOptions> }
  | { type: 'approval.response'; requestId: string; approved: boolean; reason?: string }
  | { type: 'interrupt' }
  | { type: 'session.configure'; config: Record<string, unknown> };

// Event emitter interface
interface CoreEventEmitter {
  emit(event: CoreEvent): void;
  on(handler: (event: CoreEvent) => void): () => void;
}
```

Bridge RunHooks to CoreEvent emissions via `createEventEmittingHooks()`.

### Feature 11: CLI Adapter Rewrite

- Streaming markdown rendering
- Tool execution progress (spinner + tool name + args summary)
- Tool approval UI (show diff/command, y/n prompt)
- Slash commands: `/help`, `/new`, `/resume`, `/model`, `/compact`
- Ctrl+C: single = interrupt turn, double = exit
- Session indicator in prompt (model name, token count)

### Feature 12: HTTP/SSE Adapter Upgrade

- `POST /message` -- accepts user message, returns request ID
- `GET /events` -- SSE stream emitting CoreEvent as `data:` lines
- `Last-Event-ID` reconnection support
- Multiple simultaneous SSE clients

## Acceptance Criteria

### Feature 10: Event Protocol

| # | Criterion | Verification |
|---|---|---|
| AC-6a.1 | CoreEvent and CoreSubmission types defined and exported | Build test: import in test file, TypeScript compiles |
| AC-6a.2 | CoreEventEmitter pub-sub: emit delivers to all handlers; on() returns unsubscribe | Unit test: 2 handlers, emit, both receive; unsub one, emit again, only 1 receives |
| AC-6a.3 | Runner emits correct CoreEvent at each lifecycle point | Integration test: run agent, collect events, assert sequence |
| AC-6a.4 | tool.approval event emitted, loop pauses until approval.response | Integration test: tool with approval, assert event + pause + resume |
| AC-6a.9 | Old AdapterEvent type fully replaced | Grep: zero references to AdapterEvent |

### Feature 11: CLI Adapter

| # | Criterion | Verification |
|---|---|---|
| AC-6a.5 | Streaming content rendered as it arrives | Manual test |
| AC-6a.6 | Tool execution progress: spinner during, duration after | Manual test |
| AC-6a.7 | Slash commands: /help, /new, /compact work | Manual test |
| AC-6a.8 | Ctrl+C: single interrupts turn, double exits | Manual test |

### Feature 12: HTTP/SSE Adapter

| # | Criterion | Verification |
|---|---|---|
| AC-6b.1 | POST /message returns { requestId: string } | HTTP test |
| AC-6b.2 | GET /events SSE stream emits CoreEvent correctly | HTTP test |
| AC-6b.3 | Last-Event-ID reconnection replays missed events | HTTP test |
| AC-6b.4 | Multiple SSE clients receive same events | HTTP test |

## Technical Approach

- New: `src/events.ts`
- Modified: `src/adapters/base.ts`, `src/adapters/cli.ts`, `src/adapters/http.ts`
- Modified: `src/runner.ts` (emit CoreEvent at lifecycle points)
- Evolution: Phase 6a (event types + CLI) -> Phase 6b (HTTP/SSE) -> Phase 6c (VS Code/Web)

## Architecture

```
CLI Adapter  ---+             +--- HTTP/SSE Adapter  ---+--- VS Code (future)
                |             |                         |
         CoreSubmission  CoreEvent              CoreSubmission  CoreEvent
                |             |                         |
                +--- Event Protocol Layer (events.ts) --+
                              |
                       Core Engine
                     (runner.ts loop)
```
