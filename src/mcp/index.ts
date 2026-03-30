/**
 * MCP Module -- barrel export
 *
 * Re-exports all public types, McpConnectionManager, and McpProjectManager.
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

// Project Manager (Feature 63: Per-Project Persistent Connection Mode)
export {
  McpProjectManager,
  getMcpProjectManager,
  shutdownAllMcpManagers,
  clearProjectCache,
  getProjectCacheSize,
  computeConfigFingerprint,
} from './projectManager';
export type { McpProjectManagerOptions } from './projectManager';
