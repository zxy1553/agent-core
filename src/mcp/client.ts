/**
 * MCP Connection Manager -- Feature 9
 *
 * Manages connections to MCP servers (stdio + streamable HTTP),
 * discovers tools, and routes tool calls to the correct server.
 *
 * Reference implementations:
 *   - OpenCode: packages/opencode/src/mcp/index.ts
 *   - Gemini CLI: packages/core/src/tools/mcp-client.ts
 *   - Codex: codex-rs/core/src/mcp/
 *
 * Design:
 *   - Each MCP server gets its own Client + Transport pair
 *   - Tools are namespaced as serverName__toolName
 *   - Failed servers are isolated -- they don't crash others
 *   - Shutdown kills all connections cleanly
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';

import { getLogger } from '../logger';
import { ToolExecutionError } from '../errors';
import type { ToolDefinition } from '../types';
import {
  type McpServerConfig,
  type McpServerStatusInfo,
  type McpToolInfo,
  type McpTransportType,
  resolveTransportType,
  MCP_DEFAULT_TIMEOUT,
  MCP_TOOL_SEPARATOR,
  parseMcpToolName,
} from './types';

// ============================================================================
// Logger
// ============================================================================

function log() { return getLogger().child('MCP'); }

// ============================================================================
// Internal types
// ============================================================================

interface McpConnection {
  client: Client;
  transport: Transport;
  serverName: string;
  config: McpServerConfig;
  tools: McpToolInfo[];
  status: McpServerStatusInfo;
}

// ============================================================================
// McpConnectionManager
// ============================================================================

/**
 * Manages lifecycle of MCP server connections.
 *
 * Usage:
 *   const manager = new McpConnectionManager();
 *   await manager.initialize(config.mcpServers);
 *   const tools = manager.listAllTools();  // ToolDefinition[]
 *   const result = await manager.callTool('server__tool', { arg: 'val' });
 *   await manager.shutdown();
 */
export class McpConnectionManager {
  private connections = new Map<string, McpConnection>();
  private initialized = false;

  // --------------------------------------------------------------------------
  // Lifecycle
  // --------------------------------------------------------------------------

  /**
   * Connect to all configured MCP servers in parallel.
   * Disabled servers are skipped. Failed servers are logged but don't
   * block other connections (AC-5.4).
   */
  async initialize(
    servers: Record<string, McpServerConfig>,
  ): Promise<void> {
    if (this.initialized) {
      log().warn('McpConnectionManager already initialized; call shutdown() first');
      return;
    }

    const entries = Object.entries(servers);
    if (entries.length === 0) {
      log().debug('No MCP servers configured');
      this.initialized = true;
      return;
    }

    log().info(`Initializing ${entries.length} MCP server(s)`);

    // Connect all servers in parallel, isolating failures
    const results = await Promise.allSettled(
      entries.map(([name, config]) => this.connectServer(name, config)),
    );

    // Log summary
    let connected = 0;
    let failed = 0;
    let disabled = 0;

    for (const result of results) {
      if (result.status === 'fulfilled') {
        const info = result.value;
        if (info.status === 'connected') connected++;
        else if (info.status === 'disabled') disabled++;
        else failed++;
      } else {
        failed++;
      }
    }

    log().info('MCP initialization complete', { connected, failed, disabled });
    this.initialized = true;
  }

  /**
   * Shut down all MCP server connections cleanly (AC-5.5).
   */
  async shutdown(): Promise<void> {
    if (this.connections.size === 0) {
      this.initialized = false;
      return;
    }

    log().info(`Shutting down ${this.connections.size} MCP connection(s)`);

    const shutdownResults = await Promise.allSettled(
      Array.from(this.connections.entries()).map(async ([name, conn]) => {
        try {
          await conn.client.close();
          log().debug(`Closed MCP connection: ${name}`);
        } catch (err) {
          log().warn(`Error closing MCP connection: ${name}`, {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }),
    );

    // Log any unexpected rejections
    for (const result of shutdownResults) {
      if (result.status === 'rejected') {
        log().error('Unexpected shutdown error', { error: String(result.reason) });
      }
    }

    this.connections.clear();
    this.initialized = false;
    log().info('All MCP connections closed');
  }

  // --------------------------------------------------------------------------
  // Tool Discovery
  // --------------------------------------------------------------------------

  /**
   * Return all discovered MCP tools as ToolDefinition[], ready to merge
   * with built-in tools and send to the LLM.
   *
   * Each tool's `execute` function internally routes to `callTool()`.
   */
  listAllTools(): ToolDefinition[] {
    const tools: ToolDefinition[] = [];

    for (const conn of this.connections.values()) {
      if (conn.status.status !== 'connected') continue;

      for (const mcpTool of conn.tools) {
        tools.push(this.toToolDefinition(mcpTool, conn));
      }
    }

    return tools;
  }

  /**
   * Get raw MCP tool info for all connected servers.
   */
  listAllToolInfo(): McpToolInfo[] {
    const tools: McpToolInfo[] = [];
    for (const conn of this.connections.values()) {
      if (conn.status.status !== 'connected') continue;
      tools.push(...conn.tools);
    }
    return tools;
  }

  // --------------------------------------------------------------------------
  // Tool Execution
  // --------------------------------------------------------------------------

  /**
   * Route a namespaced tool call to the correct MCP server.
   *
   * @param qualifiedName - Namespaced tool name (serverName__toolName)
   * @param args - Tool arguments
   * @returns Tool result as a string
   */
  async callTool(
    qualifiedName: string,
    args: Record<string, unknown>,
  ): Promise<string> {
    const parsed = parseMcpToolName(qualifiedName);
    if (!parsed) {
      throw new Error(`Invalid MCP tool name: "${qualifiedName}" (expected serverName__toolName)`);
    }

    const { serverName, toolName } = parsed;
    const conn = this.connections.get(serverName);
    if (!conn) {
      throw new Error(`MCP server not found: "${serverName}"`);
    }

    if (conn.status.status !== 'connected') {
      throw new Error(
        `MCP server "${serverName}" is not connected (status: ${conn.status.status})`,
      );
    }

    const timeout = conn.config.timeout ?? MCP_DEFAULT_TIMEOUT;

    log().debug(`Calling MCP tool: ${qualifiedName}`, {
      serverName,
      toolName,
      args,
      timeout,
    });

    try {
      const result = await conn.client.callTool(
        {
          name: toolName,
          arguments: args,
        },
        CallToolResultSchema,
        {
          timeout,
        },
      );

      // Extract text content from the MCP result
      return this.extractResultContent(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log().error(`MCP tool call failed: ${qualifiedName}`, { error: message });
      throw new ToolExecutionError(qualifiedName, err);
    }
  }

  // --------------------------------------------------------------------------
  // Status
  // --------------------------------------------------------------------------

  /**
   * Get connection status for all servers.
   */
  getStatuses(): Record<string, McpServerStatusInfo> {
    const statuses: Record<string, McpServerStatusInfo> = {};
    for (const [name, conn] of this.connections) {
      statuses[name] = { ...conn.status };
    }
    return statuses;
  }

  /**
   * Check if the manager has been initialized.
   */
  isInitialized(): boolean {
    return this.initialized;
  }

  /**
   * Get the number of connected servers.
   */
  getConnectedCount(): number {
    let count = 0;
    for (const conn of this.connections.values()) {
      if (conn.status.status === 'connected') count++;
    }
    return count;
  }

  // --------------------------------------------------------------------------
  // Private: Connection
  // --------------------------------------------------------------------------

  /**
   * Connect to a single MCP server, discover its tools, and store
   * the connection.
   */
  private async connectServer(
    name: string,
    config: McpServerConfig,
  ): Promise<McpServerStatusInfo> {
    // Skip disabled servers
    if ('disabled' in config && config.disabled) {
      log().info(`MCP server "${name}" is disabled, skipping`);
      const status: McpServerStatusInfo = { status: 'disabled' };
      this.connections.set(name, {
        client: null as unknown as Client,
        transport: null as unknown as Transport,
        serverName: name,
        config,
        tools: [],
        status,
      });
      return status;
    }

    let transportType: McpTransportType;
    try {
      transportType = resolveTransportType(config);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log().error(`Failed to resolve transport for "${name}"`, { error: message });
      const status: McpServerStatusInfo = { status: 'failed', error: message };
      this.connections.set(name, {
        client: null as unknown as Client,
        transport: null as unknown as Transport,
        serverName: name,
        config,
        tools: [],
        status,
      });
      return status;
    }

    log().info(`Connecting to MCP server "${name}" (${transportType})`);

    const timeout = config.timeout ?? MCP_DEFAULT_TIMEOUT;

    try {
      // Create transport
      const transport = this.createTransport(name, config, transportType);

      // Create client
      const client = new Client({
        name: 'agent-core',
        version: '1.0.0',
      });

      // Connect with timeout
      await this.withTimeout(client.connect(transport), timeout, `Connection to "${name}" timed out`);

      // Discover tools
      const toolsResult = await this.withTimeout(
        client.listTools(),
        timeout,
        `Tool discovery for "${name}" timed out`,
      );

      const tools: McpToolInfo[] = (toolsResult.tools || []).map((t) => ({
        name: t.name,
        qualifiedName: `${name}${MCP_TOOL_SEPARATOR}${t.name}`,
        description: t.description || '',
        inputSchema: (t.inputSchema || { type: 'object' }) as Record<string, unknown>,
        serverName: name,
      }));

      const status: McpServerStatusInfo = {
        status: 'connected',
        toolCount: tools.length,
      };

      this.connections.set(name, {
        client,
        transport,
        serverName: name,
        config,
        tools,
        status,
      });

      log().info(`MCP server "${name}" connected`, {
        transport: transportType,
        toolCount: tools.length,
        toolNames: tools.map((t) => t.name),
      });

      return status;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log().error(`Failed to connect MCP server "${name}"`, {
        transport: transportType,
        error: message,
      });

      const status: McpServerStatusInfo = { status: 'failed', error: message };
      this.connections.set(name, {
        client: null as unknown as Client,
        transport: null as unknown as Transport,
        serverName: name,
        config,
        tools: [],
        status,
      });
      return status;
    }
  }

  // --------------------------------------------------------------------------
  // Private: Transport Factory
  // --------------------------------------------------------------------------

  /**
   * Create the appropriate transport for the given config.
   */
  private createTransport(
    name: string,
    config: McpServerConfig,
    transportType: McpTransportType,
  ): Transport {
    if (transportType === 'stdio') {
      const stdioConfig = config as { command: string; args?: string[]; env?: Record<string, string>; cwd?: string };

      log().debug(`Creating stdio transport for "${name}"`, {
        command: stdioConfig.command,
        args: stdioConfig.args,
      });

      const transport = new StdioClientTransport({
        command: stdioConfig.command,
        args: stdioConfig.args,
        env: {
          ...Object.fromEntries(
            Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
          ),
          ...(stdioConfig.env || {}),
        },
        cwd: stdioConfig.cwd,
        stderr: 'pipe',
      });

      // Pipe stderr to logger
      transport.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString().trim();
        if (text) {
          log().debug(`MCP stderr [${name}]: ${text}`);
        }
      });

      return transport;
    }

    // streamable-http
    const httpConfig = config as { url: string; headers?: Record<string, string> };

    log().debug(`Creating Streamable HTTP transport for "${name}"`, {
      url: httpConfig.url,
    });

    return new StreamableHTTPClientTransport(
      new URL(httpConfig.url),
      {
        requestInit: httpConfig.headers
          ? { headers: httpConfig.headers }
          : undefined,
      },
    );
  }

  // --------------------------------------------------------------------------
  // Private: ToolDefinition bridge
  // --------------------------------------------------------------------------

  /**
   * Convert an McpToolInfo into a ToolDefinition compatible with the
   * agent-core tool system.
   *
   * MCP servers provide JSON Schema directly via `inputSchema`, which
   * maps cleanly to ToolDefinition.parameters (also JSON Schema).
   * No conversion or placeholder is needed.
   */
  private toToolDefinition(
    mcpTool: McpToolInfo,
    _conn: McpConnection,
  ): ToolDefinition {
    return {
      name: mcpTool.qualifiedName,
      description: this.buildToolDescription(mcpTool),
      parameters: mcpTool.inputSchema,
      execute: async (args: Record<string, unknown>) => {
        return this.callTool(mcpTool.qualifiedName, args);
      },
      // MCP tools follow the same approval policy as built-in tools
      requiresApproval: 'auto',
      // MCP tools are generally safe for parallel execution
      supportsParallel: true,
    };
  }

  /**
   * Build a description string for the tool, including server attribution.
   */
  private buildToolDescription(tool: McpToolInfo): string {
    const serverNote = `[MCP: ${tool.serverName}]`;
    if (tool.description) {
      return `${serverNote} ${tool.description}`;
    }
    return `${serverNote} ${tool.name}`;
  }

  // --------------------------------------------------------------------------
  // Private: Result extraction
  // --------------------------------------------------------------------------

  /**
   * Extract text content from an MCP CallToolResult.
   *
   * MCP results contain an array of content blocks (text, image, resource).
   * We concatenate all text blocks and summarize non-text blocks.
   */
  private extractResultContent(result: unknown): string {
    // The result shape: { content: Array<{ type: string, text?: string, ... }>, isError?: boolean }
    const r = result as {
      content?: Array<{ type: string; text?: string; uri?: string; mimeType?: string }>;
      isError?: boolean;
    };

    if (!r.content || !Array.isArray(r.content)) {
      return JSON.stringify(result);
    }

    const parts: string[] = [];

    for (const block of r.content) {
      if (block.type === 'text' && block.text) {
        parts.push(block.text);
      } else if (block.type === 'image') {
        parts.push(`[Image: ${block.mimeType || 'unknown type'}]`);
      } else if (block.type === 'resource') {
        parts.push(`[Resource: ${block.uri || 'unknown'}]`);
      } else {
        // Unknown content type -- serialize it
        parts.push(JSON.stringify(block));
      }
    }

    const text = parts.join('\n');

    if (r.isError) {
      return `MCP Error: ${text}`;
    }

    return text;
  }

  // --------------------------------------------------------------------------
  // Private: Timeout helper
  // --------------------------------------------------------------------------

  /**
   * Wrap a promise with a timeout.
   */
  private withTimeout<T>(
    promise: Promise<T>,
    ms: number,
    timeoutMessage: string,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(timeoutMessage));
      }, ms);

      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        },
      );
    });
  }
}
