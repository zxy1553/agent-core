
# Architecture: Monorepo Microservice-like Separation

> Supersedes: phase6-core-ui-separation.md (which assumed single src/ structure)
> Status: DESIGN (not yet implemented)
> Related Features: 10 (Event Protocol), 11 (CLI Adapter), 12 (HTTP/SSE Adapter)

---

## 1. Motivation

The current agent-core is a single-package monolith. All code lives in `src/` -- engine,
adapters, tools, LLM providers, CLI, HTTP server. This creates tight coupling:

- CLI code imports engine internals directly
- HTTP adapter is entangled with engine lifecycle
- No way to ship CLI and Web as independent artifacts
- Testing requires the entire dependency graph

We want a **microservice-like** architecture where each concern is an independent package
with explicit boundaries, communicating through a shared protocol. All packages remain
in TypeScript -- same language, same toolchain, but cleanly separated.

---

## 2. Reference Projects

| Project | Architecture | Lesson Taken |
|---|---|---|
| Codex (Rust) | 40+ crates, `protocol` crate for types, `app-server` for JSON-RPC | Protocol-first design, zero coupling between core and UI |
| Gemini CLI (TS) | `packages/core` + `packages/cli` (React/Ink) | TypeScript monorepo with shared types |
| OpenCode (TS/Bun) | `packages/opencode` (server) + `packages/sdk` + `packages/app` (SolidJS) | HTTP server + SDK client pattern, SSE event streaming |
| Aider (Python) | Monolith, `InputOutput` embedded in core | Anti-pattern: no separation possible |

**Our approach**: Codex's protocol-first design + OpenCode's HTTP server/SDK pattern + Gemini CLI's TypeScript monorepo tooling.

---

## 3. Target Package Structure

```
agent-core/                           <-- monorepo root
  package.json                        <-- workspace config (npm/pnpm workspaces)
  tsconfig.base.json                  <-- shared TypeScript config

  packages/
    protocol/                         <-- @agent-core/protocol
      src/
        events.ts                     <-- CoreEvent discriminated union
        submissions.ts                <-- CoreSubmission discriminated union
        api.ts                        <-- REST API request/response types
        session.ts                    <-- Session-related shared types
        tools.ts                      <-- Tool definition shared types
        index.ts
      package.json
      tsconfig.json

    core/                             <-- @agent-core/core
      src/
        engine/
          runner.ts                   <-- Agent loop (existing runner.ts)
          agent.ts                    <-- Agent definition (existing agent.ts)
          chat.ts                     <-- Chat orchestration (existing chat.ts)
        tools/                        <-- Built-in tools (existing tools/)
        llm/                          <-- LLM providers (existing llm/)
        session/                      <-- Session management (existing session.ts)
        config/                       <-- Configuration (existing config.ts)
        prompt/                       <-- System prompt builder (existing prompt.ts)
        permissions/                  <-- Permission system (existing permissions.ts)
        server/
          http.ts                     <-- HTTP server (REST + SSE endpoints)
          routes.ts                   <-- Route definitions
        event-bus.ts                  <-- CoreEventEmitter implementation
        index.ts                      <-- Exports: createEngine(), createServer()
      package.json                    <-- depends on @agent-core/protocol
      tsconfig.json

    cli/                              <-- @agent-core/cli
      src/
        app.ts                        <-- CLI application entry
        render.ts                     <-- Terminal rendering (streaming markdown, spinners)
        commands.ts                   <-- Slash commands (/help, /new, /compact, etc.)
        input.ts                      <-- User input handling (readline, Ctrl+C)
        index.ts
      bin/
        agent-core.ts                 <-- CLI binary entry point
      package.json                    <-- depends on @agent-core/protocol, optionally @agent-core/core
      tsconfig.json

    sdk/                              <-- @agent-core/sdk
      src/
        client.ts                     <-- Type-safe HTTP client for core server
        types.ts                      <-- Re-exports from protocol + SDK-specific types
        index.ts
      package.json                    <-- depends on @agent-core/protocol
      tsconfig.json

    web/                              <-- @agent-core/web (future)
      src/
        ...                           <-- SolidJS / React / Vue frontend
      package.json                    <-- depends on @agent-core/sdk
      tsconfig.json
```

---

## 4. Package Responsibilities

### 4.1 @agent-core/protocol

**Zero runtime dependencies. Pure type definitions.**

This package contains ONLY TypeScript types and interfaces. No logic, no imports,
no side effects. It is the single source of truth for all inter-package communication.

Contents:
- `CoreEvent` -- discriminated union of all events from core to UI
- `CoreSubmission` -- discriminated union of all submissions from UI to core
- API request/response types for HTTP endpoints
- Shared domain types (SessionInfo, ToolDefinition, LLMUsage, etc.)

Why separate:
- Codex has a dedicated `protocol` crate for exactly this reason
- Any package can import types without pulling in engine dependencies
- Breaking changes to the protocol are immediately visible across all packages

### 4.2 @agent-core/core

**The engine. Runs as a library OR as an HTTP server.**

This package contains all business logic: agent loop, tools, LLM providers, session
management, configuration, system prompt builder.

Two entry modes:

```typescript
// Mode A: Library (in-process, for CLI embedded mode)
import { createEngine } from '@agent-core/core';
const engine = createEngine(config);
engine.on('event', (e: CoreEvent) => { ... });
engine.submit({ type: 'user.message', content: '...' });

// Mode B: HTTP Server (for SDK/Web consumers)
import { createServer } from '@agent-core/core';
const server = createServer(config);
server.listen(4096);
// Exposes REST + SSE endpoints
```

The HTTP server is OPTIONAL. Core can run without it (CLI embedded mode uses Mode A).

### 4.3 @agent-core/cli

**Terminal frontend. Independent process OR embedded.**

Supports two runtime modes:

| Mode | How | When |
|---|---|---|
| Embedded | Imports `@agent-core/core` directly, same process | Default for development, zero latency |
| Remote | Connects to running core server via `@agent-core/sdk` | When core runs as a service |

Initial implementation: plain Node.js (`readline` + ANSI escapes).
Future upgrade path: React + Ink (like Gemini CLI) for richer terminal UI.

Features:
- Streaming markdown rendering
- Tool execution progress (spinner + name + args)
- Tool approval UI (y/n prompt)
- Slash commands: /help, /new, /resume, /model, /compact
- Ctrl+C: single = interrupt turn, double = exit
- Session indicator (model name, token count)

### 4.4 @agent-core/sdk

**Type-safe HTTP client for the core server.**

Wraps the core HTTP API in a TypeScript client with full type safety.
Used by CLI (remote mode), Web UI, and any external consumer.

```typescript
import { createClient } from '@agent-core/sdk';

const client = createClient({ baseUrl: 'http://localhost:4096' });

// Create session
const session = await client.sessions.create({ agentId: 'default' });

// Send message (returns request ID)
const { requestId } = await client.messages.send(session.id, {
  content: 'Hello'
});

// Subscribe to events (SSE)
for await (const event of client.events.subscribe(session.id)) {
  // event is typed as CoreEvent
  switch (event.type) {
    case 'content.delta': process.stdout.write(event.text); break;
    case 'tool.start': console.log(`Running ${event.toolName}...`); break;
    // ...
  }
}
```

### 4.5 @agent-core/web (future)

**Web frontend. Fully independent.**

Consumes the core server exclusively through `@agent-core/sdk`.
Has zero knowledge of core internals. Could be built with any frontend framework.

---

## 5. Communication Protocol

### 5.1 Core -> UI: CoreEvent (Event Queue)

```typescript
// @agent-core/protocol/src/events.ts

type CoreEvent =
  | { type: 'session.created'; sessionId: string }
  | { type: 'turn.start'; turnIndex: number }
  | { type: 'content.delta'; text: string }
  | { type: 'thinking.delta'; text: string }
  | { type: 'tool.start'; toolName: string; args: Record<string, unknown> }
  | { type: 'tool.output'; toolName: string; output: string; duration: number }
  | { type: 'tool.approval'; toolName: string; args: Record<string, unknown>; requestId: string }
  | { type: 'turn.complete'; output: string; usage: LLMUsage }
  | { type: 'run.complete'; result: AgentRunResult }
  | { type: 'error'; code: string; message: string }
  | { type: 'compaction.start' }
  | { type: 'compaction.complete'; freedTokens: number };
```

### 5.2 UI -> Core: CoreSubmission (Submission Queue)

```typescript
// @agent-core/protocol/src/submissions.ts

type CoreSubmission =
  | { type: 'user.message'; content: string; options?: Partial<RunOptions> }
  | { type: 'approval.response'; requestId: string; approved: boolean; reason?: string }
  | { type: 'interrupt' }
  | { type: 'session.configure'; config: Record<string, unknown> };
```

### 5.3 Transport Layers

| Consumer | Transport | Latency |
|---|---|---|
| CLI (embedded) | In-process EventEmitter / async iterator | ~0ms |
| CLI (remote) | HTTP REST + SSE via SDK | ~1ms (localhost) |
| Web UI | HTTP REST + SSE via SDK | ~1-50ms (network) |
| VS Code Extension (future) | stdio JSON-RPC or HTTP | ~1ms |

### 5.4 HTTP API Surface (core server)

```
POST   /sessions                  -- Create session
GET    /sessions/:id              -- Get session info
DELETE /sessions/:id              -- Delete session

POST   /sessions/:id/messages     -- Send user message -> returns { requestId }
GET    /sessions/:id/messages     -- Get message history

GET    /sessions/:id/events       -- SSE stream (CoreEvent as data: lines)
POST   /sessions/:id/approve      -- Approval response
POST   /sessions/:id/interrupt    -- Interrupt current turn

GET    /agents                    -- List available agents
GET    /health                    -- Health check
```

SSE event format:
```
event: content.delta
id: evt_001
data: {"type":"content.delta","text":"Hello"}

event: tool.start
id: evt_002
data: {"type":"tool.start","toolName":"read_file","args":{"path":"/foo"}}
```

---

## 6. Dependency Graph

```
@agent-core/protocol     <-- zero dependencies (pure types)
       |
       +-----------------------------+
       |                             |
@agent-core/core              @agent-core/sdk
  (depends on protocol)         (depends on protocol)
       |                             |
       +--- embedded mode ---+       |
       |                     |       |
@agent-core/cli         @agent-core/web (future)
  (depends on protocol)   (depends on sdk)
  (optionally core)
```

Key rules:
- `protocol` depends on NOTHING
- `core` depends on `protocol` only
- `sdk` depends on `protocol` only
- `cli` depends on `protocol` always, `core` optionally (for embedded mode)
- `web` depends on `sdk` only (never imports `core`)
- No circular dependencies

---

## 7. Migration Path

The migration from the current single-package structure happens in phases.

### Phase A: Extract protocol (low risk)

1. Create `packages/protocol/` with types extracted from `src/types.ts` and new event types
2. Current `src/` becomes the proto-`core` package
3. Add npm workspace config to root `package.json`
4. Internal imports switch from `../types` to `@agent-core/protocol`

### Phase B: Wrap core as a package

1. Move `src/` contents into `packages/core/src/`
2. Add `createEngine()` and `createServer()` exports
3. Implement `EventBus` that bridges `RunHooks` to `CoreEvent` emissions
4. HTTP server with REST + SSE endpoints (evolution of current `adapters/http.ts`)

### Phase C: Extract CLI

1. Create `packages/cli/` with the rewritten CLI (from phase6 Feature 11)
2. CLI imports `@agent-core/core` for embedded mode
3. Old `src/adapters/cli.ts` deleted

### Phase D: Create SDK

1. Create `packages/sdk/` wrapping the HTTP API
2. CLI gains remote mode support (connect to running server via SDK)
3. Old `src/adapters/` directory fully removed

### Phase E: Web UI (future)

1. Create `packages/web/` as an independent frontend project
2. Depends only on `@agent-core/sdk`

---

## 8. Monorepo Tooling

| Concern | Tool | Notes |
|---|---|---|
| Workspace | npm workspaces (or pnpm) | Native, zero extra deps |
| Build | TypeScript project references | `tsconfig.base.json` + per-package `tsconfig.json` |
| Build orchestration | turborepo (optional) | Only needed if build graph gets complex |
| Testing | Jest (existing) | Per-package test configs, shared jest preset |
| Linting | ESLint (existing) | Shared config, per-package overrides if needed |

Root `package.json`:
```json
{
  "name": "agent-core",
  "private": true,
  "workspaces": [
    "packages/*"
  ]
}
```

---

## 9. Current Source -> Package Mapping

| Current Location | Target Package | Target Path |
|---|---|---|
| `src/types.ts` | protocol | `packages/protocol/src/` (split into events, submissions, etc.) |
| `src/runner.ts` | core | `packages/core/src/engine/runner.ts` |
| `src/agent.ts` | core | `packages/core/src/engine/agent.ts` |
| `src/chat.ts` | core | `packages/core/src/engine/chat.ts` |
| `src/client.ts` | core | `packages/core/src/engine/client.ts` |
| `src/config.ts` | core | `packages/core/src/config/` |
| `src/prompt.ts` | core | `packages/core/src/prompt/` |
| `src/session.ts` | core | `packages/core/src/session/` |
| `src/permissions.ts` | core | `packages/core/src/permissions/` |
| `src/logger.ts` | core | `packages/core/src/logger.ts` |
| `src/errors.ts` | core | `packages/core/src/errors.ts` |
| `src/utils.ts` | core | `packages/core/src/utils.ts` |
| `src/llm/` | core | `packages/core/src/llm/` |
| `src/tools/` | core | `packages/core/src/tools/` |
| `src/http/` | core | `packages/core/src/http/` (internal HTTP client for LLM) |
| `src/adapters/cli.ts` | cli | `packages/cli/src/` (rewritten) |
| `src/adapters/http.ts` | core | `packages/core/src/server/` (rewritten as proper HTTP server) |
| `src/adapters/base.ts` | DELETED | Replaced by protocol types |
| `src/adapters/manager.ts` | DELETED | No longer needed |
| `src/adapters/index.ts` | DELETED | No longer needed |

---

## 10. Design Decisions Log

| Decision | Choice | Rationale |
|---|---|---|
| Language | TypeScript for all packages | Same toolchain, shared types via import, zero codegen overhead |
| Protocol package | Pure types, zero deps | Prevents dependency leaks, any consumer can import safely |
| CLI dual mode | Embedded (in-process) + Remote (via SDK) | Embedded for dev speed, remote for production deployment |
| HTTP server in core | Optional, via `createServer()` | CLI embedded mode does not need HTTP overhead |
| SSE for streaming | Server-Sent Events over HTTP | Simpler than WebSocket, sufficient for server-to-client streaming, reconnection built-in |
| Monorepo manager | npm workspaces | Already using npm, no need for pnpm/yarn migration now |
| No protobuf/OpenAPI codegen | Direct TS type imports | All packages are TS, codegen adds complexity for no benefit |
| No separate gateway | Core IS the server | Agent-core is not complex enough to justify a separate API gateway |

---

## 11. Open Questions

- [ ] Should `@agent-core/protocol` also define error codes as an enum?
- [ ] Should the SDK auto-generate from an OpenAPI spec (like OpenCode) or be hand-written?
- [ ] Should `@agent-core/core` expose a WebSocket transport in addition to SSE?
- [ ] MCP server capability: should core also act as an MCP server (expose tools via MCP protocol)?
