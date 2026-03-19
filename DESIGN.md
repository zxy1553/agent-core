# Agent-Core Design Document

> Last updated: 2026-03-19

---

## Table of Contents

1. [Chapter 1: What Does a Complete Agent Need?](#chapter-1-what-does-a-complete-agent-need)
2. [Chapter 2: How Reference Projects Implement Each Component](#chapter-2-how-reference-projects-implement-each-component)
3. [Chapter 3: Best Choices + Rationale](#chapter-3-best-choices--rationale)
4. [Chapter 4: Implementation Plan](#chapter-4-implementation-plan)

---

## Chapter 1: What Does a Complete Agent Need?

Taking the perspective of someone building an **agent product** -- not just an
SDK with tools and MCP support -- these are the components a user-facing coding
agent must have.  The list is organized by "layers" from bottom to top, and
within each layer by necessity (must-have vs nice-to-have).

### Layer 0: Foundation (Runtime)

| Component | Why a product needs it |
|---|---|
| **LLM Provider Abstraction** | The agent must talk to multiple models (OpenAI, Anthropic, custom) without the loop caring which one. Users switch models; the engine must not break. |
| **Agent Loop (Orchestrator)** | The core loop: prompt -> LLM call -> parse -> tool calls -> re-prompt. This is the heartbeat of the product. Without it nothing works. |
| **Structured Error System** | A product cannot crash on a rate-limit or network timeout. Errors must be classified, retried, and surfaced cleanly to the user. |

### Layer 1: Context & Memory

| Component | Why a product needs it |
|---|---|
| **System Prompt Builder** | The LLM needs to know *where it is* (OS, CWD, shell), *what it can do* (tool list), and *how to behave* (personality, safety rules). A static string is not enough. A product-grade agent assembles the prompt dynamically from multiple sections. |
| **Context Window Manager** | Long conversations exceed the context window. Without automatic management (prune old tool outputs, then summarize) the agent either crashes or forgets everything. This is the single most impactful feature after the basic loop. |
| **Session Persistence** | A user closes the terminal and comes back. The conversation must survive. Without persistence, every restart is a cold start. |
| **Conversation History** | Messages must be stored in order, queryable, and serializable. The loop reads from history on every turn. |

### Layer 2: Tools & Capabilities

| Component | Why a product needs it |
|---|---|
| **Built-in Tool Set** | The minimum: read/write/edit/delete files, list directories, run shell commands. Without these the agent cannot interact with the user's project. |
| **Tool Registry** | Tools must be discoverable, validatable, and dynamically loadable. MCP tools from external servers join the same registry. |
| **MCP Client** | The Model Context Protocol is the standard for extending agent capabilities. A product must connect to MCP servers, discover their tools, and route calls to them. |
| **Tool Approval / Permission System** | Some tools are destructive (rm -rf, git push). A product must gate these behind user confirmation. The policy must be configurable per-tool, per-command, or globally. |
| **Output Truncation** | Tool outputs can be enormous (10MB log files). Sending them raw to the LLM wastes context and money. The agent must truncate intelligently. |

### Layer 3: Intelligence

| Component | Why a product needs it |
|---|---|
| **Repository Map** | For coding tasks, the agent needs to understand the structure of the codebase without reading every file. A repo map (tree-sitter based symbol index) gives the LLM a bird's-eye view. |
| **Multi-Agent / Sub-Agent** | Complex tasks benefit from specialized sub-agents (one for planning, one for coding, one for reviewing). A product should support spawning sub-agents with scoped tools and context. |
| **Parallel Tool Execution** | When the LLM requests multiple independent tool calls, executing them in parallel saves wall-clock time. |

### Layer 4: Configuration & Customization

| Component | Why a product needs it |
|---|---|
| **Configuration System** | Users need to set their API key, preferred model, custom instructions, tool permissions, and MCP servers. This must come from files, environment variables, and CLI flags, with a clear precedence order. |
| **Project-Level Instructions** | Every project is different. The agent should discover and apply project-specific instructions (AGENTS.md, .gemini, etc.) automatically. |
| **Custom Prompts / Skills** | Power users want to define reusable prompt templates. A product should support discovering and invoking them. |

### Layer 5: User Interface Layer

| Component | Why a product needs it |
|---|---|
| **Core-UI Separation** | The engine (agent loop, tools, session) must be fully decoupled from any specific UI. This is the single most important architectural decision for long-term flexibility. A clean separation boundary enables multiple frontends (CLI, TUI, Web, IDE extension) to drive the same engine without duplicating logic. |
| **Event Protocol** | The core communicates with UIs via a typed event stream (not direct function calls). Events carry turn progress, tool execution status, streaming deltas, approval requests, and completion signals. This protocol is the contract between core and UI. |
| **CLI / TUI** | The primary interface for a local coding agent. Must support interactive chat, streaming output, and tool confirmation dialogs. First target: Claude Code-style REPL. |
| **HTTP/SSE API** | For integration with IDEs, web UIs, or other services. The agent exposes an API that accepts messages and streams responses via SSE. This is the path toward Cursor-style IDE integration. |

### Layer 6: Observability & Safety

| Component | Why a product needs it |
|---|---|
| **Structured Logging** | Debugging agent behavior requires logs of every LLM call, tool execution, and decision point. |
| **Token Usage Tracking** | Users care about cost. The agent must track and report input/output tokens per turn and per session. |
| **Sandbox Execution** | Shell commands run by the agent can be dangerous. A product should support sandboxed execution (Docker, seatbelt, etc.) to contain damage. |

---

### What We Have Today

| Component | Status |
|---|---|
| LLM Provider Abstraction | Done (TIMI, Venus providers; `LLMProvider` interface) |
| Agent Loop | Done (unified `runAgent` with streaming toggle) |
| Structured Error System | Done (classifyError, typed errors with retryable flag) |
| Built-in Tools (7) | Done (read/write/edit/delete file, listDir, fileExists, shell) |
| Tool Approval | Done (per-tool policy + RunHooks.onToolApproval) |
| Output Truncation | Done (head/tail/middle strategies) |
| RunHooks | Done (6 lifecycle hooks) |
| Session (in-memory) | Done (ConversationSession with compact/serialize/resume) |
| Token Usage Tracking | Done (per-turn recording in session) |

### What We Don't Have

| Component | Priority |
|---|---|
| System Prompt Builder | **P0** -- required for the agent to be useful |
| Context Window Manager (auto) | **P0** -- required for long conversations |
| Configuration System | **P1** -- required for user customization |
| Session Persistence (disk) | **P1** -- required for conversation survival |
| MCP Client | **P2** -- required for extensibility |
| Repository Map | **P2** -- critical for coding tasks |
| Project-Level Instructions | **P2** -- important for per-project behavior |
| Multi-Agent | **P3** -- advanced feature |
| Sandbox | **P3** -- important for safety |
| HTTP/SSE API | **P3** -- needed for IDE integration |
| Core-UI Event Protocol | **P1** -- required for clean separation, enables all future UIs |
| CLI/TUI (Claude Code-style) | **P2** -- needed for first usable product |

---

## Chapter 2: How Reference Projects Implement Each Component

### 2.1 System Prompt Builder

#### Codex

The system prompt is assembled from multiple sources in a strict order:

1. **Base instructions** -- loaded from `prompt.md` (or model-specific variants like `gpt_5_1_prompt.md`). These are baked into the binary via `include_str!`.
2. **Personality** -- a Handlebars-style template `{{ personality }}` in the instructions is replaced with one of three variants: `default`, `friendly`, `pragmatic`.
3. **Developer instructions** -- user-provided instructions from config, injected as `<user_instructions>` XML tag.
4. **AGENTS.md discovery** -- walks from CWD to repo root, collecting `AGENTS.md` files. Content is wrapped in `<INSTRUCTIONS>` XML.
5. **Skills** -- discovered skill SKILL.md files injected as `<skill>` XML blocks.
6. **Environment context** -- OS, shell, CWD injected as `<environment_context>` XML.
7. **Shell command** -- user's last shell command as `<user_shell_command>`.

All injected as separate user messages at the start of the conversation, not concatenated into one string.

#### OpenCode

Uses a `SessionPrompt` namespace with dynamic section assembly:

1. Base system prompt from config/hardcoded.
2. Context sections assembled programmatically -- tool descriptions, environment info.
3. Plugin hook (`compaction.prompt` extension point) allows plugins to inject/modify prompt sections.
4. Agent-specific prompts (build agent vs plan agent vs title agent have different prompts).

#### Gemini CLI

Uses a template system with variable substitution:

1. Core instructions from `snippets.ts` with placeholder variables.
2. Variables like `${AgentSkills}`, `${SubAgents}`, `${coreToolsHint}` are replaced at runtime.
3. `GEMINI.md` file discovery -- walks up from CWD to home directory, merging project-level instructions.
4. Tool descriptions are generated from the tool registry and injected into the prompt.

#### Aider

Uses a class-based template system (`CoderPrompts`):

1. Each "coder" type (edit-block, udiff, whole-file) has its own prompt class.
2. Base prompts are string templates with `.format()` placeholders.
3. Repo map is injected as a separate section.
4. "Reminder" system -- key instructions are repeated at intervals to combat instruction drift.

### 2.2 Context Window Management

#### Codex

- **Trigger**: `auto_compact_token_limit` per model (e.g. 200K). When conversation exceeds this, compact is triggered.
- **Mechanism**: Sends a special "compact" prompt to the LLM asking it to summarize the conversation. The summary replaces all history except the system prefix and the most recent user message.
- **Ghost snapshot**: After compaction, a "ghost" message preserves metadata (file list, etc.) that might be lost in summarization.
- **Fallback**: If compact fails (LLM error), progressively trims the oldest items until the conversation fits.
- **Token counting**: Uses `approx_bytes_for_tokens()` heuristic (bytes / 4).

#### OpenCode (Recommended Reference)

Two-stage approach:

1. **Prune** (zero-cost, no LLM call): Walk messages in reverse. For the most recent 40K tokens worth of messages, keep tool outputs intact. For older messages, **replace tool output content with empty string**. This alone can remove 80%+ of context.
2. **Summarize** (LLM call): Send the pruned conversation to a compaction agent with a structured template:

```
Provide a detailed summary covering:
- Primary goal and current instructions/preferences
- Key discoveries about codebase/environment
- What has been accomplished so far
- Relevant file paths and their purposes
- Current state and any pending issues
```

The summary replaces all pruned messages. Plugin hook allows custom compaction prompts.

#### Gemini CLI

- **Trigger**: When token count exceeds 50% of context window.
- **Mechanism**: Two-phase LLM-based compression:
  1. Initial summary generation.
  2. Verification/refinement pass (second LLM call).
- **Failure handling**: If compressed version is larger than original, marks `hasFailedCompressionAttempt = true` and never retries.

#### Aider

- **Trigger**: When messages exceed the model's context window.
- **Mechanism**: Recursive splitting in a background thread:
  1. Split messages into two halves.
  2. Keep the recent half as-is.
  3. Summarize the older half using a "weak model" (cheaper, e.g. GPT-3.5).
  4. If recursion depth > 3, force-summarize everything.
- **Cost optimization**: Uses a separate cheap model for summarization.

### 2.3 Configuration System

#### Codex

Multi-layer configuration with strict precedence:

1. **MDM (Mobile Device Management)** -- enterprise policies (highest priority).
2. **System config** -- system-wide settings.
3. **Session flags** -- per-session overrides from CLI.
4. **User config** -- `~/.codex/config.toml` (lowest priority).

Each layer can set: model, instructions, MCP servers, approval mode, sandbox policy, personality.

#### OpenCode

JSON-based config with Zod schema validation:

- `opencode.json` in project root.
- Supports: model, provider config (with API keys, base URLs, timeouts), agent config (per-agent model/steps), MCP servers, permission rules.
- Environment variables override config file values.
- Schema is published for editor autocompletion.

#### Gemini CLI

`settings.json` with three-level merge (System > Workspace > User):

- System-level settings (admin-controlled, highest priority).
- Workspace-level settings (project-specific).
- User-level settings (personal preferences).
- Supports: model, tools (core/allowed/exclude), MCP servers, sandbox, proxy, security policies.
- JSON Schema published for validation.

#### Aider

CLI flags + environment variables + YAML config:

- `.aider.conf.yml` in project root or home directory.
- Extensive CLI flags (100+ options).
- Model aliases and per-model settings.
- Convention file `.aider.input.txt` for batch input.

### 2.4 MCP Client

#### Codex

Full `McpConnectionManager`:

- Manages one `RmcpClient` per configured server.
- Aggregates tools across all servers with namespaced names: `<server>__<tool>`.
- Supports startup timeouts, per-tool timeouts (60s default).
- OAuth authentication for MCP servers.
- Tool name validation (must match `^[a-zA-Z0-9_-]+$`).
- Sandbox-aware (passes sandbox policy to MCP tool execution).

#### OpenCode

MCP server support with two transport modes:

- Local (stdio) and remote (SSE/streamable HTTP).
- OAuth credential management for remote servers.
- Tool discovery and dynamic registration.
- Server lifecycle management (start/stop/restart).

#### Gemini CLI

MCP integration through tool registry:

- `mcpServers` config in settings.json.
- Trust levels per server (trust=true bypasses confirmation).
- Allowlist/blocklist for server names.
- Tool discovery via `toolDiscoveryCommand` (arbitrary scripts).

#### Aider

No native MCP support. Relies on manual tool integration.

### 2.5 Tool Permission / Policy System

#### Codex

Simple per-tool approval policy:

- `requiresApproval` on tool definition: `always | never | auto`.
- Approval mode set at session level: suggest, auto-approve, full-auto.
- Sandbox policy (read-only, network-disabled, full-auto) gates what tools can do.

#### OpenCode

Permission rules in config:

- Per-tool rules: `allow | ask | deny`.
- Path-based rules for file operations.
- Rules stored in session and configurable per-agent.

#### Gemini CLI (Most Sophisticated)

Full policy engine with TOML rules:

- **Priority tiers**: System (3.x) > CLI flags (2.x) > Default policies (1.x).
- **Rule conditions**: toolName, commandPrefix, argsPattern (regex), modes.
- **Decisions**: allow, deny, ask_user.
- **Built-in policies**: write.toml, read-only.toml, plan.toml, discovered.toml.
- **Safety checkers**: In-process checkers (e.g. `allowed-path`) can validate tool arguments.
- **Modes**: default, auto_edit (auto-approve edits), plan (read-only), yolo (approve all).
- **Sandbox enforcement**: Docker/Podman/macOS seatbelt profiles.

#### Aider

Simple confirmation prompts:

- Auto-approve for safe operations.
- Ask for file edits and shell commands.
- No policy engine, just hardcoded rules.

### 2.6 Repository Map

#### Codex

No explicit repo map. Relies on the LLM's ability to request files and the AGENTS.md system for project context.

#### OpenCode

No explicit repo map. Uses tool-based file discovery (glob, grep).

#### Gemini CLI

No explicit repo map. Uses `GEMINI.md` for project context and tool-based exploration.

#### Aider (Industry Standard)

Full tree-sitter based repo map:

- Parses every file in the repo using tree-sitter to extract symbol definitions (classes, functions, methods, signatures).
- Builds a dependency graph between files.
- Uses **graph ranking algorithm** (PageRank-like) to select the most relevant symbols.
- Dynamically adjusts map size based on chat state and token budget (`--map-tokens`, default 1K).
- Sends only the most relevant portions to the LLM as context.
- Enables the LLM to understand the codebase structure without reading every file.

### 2.7 Session Persistence

#### Codex

- Full conversation serialization (JSON).
- Resume from saved state.
- Fork (deep copy) for branching conversations.
- History entries stored per-session.

#### OpenCode

- SQLite database with Drizzle ORM.
- Tables: `session`, `message`, `part`.
- Full migration system.
- Export/import (JSON serialization).
- Session archiving.

#### Gemini CLI

- JSON file-based session storage.
- Session history with conversation replay.

#### Aider

- Chat history saved to `.aider.chat.history.md`.
- Input history for readline.
- No structured session persistence (text-based).

### 2.8 Core-UI Separation Architecture

#### Codex (Most Rigorous)

Explicit **Submission Queue / Event Queue (SQ/EQ)** protocol:

- Core (`Codex`) runs as a separate logical entity. The term "UI" refers to any application driving Codex -- the TUI, a VSCode extension, or any arbitrary frontend.
- **SQ (UI -> Core)**: Submissions with typed `Op` payloads: `ConfigureSession`, `UserTurn`, `Interrupt`, etc. Each has a `sub_id` for correlation.
- **EQ (Core -> UI)**: Events with typed `EventMsg` payloads: `TurnStart`, `AgentMessage`, `ExecApprovalRequest`, `ToolOutput`, `TurnComplete`, etc. Each carries the originating `sub_id`.
- Both enums are `non_exhaustive` -- new variants can be added without breaking existing UIs.
- The TUI (`codex-rs/tui/`) is built with `ratatui` and consumes the EQ to render panels, tool progress, and streaming output.
- Core has zero knowledge of terminal, rendering, or input handling.

#### OpenCode (Most Layered)

Three-layer architecture with SDK as the separation boundary:

- **Core**: Business logic (session, agent loop, tools, compaction). Publishes events via a typed `Bus` (event emitter with Zod-validated payloads).
- **SDK Server**: HTTP/SSE API auto-generated from OpenAPI spec. Exposes RESTful endpoints for sessions, messages, TUI control, auth, and events. TUI events (prompt.append, command.execute, toast.show) are first-class API resources.
- **SDK Client** (`@opencode-ai/sdk`): TypeScript client generated from the OpenAPI spec. Both the built-in TUI and external consumers use this client.
- **TUI**: Built with SolidJS + `@opentui/solid` (custom terminal rendering framework). Connects to the SDK server, subscribes to SSE events, and drives the UI.
- Event batching: The TUI batches incoming events within 16ms windows to coalesce multiple store updates into a single render.

#### Gemini CLI (Cleanest Package Split)

Monorepo with clear package boundaries:

- **`packages/core`** (`@google/gemini-cli-core`): Backend logic -- API client, prompt construction, tool registry, tool execution, session state. Published as a standalone npm package that can be used independently.
- **`packages/cli`** (`@google/gemini-cli`): User-facing frontend -- React/Ink for terminal rendering, input processing, display rendering, theme/UI customization. Depends on `@google/gemini-cli-core`.
- Interaction flow: CLI sends user input to core -> core constructs prompt, calls Gemini API, executes tools -> core sends response back to CLI -> CLI renders output.
- The core package is explicitly designed to be used by other frontends ("Modularity: Separating the CLI (frontend) from the Core (backend) allows for independent development and potential future extensions").
- Also has `packages/vscode-ide-companion` -- a VSCode extension that drives the same core.

#### Aider (No Separation)

Monolithic design:

- Core logic and UI are interleaved in the same classes (`Coder`, `InputOutput`).
- `InputOutput` directly calls `prompt_toolkit` for terminal interaction.
- No event protocol, no API layer, no way to swap the frontend.
- This makes it impossible to build a web UI or IDE extension without major refactoring.

---

## Chapter 3: Best Choices + Rationale

For each component, we select the best approach based on:
- **Complexity vs value**: Is the effort justified by the user impact?
- **Our architecture**: What fits best with our existing TypeScript/Node.js codebase?
- **Extensibility**: Will this choice scale as we add features?

### 3.1 System Prompt Builder

**Choice: Codex model (multi-section injection via separate messages)**

**Rationale:**
- Codex's approach of injecting sections as separate user messages (with XML tags) is clean, debuggable, and doesn't create a single massive string.
- The section-based approach (environment, instructions, project doc, skills) maps directly to our needs.
- XML wrapping (`<environment_context>`, `<user_instructions>`) gives the LLM clear section boundaries.
- OpenCode's plugin-based approach is over-engineered for our current needs.
- Gemini's variable substitution (`${AgentSkills}`) is fragile and hard to debug.

**Sections to implement:**
1. Base instructions (agent.instructions)
2. Environment context (OS, CWD, shell, node version)
3. Project instructions (AGENTS.md discovery)
4. Tool descriptions (auto-generated from registry)
5. User instructions (custom per-run instructions)

### 3.2 Context Window Management

**Choice: OpenCode's two-stage approach (prune + structured summarize)**

**Rationale:**
- Prune-first is the highest-ROI optimization. Clearing old tool outputs is free (no LLM call) and removes the most bulk. In typical coding sessions, 70-80% of context is tool output.
- The structured summary template (Goal/Discoveries/Accomplished/Files/State) ensures critical information survives compaction.
- Codex's single-pass compact loses too much structure.
- Gemini's two-LLM-call verification is expensive and over-engineered.
- Aider's recursive splitting is clever but hard to reason about.

**Parameters:**
- Prune threshold: keep full tool output for last 40K tokens of messages; clear older ones.
- Compact trigger: when total tokens exceed 80% of model's context window.
- Summary model: use the same model (not a separate cheap model) for quality. Revisit if cost becomes an issue.

### 3.3 Configuration System

**Choice: OpenCode model (JSON file + Zod schema + env var overrides)**

**Rationale:**
- JSON config with Zod validation gives us type safety and editor autocompletion.
- We already use Zod in our tool definitions, so this is consistent.
- Environment variable overrides are essential for CI/CD and containerized deployments.
- Codex's multi-layer system is too complex for our needs right now.
- Gemini's three-level merge (System > Workspace > User) is enterprise-focused; we can add it later.
- A single config file (`agent-core.json`) in the project root is sufficient.

**Config surface:**
```typescript
{
  model: string;           // default model
  provider: {              // per-provider config
    [id: string]: {
      apiKey?: string;
      baseURL?: string;
      options?: Record<string, unknown>;
    }
  };
  tools?: {
    approval?: 'always' | 'auto' | 'never';  // global default
    exclude?: string[];     // tools to disable
  };
  mcpServers?: {           // MCP server definitions
    [name: string]: {
      command: string;
      args?: string[];
      env?: Record<string, string>;
    }
  };
  context?: {
    maxTokens?: number;    // override context window
    compactThreshold?: number;  // 0.0-1.0, default 0.8
    pruneKeepTokens?: number;   // tokens of recent output to keep
  };
  instructions?: string;   // global custom instructions
}
```

### 3.4 MCP Client

**Choice: Lightweight stdio-based client (inspired by Codex's namespaced approach)**

**Rationale:**
- Codex's namespaced tool names (`server__tool`) solve the name collision problem elegantly.
- Stdio transport is the simplest and most universal (works with any MCP server).
- We should use the official `@modelcontextprotocol/sdk` TypeScript package rather than building from scratch.
- OpenCode's OAuth support for remote servers is valuable but can be added later.
- Start with: discover tools, call tools, handle timeouts. Skip resources and prompts initially.

### 3.5 Tool Permission System

**Choice: Hybrid of Codex (simple) + Gemini (configurable rules)**

**Rationale:**
- Keep our existing per-tool `requiresApproval` field -- it's clean and sufficient for built-in tools.
- Add a configurable rule system (from config file) for command-level granularity on shell tools and MCP tools.
- Gemini's full TOML policy engine with priority tiers is too complex, but the *concept* of rules with toolName + commandPrefix matching is exactly right.
- Skip sandbox execution for now (P3).

**Rule structure:**
```typescript
interface PermissionRule {
  toolName: string;           // exact match or glob
  commandPrefix?: string;     // for shell tool
  decision: 'allow' | 'deny' | 'ask';
}
```

### 3.6 Repository Map

**Choice: Defer. Use tool-based exploration initially.**

**Rationale:**
- Aider's tree-sitter repo map is the gold standard but is a massive engineering effort (tree-sitter bindings, graph ranking, dynamic budget).
- All other projects (Codex, OpenCode, Gemini) skip it and rely on tool-based exploration instead (grep, glob, read_file).
- Our existing file tools + a good system prompt ("explore before assuming") is sufficient for now.
- When we build this, we should use tree-sitter WASM bindings for Node.js.

### 3.7 Session Persistence

**Choice: JSON file persistence (Codex model)**

**Rationale:**
- SQLite (OpenCode) is powerful but heavyweight for our needs.
- JSON file serialization/deserialization is already half-built in our `ConversationSession.serialize()` / `ConversationSession.resume()`.
- Store sessions in `~/.agent-core/sessions/<id>.json`.
- Migrate to SQLite later if query performance becomes an issue.

### 3.8 Core-UI Separation

**Choice: Codex's typed event protocol + Gemini CLI's package split**

**Rationale:**

We combine the best of two approaches:

1. **From Codex -- Typed Event Protocol (SQ/EQ pattern)**:
   - A typed, extensible event protocol between core and UI is the right abstraction level. It decouples without over-engineering.
   - `non_exhaustive` enums (or discriminated union types in TypeScript) let us add new event types without breaking existing UIs.
   - Correlation IDs (`sub_id`) let the UI track which events belong to which user request.
   - OpenCode's Bus approach is similar in spirit but couples to its specific HTTP/SSE server model. We want the protocol to work in-process (CLI adapter), over HTTP/SSE (HTTP adapter), and over IPC (future IDE extension) without protocol changes.

2. **From Gemini CLI -- Clean Package Boundary**:
   - Core is a self-contained npm package with zero UI dependencies.
   - CLI/TUI is a separate package that depends on core.
   - This is already reflected in our existing adapter pattern (`src/adapters/`), but we need to formalize the event types.

**Why not OpenCode's full SDK server approach?**
- Over-engineered for current needs. OpenAPI spec generation, SDK client generation, and a full HTTP server are unnecessary when we have in-process adapters.
- We can add this layer later when we need IDE integration, without changing the core event protocol.

**Why not Aider's monolithic approach?**
- Dead end. No way to add Web UI, IDE extension, or HTTP API without rewriting the core. This is exactly what we want to avoid.

**Event types to define:**

```typescript
// Core -> UI events (Event Queue)
type CoreEvent =
  | { type: 'turn.start'; turnIndex: number }
  | { type: 'content.delta'; text: string }
  | { type: 'thinking.delta'; text: string }
  | { type: 'tool.start'; toolName: string; args: Record<string, unknown> }
  | { type: 'tool.output'; toolName: string; output: string; duration: number }
  | { type: 'tool.approval'; toolName: string; args: Record<string, unknown>; requestId: string }
  | { type: 'turn.complete'; output: string; usage: LLMUsage }
  | { type: 'run.complete'; result: AgentRunResult }
  | { type: 'error'; error: AgentError }
  | { type: 'compaction.start' }
  | { type: 'compaction.complete'; freedTokens: number };

// UI -> Core submissions (Submission Queue)
type CoreSubmission =
  | { type: 'user.message'; content: string; options?: Partial<RunOptions> }
  | { type: 'approval.response'; requestId: string; approved: boolean; reason?: string }
  | { type: 'interrupt' }
  | { type: 'session.configure'; config: Partial<SessionConfig> };
```

**Evolution path:**
- Phase 1 (now): Define event types, integrate with existing adapter pattern. CLI adapter consumes events in-process.
- Phase 2 (later): HTTP adapter serializes events as SSE. Web UI consumes the SSE stream.
- Phase 3 (future): VS Code extension connects via IPC/stdio, consuming the same event protocol.

**What we already have:**
- `src/adapters/base.ts`: `AgentAdapter` interface with `start()`, `stop()`, `destroy()` lifecycle.
- `src/adapters/cli.ts`: `CLIAdapter` with basic readline REPL.
- `src/adapters/http.ts`: `HTTPAdapter` with basic REST endpoints.
- `src/adapters/manager.ts`: `AdapterManager` for multi-adapter orchestration.
- `AdapterEvent` type with `type: 'request' | 'response' | 'error' | 'stream'`.

**What needs to change:**
- Replace the generic `AdapterEvent` with the typed `CoreEvent` / `CoreSubmission` discriminated unions.
- Runner emits `CoreEvent` at each lifecycle point (already have hooks, need to bridge to events).
- Adapters subscribe to `CoreEvent` stream and translate to their transport (console for CLI, SSE for HTTP).

---

## Chapter 4: Implementation Plan

### Phase 1: System Prompt Builder

**Goal:** The agent knows where it is and what it can do.

**Files to create/modify:**
- `src/prompt.ts` -- new module

**Implementation:**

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
  projectInstructions?: string;  // from AGENTS.md
}

function buildEnvironmentContext(ctx: PromptContext): string {
  return [
    `Operating System: ${ctx.os}`,
    `Shell: ${ctx.shell}`,
    `Working Directory: ${ctx.cwd}`,
    `Node.js: ${ctx.nodeVersion}`,
  ].join('\n');
}

function buildToolDescriptions(tools: ToolDefinition[]): string {
  return tools.map(t =>
    `- ${t.name}: ${t.description}`
  ).join('\n');
}

// Discover AGENTS.md by walking from CWD to root
async function discoverProjectInstructions(cwd: string): Promise<string | null>;

// Assemble all sections into LLM messages (Codex-style separate messages)
function assemblePromptMessages(
  baseInstructions: string,
  ctx: PromptContext,
): LLMMessage[];
```

**Integration with runner.ts:**
- Before the first LLM call, call `assemblePromptMessages()` and prepend them to the message history.
- The `agent.instructions` field becomes the base instructions input to the builder.

**Acceptance Criteria:**

| # | Criterion | Verification Method |
|---|---|---|
| AC-1.1 | `assemblePromptMessages()` returns an array of LLM messages containing: base instructions, environment context (OS/CWD/shell/node), tool descriptions, user instructions (if provided) | Unit test: call function with mock `PromptContext`, assert returned messages contain all sections with correct XML tags |
| AC-1.2 | Environment context is dynamically detected (not hardcoded) and includes actual OS, shell, CWD, Node.js version | Unit test: call `buildEnvironmentContext()`, assert values match `process.platform`, `process.cwd()`, etc. |
| AC-1.3 | Tool descriptions are auto-generated from the tool registry and reflect the current registered tools | Unit test: register 3 tools, call `buildToolDescriptions()`, assert all 3 appear in output |
| AC-1.4 | `discoverProjectInstructions()` walks from CWD to filesystem root, finds and concatenates all `AGENTS.md` files | Integration test: create temp dir structure with AGENTS.md at two levels, assert both are discovered and content is concatenated |
| AC-1.5 | If no `AGENTS.md` exists, the system prompt still assembles correctly without project instructions | Unit test: call with no project instructions, assert no error and no empty XML tag |
| AC-1.6 | Runner uses `assemblePromptMessages()` output as the system prompt prefix before the first LLM call | Integration test: run agent with a simple prompt, inspect the messages sent to LLM provider, verify system prompt sections are present |

### Phase 2: Context Window Management

**Goal:** Long conversations don't crash or lose context.

**Files to modify:**
- `src/session.ts` -- enhance existing compact logic
- `src/runner.ts` -- add auto-compact trigger

**Implementation:**

Step 1: **Prune** (add to session.ts)

```typescript
// In ConversationSession:

prune(keepRecentTokens: number = 40000): number {
  // Walk messages in reverse
  // For messages within keepRecentTokens budget: keep as-is
  // For older messages with role='tool': replace content with '[pruned]'
  // Return number of tokens freed
}
```

Step 2: **Auto-compact trigger** (add to runner.ts)

```typescript
// In the agent loop, after each turn:

const tokenEstimate = session.estimateTokens();
const threshold = modelContextWindow * 0.8;  // 80% of context

if (tokenEstimate > threshold) {
  console.log('[AgentCore:Runner] Context window pressure, triggering compaction');
  // Step 1: prune old tool outputs
  const freed = session.prune();
  // Step 2: if still over threshold, do LLM-based summary
  if (session.estimateTokens() > threshold * 0.9) {
    await session.compact(provider, {
      summaryTemplate: STRUCTURED_SUMMARY_TEMPLATE,
    });
  }
}
```

Step 3: **Structured summary template**

```
Provide a concise but thorough summary of this conversation covering:

1. **Primary Goal**: What the user is trying to accomplish
2. **Current Instructions/Preferences**: Any rules or constraints stated
3. **Key Discoveries**: Important findings about the codebase or environment
4. **Accomplished So Far**: What has been done successfully
5. **Relevant Files**: File paths and their purposes
6. **Current State**: Where we are and what's pending
7. **Errors/Issues**: Any problems encountered and their status
```

**Acceptance Criteria:**

| # | Criterion | Verification Method |
|---|---|---|
| AC-2.1 | `session.prune(keepRecentTokens)` replaces tool output content with `'[pruned]'` for messages older than the `keepRecentTokens` budget, and returns the number of tokens freed | Unit test: create session with 10 messages (5 tool outputs), call `prune(1000)`, assert older tool outputs are replaced and freed count > 0 |
| AC-2.2 | Pruning preserves all non-tool messages (user, assistant) intact regardless of age | Unit test: after prune, assert all user/assistant messages retain original content |
| AC-2.3 | Auto-compact triggers when `session.estimateTokens()` exceeds 80% of model context window (configurable threshold) | Integration test: mock a session with token count above threshold, run one agent turn, assert compact was triggered (via hook or log) |
| AC-2.4 | Two-stage compaction: prune first (free, no LLM call), then LLM-based summary only if still over threshold after prune | Integration test: (a) session where prune alone brings tokens below threshold -- assert no LLM summary call; (b) session where prune is insufficient -- assert LLM summary call is made |
| AC-2.5 | LLM-based summary uses the structured template (Goal/Discoveries/Accomplished/Files/State/Errors) and replaces old messages with the summary | Unit test: mock LLM response, call `session.compact()`, assert old messages are replaced with a single summary message |
| AC-2.6 | System prompt messages (from Phase 1) are never pruned or compacted | Integration test: after compaction, assert system prompt prefix messages are still present and unmodified |
| AC-2.7 | If LLM summary call fails, the system does not crash; prune result is kept and an error is logged | Unit test: mock LLM failure during compact, assert no exception thrown and pruned state is preserved |

### Phase 3: Configuration System

**Goal:** Users can customize the agent without code changes.

**Files to create:**
- `src/config.ts` -- new module

**Implementation:**

```typescript
// src/config.ts

import { z } from 'zod';

const ConfigSchema = z.object({
  model: z.string().optional(),
  provider: z.record(z.string(), z.object({
    apiKey: z.string().optional(),
    baseURL: z.string().optional(),
    options: z.record(z.unknown()).optional(),
  })).optional(),
  tools: z.object({
    approval: z.enum(['always', 'auto', 'never']).optional(),
    exclude: z.array(z.string()).optional(),
  }).optional(),
  mcpServers: z.record(z.string(), z.object({
    command: z.string(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string()).optional(),
    timeout: z.number().optional(),
  })).optional(),
  context: z.object({
    maxTokens: z.number().optional(),
    compactThreshold: z.number().min(0).max(1).optional(),
    pruneKeepTokens: z.number().optional(),
  }).optional(),
  instructions: z.string().optional(),
}).strict();

type Config = z.infer<typeof ConfigSchema>;

// Load order:
// 1. Default values
// 2. Config file (agent-core.json in CWD, then home dir)
// 3. Environment variables (AGENT_CORE_MODEL, AGENT_CORE_API_KEY, etc.)
// 4. Runtime overrides (passed programmatically)
function loadConfig(overrides?: Partial<Config>): Config;
```

**Acceptance Criteria:**

| # | Criterion | Verification Method |
|---|---|---|
| AC-3.1 | `loadConfig()` with no config file and no env vars returns valid defaults (no crash) | Unit test: call in empty temp dir, assert returns a valid `Config` object with default values |
| AC-3.2 | `agent-core.json` in CWD is discovered and parsed; invalid JSON or schema violations produce clear error messages | Unit test: (a) valid JSON -- assert parsed correctly; (b) invalid JSON -- assert specific parse error; (c) unknown field -- assert Zod strict mode error |
| AC-3.3 | Environment variables override config file values. `AGENT_CORE_MODEL` overrides `config.model`, `AGENT_CORE_API_KEY` overrides provider API key | Unit test: set env vars + config file with different values, assert env var wins |
| AC-3.4 | Runtime overrides (programmatic) take highest priority over both config file and env vars | Unit test: provide all three sources with different values, assert runtime override wins |
| AC-3.5 | Config is used by runner: model selection, tool approval policy, context thresholds all take effect from config | Integration test: set `tools.approval: 'always'` in config, run agent with a tool call, assert approval hook is invoked |
| AC-3.6 | MCP server definitions in config are passed to MCP client initialization (Phase 5 integration point) | Integration test (deferred to Phase 5): config with `mcpServers` entry, assert MCP client receives the server definitions |

### Phase 4: Session Persistence

**Goal:** Conversations survive across restarts.

**Files to modify:**
- `src/session.ts` -- add file I/O

**Implementation:**

```typescript
// Add to ConversationSession:

async saveToDisk(dir?: string): Promise<string> {
  const sessionDir = dir || path.join(os.homedir(), '.agent-core', 'sessions');
  await fs.mkdir(sessionDir, { recursive: true });
  const filePath = path.join(sessionDir, `${this.id}.json`);
  const snapshot = this.serialize();
  await fs.writeFile(filePath, JSON.stringify(snapshot, null, 2));
  return filePath;
}

static async loadFromDisk(sessionId: string, dir?: string): Promise<ConversationSession> {
  const sessionDir = dir || path.join(os.homedir(), '.agent-core', 'sessions');
  const filePath = path.join(sessionDir, `${sessionId}.json`);
  const data = JSON.parse(await fs.readFile(filePath, 'utf-8'));
  return ConversationSession.resume(data);
}

static async listSessions(dir?: string): Promise<{ id: string; title: string; updatedAt: number }[]>;
```

**Acceptance Criteria:**

| # | Criterion | Verification Method |
|---|---|---|
| AC-4.1 | `saveToDisk()` writes a JSON file to `~/.agent-core/sessions/<id>.json` that contains the full serialized session state | Integration test: create session with messages, save, read file from disk, assert valid JSON with expected fields (id, messages, metadata) |
| AC-4.2 | `loadFromDisk(sessionId)` restores a session that is functionally identical to the original (same messages, same metadata, same token counts) | Integration test: create session, add messages, save, load, assert `session.getMessages()` returns identical content |
| AC-4.3 | `listSessions()` returns all saved sessions with id, title, and updatedAt, sorted by most recent | Integration test: save 3 sessions with different timestamps, call `listSessions()`, assert all 3 returned in descending order |
| AC-4.4 | Loading a non-existent session ID produces a clear error (not a crash or silent failure) | Unit test: call `loadFromDisk('nonexistent')`, assert throws with descriptive error message |
| AC-4.5 | Session directory is auto-created if it does not exist | Integration test: delete sessions dir, call `saveToDisk()`, assert dir is created and file is written |
| AC-4.6 | A saved session can be resumed and the agent can continue the conversation from where it left off | End-to-end test: start agent, send 2 messages, save, load into new agent instance, send 3rd message, assert LLM receives full history |

### Phase 5: MCP Client

**Goal:** The agent can use tools from external MCP servers.

**Files to create:**
- `src/mcp/client.ts` -- MCP connection management
- `src/mcp/types.ts` -- MCP-specific types

**Implementation:**

```typescript
// src/mcp/client.ts

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

interface McpServerConfig {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  timeout?: number;
}

class McpConnectionManager {
  private clients: Map<string, Client> = new Map();

  // Connect to all configured servers
  async initialize(servers: Record<string, McpServerConfig>): Promise<void>;

  // Aggregate tools from all servers (namespaced: server__tool)
  async listAllTools(): Promise<LLMToolDefinition[]>;

  // Route a tool call to the correct server
  async callTool(qualifiedName: string, args: unknown): Promise<string>;

  // Cleanup
  async shutdown(): Promise<void>;
}
```

**Integration with runner.ts:**
- Before the loop starts, merge MCP tools with built-in tools.
- In `executeToolCall`, detect MCP tools by the `__` delimiter and route to `McpConnectionManager.callTool()`.

**Acceptance Criteria:**

| # | Criterion | Verification Method |
|---|---|---|
| AC-5.1 | `McpConnectionManager.initialize()` successfully connects to a stdio-based MCP server and discovers its tools | Integration test: start a test MCP server (e.g. `@modelcontextprotocol/server-filesystem`), call `initialize()`, assert `listAllTools()` returns the server's tools |
| AC-5.2 | Tools from MCP servers are namespaced as `<serverName>__<toolName>` and appear alongside built-in tools in the tool registry | Integration test: connect to server named "fs", assert tools like `fs__read_file` appear in `listAllTools()` output |
| AC-5.3 | `callTool()` correctly routes a namespaced tool call to the right server and returns the result | Integration test: call `callTool('fs__read_file', { path: '/tmp/test.txt' })`, assert returns file content |
| AC-5.4 | If an MCP server fails to start or connect within the timeout, the error is logged and other servers still initialize | Integration test: configure 2 servers (one valid, one with bad command), assert the valid one connects and the bad one produces an error log without crashing |
| AC-5.5 | `shutdown()` cleanly terminates all MCP server processes | Integration test: initialize servers, call `shutdown()`, assert no zombie processes remain (check process table or exit events) |
| AC-5.6 | MCP tools respect the same tool approval policy as built-in tools | Integration test: configure approval policy for an MCP tool, invoke it, assert approval hook is triggered |
| AC-5.7 | Runner integrates MCP tools: before loop starts, MCP tools are merged with built-in tools; during loop, MCP tool calls are routed correctly | End-to-end test: configure an MCP server in config, start agent, send a prompt that triggers an MCP tool, assert tool executes and result appears in conversation |

---

### Phase 6: Core-UI Separation & CLI

**Goal:** Typed event protocol between core and UI. Claude Code-style CLI as first consumer.

**Files to create/modify:**
- `src/events.ts` -- new module (CoreEvent, CoreSubmission types)
- `src/adapters/base.ts` -- update to use typed events
- `src/adapters/cli.ts` -- rewrite with streaming markdown, tool progress, approval UI
- `src/runner.ts` -- emit CoreEvent at lifecycle points

**Implementation:**

Step 1: **Define event types** (src/events.ts)

```typescript
// src/events.ts

import type { LLMUsage } from './llm/types';
import type { AgentRunResult, RunOptions } from './types';

// Core -> UI (Event Queue)
export type CoreEvent =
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
export type CoreSubmission =
  | { type: 'user.message'; content: string; options?: Partial<RunOptions> }
  | { type: 'approval.response'; requestId: string; approved: boolean; reason?: string }
  | { type: 'interrupt' }
  | { type: 'session.configure'; config: Record<string, unknown> };

// Event emitter interface
export interface CoreEventEmitter {
  emit(event: CoreEvent): void;
  on(handler: (event: CoreEvent) => void): () => void;  // returns unsubscribe fn
}
```

Step 2: **Bridge RunHooks to CoreEvent emissions** (in runner.ts)

```typescript
// The runner already has hooks at every lifecycle point.
// Add a default hook implementation that emits CoreEvent:

function createEventEmittingHooks(emitter: CoreEventEmitter): RunHooks {
  return {
    onBeforeTurn: async ({ turnIndex }) => {
      emitter.emit({ type: 'turn.start', turnIndex });
    },
    onAfterTurn: async ({ content, usage }) => {
      emitter.emit({ type: 'turn.complete', output: content, usage });
    },
    onBeforeToolExec: async ({ name, input }) => {
      emitter.emit({ type: 'tool.start', toolName: name, args: input });
      return true;
    },
    onAfterToolExec: async ({ name, output, duration }) => {
      emitter.emit({ type: 'tool.output', toolName: name, output, duration });
    },
    onToolApproval: async ({ name, input }) => {
      // Delegate to adapter via event + response pattern
      return { approved: true };
    },
    onRunComplete: async (result) => {
      emitter.emit({ type: 'run.complete', result });
    },
  };
}
```

Step 3: **Upgrade CLI adapter** (Claude Code-style REPL)

```typescript
// Key features to implement:
// 1. Streaming markdown rendering (marked-terminal or cli-markdown)
// 2. Tool execution progress (spinner + tool name + args summary)
// 3. Tool approval UI (show diff/command, wait for y/n)
// 4. Slash commands (/new, /resume, /model, /compact, /help)
// 5. Ctrl+C handling (single = interrupt turn, double = exit)
// 6. Session indicator (model name, token count in prompt line)
```

**Evolution path toward Cursor:**

```
Phase 6a (now):   CoreEvent types + CLI adapter rewrite
                        |
Phase 6b (later): HTTP adapter upgrade (SSE event streaming)
                        |
Phase 6c (future): VS Code extension / Web UI consuming SSE
```

**Acceptance Criteria:**

*Phase 6a: Event Protocol + CLI*

| # | Criterion | Verification Method |
|---|---|---|
| AC-6a.1 | `CoreEvent` and `CoreSubmission` types are defined in `src/events.ts` and exported from the package | Build test: import types in a test file, assert TypeScript compiles without errors |
| AC-6a.2 | `CoreEventEmitter` implements pub-sub: `emit()` delivers events to all registered handlers; `on()` returns an unsubscribe function that works | Unit test: register 2 handlers, emit event, assert both receive it; unsubscribe one, emit again, assert only the remaining handler receives it |
| AC-6a.3 | Runner emits correct `CoreEvent` at each lifecycle point: `turn.start` before LLM call, `content.delta` during streaming, `tool.start`/`tool.output` around tool execution, `turn.complete` after LLM response, `run.complete` at end | Integration test: run agent with a prompt that triggers a tool call, collect all emitted events, assert the sequence is `turn.start -> content.delta(s) -> tool.start -> tool.output -> content.delta(s) -> turn.complete -> run.complete` |
| AC-6a.4 | `tool.approval` event is emitted when a tool requires approval; the agent loop pauses until an `approval.response` submission is received | Integration test: configure a tool with `requiresApproval: 'always'`, trigger it, assert `tool.approval` event is emitted and loop waits; submit `approval.response`, assert loop resumes |
| AC-6a.5 | CLI adapter renders streaming content as it arrives (no buffering entire response) | Manual test: run CLI, send a prompt, observe text appearing incrementally (not all at once after completion) |
| AC-6a.6 | CLI adapter shows tool execution progress: tool name and a spinner/indicator while executing, duration after completion | Manual test: run CLI, trigger a tool call, observe progress indicator during execution and duration display after |
| AC-6a.7 | CLI adapter supports slash commands: `/help` shows available commands, `/new` starts a new session, `/compact` triggers manual compaction | Manual test: run CLI, type each slash command, verify expected behavior |
| AC-6a.8 | CLI adapter handles Ctrl+C: single press interrupts the current turn (stops waiting for LLM), double press exits the program | Manual test: run CLI, start a long response, press Ctrl+C once (response stops, prompt returns), press Ctrl+C twice (program exits) |
| AC-6a.9 | The old `AdapterEvent` type is replaced by `CoreEvent`/`CoreSubmission` throughout the codebase; no references to the old type remain | Grep test: `grep -r 'AdapterEvent' src/` returns zero results |

*Phase 6b: HTTP/SSE Adapter*

| # | Criterion | Verification Method |
|---|---|---|
| AC-6b.1 | `POST /message` accepts a user message and returns a request ID | HTTP test: send POST request, assert 200 with `{ requestId: string }` |
| AC-6b.2 | `GET /events` returns an SSE stream that emits `CoreEvent` objects as `data:` lines, each with the event `type` as the SSE event name | HTTP test: connect to SSE endpoint, send a message via POST, assert events arrive in correct order with correct SSE format |
| AC-6b.3 | SSE connection supports `Last-Event-ID` for reconnection; missed events are replayed | HTTP test: connect, receive some events, disconnect, reconnect with `Last-Event-ID`, assert missed events are replayed |
| AC-6b.4 | Multiple simultaneous SSE clients all receive the same events | HTTP test: connect 2 clients, send a message, assert both receive identical event streams |

---

### Implementation Priority and Dependencies

```
Phase 1 (System Prompt Builder) ----+
                                     +--> Phase 2 (Context Window Manager)
Phase 3 (Configuration System) -----+        |
                                              v
Phase 4 (Session Persistence)          [independent]
Phase 5 (MCP Client)                   [independent]
Phase 6 (Core-UI Separation & CLI)     [depends on Phase 1 for prompt context]

Parallel groups:
  Group A: Phase 1 + Phase 4           (no dependency)
  Group B: Phase 3 + Phase 5           (no dependency)
  Group C: Phase 6a can start after Phase 1 (event types only need hooks)
  Sequential: Phase 2 must follow Phase 1
```

### Estimated Effort

| Phase | Effort | Files Changed |
|---|---|---|
| Phase 1: System Prompt Builder | 1-2 days | 2 new, 1 modified (runner.ts) |
| Phase 2: Context Window Manager | 2-3 days | 2 modified (session.ts, runner.ts) |
| Phase 3: Configuration System | 1-2 days | 1 new, 2 modified (client.ts, runner.ts) |
| Phase 4: Session Persistence | 1 day | 1 modified (session.ts) |
| Phase 5: MCP Client | 2-3 days | 2 new, 1 modified (runner.ts) |
| Phase 6a: Event Protocol + CLI | 2-3 days | 1 new (events.ts), 3 modified (runner, base, cli) |
| Phase 6b: HTTP/SSE Upgrade | 1-2 days | 1 modified (http.ts) |
| **Total** | **10-16 days** | |

### Architecture Diagram

```
    +------------------+     +------------------+     +------------------+
    | CLI Adapter      |     | HTTP/SSE Adapter |     | VS Code / Web    |
    | (Claude Code     |     | (REST + SSE      |     | (future Cursor   |
    |  style REPL)     |     |  event stream)   |     |  style IDE)      |
    +--------+---------+     +--------+---------+     +--------+---------+
             |                        |                        |
             +----------+-------------+------------+-----------+
                        |                          |
                 CoreSubmission               CoreEvent
                   (UI -> Core)              (Core -> UI)
                        |                          |
             +----------v--------------------------+-----------+
             |              Event Protocol Layer               |
             |            (src/events.ts types)                |
             +-------------------------------------------------+
                        |                          ^
                        v                          |
             +----------+--------------------------+-----------+
             |                  Core Engine                    |
             |  +-------------------------------------------+  |
             |  |  Configuration  |  System Prompt Builder  |  |
             |  |  (config.ts)    |  (prompt.ts)            |  |
             |  +-------------------------------------------+  |
             |  |              Agent Loop                   |  |
             |  |             (runner.ts)                   |  |
             |  |  +-------------------------------------+  |  |
             |  |  |  Context Window Manager             |  |  |
             |  |  |  (session.ts compact)                |  |  |
             |  |  +-------------------------------------+  |  |
             |  +-------------------------------------------+  |
             |       |              |               |          |
             |  +----v----+   +-----v------+   +----v-----+   |
             |  |Built-in |   |MCP Client  |   |LLM       |   |
             |  |Tools    |   |(mcp/)      |   |Provider  |   |
             |  |(tools/) |   +------------+   |(llm/)    |   |
             |  +---------+                    +----------+   |
             |                      |                         |
             |             +--------v--------+                |
             |             | Session Store   |                |
             |             | [memory + disk] |                |
             |             +-----------------+                |
             +-------------------------------------------------+
```
