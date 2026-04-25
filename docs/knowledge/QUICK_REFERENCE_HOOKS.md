# Quick Reference: 9 Hook Implementation Patterns

Based on deep analysis of gemini-cli, aider, codex, claude-code, and opencode.

## Pattern 1: Subprocess stdin/stdout JSON (Gemini-CLI) ✓✓✓

**When to use:** Need cross-language extensibility

**How it works:**
- Spawn child process
- Pass context as stdin JSON
- Read decision from stdout JSON
- Check exit code

**Pros:** Language-agnostic, process isolation, security boundary
**Cons:** Process startup overhead, serialization cost, shell scripting complexity

**Configuration example:**
```json
{
  "hooks": {
    "BeforeTool": [{
      "matcher": "write_file",
      "hooks": [{
        "type": "command",
        "command": "node /opt/hooks/approval-hook.js",
        "timeout": 5000
      }]
    }]
  }
}
```

---

## Pattern 2: In-Process EventEmitter Pub-Sub (Gemini-CLI) ✓

**When to use:** UI needs to react to internal events

**How it works:**
- Emit events to EventEmitter singleton
- Multiple subscribers can listen
- Event backlog for late subscribers

**Pros:** One-to-many broadcast, simple, observable
**Cons:** Same-process only, callback complexity

**Code:**
```typescript
coreEvents.on(CoreEvent.HookStart, (payload) => { /* ... */ });
coreEvents.emitHookStart({ hookName, eventName });
```

---

## Pattern 3: AsyncGenerator Yield (Gemini-CLI) ✓

**When to use:** Turn-level streaming with pacing control

**How it works:**
- Generator yields events one at a time
- Consumer calls next() to pull
- Generator pauses between yields

**Pros:** Consumer controls pacing, natural for streaming, no callback hell
**Cons:** Single consumer only, sequential by design

**Code:**
```typescript
async *run(): AsyncGenerator<Event> {
  yield { type: 'content', value: text };
  yield { type: 'toolCall', value: toolInfo };
}

for await (const event of stream) {
  // Process each event
}
```

---

## Pattern 4: MessageBus with Correlation IDs (Gemini-CLI) ✓✓

**When to use:** Tool approval workflow with policy engine

**How it works:**
- Attach unique correlationId to request
- Subscribe to response messages
- Match response by correlationId
- Integrate with policy engine (ALLOW/DENY/ASK_USER)

**Pros:** Async request-response, policy integrated, timeouts built-in
**Cons:** Correlation bookkeeping, more complex than callbacks

**Code:**
```typescript
async request(request, responseType, timeoutMs) {
  const correlationId = randomUUID();
  return new Promise((resolve) => {
    const handler = (response) => {
      if (response.correlationId === correlationId) {
        resolve(response);
      }
    };
    this.subscribe(responseType, handler);
    this.publish({ ...request, correlationId });
  });
}
```

---

## Pattern 5: Dependency Injection Strategy Object (Aider, OpenCode) ✓

**When to use:** Pluggable I/O or runtime behavior

**How it works:**
- Inject object implementing interface
- Runtime calls methods on injected object
- Replace object to change behavior

**Pros:** Simple OOP, familiar pattern, easy to test
**Cons:** Couples runtime to interface, can't intercept easily

**Code:**
```typescript
class Coder {
  constructor(io: InputOutput) {
    this.io = io;
  }
  
  confirmAction() {
    return this.io.confirm("Continue?");  // Call injected object
  }
}

// Replace for testing
coder.io = new MockInputOutput();
```

---

## Pattern 6: Async MPSC Channel (Codex) ✓

**When to use:** Completely decoupled agent/consumer, potentially on different threads

**How it works:**
- Agent sends events to channel sender
- Consumer receives events from channel receiver
- Channel handles async queueing

**Pros:** Completely decoupled, async-native, cross-thread/process capable
**Cons:** Observable-only by default, control needs reverse channel

**Code (Rust):**
```rust
pub async fn send_event(&self, msg: EventMsg) {
    self.tx_event.send(event).await;
}

pub async fn next_event(&self) -> Result<Event> {
    self.rx_event.recv().await
}
```

---

## Pattern 7: Network Proxy Policy (Codex Network Proxy) ✓✓

**When to use:** Need security/privacy boundary for all network traffic

**How it works:**
- Intercept at network layer (TCP/HTTP)
- Query policy engine
- Allow/block connections

**Pros:** Transparent to Agent, infrastructure-level, works for any subprocess
**Cons:** Requires network isolation capability

**Code (Rust):**
```rust
pub trait NetworkPolicyDecider {
    async fn decide(&self, req: NetworkPolicyRequest) -> NetworkDecision;
}
```

---

## Pattern 8: Direct Object Mutation Plugin (OpenCode) ✓

**When to use:** Simple middleware/plugin chain

**How it works:**
- Plugin receives input/output objects
- Plugin modifies output by reference
- Pipeline continues with modified state

**Pros:** Extremely simple, direct access to state
**Cons:** Can't intercept easily, ordering matters, implicit side effects

**Code:**
```typescript
hooks["middleware.request"] = (input, output) => {
  output.headers["X-Custom"] = "value";
  output.body = transform(input.body);
};
```

---

## Pattern 9: Explicit Hook Layers (Claude-Code) ✓✓✓

**When to use:** Production agent with multiple observability needs

**How it works:**
- Separate hooks by purpose (external/internal/control/observation)
- Each layer has own protocol/implementation
- Layers coordinate through shared state

**Layers:**
- **External:** Subprocess hooks (cross-language)
- **Internal:** EventEmitter (UI sync)
- **Control:** MessageBus (approval decisions)
- **Observation:** OpenTelemetry tracing (telemetry)

**Pros:** Clean separation, extensible, auditable
**Cons:** More infrastructure to build

---

## Decision Matrix

| Need | Best Pattern | Backup | Avoid |
|------|--------------|--------|-------|
| Cross-language hooks | 1 (Subprocess) | 7 (Network Proxy) | 8 (DI) |
| UI event sync | 2 (EventEmitter) | 3 (AsyncGenerator) | 4 (MessageBus) |
| Streaming LLM output | 3 (AsyncGenerator) | 6 (Channel) | 1 (Subprocess) |
| Tool approval workflow | 4 (MessageBus) | 1 (Subprocess) | 8 (DI) |
| Testing/mocking | 5 (DI) | 8 (DI) | 1 (Subprocess) |
| Complete decoupling | 6 (Channel) or 7 (Proxy) | 1 (Subprocess) | 2 (EventEmitter) |
| Simple plugin system | 8 (Direct mutation) | 5 (DI) | 1 (Subprocess) |
| Multi-layer observability | 9 (Explicit layers) | 2+3+4+6 | 8 (single layer) |

---

## Recommendation for Agent-Core

**Phase 1:** Implement Pattern 1 + Pattern 2 (subprocess + EventEmitter)
- Subprocess for external/cross-language hooks
- EventEmitter for internal UI sync

**Phase 2:** Add Pattern 4 (MessageBus) for approval workflow
- Correlation ID based async request-response
- Integrate with policy engine

**Phase 3:** Add Pattern 3 (AsyncGenerator) for turn-level streaming
- Pull-based event delivery
- Consumer controls pacing

**Phase 4:** Add Pattern 6 (Channel) for HTTP adapter
- Decouple core from HTTP layer
- Enable web client consumption

---

## Implementation Order

1. **Subprocess hooks** (Pattern 1) - enables extensibility
2. **EventEmitter** (Pattern 2) - enables UI sync
3. **MessageBus** (Pattern 4) - enables approval workflow
4. **AsyncGenerator** (Pattern 3) - enables streaming
5. **Channel** (Pattern 6) - enables HTTP decoupling

Total effort: 6-8 weeks
