# Reference Implementation Analysis: Gemini CLI, Aider, Codex, Claude-Code

## Key Findings

After deep exploration of gemini-cli, aider, and workspace documentation.

### 1. GEMINI-CLI: Gold Standard for Package Separation

**Package Structure:**
```
packages/
  ├── core/           (@google/gemini-cli-core)
  │   └── src/core/, hooks/, services/, agents/, tools/
  │       ZERO CLI dependencies
  │
  └── cli/            (@google/gemini-cli)
      └── depends ONLY on @google/gemini-cli-core
```

**Context Management:**
- No centralized Session object
- GeminiClient maintains own chat/compression/loopDetector
- Turn.run() returns AsyncGenerator<ServerGeminiStreamEvent>
- Pull-based: consumer controls pacing

**Hooks Architecture (9 Patterns):**

External (Subprocess):
- 4 layers: HookRegistry → HookPlanner → HookRunner → HookAggregator
- stdin/stdout JSON protocol
- Regex matching on tool name
- Exit codes: 0=success, 2=deny, other=warning

Internal (Same-Process):
- EventEmitter: pub-sub broadcast for UI sync
- AsyncGenerator: pull-based streaming
- MessageBus: correlation ID async request-response with policy engine

Hook Events: SessionStart/End, BeforeAgent/AfterAgent, BeforeModel/AfterModel, BeforeToolSelection, BeforeTool/AfterTool, PreCompress, Notification

### 2. AIDER: Pragmatic Context & UI Coupling

**Language:** Python

**Context Management:**
- Strategy: Prune-first → Summarize → Truncate
- Main loop inside Coder class
- No separation between core loop and CLI shell

**UI Coupling:**
- Injected InputOutput strategy object
- Variants: TerminalIO, CaptureIO (test), WebIO (hypothetical)
- Issue: Can't test runtime without IO implementation

**Key Insight:** No multi-surface design. Would need extraction for web/IDE.

### 3. CODEX: Event Channel Model

**Architecture:**
- Async MPSC channels instead of callbacks
- send_event(msg: EventMsg) / next_event(): Result<Event>
- Consumer controls pacing (like AsyncGenerator)
- Observable-only by default (control via reverse channel)

**Network Policy Layer (Unique):**
- Infrastructure-level hook (transparent to Agent)
- Blocks network operations (curl, URLs, etc.)
- Agent has zero awareness

### 4. CLAUDE-CODE: Heavy Explicit State

**State Architecture:**
- All runtime state in React/Zustand store
- Complexity is architecturally visible (not scattered)

**Compaction Reference Model:**
- Reserved output token budget
- Explicit thresholds: warning, autocompact, blocking
- Circuit breaker for repeated failures
- Post-compaction cleanup hooks

### 5. OPENCODE: DI Plugin Model

**Hook Mechanism:**
- Dependency inject plugin modules
- Direct object mutation (modify output by reference)
- Simple but less flexible than subprocess model

---

## Agent-Core Assessment

### Current Weaknesses

✗ Context runtime is SHALLOW
  - Token policy/budgeting not explicit
  - No warning/autocompact/blocking thresholds
  - No circuit breaker logic

✗ Duplicated runtime state
  - cli.ts has session logic
  - http.ts has session logic
  - No shared SessionController

✗ No enforced package boundary

✗ Approval flow scattered

### Recommended Priority Order

**Phase 1: Strengthen Context Runtime (4-6 weeks)**
  References: Claude-Code autoCompact.ts, Gemini-CLI ChatCompressionService
  - Separate history storage from budgeting policy
  - Add explicit thresholds (warning/autocompact/blocking)
  - Add circuit breaker for compaction failures
  - Add post-compaction cleanup

**Phase 2: Extract Shared Runtime Controller (6-8 weeks)**
  References: Codex core loop, Gemini-CLI GeminiClient.run()
  - Create SessionController owning main event loop
  - Move run-state OUT of adapters
  - Make CLI/HTTP thin shells over shared runtime

**Phase 3: Hooks Architecture (4-6 weeks)**
  References: Gemini-CLI hooks system
  - External subprocess hooks (cross-language)
  - Internal EventEmitter (UI sync)
  - Approval MessageBus (policy engine)

**Phase 4: TUI & Multi-Surface (8-10 weeks)**
  After phases 1-3 stable
  - React/Ink thin shell over SessionController
  - HTTP adapter with SSE
  - Or separate TUI package

---

## Key Patterns to Adopt

**A. Clear Package Boundary (Gemini-CLI)**
```
packages/
  ├─ core/       (zero adapters dependencies)
  └─ adapters/   (can depend on core)
```

**B. Session Controller as Shared Runtime (Codex)**
- Owns main event loop
- Manages turn state machine
- Coordinates approval flows
- CLI and HTTP become event consumers

**C. Async Event Streaming (Gemini-CLI + Codex)**
- AsyncGenerator or Channel model
- Consumer controls pacing
- Natural for streaming responses

**D. Explicit Hook Layers (Gemini-CLI)**
- External: subprocess JSON
- Internal: EventEmitter
- Control: MessageBus
- Observation: Tracing

---

## Reference Files

**Gemini-CLI:**
- packages/core/src/core/client.ts, turn.ts
- packages/core/src/services/chatCompressionService.ts
- packages/core/src/hooks/types.ts, hookRegistry.ts, hookRunner.ts

**Aider:**
- aider/coders/base_coder.py (class Coder, main_loop)
- aider/io.py (InputOutput abstraction)

**Agent-Core:**
- src/session.ts
- src/adapters/cli.ts, http.ts
- docs/knowledge/agent-core-implementation-priorities.md
- docs/knowledge/agent-hooks-and-observability.md

---

## Comparison Summary

| Aspect | Gemini-CLI | Aider | Codex | Claude-Code | Agent-Core Goal |
|--------|-----------|-------|-------|-------------|-----------------|
| Package boundary | ✓ Clear | ✗ | ✓ | ~ | ✓ |
| Context runtime | ✓ Explicit | ~ | ✓ | ✓ | ✓ |
| Session model | Implicit | Implicit | Implicit | Explicit | ✓ |
| Event model | AsyncGen | Callback | Channel | Event | ✓ |
| Hooks system | ✓ Mature | ~ | ✓ | ✓ | ✓ |
| Multi-surface | ✓ | ~ | ✓ | ~ | ✓ |

---

## Recommendation

Adopt Gemini-CLI's package/hooks architecture, Codex's event channel model, Claude-Code's explicit context runtime, and Aider's pragmatic UI integration as reference blueprint.
