# Phase 3: Configuration System

> Feature ID: 7 | Priority: P5 | Dependencies: none

## Background

Previously, configuration was split between a `.env` file (API keys, provider URLs, model
names) and hardcoded values in source. This created friction: users had to manage two
configuration mechanisms, `.env` could not be committed to git, and structured settings
(tool policies, instructions) could not be expressed in `KEY=VALUE` format.

## Objective

Implement a unified JSON config system (`agent-core.json`) that replaces `.env` entirely.
API keys and other secrets use `{env:VAR_NAME}` variable substitution to reference OS-level
environment variables without storing plaintext secrets in the config file.

Reference: OpenCode model -- JSON file + Zod schema + `{env:}` variable substitution.

## Design Decisions

1. **No `.env`**: The `dotenv` dependency is removed. All configuration lives in
   `agent-core.json`. Secrets are referenced via `{env:VAR_NAME}` syntax.
2. **Two-layer config**: Home dir (`~/.agent-core/config.json`) for user-global defaults,
   CWD (`./agent-core.json`) for project-specific overrides. CWD wins on conflict.
3. **Variable substitution**: String values containing `{env:VAR_NAME}` are replaced with
   the corresponding `process.env[VAR_NAME]` value at load time. Unset vars become `""`.
4. **Env var overrides**: A small set of `AGENT_CORE_*` environment variables can override
   config fields (model, approval policy). These take priority over both config files.
5. **Runtime overrides**: Values passed programmatically (e.g. `runAgent(agent, input, { model })`)
   take the highest priority.

## Config Schema

```typescript
const ProviderConfigSchema = z.object({
  apiKey: z.string().optional(),
  baseURL: z.string().optional(),
  model: z.string().optional(),
});

const ConfigSchema = z.object({
  // Provider selection
  provider: z.string().optional(),     // active provider name (e.g. "venus", "timi")
  providers: z.record(z.string(), ProviderConfigSchema).optional(),

  // Model override (takes priority over provider's default model)
  model: z.string().optional(),

  // Tool policies
  tools: z.object({
    approval: z.enum(['always', 'auto', 'never']).optional(),
    exclude: z.array(z.string()).optional(),
  }).optional(),

  // MCP servers (deferred to Phase 5)
  mcpServers: z.record(z.string(), z.object({
    command: z.string(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string()).optional(),
    timeout: z.number().optional(),
  })).optional(),

  // Context management (reserved, not wired yet)
  context: z.object({
    maxTokens: z.number().optional(),
    compactThreshold: z.number().min(0).max(1).optional(),
  }).optional(),

  // Custom instructions injected into the system prompt
  instructions: z.string().optional(),

  // Logging
  logLevel: z.enum(['debug', 'info', 'warn', 'error']).optional(),
}).strict();
```

## Example Config

```jsonc
// ~/.agent-core/config.json  (user global)
{
  "provider": "venus",
  "providers": {
    "venus": {
      "apiKey": "{env:VENUS_API_KEY}",
      "baseURL": "http://v2.open.venus.oa.com/llmproxy"
    },
    "timi": {
      "apiKey": "{env:TIMI_API_KEY}",
      "baseURL": "http://api.timiai.woa.com/ai_api_manage/llmproxy"
    }
  },
  "logLevel": "info"
}
```

```jsonc
// ./agent-core.json  (project level, committed to git)
{
  "model": "gpt-5.4",
  "tools": {
    "approval": "auto",
    "exclude": []
  },
  "instructions": "Follow our team coding standards. Respond in Chinese."
}
```

## Load Order (lowest to highest priority)

1. Default values (hardcoded in code)
2. Home dir config (`~/.agent-core/config.json`)
3. CWD config (`./agent-core.json`)
4. Environment variables (`AGENT_CORE_MODEL`, `AGENT_CORE_PROVIDER`, `AGENT_CORE_APPROVAL`)
5. Runtime overrides (passed programmatically)

## Variable Substitution

String values in the config file support `{env:VAR_NAME}` syntax:

```json
{ "apiKey": "{env:VENUS_API_KEY}" }
```

At load time, `{env:VENUS_API_KEY}` is replaced with `process.env.VENUS_API_KEY`.
If the environment variable is unset, it becomes an empty string `""`.

This applies recursively to all string values in the parsed JSON.

## Env Var Overrides

| Env Var | Config Field | Type |
|---------|-------------|------|
| `AGENT_CORE_MODEL` | `model` | string |
| `AGENT_CORE_PROVIDER` | `provider` | string |
| `AGENT_CORE_APPROVAL` | `tools.approval` | enum |
| `AGENT_CORE_LOG_LEVEL` | `logLevel` | enum |

## Acceptance Criteria

| # | Criterion | Verification |
|---|---|---|
| AC-3.1 | `loadConfig()` with no config file and no env vars returns valid defaults | Unit test: call in empty temp dir, assert valid Config with defaults |
| AC-3.2 | `agent-core.json` in CWD is discovered and parsed; invalid JSON/schema produces clear errors | Unit test: (a) valid JSON parsed; (b) invalid JSON error; (c) unknown field Zod strict error |
| AC-3.3 | Home dir config is loaded and merged with CWD config (CWD wins) | Unit test: both files present, assert CWD fields override home dir fields |
| AC-3.4 | `{env:VAR}` substitution replaces tokens with env var values | Unit test: config with `{env:TEST_KEY}`, set env, assert resolved value |
| AC-3.5 | Env vars (`AGENT_CORE_MODEL` etc.) override config file values | Unit test: set env + config with different values, assert env wins |
| AC-3.6 | Runtime overrides take highest priority | Unit test: all sources with different values, assert runtime wins |
| AC-3.7 | Config is used by client: provider/apiKey/baseURL/model from config | Integration: loadConfig -> ensureClientInitialized uses config values |
| AC-3.8 | Config is used by runner: tool approval policy, instructions | Integration: set `tools.approval: 'always'`, assert approval hook invoked |
| AC-3.9 | MCP server definitions schema validated but not wired (deferred) | Unit test: valid mcpServers passes schema, but no runtime effect |

## Technical Approach

- New module: `src/config.ts`
- New test: `src/__tests__/config.test.ts`
- Modified: `src/client.ts` (consume config for provider resolution)
- Modified: `src/runner.ts` (consume config for model, approval, instructions)
- Modified: `src/chat.ts` (remove dotenv, use loadConfig at entry)
- Removed dependency: `dotenv`
- Dependency: `zod` (already installed)
