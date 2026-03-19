# agent-core TODO

## Current Goal: Build a Self-Deployable Backend Agent Service

Vision: A server you deploy, others call via API. Not an SDK, not a CLI.

---

## Phase 1: Cleanup + Foundation (CURRENT)

### 1.1 OpenAI SDK Cleanup

- [x] src/ business code: all files zero openai imports (runner/types/agent/client/llm/tools)
- [ ] Rewrite old test files (agent.test.ts, runner.test.ts) to remove @openai/agents mocks
- [ ] Remove `@openai/agents` and `openai` from package.json dependencies
- [ ] Delete `patches/` directory (@openai+agents-core, @openai+agents-openai patches)
- [ ] Remove `postinstall: patch-package` script from package.json
- [ ] Remove `patch-package` from devDependencies
- [ ] Update package.json description (remove "based on OpenAI Agents SDK")

### 1.2 Tool Output Truncation (DONE)

- [x] Unified truncation in runner.ts executeToolCall
- [x] Configurable via RunOptions.truncation
- [x] Created src/tools/truncation.ts

### 1.3 Expand Core Tool Set

Current: read_file, write_file, edit_file, delete_file, list_dir, file_exists, execute_command (7 tools)

Missing critical tools:
- [ ] `grep_search` -- regex/text search within file content (ref: gemini-cli grep.ts, ripGrep.ts)
- [ ] `glob` / `search_files` -- find files by name pattern (ref: gemini-cli glob.ts)
- [ ] `apply_patch` -- unified diff editing (ref: codex apply_patch, opencode apply_patch)

---

## Phase 2: System Prompt & Context System

**Why this matters:** Every reference project has a sophisticated system prompt pipeline.
Currently agent-core just passes `agent.instructions` as a flat string with zero awareness
of environment, tools, or project context.

### 2.1 System Prompt Builder

A composable prompt construction pipeline that assembles the final system prompt from
multiple sources. Reference: gemini-cli PromptProvider + snippets.ts, opencode SystemPrompt namespace.

- [ ] `SystemPromptBuilder` class with chainable sections
- [ ] Built-in sections: preamble, tool list, operational guidelines, safety rules
- [ ] `${variable}` substitution support (ref: gemini-cli variable substitution)
- [ ] Environment context injection (CWD, OS, shell info)
- [ ] Custom user instructions injection point (equivalent to GEMINI.md / codex developer_instructions)

### 2.2 Project Context (GEMINI.md / .codex / instructions files)

All reference projects auto-discover and inject project-level context files.

- [ ] Auto-discover project instruction files (.agent/instructions.md, AGENTS.md, etc.)
- [ ] Merge project instructions into system prompt
- [ ] Support directory-scoped instructions (ref: codex AGENTS.md per-directory)

---

## Phase 3: Context Window Management

**Why this matters:** Without this, long conversations explode token usage and fail.
Every reference project has this -- codex auto-compact, opencode SessionCompaction,
gemini-cli ChatCompressionService, aider summarizer.

### 3.1 Token Counting

- [ ] Approximate token counter (tiktoken or simple heuristic)
- [ ] Track token usage per turn and cumulative in session
- [ ] Expose usage stats via hooks and events

### 3.2 Context Compaction / Summarization

When the conversation exceeds a threshold, automatically summarize older turns.

- [ ] `ContextCompactor` service with configurable strategy
- [ ] LLM-based summarization of older conversation turns (ref: opencode SessionCompaction.process)
- [ ] Threshold-based auto-trigger (ref: codex model_auto_compact_token_limit)
- [ ] Custom compaction prompt support (ref: codex compact_prompt)
- [ ] Preserve tool call history summaries (not raw outputs)

---

## Phase 4: Configuration System

**Why this matters:** Currently everything is hardcoded or passed via code.
A real service needs config files, profiles, environment variable overrides.

### 4.1 Config File Support

- [ ] Config file schema (JSON or TOML)
- [ ] Model configuration: model name, provider, context window size, temperature, top_p
- [ ] Approval policy configuration: auto/ask/never
- [ ] Tool enable/disable per agent
- [ ] Config profiles (ref: codex profiles in config.toml)
- [ ] Environment variable overrides for all config values

### 4.2 Agent Definition via Config

Instead of code-only agent creation, support declarative agent definitions.

- [ ] YAML/JSON agent definition files (ref: gemini-cli .gemini/agents/*.md, opencode agent configs)
- [ ] Per-agent: name, model, system prompt, tool whitelist, max turns, temperature
- [ ] Agent discovery from directory (ref: gemini-cli AgentLoader, opencode Agent.Info schema)
- [ ] Hot reload of agent definitions

---

## Phase 5: Dynamic Tool Registry & MCP

### 5.1 ToolRegistry Class

- [ ] Replace static `allTools` array with `ToolRegistry` class
- [ ] Support runtime register/unregister
- [ ] Tool namespacing (builtin.read_file vs mcp.github.search)
- [ ] Tool capability categories (read-only, mutating, network, etc.)

### 5.2 MCP Client Integration

- [ ] MCP client to connect to external MCP servers
- [ ] Auto-discover tools from MCP servers
- [ ] MCP tool -> internal ToolDefinition adapter
- [ ] MCP transport: stdio and HTTP/SSE (ref: codex McpConnectionManager, gemini-cli mcp-client.ts)

---

## Phase 6: Agent Loop Improvements

### 6.1 Parallel Tool Execution

- [ ] When LLM returns multiple tool_calls, execute them in parallel via Promise.all
- [ ] Configurable concurrency limit
- [ ] Error isolation: one tool failure doesn't block others

### 6.2 Structured Tool Results

- [ ] Separate LLM-facing result vs display result (ref: gemini-cli ToolResult.llmContent + returnDisplay)
- [ ] Rich result types: text, json, error, image
- [ ] Tool result caching for idempotent reads

### 6.3 Streaming Improvements

- [ ] Streaming retry (currently only runAgent has retry, runAgentStream does not)
- [ ] Partial message recovery on stream interruption
- [ ] Back-pressure handling for slow consumers

---

## Phase 7: HTTP Service Layer

**This is what makes it "a server others can call".**

### 7.1 REST API

- [ ] POST /conversations -- create conversation (new session)
- [ ] POST /conversations/:id/messages -- send message (triggers agent loop)
- [ ] GET  /conversations/:id/messages -- get conversation history
- [ ] GET  /conversations/:id/stream -- SSE stream for real-time responses
- [ ] GET  /agents -- list available agents
- [ ] POST /agents -- create/register agent dynamically
- [ ] Health check, readiness endpoints

### 7.2 Session Persistence

- [ ] Pluggable session store interface (currently in-memory only)
- [ ] SQLite implementation (ref: opencode uses SQLite via drizzle-orm)
- [ ] Redis implementation for distributed deployments
- [ ] Session lifecycle: create, resume, archive, delete

### 7.3 Auth & Multi-tenancy

- [ ] API key authentication
- [ ] Per-tenant agent isolation
- [ ] Rate limiting per tenant/key

---

## Phase 8: Observability & Production Readiness

### 8.1 Structured Logging

- [ ] Replace console.log with structured logger (pino or similar)
- [ ] Request-scoped correlation IDs
- [ ] Log levels configurable per component

### 8.2 Telemetry

- [ ] OpenTelemetry integration for traces and metrics
- [ ] Per-turn span: LLM latency, tool execution time, token usage
- [ ] Agent-level metrics: turns per conversation, error rates, tool usage distribution
- [ ] Ref: gemini-cli telemetry system, codex analytics

### 8.3 Error Handling Hardening

- [ ] Graceful degradation on LLM provider errors
- [ ] Circuit breaker for repeated failures
- [ ] Dead letter queue for failed tool executions

---

## Phase 9: Multi-Agent (Future)

### 9.1 Sub-agent / Agent Delegation

- [ ] spawn_agent tool (ref: codex CollabAgent spawn_agent/wait/send_input)
- [ ] Agent-to-agent communication channel
- [ ] Orchestrator agent pattern (ref: codex orchestrator.md, opencode subagent mode)
- [ ] Independent context per sub-agent (saves tokens in parent)

### 9.2 Agent Roles

- [ ] Role-based configuration (Default, Explorer, Worker, Orchestrator)
- [ ] Per-role model/tool/prompt overrides (ref: codex AgentRole)
- [ ] Spawning depth limits to prevent infinite recursion (ref: codex MAX_THREAD_SPAWN_DEPTH)

---

## Quick Reference: What Each Reference Project Has

| Capability                    | codex | opencode | gemini-cli | aider | agent-core |
|-------------------------------|-------|----------|------------|-------|------------|
| Core agent loop               |  Y    |    Y     |     Y      |   Y   |   Y        |
| Tools (10+)                   |  Y    |    Y     |     Y      |   Y   |   7 tools  |
| System prompt builder         |  Y    |    Y     |     Y      |   Y   |   flat str |
| Project context files         |  Y    |    Y     |     Y      |   Y   |   N        |
| Context compaction            |  Y    |    Y     |     Y      |   Y   |   N        |
| Token counting                |  Y    |    Y     |     Y      |   Y   |   N        |
| Config file system            |  Y    |    Y     |     Y      |   Y   |   N        |
| Tool registry (dynamic)       |  Y    |    Y     |     Y      |   N   |   static   |
| MCP support                   |  Y    |    Y     |     Y      |   N   |   N        |
| Parallel tool execution       |  Y    |    N     |     Y      |   N   |   N        |
| Output truncation             |  Y    |    Y     |     Y      |   N   |   Y        |
| Session persistence           |  Y    |    Y     |     N      |   N   |   in-mem   |
| HTTP API / server             |  Y    |    Y     |     N      |   N   |   N        |
| Multi-agent / sub-agents      |  Y    |    Y     |     Y      |   N   |   N        |
| Structured logging            |  Y    |    Y     |     Y      |   Y   |   console  |
| Telemetry / metrics           |  Y    |    Y     |     Y      |   Y   |   N        |
| Hook system (lifecycle)       |  Y    |    Y     |     Y      |   N   |   Y        |
| Streaming                     |  Y    |    Y     |     Y      |   Y   |   Y        |
| Repo map (code structure)     |  N    |    N     |     N      |   Y   |   N        |
