# Streaming No Output -- Root Cause & Debugging Guide

> Date: 2026-03-20
> Severity: High (agent completes successfully but user sees nothing)
> Components: `timi.ts` (provider), `runner.ts` (execution loop), `chat.ts` (CLI)

---

## Symptom

Running `npm run chat`, user sends a message. Agent processes the request (tool calls execute, logs show `finishReason: stop`, `Completed`), but **zero text appears in the terminal**. The next `You>` prompt shows up immediately after the previous one with no `Agent>` response in between.

## Root Cause

The TIMI provider uses the OpenAI Responses API streaming format. The SSE event `response.output_text.delta` carries incremental text content during streaming. In `timi.ts`, the `parseSSEEvent` method is responsible for translating these wire-level SSE events into normalized `LLMStreamEvent` objects (`content_delta`, `content_done`, etc.).

**The core issue**: `response.output_text.delta` events were not being correctly parsed or forwarded, causing:

1. No `content_delta` events emitted during streaming -> `chat.ts` never received `text_delta` -> no `process.stdout.write` calls
2. `state.hasEmittedContentDelta` remained `false` in the stream state
3. When `response.completed` arrived, `extractContentFromOutput` attempted to extract text from the `output` array as a fallback, but the output structure did not match expectations (e.g., only `reasoning` + `function_call` types, no `message` type with `output_text` content), so `extractedContentLength` was 0
4. Net result: `fullText` in `runner.ts` stayed empty, `result.output` was `""`, and chat.ts had no fallback for the "success but empty" case

## Why It Was Hard to Diagnose

1. **Silent failure**: No error, no warning, no fallback message. The agent appeared to work (logs said `Completed`) but the user saw nothing.
2. **LOG_LEVEL was `info`**: All streaming event details (SSE event types, content_delta payloads, `hasEmittedContentDelta` state) are logged at `debug` level. Without debug logs, the event flow was invisible.
3. **Multi-layer pipeline**: Content flows through 4 layers: TIMI SSE -> `parseSSEEvent` -> `executeStreamTurn` -> `emitEvent`/`onEvent` -> `process.stdout.write`. A failure at any layer causes silent data loss.
4. **PowerShell environment variable syntax**: `LOG_LEVEL=debug npm run chat` does not work in PowerShell (Unix syntax). Must use `.env` file or `$env:LOG_LEVEL="debug"` syntax.

## The Fix (Applied)

### 1. `chat.ts` -- Fallback output for empty responses

When `!streamedText && !result.output && result.success`, display a diagnostic hint instead of silence:

```typescript
if (!streamedText && !result.output) {
  console.log('\nAgent> [completed N tool call(s) but produced no text output]');
  log().warn('Agent completed with empty output', { toolCalls, sessionId });
}
```

### 2. `runner.ts` -- Warn log for empty stream turns

When a stream turn receives events but produces no content and no tool calls:

```typescript
if (eventCount > 0 && turnContent.length === 0 && turnToolCalls.length === 0) {
  log().warn('Stream turn received events but produced no content and no tool calls', {
    eventCount, responseId,
  });
}
```

### 3. `timi.ts` -- Debug logging for output extraction

In `response.completed` handler, log the full extraction result:

```typescript
log().debug('response.completed output extraction', {
  outputItemCount, extractedContentLength, hasEmittedContentDelta,
  willEmitContent, outputTypes,
});
```

## Debugging Checklist (for future similar issues)

1. **Set LOG_LEVEL=debug**: Add `LOG_LEVEL=debug` to `.env` file (not shell env var on PowerShell).
2. **Check logs for `Stream turn finished`**: Look at `contentLength` -- if 0 on the final turn, content is lost at the provider level.
3. **Search for `response.completed output extraction`**: Check `outputTypes`, `extractedContentLength`, and `hasEmittedContentDelta` to identify where content is dropped.
4. **Search for `Stream event`**: Check the sequence of `content_delta` / `content_done` / `done` events to verify the event pipeline.
5. **Verify `extractContentFromOutput` compatibility**: The function expects `output[].type === 'message'` with `content[].type === 'output_text'`. If the API returns a different structure, content extraction silently returns `""`.

## Key Takeaway

When building a streaming pipeline with multiple abstraction layers (wire protocol -> provider normalization -> runner -> consumer), **every layer must have observable diagnostics for the "data passed through" vs "data lost" case**. Silent empty results are the worst failure mode -- always prefer a visible fallback or warning.
