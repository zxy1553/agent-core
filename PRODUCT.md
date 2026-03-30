# agent-core Product Vision

> This document defines the product positioning and architectural north star
> for all feature design decisions.

---

## One-Liner

**agent-core is a configuration-driven digital worker runtime that autonomously
completes software engineering tasks within a given workspace.**

---

## Boundary: What agent-core IS and IS NOT

```
┌──────────────────────────────────────────────────────────────────┐
│  Orchestrator (external: Symphony / custom / CI pipeline)         │
│                                                                   │
│  Responsibilities (NOT agent-core):                               │
│  - Task queue / assignment / scheduling                           │
│  - Workspace creation (git clone / worktree)                      │
│  - Invoking agent-core with task + config                         │
│  - Collecting results, creating MR / PR                           │
│  - Cleaning up workspace                                          │
│  - Multi-agent coordination across tasks                          │
│                                                                   │
│  Reference: github.com/openai/symphony or similar orchestrators   │
└──────────────────┬───────────────────────────────────────────────┘
                   │  headless API call (-p "task description")
                   │  or HTTP POST /message
                   v
┌──────────────────────────────────────────────────────────────────┐
│  agent-core (this project)                                        │
│                                                                   │
│  Input:  task description + working directory + configuration     │
│  Output: execution result (success/fail + file diffs + report)    │
│                                                                   │
│  Responsibilities (agent-core scope):                             │
│  1. Understand the task and codebase (observe)                    │
│  2. Plan the approach (update_plan)                               │
│  3. Execute changes (edit, create, delete files)                  │
│  4. Verify quality (build, test, lint — iterate until pass)       │
│  5. Return structured result with diffs and execution report      │
│                                                                   │
│  Zero human interaction during execution.                         │
│  All behavior defined by configuration data.                      │
│  Does NOT manage workspace lifecycle or create MRs.               │
└──────────────────────────────────────────────────────────────────┘
```

agent-core is the **execution engine**, not the **orchestration layer**.
It takes a working directory and a task, does the work, and reports back.
Everything above (task routing, workspace management, MR creation, cleanup)
is the orchestrator's responsibility.

---

## Core Principles

### P1: Configuration-Driven, Not Code-Driven

Every aspect of agent behavior is defined by data, not source code modification:

| What | Configured Via |
|------|---------------|
| Which LLM to use | `agent-core.json` provider/model |
| What tools are available | `agent-core.json` tools + MCP servers |
| What tools are allowed | Permission rules (tools.rules) |
| How the agent behaves | Agent definitions (`.agent-core/agents/*.md`) |
| What the agent knows | AGENTS.md + Skills + Plugins |
| Execution constraints | Mode (plan/code/execute), maxTurns, timeout |
| Tool selection strategy | toolSelector config |
| Quality gates | lint, formatter, test commands |

**Implication**: The same agent-core binary serves different "digital employees"
by swapping configuration. A "frontend developer" and a "code reviewer" are
the same runtime with different config.

### P2: Headless-First, Interactive-Second

The primary execution mode is **headless batch processing**:

```
Primary:   API call → agent runs → MR created → result returned
Secondary: CLI REPL for development/debugging/demo
Tertiary:  VS Code extension for IDE integration
```

Design decisions should optimize for the headless path. Interactive features
(CLI adapter, approval UI, streaming) are development aids, not production
requirements.

**Implication**:
- Auto-approval is the default in production (execute mode)
- Streaming events are for observability/logging, not for user interaction
- Session persistence is for crash recovery, not for conversation continuity
- Context compaction matters for long tasks, not for multi-turn chat

### P3: Disposable Workers, Not Long-Running Services

Each task gets a fresh agent-core instance (or at minimum a fresh session):

```
Task arrives → spawn worker → clone repo → execute → MR → cleanup → exit
```

No state bleeds between tasks. The workspace is ephemeral.

**Implication**:
- Git worktree isolation (Feature 26) is critical path, not nice-to-have
- Session persistence is for crash recovery mid-task, not cross-task memory
- MCP connections can be per-task (no need for project-level persistence in production)
- Memory/knowledge is stored externally (codebuddy-mem, database) not in-process

### P4: Quality Gates Are Mandatory

A digital worker that produces broken code is worse than no worker.
Verification is not optional:

```
Every MR must pass:
  1. TypeScript compilation (tsc --noEmit)
  2. Lint (eslint / configured linter)
  3. Unit tests (affected test files)
  4. Build (if applicable)
```

Workflow enforcement (Feature 64) exists to prevent premature completion.
The agent MUST verify before claiming done.

**Implication**:
- Lint-after-edit (Feature 30) is production-critical
- Verify-before-finish is not advice, it is protocol
- Test execution should be automatic, not require LLM initiative
- Failed verification = task failure, not "partial success"

### P5: Observable and Auditable

Enterprise customers need to know what the digital worker did and why:

```
Every task produces:
  - Execution trace (turns, tool calls, decisions)
  - Token usage and cost report
  - File diff summary
  - Verification results
  - Timing breakdown
```

Telemetry (Feature 39) and diff tracking (Feature 29) are not optional.

### P6: Tool Selection Must Scale

A digital worker in an enterprise connects to many systems:

```
Built-in tools:        ~16 (file, search, shell, web, plan, memory, image)
MCP servers:           10-50 (git, CI/CD, TAPD, iWiki, monitoring, DB, ...)
Plugin tools:          10-30 (team-specific integrations)
Background/sub-agent:  7 (task management)
Total:                 43-103+ tools
```

When total exceeds 128 (API limit), intelligent selection is required.
The tool selection pipeline must handle MCP tools as first-class citizens,
not as an undifferentiated blob.

**Evolution path for tool selection**:
1. **Now**: Description-based keyword classification + config-driven categories
2. **Next**: Embedding-based semantic routing (optional local model)
3. **Target**: MCP Gateway/Proxy with role-based tool groups + audit

---

## Execution Lifecycle (agent-core scope only)

The orchestrator calls agent-core with a task description and a working directory.
agent-core executes the following phases:

### Phase 1: Initialization

```
1. Load configuration (agent-core.json + agent definition)
2. Initialize MCP servers and discover tools
3. Initialize tools, plugins, ignore rules
4. Apply tool selection (intent-based filtering)
```

### Phase 2: Autonomous Execution

```
1. Observe: read relevant files, understand codebase
2. Plan: create structured plan (update_plan)
3. Execute: implement changes (edit, create, delete files)
4. Iterate: lint → fix → test → fix → repeat
5. Verify: run full verification suite
```

This is `runAgent()` in execute mode with workflow enforcement.

### Phase 3: Result Reporting

```
1. Collect execution result (success/failure)
2. Collect file diffs (Feature 29: diff tracking)
3. Collect token usage and cost
4. Collect execution trace (tool calls, turns, timing)
5. Return structured AgentRunResult to caller
```

The orchestrator then takes this result and handles git commit, push, MR
creation, and workspace cleanup.

---

## What This Means for Feature Priorities

### Critical Path (must work for digital worker)

| Feature | Status | Why Critical |
|---------|--------|-------------|
| Headless mode (#44) | Done | Primary execution mode |
| Workflow enforcement (#64) | Done | Prevents premature completion |
| Lint-after-edit (#30) | Done | Quality gate |
| Tool selection (#64, #67) | Done | Scale to 100+ tools |
| Structured result output | Partial | Orchestrator needs structured result (diffs, status, report) |

### Important (improves reliability)

| Feature | Status | Why Important |
|---------|--------|--------------|
| Checkpointing (#37) | Done | Crash recovery |
| Retry/fallback (#32, #50) | Done | Resilience |
| Background tasks (#22) | Done | Parallel test/build |
| Telemetry (#39) | Done | Observability |
| Token caching (#49) | Done | Cost reduction |

### Secondary (supports development/demo)

| Feature | Status | Note |
|---------|--------|------|
| CLI adapter (#11) | Done | Dev/debug tool |
| HTTP adapter (#12) | Done | API surface |
| VS Code extension (#58-62) | Not Started | IDE integration |
| Session sharing (#52) | Done | Debug aid |

---

## Architecture Implications

### 1. Entry Point Hierarchy

```
Production:  Orchestrator → headless mode (-p "task") → AgentRunResult
API Server:  Orchestrator → HTTP POST /message → SSE events → result
Development: CLI REPL → runAgent(code mode) → interactive
```

agent-core exposes two production entry points:
- **Headless CLI**: `agent-core -p "implement feature X"` — single prompt, structured output, exit
- **HTTP API**: `POST /message` + `GET /events` — for long-running tasks with progress streaming

Both are thin shells over `runAgent()`. The orchestrator chooses which to use.

### 2. Configuration as the Product Surface

The customer's interaction with agent-core is primarily through configuration:

```
agent-core.json          — runtime behavior
.agent-core/agents/*.md  — employee personas
.agent-core/skills/*.md  — domain knowledge
AGENTS.md                — project conventions
tools.rules              — security policy
mcpServers               — system integrations
```

The quality of configuration authoring experience IS the product quality.

### 3. MCP Gateway is the Enterprise Play

For enterprise deployment, an MCP Gateway between agent-core and MCP servers
provides:

- Per-tenant tool access control
- Audit logging of all tool calls
- Rate limiting and cost tracking
- Tool description enrichment (better selection)
- Centralized credential management

This is a separate deployable component, not built into agent-core itself.
agent-core should be a good Gateway client (accept pre-filtered tool lists,
report usage, respect gateway policies).

---

## Non-Goals

- agent-core is NOT a chatbot — conversation is a means, not the product
- agent-core is NOT an IDE — VS Code extension is a convenience layer
- agent-core is NOT a platform — it is a runtime that platforms orchestrate
- agent-core is NOT an orchestrator — task routing, workspace lifecycle, MR
  creation, and cleanup belong to the external orchestrator (e.g., Symphony)
- agent-core does NOT manage git operations beyond file edits — the orchestrator
  handles clone, branch, commit, push, MR creation
- agent-core does NOT manage its own deployment — it is deployed by
  infrastructure (K8s, serverless, CI/CD pipeline)

---

## Success Metrics (for a digital worker)

| Metric | Target |
|--------|--------|
| Task completion rate | >80% of well-defined tasks |
| MR quality (passes CI) | >90% of created MRs |
| Average task time | <10 min for single-file changes |
| Cost per task | <$2 for typical tasks |
| Zero human intervention | 100% of production runs |
