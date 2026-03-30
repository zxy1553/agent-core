# Tool Call ID Issues -- Full Lifecycle Analysis & Fixes

> Date: 2026-03-27
> Severity: Medium-High (causes duplicate tool execution, wasted tokens, confusing UX)
> Components: `normalizer.ts`, `timi.ts`, `venus.ts`, `runner.ts`, `chat.ts`

---

## Overview

Tool call IDs are the correlation key between an LLM's "please run this tool"
request and the harness's "here's the result" response. If the ID is missing,
duplicated, or mismatched, the conversation protocol breaks -- the API may
reject the next request, tools may execute twice, or results may be silently
lost.

This document catalogues every tool-call-ID issue encountered in agent-core,
grouped by architectural layer (bottom-up from wire protocol to execution).

---

## Layer 1: Normalizer -- ID Field Name Inconsistency

**File**: `src/llm/normalizer.ts` (L183-200, L261-268)

### Problem

Different LLM APIs use different field names for tool call identifiers:

| API Style | Field Name | Example |
|-----------|-----------|---------|
| Chat Completions | `id` | `"call_abc123"` |
| Responses API | `call_id` | `"call_abc123"` |
| Some edge cases | *(missing)* | `undefined` |

If not normalised, downstream code that expects `toolCall.id` will get
`undefined`, causing the tool result message to have `toolCallId: undefined`
and the API to reject the follow-up request.

### Fix

`normalizeToolCalls()` unifies all three cases:

```typescript
// normalizer.ts L195
id: String(item.id ?? item.call_id ?? `call_${Date.now()}_${index}`)
```

For `function_call` output items (Responses API):

```typescript
// normalizer.ts L263
id: String(entry.call_id ?? entry.id ?? `call_${Date.now()}`)
```

### Lesson

Always normalise at the lowest layer. Upper layers should never need to
check multiple field names.

---

## Layer 2a: TIMI Provider -- Duplicate Emission via response.completed

**File**: `src/llm/providers/timi.ts` (L140-190, L490-570)
**Discovered**: 2026-03-19

### Problem

The TIMI provider uses the OpenAI Responses API streaming format. Tool calls
(and text content) can arrive via two paths:

1. **Incremental delta flow**: `response.function_call_arguments.delta` events
   accumulate arguments chunk by chunk, then
   `response.function_call_arguments.done` fires with the complete tool call.

2. **Completed snapshot**: `response.completed` includes the full `output`
   array with all tool calls and text, even if they were already sent via
   deltas.

Without deduplication, **every tool call is emitted twice** -- once from the
delta flow and once from the completed snapshot. Similarly, text content is
duplicated and the `done` event fires twice (once from `response.completed`,
once from the `stream()` method's tail guard).

### Fix

Introduced a three-field `streamState` tracker:

```typescript
const streamState = {
  emittedToolCallIds: new Set<string>(),  // tracks tool calls sent via delta
  hasEmittedContentDelta: false,          // tracks whether text was sent via delta
  emittedDone: false,                     // tracks whether done was already sent
};
```

Guard logic in three places:

1. **L506**: After `response.function_call_arguments.done`, record the ID:
   ```typescript
   if (acc.id) state.emittedToolCallIds.add(acc.id);
   ```

2. **L555-559**: In `response.completed`, skip already-emitted tool calls:
   ```typescript
   for (const tc of outputToolCalls) {
     if (!state.emittedToolCallIds.has(tc.id)) {
       events.push({ type: 'tool_call_done', toolCall: tc });
     }
   }
   ```

3. **L550**: In `response.completed`, skip text if deltas already sent it:
   ```typescript
   if (outputContent && !state.hasEmittedContentDelta) { ... }
   ```

4. **L182**: Only emit final `done` if `response.completed` didn't already:
   ```typescript
   if (!streamState.emittedDone) { yield { type: 'done', ... }; }
   ```

### Test Coverage

`src/__tests__/timi.test.ts` (L370-412): Tests verify exactly 2 content
deltas (not 3) and exactly 1 done event when `response.completed` duplicates
delta content.

---

## Layer 2b: Venus Provider -- Missing ID in Stream Flush

**File**: `src/llm/providers/venus.ts` (L97-100, L175-186, L477-490)

### Problem

Venus uses the Chat Completions streaming format. Tool call deltas arrive in
`choices[0].delta.tool_calls[]` chunks. The first chunk typically carries the
`id`, but subsequent chunks may not. When `finish_reason: "tool_calls"`
triggers a flush, the accumulator may still have an empty `id` if the first
chunk was missed or malformed.

### Fix

Venus has its own `createFallbackToolCallId()`:

```typescript
private createFallbackToolCallId(
  toolName: string, index: number, responseId?: string
): string {
  // Generates: call_{responseId}_{toolName}_{index}
}
```

Used at two flush points:

1. **L179**: When flushing remaining accumulated tool calls after stream ends
2. **L481**: When `finish_reason: "tool_calls"` triggers an immediate flush

```typescript
id: acc.id || this.createFallbackToolCallId(acc.name, index, responseId),
```

---

## Layer 3: Runner -- Same-Turn ID Collision

**File**: `src/runner.ts` (L200-269)

### Problem

An LLM may return multiple tool calls in a single turn with:

- **Missing IDs** (some models/providers don't generate them)
- **Duplicate IDs** (observed with Claude via TIMI -- same `toolu_bdrk_*` ID
  on two distinct tool calls)

Without handling, the second tool call overwrites the first's result message
(same `toolCallId`), and the API rejects the conversation as malformed.

### Evidence (from logs)

```json
{
  "level": "warn",
  "message": "Tool call id duplicated within turn; generated unique fallback id",
  "data": {
    "toolName": "web_fetch",
    "duplicatedId": "toolu_bdrk_01PkjpBw97RwQuz5AjMyiTZt",
    "fallbackId": "call_msg_bdrk_01AotCbdhVpPGMBE6rtM1syn_web_fetch_1"
  }
}
```

### Fix

Three-stage defence in `runner.ts`:

**Stage 1** -- `createFallbackToolCallId()` (L200-208):
```typescript
function createFallbackToolCallId(toolName, index, responseId): string {
  const safeToolName = (toolName || 'tool').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeResponseId = (responseId || 'stream').replace(/[^a-zA-Z0-9_-]/g, '_');
  return `call_${safeResponseId}_${safeToolName}_${index}`;
}
```

**Stage 2** -- `ensureUniqueToolCallId()` (L210-229):
```typescript
function ensureUniqueToolCallId(preferredId, fallbackBaseId, usedIds: Set<string>): string {
  let candidate = preferredId.trim();
  if (!candidate || usedIds.has(candidate)) {
    candidate = fallbackBaseId;
  }
  let suffix = 1;
  while (usedIds.has(candidate)) {
    candidate = `${fallbackBaseId}_${suffix}`;
    suffix += 1;
  }
  usedIds.add(candidate);
  return candidate;
}
```

**Stage 3** -- `ensureToolCallId()` (L231-269): Entry point that detects
missing/duplicated IDs, logs a `warn`, and delegates to stages 1-2.

### Key Limitation

This layer only resolves **ID collisions**. It does NOT deduplicate tool
calls by content. Two calls with different IDs but identical `(name, args)`
both execute.

---

## Layer 4: Runner -- Same-Turn Content Deduplication

**File**: `src/runner.ts` (in tool call handling block, after L1554)
**Added**: 2026-03-27

### Problem

Even after Layer 3 resolves ID collisions, the LLM may still return two
tool calls that are semantically identical -- same `function.name` and same
`function.arguments`. This was observed on 2026-03-27:

```
Turn 1: web_fetch({url: "https://..."})  ×2  → two HTTP 404 responses
Turn 2: web_search({query: "..."})       ×2  → two "TAVILY_API_KEY not set" errors
```

Each duplicate wastes an API call, doubles latency, and produces redundant
tool result messages.

### Fix

Before tool execution, deduplicate by `name::arguments` key:

```typescript
if (turnToolCalls.length > 1) {
  const seen = new Set<string>();
  const deduped: LLMToolCall[] = [];
  for (const call of turnToolCalls) {
    const key = `${call.function.name}::${call.function.arguments}`;
    if (seen.has(key)) {
      log().warn('Duplicate tool call removed (same name + arguments)', {
        toolName: call.function.name, droppedId: call.id,
      });
      // Insert placeholder result so LLM doesn't stall
      session.addMessage({
        role: 'tool',
        content: '[Duplicate call — merged with identical request]',
        toolCallId: call.id,
      });
    } else {
      seen.add(key);
      deduped.push(call);
    }
  }
  if (deduped.length < turnToolCalls.length) {
    log().info(`Deduplicated tool calls: ${turnToolCalls.length} → ${deduped.length}`);
    turnToolCalls = deduped;
  }
}
```

### Design Decision: Placeholder Tool Result

The dropped call's ID still needs a `role: tool` message in the conversation.
Without it, the API would reject the next request because the assistant
message references a `tool_call.id` that has no corresponding tool result.
The placeholder content `[Duplicate call — merged with identical request]`
is minimal and informative.

---

## Related: MCP Tool Schema 400 Error

**File**: `src/runner.ts` (L161-187)
**Documented in**: `docs/knowledge/mcp-tool-schema-400-fix.md`

Not a tool-call-ID issue per se, but a tool-definition schema issue that
prevents tool calls from working at all. MCP tools with `z.any()` produced
schemas missing `type: "object"` and `properties`, causing HTTP 400
`invalid_function_parameters`. Fixed by `normalizeToolParams()` and the
broader Zod → JSON Schema refactoring.

---

## Architecture Summary

```
LLM API Response (wire format)
  │
  ▼
[Layer 1] normalizer.ts       ── Unify field names: id / call_id / generate
  │                               Scope: all providers
  ▼
[Layer 2] timi.ts              ── Deduplicate delta vs completed emission
           venus.ts            ── Fallback ID for missing stream IDs
  │                               Scope: per-provider
  ▼
[Layer 3] runner.ts            ── Resolve same-turn ID collisions
  │                               ensureToolCallId() + Set<string>
  ▼
[Layer 4] runner.ts            ── Deduplicate identical (name+args) calls
  │                               Scope: execution gate
  ▼
  Tool Execution
```

Each layer has a single, clear responsibility. Issues that escape one layer
are caught by the next.

---

## Debugging Checklist

When a new tool-call-ID issue appears:

1. **Check logs for `warn` messages**: Search for `duplicated`, `missing id`,
   `fallback id`, or `Duplicate tool call removed`.

2. **Enable debug logging** (`LOG_LEVEL=debug` in `.env`): Look for
   `Stream event`, `tool_call_done`, and `response.completed output extraction`
   to trace the full event flow.

3. **Identify the layer**:
   - ID field name wrong? → Layer 1 (normalizer)
   - Same tool call emitted twice from provider? → Layer 2 (timi/venus)
   - Two tool calls with same ID in one turn? → Layer 3 (runner ID dedup)
   - Two tool calls with same name+args? → Layer 4 (runner content dedup)

4. **Check the provider**: Different providers have different quirks:
   - **TIMI**: `response.completed` includes full output (duplicate risk)
   - **Venus**: Tool call deltas may arrive without ID in first chunk
   - **New providers**: May have entirely different streaming patterns

5. **Verify conversation integrity**: After tool execution, the session
   must contain a `role: tool` message for **every** `tool_call.id` referenced
   in the assistant message. Missing entries cause API rejection on the next
   turn.

---

## Lessons Learned

1. **Defence in depth works** -- Having 4 layers of protection means no single
   provider quirk can cause a user-visible failure. Each layer's test suite
   validates its own contract independently.

2. **ID dedup ≠ content dedup** -- Resolving ID collisions is necessary but
   not sufficient. The LLM can return two tool calls with *different* IDs but
   *identical* content, and both will execute unless explicitly caught.

3. **Always send a tool result** -- Even for dropped/deduplicated calls, the
   conversation protocol requires a `role: tool` message for every tool call
   ID. Omitting it breaks the next API request.

4. **Log at `warn` level for anomalies** -- Missing IDs and duplicates are
   not fatal errors but are always worth investigating. `warn` level ensures
   they appear in normal log output without requiring debug mode.

5. **Provider diversity is the root cause** -- The Chat Completions API,
   Responses API, and various model backends (Claude, GPT, etc.) all handle
   tool call IDs differently. A normalisation layer at the bottom and
   defensive checks at the top are both essential.
