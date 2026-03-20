/**
 * MCP Module -- barrel export
 *
 * Re-exports all public types and the McpConnectionManager class.
 */

// Types
export {
  McpStdioServerSchema,
  McpHttpServerSchema,
  McpServerConfigSchema,
  McpServersSchema,
  resolveTransportType,
  isMcpTool,
  parseMcpToolName,
  MCP_DEFAULT_TIMEOUT,
  MCP_TOOL_SEPARATOR,
} from './types';

export type {
  McpStdioServerConfig,
  McpHttpServerConfig,
  McpServerConfig,
  McpTransportType,
  McpServerStatus,
  McpServerStatusInfo,
  McpToolInfo,
} from './types';

// Client
export { McpConnectionManager } from './client';
