/**
 * MCP Client Types -- Feature 9
 *
 * Zod schemas and TypeScript types for MCP server configuration,
 * connection status, and tool metadata.
 *
 * Supports two transport types:
 *   - stdio: local process (command + args)
 *   - streamable-http: remote server (url + headers)
 *
 * Transport type can be explicitly set via `transportType` or
 * auto-inferred from the presence of `command` (stdio) or `url` (http).
 */

import { z } from 'zod';

// ============================================================================
// Config Schemas
// ============================================================================

/**
 * Stdio MCP server config -- launches a local process.
 */
export const McpStdioServerSchema = z.object({
  transportType: z.literal('stdio').optional(),
  command: z.string(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  cwd: z.string().optional(),
  timeout: z.number().positive().optional(),
  disabled: z.boolean().optional(),
  /** Semantic categories for this server's tools (e.g., ["memory", "search"]). Used by tool selector. */
  categories: z.array(z.string()).optional(),
});

/**
 * Streamable HTTP MCP server config -- connects to a remote URL.
 */
export const McpHttpServerSchema = z.object({
  transportType: z.literal('streamable-http').optional(),
  url: z.string(),
  headers: z.record(z.string(), z.string()).optional(),
  timeout: z.number().positive().optional(),
  disabled: z.boolean().optional(),
  /** Semantic categories for this server's tools (e.g., ["planning", "search"]). Used by tool selector. */
  categories: z.array(z.string()).optional(),
});

/**
 * Union schema that accepts either stdio or HTTP config.
 * The `transportType` field is optional -- it can be inferred from
 * the presence of `command` (stdio) or `url` (http).
 */
export const McpServerConfigSchema = z.union([
  McpStdioServerSchema,
  McpHttpServerSchema,
]);

/**
 * Schema for the full mcpServers config block.
 */
export const McpServersSchema = z.record(z.string(), McpServerConfigSchema);

// ============================================================================
// Inferred Types
// ============================================================================

export type McpStdioServerConfig = z.infer<typeof McpStdioServerSchema>;
export type McpHttpServerConfig = z.infer<typeof McpHttpServerSchema>;
export type McpServerConfig = z.infer<typeof McpServerConfigSchema>;

// ============================================================================
// Transport Type Resolution
// ============================================================================

export type McpTransportType = 'stdio' | 'streamable-http';

/**
 * Resolve the transport type for a given MCP server config.
 *
 * Priority:
 *   1. Explicit `transportType` field
 *   2. Presence of `command` field -> 'stdio'
 *   3. Presence of `url` field -> 'streamable-http'
 *   4. Error if neither
 */
export function resolveTransportType(config: McpServerConfig): McpTransportType {
  // Explicit transportType takes priority
  if ('transportType' in config && config.transportType) {
    return config.transportType;
  }

  // Infer from fields
  if ('command' in config && config.command) {
    return 'stdio';
  }

  if ('url' in config && config.url) {
    return 'streamable-http';
  }

  throw new Error(
    'Cannot determine MCP transport type: config must have either ' +
    '"command" (for stdio) or "url" (for streamable-http), ' +
    'or an explicit "transportType" field.',
  );
}

// ============================================================================
// Connection Status
// ============================================================================

/**
 * MCP server connection status.
 */
export type McpServerStatus =
  | 'connecting'
  | 'connected'
  | 'failed'
  | 'disconnected'
  | 'disabled';

/**
 * Detailed status info for a single MCP server.
 */
export interface McpServerStatusInfo {
  status: McpServerStatus;
  /** Error message if status is 'failed'. */
  error?: string;
  /** Number of tools discovered from this server. */
  toolCount?: number;
}

// ============================================================================
// MCP Tool Info
// ============================================================================

/**
 * Metadata about a tool discovered from an MCP server.
 * Used internally before conversion to ToolDefinition.
 */
export interface McpToolInfo {
  /** Original tool name from the MCP server. */
  name: string;
  /** Namespaced name: serverName__toolName */
  qualifiedName: string;
  /** Tool description from the MCP server. */
  description: string;
  /** JSON Schema for the tool's input parameters. */
  inputSchema: Record<string, unknown>;
  /** Name of the MCP server that provides this tool. */
  serverName: string;
}

// ============================================================================
// Constants
// ============================================================================

/** Default timeout for MCP operations (ms). */
export const MCP_DEFAULT_TIMEOUT = 60_000;

/** Separator used for namespaced tool names: serverName__toolName */
export const MCP_TOOL_SEPARATOR = '__';

/**
 * Check if a tool name is an MCP namespaced tool.
 */
export function isMcpTool(toolName: string): boolean {
  return toolName.includes(MCP_TOOL_SEPARATOR);
}

/**
 * Split a namespaced MCP tool name into [serverName, toolName].
 * Returns null if the name is not a valid MCP tool name.
 */
export function parseMcpToolName(qualifiedName: string): { serverName: string; toolName: string } | null {
  const idx = qualifiedName.indexOf(MCP_TOOL_SEPARATOR);
  if (idx === -1) return null;

  return {
    serverName: qualifiedName.substring(0, idx),
    toolName: qualifiedName.substring(idx + MCP_TOOL_SEPARATOR.length),
  };
}
