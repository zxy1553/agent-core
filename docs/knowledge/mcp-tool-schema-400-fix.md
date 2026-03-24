# MCP Tool Parameters Schema -- HTTP 400 invalid_function_parameters

> Date: 2026-03-24
> Updated: 2026-03-24 (post Zod → JSON Schema refactoring)
> Severity: Critical (agent completely unable to function when MCP tools are connected)
> Components: `runner.ts` (toLLMTools), `mcp/client.ts` (toToolDefinition), `types.ts` (ToolDefinition)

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
It also rejects the `"$schema"` field.

The original call chain that broke:

1. **MCP `toToolDefinition()`** used `z.any()` as the Zod schema for all MCP tool
   parameters, **discarding the server-provided `inputSchema`**.

2. **`zodToJsonSchema(z.any())`** produced a bare schema:
   ```json
   { "$schema": "https://json-schema.org/draft/2020-12/schema" }
   ```
   Missing `"type": "object"` and `"properties"`, and containing `$schema` which
   OpenAI rejects.

3. **Venus/OpenAI API** rejected it with `invalid_function_parameters`.

### Why the error was hard to diagnose

- `HttpError.responseBody` was not being surfaced in error messages.
- The problem only manifests when **MCP tools are loaded**.

---

## Fix: Zod → JSON Schema Refactoring (Final Architecture)

The initial fix used a `rawJsonSchema` workaround field. This has been superseded
by a **complete refactoring** that eliminates Zod from the tool parameter system
entirely.

### Core Change: `ToolDefinition.parameters` is now JSON Schema

```typescript
// src/types.ts -- BEFORE (Zod-based)
export interface ToolDefinition {
  parameters: z.ZodTypeAny;
  rawJsonSchema?: Record<string, unknown>;  // workaround for MCP
}

// src/types.ts -- AFTER (JSON Schema-native)
export interface ToolDefinition {
  parameters: Record<string, unknown>;      // plain JSON Schema object
  // rawJsonSchema removed -- no longer needed
}
```

### What was removed

- **`zodToJsonSchema()` function** — previously a wrapper over Zod v4's `toJSONSchema()`
- **`rawJsonSchema` field** — no longer needed since `parameters` IS the JSON Schema
- **`import { z } from 'zod'`** — removed from all tool files, agent.ts, mcp/client.ts,
  and all test files that only used Zod for tool parameter definitions

### How tools are defined now

Built-in tools use JSON Schema literals directly:

```typescript
// src/tools/fileTools.ts
const readFileTool: ToolDefinition = {
  name: 'read_file',
  description: 'Read a file from disk',
  parameters: {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: 'Absolute path to the file' },
      offset: { type: 'number', description: 'Line offset to start reading from' },
      limit: { type: 'number', description: 'Maximum number of lines to read' },
    },
    required: ['file_path'],
  },
  execute: async (args) => { /* ... */ },
};
```

MCP tools pass through the server's `inputSchema` directly:

```typescript
// src/mcp/client.ts -- toToolDefinition()
return {
  name: mcpTool.qualifiedName,
  description: this.buildToolDescription(mcpTool),
  parameters: mcpTool.inputSchema,  // direct passthrough — no z.any() wrapper
  execute: async (args) => this.callTool(mcpTool.qualifiedName, args),
  requiresApproval: 'auto',
  supportsParallel: true,
};
```

### `normalizeToolParams()` safety net (still present)

Even with native JSON Schema, normalization catches edge cases:

```typescript
// src/runner.ts
function normalizeToolParams(schema: Record<string, unknown>): Record<string, unknown> {
  const hasSchema = '$schema' in schema;
  const needsType = !schema.type;
  const needsProperties = !schema.properties;

  if (!hasSchema && !needsType && !needsProperties) return schema;

  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === '$schema') continue;   // OpenAI rejects $schema
    result[key] = value;
  }
  if (!result.type) result.type = 'object';
  if (!result.properties) result.properties = {};
  return result;
}
```

### `toLLMTools()` simplified path

```typescript
// src/runner.ts -- BEFORE
const rawSchema = t.rawJsonSchema ?? zodToJsonSchema(t.parameters);
const params = normalizeToolParams(rawSchema);

// src/runner.ts -- AFTER
const params = normalizeToolParams(t.parameters as Record<string, unknown>);
```

### `classifyError()` surfaces API response body

`src/errors.ts` extracts `HttpError.responseBody` and includes it in the error
message (up to 500 chars), so API error details are visible instead of just
"HTTP 400: Bad Request".

---

## Files Changed in the Refactoring

| File | Change |
|------|--------|
| `src/types.ts` | `parameters: Record<string, unknown>`, removed `rawJsonSchema`, removed `zodToJsonSchema()` |
| `src/runner.ts` | Simplified `toLLMTools()`, removed `zodToJsonSchema` import |
| `src/prompt.ts` | Reads `tool.parameters` directly as JSON Schema |
| `src/mcp/client.ts` | `parameters: mcpTool.inputSchema` directly, removed `z.any()` |
| `src/agent.ts` | `defineTool()` accepts `Record<string, unknown>` instead of `z.ZodTypeAny` |
| `src/tools/index.ts` | Removed `zodToJsonSchema` re-export |
| `src/tools/fileTools.ts` | 6 tools → JSON Schema literals |
| `src/tools/searchTools.ts` | 2 tools → JSON Schema literals |
| `src/tools/shellTools.ts` | 1 tool → JSON Schema literal |
| `src/tools/patchTools.ts` | 1 tool → JSON Schema literal |
| `src/tools/multiEditTool.ts` | 1 tool + `EditOperation` interface → JSON Schema |
| `src/tools/backgroundTaskTools.ts` | 3 tools → JSON Schema literals |
| `src/tools/viewImageTool.ts` | 1 tool → JSON Schema literal |
| `src/tools/webFetchTool.ts` | 1 tool → JSON Schema literal |
| `src/tools/webSearchTool.ts` | 1 tool → JSON Schema literal |
| `src/tools/planTool.ts` | 1 tool → JSON Schema literal |
| `src/tools/memoryTool.ts` | 1 tool → JSON Schema literal |
| `src/subAgent.ts` | 4 tools → JSON Schema literals |

---

## Lessons Learned

1. **Use JSON Schema as the canonical format** — When the LLM API consumes JSON
   Schema, and the MCP protocol speaks JSON Schema, there's no reason to introduce
   Zod as an intermediate representation for tool parameters. It only added a
   lossy conversion step.

2. **`z.any()` is not OpenAI-safe** — Zod's `z.any()` produces a minimalist
   JSON Schema that does not satisfy OpenAI's strict requirements.

3. **Always log `HttpError.responseBody`** — The API's error payload is crucial
   for diagnosis.

4. **Defence in depth** — `normalizeToolParams()` catches edge cases even when
   the schema is well-formed (e.g., MCP server returning schema without `type`
   or `properties`).

5. **Zod still used elsewhere** — Config validation (`config.ts`), permission
   rules (`permissions.ts`), agent definitions (`agents.ts`), telemetry config,
   and MCP protocol types still use Zod for runtime validation. The refactoring
   only removed Zod from `ToolDefinition.parameters`.
