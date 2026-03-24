# MCP Tool Parameters Schema -- HTTP 400 invalid_function_parameters

> Date: 2026-03-24
> Severity: Critical (agent completely unable to function when MCP tools are connected)
> Components: `runner.ts` (toLLMTools), `mcp/client.ts` (toToolDefinition), `z.any()` → `zodToJsonSchema`
> Commit: `bb80437 fix: normalize MCP tool parameters schema for OpenAI API conformance`

---

## Symptom

When running `npm run chat` with MCP servers connected (especially `codebuddy-mem`),
the agent immediately fails on the first turn with:

```
WARN [AgentCore:Retry] Not retrying { attempt:1, maxAttempts:3, code:"UNKNOWN", retryable:false }
```

The error message shown to the user is simply **"HTTP 400: Bad Request"** with no
further detail — the actual API response body was being swallowed.

---

## Root Cause

**OpenAI / Venus Chat Completions API** requires every function tool's `parameters`
field to be a valid JSON Schema with `"type": "object"` and `"properties"`.

The call chain that broke:

1. **MCP `toToolDefinition()`** (in `src/mcp/client.ts`) uses `z.any()` as the
   Zod schema for all MCP tool parameters — this is intentional because MCP schemas
   are dynamic and validated server-side.

2. **`zodToJsonSchema(z.any())`** (Zod v4's `toJSONSchema`) produces a bare schema:
   ```json
   { "$schema": "https://json-schema.org/draft/2020-12/schema" }
   ```
   This is technically valid JSON Schema (matches anything), but **lacks
   `"type": "object"` and `"properties"`**.

3. **`toLLMTools()`** in `runner.ts` blindly forwarded this schema to the API.

4. **Venus/OpenAI API** rejected it:
   ```json
   {
     "error": {
       "message": "Invalid schema for function 'codebuddy-mem____IMPORTANT': schema must be a JSON Schema of 'type: \"object\"', got 'type: \"None\"'.",
       "type": "invalid_request_error",
       "param": "tools[7].function.parameters",
       "code": "invalid_function_parameters"
     }
   }
   ```

### Why the error was hard to diagnose

- `HttpError.responseBody` contained the full API error JSON, but **neither `classifyError()`
  nor the retry logger printed it**. The error was classified as `code: "UNKNOWN",
  retryable: false` and the user only saw "HTTP 400: Bad Request".
- The problem only manifests when **MCP tools are loaded** — direct API tests without
  tools, or tests with well-formed tool schemas, all succeed.

---

## Fix

Added `normalizeToolParams()` in `src/runner.ts` to post-process tool parameter
schemas before sending to the LLM:

```typescript
function normalizeToolParams(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const needsFix = !schema.type || !schema.properties;
  if (!needsFix) return schema;

  return {
    ...schema,
    type: schema.type || 'object',
    properties: schema.properties || {},
  };
}
```

This ensures any tool — built-in or MCP — always has the required `type: "object"`
and `properties: {}` fields in its JSON Schema.

---

## Lessons Learned

1. **Always log `HttpError.responseBody`** — the API's error payload is crucial for
   diagnosis. Consider enriching the retry logger or `classifyError()` to include
   it.

2. **`z.any()` is not OpenAI-safe** — Zod's `z.any()` produces a minimalist JSON
   Schema that does not satisfy OpenAI's strict requirements. When bridging between
   systems (MCP → LLM), always normalise schemas at the boundary.

3. **Test with MCP tools connected** — unit tests that only use built-in tools will
   not catch this class of issue. Integration tests should include at least one MCP
   server with a no-parameter tool (like `__IMPORTANT`).

---

## Reproduction Steps

```bash
# 1. Ensure codebuddy-mem MCP server is configured in agent-core.json
# 2. Run the agent
npm run chat
# 3. Type any message → HTTP 400 immediately
```

Or programmatically:

```typescript
const provider = getProvider();
const request = {
  model: 'gpt-5.4',
  messages: [{ role: 'user', content: 'Hi' }],
  tools: [{
    function: {
      name: 'test',
      description: 'test',
      parameters: { "$schema": "https://json-schema.org/draft/2020-12/schema" }
      // ↑ missing type:"object" and properties:{} → HTTP 400
    }
  }],
  stream: true,
};
// This will throw HttpError(400, 'invalid_function_parameters')
```
