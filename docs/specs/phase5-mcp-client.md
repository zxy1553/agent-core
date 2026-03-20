# Phase 5: MCP Client

> Feature ID: 9 | Priority: P6 | Dependencies: Feature 7 (Configuration System)

## Background

The Model Context Protocol (MCP) is the standard for extending agent capabilities. A product
must connect to MCP servers, discover their tools, and route calls to them.

## Objective

Build an MCP client supporting both **stdio** and **streamable HTTP** transports, with
namespaced tool aggregation, inspired by Codex's McpConnectionManager and OpenCode's
transport layer.

## Design Choice

**Codex + OpenCode hybrid model**:
- Namespaced tools (`server__tool`) from Codex
- Dual transport (stdio + Streamable HTTP) from OpenCode
- Official `@modelcontextprotocol/sdk` TypeScript package
- Auto-infer transport type from config fields (`command` -> stdio, `url` -> HTTP)
- Start with: discover tools, call tools, handle timeouts
- Skip resources, prompts, and OAuth initially (deferred to future feature)

## Feature Description

### Config Schema

Two transport types supported via auto-inference:

```json
{
  "mcpServers": {
    "local-server": {
      "command": "npx",
      "args": ["-y", "some-mcp-server"],
      "env": { "DEBUG": "true" },
      "timeout": 30000
    },
    "remote-server": {
      "url": "https://api.example.com/mcp",
      "transportType": "streamable-http",
      "headers": { "Authorization": "Bearer token" },
      "timeout": 60000
    },
    "disabled-server": {
      "command": "npx",
      "args": ["-y", "disabled-server"],
      "disabled": true
    }
  }
}
```

Transport inference logic:
- If `transportType` is explicitly set, use it
- If `command` field exists, infer `stdio`
- If `url` field exists, infer `streamable-http`
- Otherwise, throw configuration error

### API Surface

```typescript
// src/mcp/types.ts
type McpTransportType = 'stdio' | 'streamable-http';

interface McpStdioConfig {
  transportType?: 'stdio';
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  timeout?: number;
  disabled?: boolean;
}

interface McpHttpConfig {
  transportType?: 'streamable-http';
  url: string;
  headers?: Record<string, string>;
  timeout?: number;
  disabled?: boolean;
}

type McpServerConfig = McpStdioConfig | McpHttpConfig;

// src/mcp/client.ts
class McpConnectionManager {
  async initialize(servers: Record<string, McpServerConfig>): Promise<void>;
  async listAllTools(): Promise<ToolDefinition[]>;
  async callTool(qualifiedName: string, args: Record<string, unknown>): Promise<string>;
  async shutdown(): Promise<void>;
  getStatuses(): Record<string, McpServerStatus>;
}
```

### Integration with Runner

- Before loop starts: merge MCP tools with built-in tools
- In `executeToolCall`: detect MCP tools by `__` delimiter, route to McpConnectionManager
- MCP tools respect same approval policy as built-in tools
- On run complete: shutdown all MCP connections

## Acceptance Criteria

| # | Criterion | Verification |
|---|---|---|
| AC-5.1 | `initialize()` connects to stdio MCP server and discovers tools | Integration test: start test server, assert listAllTools() returns tools |
| AC-5.2 | `initialize()` connects to streamable HTTP MCP server and discovers tools | Integration test: HTTP server endpoint, assert tools discovered |
| AC-5.3 | Tools namespaced as `<serverName>__<toolName>` alongside built-in tools | Unit test: server "fs", assert `fs__read_file` in output |
| AC-5.4 | `callTool()` routes namespaced call to correct server, returns result | Unit test: call tool, assert correct result |
| AC-5.5 | Failed server start does not crash; other servers still initialize | Unit test: 1 valid + 1 bad server, valid one connects |
| AC-5.6 | `shutdown()` cleanly terminates all server processes | Unit test: init, shutdown, verify cleanup |
| AC-5.7 | Disabled servers (`disabled: true`) are skipped | Unit test: disabled server not connected |
| AC-5.8 | Transport type auto-inferred from config fields | Unit test: command -> stdio, url -> http |
| AC-5.9 | MCP tools respect same approval policy as built-in tools | Integration test: configure approval, assert hook triggered |
| AC-5.10 | Runner integrates: MCP tools merged before loop, calls routed during loop | E2E test: config MCP server, prompt triggers MCP tool, result in conversation |

## Technical Approach

- New modules: `src/mcp/types.ts`, `src/mcp/client.ts`, `src/mcp/index.ts`
- Modified: `src/config.ts` (update mcpServers schema), `src/runner.ts` (merge tools, route calls)
- New dependency: `@modelcontextprotocol/sdk`
