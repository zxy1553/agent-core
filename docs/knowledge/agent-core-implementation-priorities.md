# agent-core Implementation Priorities

> Date: 2026-04-01
> Scope: `agent-core` implementation only
> Reference repos: `claude-code-main`, `codex`, `gemini-cli`, `opencode`, `aider`

---

## Purpose

This note records the current implementation-level judgment for `agent-core` after reviewing its session/context logic and interaction architecture against the other agent codebases in the workspace.

This document is intentionally a **knowledge/architecture diagnosis note**, not a feature spec. It is meant to answer:

- What is structurally weak in the current implementation?
- Should we prioritize new features or implementation cleanup?
- Which reference repo is strongest for each problem area?

---

## Bottom Line

`agent-core` should prioritize **improving the existing implementation** before adding more major features.

The main reason is not feature count. The main reason is that two foundational layers are not yet settled:

1. **Context/runtime management** is functional but still relatively shallow.
2. **Interaction state architecture** is split across adapters and is starting to accumulate duplicated runtime logic.

If more features are added before these two layers are tightened, complexity will grow faster than capability.

---

## Current agent-core State

### 1. Context management is present, but still basic

The current center of context logic is [session.ts](../../src/session.ts).

What it already does well:

- stores ordered conversation history
- tracks token usage and per-turn usage
- estimates tokens with a bytes/4 heuristic
- supports `prune()` for old tool outputs
- supports `autoCompact()` with a prune-first, summarize-second flow
- supports session persistence and resume

What is still missing at the runtime level:

- stronger separation between **history storage**, **token budgeting**, and **compaction policy**
- reserved token budgeting for compaction output
- warning/error/blocking thresholds as first-class runtime concepts
- robust circuit-breaker behavior for repeated compaction failure
- stronger post-compaction cleanup and state reconciliation
- compaction as a fully integrated stage of the main runtime, instead of mostly a session method

So the issue is not that `agent-core` lacks context management. The issue is that the current implementation is still closer to a **useful feature** than to a **fully integrated runtime subsystem**.

### 2. Interaction architecture is drifting toward thick adapters

The entry file [chat.ts](../../src/chat.ts) is intentionally thin, which is good.

But a large amount of interaction/runtime behavior now lives inside [cli.ts](../../src/adapters/cli.ts), including:

- REPL flow
- slash commands
- approval interactions
- event rendering
- session lifecycle behavior
- mode switching
- progress/task presentation
- interrupt handling

At the same time, [http.ts](../../src/adapters/http.ts) also owns runtime-shaped state such as:

- session state
- event buffering
- pending approvals
- run cancellation/abort state
- task manager coordination

This means `agent-core` is not only "core + adapters" anymore. It is starting to become **multiple partially independent runtimes**, one inside CLI and one inside HTTP.

That is the main architectural risk right now.

---

## Comparison with Reference Repos

### Claude Code: strongest reference for context runtime and interactive state

`claude-code-main` is the most important reference for the next stage of `agent-core`.

Why:

- its compaction system is treated as a runtime subsystem, not just a helper
- it has explicit effective window calculation and reserved output budgeting
- it uses multiple thresholds for warning/autocompact/blocking behavior
- it includes circuit-breaker behavior for repeated failures
- it has explicit post-compaction cleanup hooks
- its REPL state is heavy, but it is at least **architecturally explicit**

The relevant comparison point for context is [autoCompact.ts](../../../../f:/UGit/claude-code-main/src/services/compact/autoCompact.ts).

The relevant comparison point for interaction architecture is [REPL.tsx](../../../../f:/UGit/claude-code-main/src/screens/REPL.tsx).

Important nuance:

- `claude-code-main` is not "small" or "simple"
- but its complexity is concentrated in clearer runtime/state centers
- `agent-core` is currently lighter, but its complexity is becoming more fragmented

### Codex: strongest reference for clean core/UI boundaries

`codex` is the best reference when deciding how much runtime logic should remain in adapters.

What is most useful from `codex`:

- clearer separation of core loop and presentation layer
- stronger treatment of token/context policy as infrastructure
- less duplication of run-state logic across frontends

For `agent-core`, `codex` should influence the design of:

- shared session runtime/controller
- event protocol ownership
- budget policy boundaries

### Gemini CLI: strongest reference for package and surface separation

`gemini-cli` is useful as a reference for package-level separation and clear ownership between core and CLI concerns.

For `agent-core`, it is most useful as a reminder that:

- runtime state should not leak everywhere
- CLI surface and agent logic should stay separable
- growth is easier when boundaries are enforced early

### OpenCode: strongest reference for compaction strategy ergonomics

`opencode` is still important, especially for the prune-first compaction model already reflected in [phase2-context-management.md](../specs/phase2-context-management.md).

What remains useful from `opencode`:

- high-ROI prune-first behavior
- practical compaction ergonomics
- truncation and context hygiene patterns

But compared to `claude-code-main`, it is a weaker reference for the next step because the current problem is no longer just compaction strategy. The problem is now **runtime integration quality**.

### Aider: useful negative and positive reference

`aider` remains valuable, but mostly as a narrower reference:

- good for chat-loop pragmatism and user feedback patterns
- less ideal as a structural model for long-term multi-surface runtime design

For `agent-core`, `aider` is more useful for tactical UX behavior than for the main architecture direction.

---

## Why Existing Implementation Should Come Before New Features

### Reason 1: context quality affects every future feature

Any new feature that adds:

- more tool output
- more event traffic
- more history state
- more approval flow
- more background activity

will increase pressure on context management.

If the context/runtime layer is still shallow, every new feature becomes harder to make reliable.

### Reason 2: duplicated runtime logic will spread

Right now both CLI and HTTP adapters are already holding significant runtime state.

If new features are added now, the likely outcome is:

- feature logic added once in CLI
- recreated differently in HTTP
- reconciled later at higher cost

That is the wrong direction.

### Reason 3: React/TUI quality depends on state architecture first

The current issue is not just that the React/TUI side is unfinished.

The deeper issue is that `agent-core` has not fully decided where interactive state should live:

- in a shared runtime/controller layer
- in adapters
- in a future TUI shell
- or in an HTTP/SSE consumer

Without settling that question, investing heavily in React/Ink UI will mostly move complexity around instead of reducing it.

---

## Recommended Priority Order

### Priority 1: strengthen context runtime

Focus areas:

- separate history storage from budgeting policy
- promote token thresholds to explicit runtime policy
- add failure circuit breakers for compaction retries
- add post-compaction cleanup/state reconciliation
- make compaction a first-class stage in the main run loop

Primary reference:

- `claude-code-main`

Secondary references:

- `opencode`
- `codex`

### Priority 2: extract a shared session/runtime controller

Focus areas:

- move run-state ownership out of adapters where possible
- centralize approval coordination
- centralize turn lifecycle state
- centralize event buffering / replay policy
- let CLI and HTTP become thinner surfaces over shared runtime logic

Primary references:

- `codex`
- `gemini-cli`

Secondary reference:

- `claude-code-main`

### Priority 3: then revisit TUI/React architecture

After runtime ownership is cleaner, decide whether the long-term interaction model should be:

- a thin CLI shell with presenters/store-like components
- a real React/Ink stateful REPL
- or a separate TUI package over HTTP/SSE

This should be revisited together with:

- [phase6-core-ui-separation.md](../specs/phase6-core-ui-separation.md)
- [2026-03-31-ink-tui.md](../plans/2026-03-31-ink-tui.md)

---

## Practical Recommendation for agent-core

If only one sentence is needed:

> Before adding major new features, `agent-core` should first harden its context/runtime subsystem and reduce duplicated run-state logic across CLI and HTTP, using `claude-code-main` as the primary reference and `codex`, `gemini-cli`, `opencode`, and `aider` as balancing references.

---

## Why This Document Belongs in docs/knowledge

This note belongs in `docs/knowledge` rather than `docs/specs` because it is:

- a diagnosis of the current codebase state
- a comparison across reference implementations
- guidance for future architectural decisions
- not a single feature requirement with acceptance criteria

Related documents:

- [phase2-context-management.md](../specs/phase2-context-management.md)
- [phase6-core-ui-separation.md](../specs/phase6-core-ui-separation.md)
- [2026-03-31-ink-tui.md](../plans/2026-03-31-ink-tui.md)
