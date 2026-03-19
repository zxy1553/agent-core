# Phase 3: Configuration System

> Feature ID: 7 | Priority: P5 | Dependencies: none

## Background

Currently everything is hardcoded or passed via code. Users need to set API keys, preferred
model, custom instructions, tool permissions, and MCP servers without modifying source.

## Objective

Implement OpenCode-style JSON config with Zod schema validation and environment variable
overrides.

## Design Choice

**OpenCode model**: JSON file + Zod schema + env var overrides.

Rationale:
- JSON with Zod gives type safety and editor autocompletion
- Already use Zod in tool definitions (consistent)
- Env var overrides essential for CI/CD and containers
- Single config file `agent-core.json` in project root is sufficient
- Codex multi-layer system too complex for now
- Gemini three-level merge is enterprise-focused (add later if needed)

## Feature Description

### Config Schema

```typescript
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
```

### Load Order (lowest to highest priority)

1. Default values (hardcoded)
2. Config file (`agent-core.json` in CWD, then home dir)
3. Environment variables (`AGENT_CORE_MODEL`, `AGENT_CORE_API_KEY`, etc.)
4. Runtime overrides (passed programmatically)

## Acceptance Criteria

| # | Criterion | Verification |
|---|---|---|
| AC-3.1 | `loadConfig()` with no config file and no env vars returns valid defaults | Unit test: call in empty temp dir, assert valid Config with defaults |
| AC-3.2 | `agent-core.json` in CWD is discovered and parsed; invalid JSON/schema produces clear errors | Unit test: (a) valid JSON parsed; (b) invalid JSON error; (c) unknown field Zod strict error |
| AC-3.3 | Env vars override config file. `AGENT_CORE_MODEL` overrides `config.model` | Unit test: set env + config with different values, assert env wins |
| AC-3.4 | Runtime overrides take highest priority over config file and env vars | Unit test: all three sources with different values, assert runtime wins |
| AC-3.5 | Config is used by runner: model selection, tool approval, context thresholds | Integration test: set `tools.approval: 'always'`, assert approval hook invoked |
| AC-3.6 | MCP server definitions passed to MCP client initialization | Integration test (deferred to Phase 5) |

## Technical Approach

- New module: `src/config.ts`
- Modified: `src/client.ts`, `src/runner.ts` (consume config)
- Dependency: `zod` (already installed)
