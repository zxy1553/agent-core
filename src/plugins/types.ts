/**
 * Plugin System Types -- Feature 48
 *
 * Type definitions for the plugin system. Plugins are unified capability
 * containers that can bundle hooks, tools, MCP servers, skills, and context.
 *
 * Reference implementations:
 *   - OpenCode: packages/plugin/src/index.ts (JS/TS plugin modules)
 *   - Gemini CLI: packages/core/src/extensions/ (manifest-based extensions)
 */

import type { RunHooks, ToolDefinition } from '../types';
import type { McpServerConfig } from '../mcp/types';
import type { Logger } from '../logger';

// ============================================================================
// Plugin Manifest
// ============================================================================

/**
 * Setting definition for plugin configuration.
 */
export interface PluginSetting {
  /** Setting name (used as key in config.plugins.settings) */
  name: string;
  /** Value type */
  type: 'string' | 'number' | 'boolean' | 'select';
  /** Human-readable description */
  description?: string;
  /** Default value if not configured */
  default?: unknown;
  /** For 'select' type: available options */
  options?: string[];
  /** Whether this setting is required */
  required?: boolean;
}

/**
 * Hook definition for manifest-based hooks.
 * Similar to Gemini CLI's hook format.
 */
export interface ManifestHookDefinition {
  /** Tool name matcher (exact match or glob pattern) */
  matcher: string;
  /** Command to execute (supports ${pluginPath} substitution) */
  command: string;
  /** Timeout in milliseconds (default: 30000) */
  timeout?: number;
}

/**
 * Plugin manifest format (agent-plugin.json).
 *
 * This is the declarative way to define a plugin. For programmatic plugins,
 * use the `main` field to point to a JS/TS module that exports a Plugin function.
 */
export interface PluginManifest {
  /** Unique plugin name (required) */
  name: string;
  /** Semantic version (required) */
  version: string;
  /** Human-readable description */
  description?: string;
  /** Entry point for code-based plugins (relative to plugin directory) */
  main?: string;
  /** MCP servers to bundle with this plugin */
  mcpServers?: Record<string, McpServerConfig>;
  /** Manifest-based hooks (command-based, like Gemini CLI) */
  hooks?: {
    BeforeTool?: ManifestHookDefinition[];
    AfterTool?: ManifestHookDefinition[];
    BeforeTurn?: ManifestHookDefinition[];
    AfterTurn?: ManifestHookDefinition[];
  };
  /** Context files to inject into system prompt (relative paths) */
  contextFiles?: string[];
  /** Skills to bundle (relative paths to skill directories) */
  skills?: string[];
  /** Tools to exclude from the tool list */
  excludeTools?: string[];
  /** Plugin settings schema */
  settings?: PluginSetting[];
}

// ============================================================================
// Plugin Instance
// ============================================================================

/**
 * Source type for a plugin.
 */
export type PluginSource = 'npm' | 'local' | 'git' | 'builtin';

/**
 * Represents a loaded and resolved plugin instance.
 */
export interface PluginInstance {
  /** Unique plugin identifier (name@version) */
  id: string;
  /** Plugin name from manifest */
  name: string;
  /** Plugin version from manifest */
  version: string;
  /** Absolute path to plugin directory */
  path: string;
  /** How this plugin was discovered */
  source: PluginSource;
  /** Whether the plugin is active (loaded successfully) */
  isActive: boolean;
  /** Parsed manifest */
  manifest: PluginManifest;
  /** Resolved plugin hooks from code-based plugin (if main field is set) */
  pluginHooks?: PluginHooks;
  /** Resolved settings from config */
  resolvedSettings: Record<string, unknown>;
  /** Load error (if isActive is false) */
  loadError?: string;
}

// ============================================================================
// Code-Based Plugin Interface
// ============================================================================

/**
 * Context passed to a code-based plugin's entry function.
 */
export interface PluginContext {
  /** Current working directory (project root) */
  cwd: string;
  /** Plugin directory (where agent-plugin.json is located) */
  pluginPath: string;
  /** Resolved settings from config */
  settings: Record<string, unknown>;
  /** Logger instance scoped to this plugin */
  logger: Logger;
  /** agent-core version */
  version: string;
}

/**
 * Hooks and capabilities returned by a code-based plugin.
 */
export interface PluginHooks {
  /** Register custom tools */
  tools?: Record<string, ToolDefinition>;
  /** Register RunHooks (lifecycle callbacks) */
  runHooks?: RunHooks;
  /** Inject environment variables for shell commands */
  shellEnv?: Record<string, string> | ((cwd: string) => Record<string, string>);
  /** Register MCP servers dynamically */
  mcpServers?: Record<string, McpServerConfig>;
  /** Subscribe to core events */
  onEvent?: (event: PluginEvent) => void | Promise<void>;
}

/**
 * Events that plugins can subscribe to.
 */
export interface PluginEvent {
  /** Event type */
  type: 'session.created' | 'session.closed' | 'tool.called' | 'tool.completed' | 'error';
  /** Event timestamp */
  timestamp: number;
  /** Event payload */
  data?: unknown;
}

/**
 * Plugin entry function signature.
 * A code-based plugin exports a function with this signature.
 */
export type Plugin = (ctx: PluginContext) => Promise<PluginHooks>;

// ============================================================================
// Aggregated Plugin Results
// ============================================================================

/**
 * Aggregated results from all loaded plugins.
 * Used by the runner to merge plugin capabilities.
 */
export interface AggregatedPluginResults {
  /** All plugin instances (for reference) */
  plugins: PluginInstance[];
  /** Merged RunHooks from all plugins */
  runHooks: RunHooks[];
  /** All custom tools from plugins */
  tools: ToolDefinition[];
  /** All MCP servers from plugins */
  mcpServers: Record<string, McpServerConfig>;
  /** Environment variables to inject (merged) */
  shellEnv: Record<string, string>;
  /** Tools to exclude */
  excludeTools: Set<string>;
  /** Context file contents to inject */
  contextContents: string[];
  /** Plugin errors (non-fatal) */
  errors: Array<{ pluginId: string; error: string }>;
}

// ============================================================================
// Plugin Config Schema (for config.ts)
// ============================================================================

/**
 * Plugin configuration (agent-core.json or ~/.agent-core/config.json).
 * Only `enabled` is typically needed in agent-core.json; plugin directories
 * are auto-discovered from .agent-core/plugins/.
 */
export interface PluginConfig {
  /** Enable/disable plugin system. Default: true */
  enabled?: boolean;
  /** npm packages to load as plugins */
  packages?: string[];
  /** Per-plugin settings */
  settings?: Record<string, Record<string, unknown>>;
  /** Additional plugin directories */
  directories?: string[];
}

// ============================================================================
// Constants
// ============================================================================

/** Manifest filename */
export const PLUGIN_MANIFEST_FILE = 'agent-plugin.json';

/** Default plugin directories */
export const PLUGIN_DIRECTORIES = {
  /** Built-in plugins (bundled with agent-core) */
  builtin: 'plugins/builtin',
  /** Global plugins directory */
  global: '.agent-core/plugins',
  /** Project-local plugins directory */
  local: '.agent-core/plugins/local',
} as const;
