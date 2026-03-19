# Phase 5: MCP Client

> Feature ID: 9 | Priority: P6 | Dependencies: Feature 7 (Configuration System)

## Background

The Model Context Protocol (MCP) is the standard for extending agent capabilities. A product
must connect to MCP servers, discover their tools, and route calls to them.

## Objective

Build a lightweight stdio-based MCP client with namespaced tool aggregation, inspired by
Codex's McpConnectionManager.

## Design Choice

**Codex model**: namespaced tools (`server__tool`) + official SDK.

Rationale:
- Namespaced names solve name collision elegantly
- Stdio transport is simplest and most universal
- Use official `@modelcontextprotocol/sdk` TypeScript package
- Start with: discover tools, call tools, handle timeouts
- Skip resources and prompts initially
- Add OAuth/remote servers later (OpenCode's approach)

## Feature Description

### API Surface

```typescript
// src/mcp/client.ts

interface McpServerConfig {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  timeout?: number;  // default 60s
}

class McpConnectionManager {
  async initialize(servers: Record<string, McpServerConfig>): Promise<void>;
  async listAllTools(): Promise<LLMToolDefinition[]>;
  async callTool(qualifiedName: string, args: unknown): Promise<string>;
  async shutdown(): Promise<void>;
}
```

### Integration with Runner

- Before loop starts: merge MCP tools with built-in tools
- In `executeToolCall`: detect MCP tools by `__` delimiter, route to McpConnectionManager
- MCP tools respect same approval policy as built-in tools

## Acceptance Criteria

| # | Criterion | Verification |
|---|---|---|
| AC-5.1 | `initialize()` connects to stdio MCP server and discovers tools | Integration test: start test server, assert listAllTools() returns tools |
| AC-5.2 | Tools namespaced as `<serverName>__<toolName>` alongside built-in tools | Integration test: server "fs", assert `fs__read_file` in output |
| AC-5.3 | `callTool()` routes namespaced call to correct server, returns result | Integration test: call tool, assert correct result |
| AC-5.4 | Failed server start does not crash; other servers still initialize | Integration test: 1 valid + 1 bad server, valid one connects |
| AC-5.5 | `shutdown()` cleanly terminates all server processes | Integration test: init, shutdown, assert no zombies |
| AC-5.6 | MCP tools respect same approval policy as built-in tools | Integration test: configure approval, assert hook triggered |
| AC-5.7 | Runner integrates: MCP tools merged before loop, calls routed during loop | E2E test: config MCP server, prompt triggers MCP tool, result in conversation |

## Technical Approach

- New modules: `src/mcp/client.ts`, `src/mcp/types.ts`
- Modified: `src/runner.ts` (merge tools, route calls)
- New dependency: `@modelcontextprotocol/sdk`
