/**
 * Plugin System -- Feature 48
 *
 * Unified capability container that bundles hooks, tools, MCP servers,
 * skills, and context. Supports both manifest-based and code-based plugins.
 *
 * @example
 * // Load all plugins
 * const plugins = await loadPlugins(cwd, config.plugins);
 * const aggregated = await aggregatePlugins(plugins, cwd);
 *
 * // Use in runner
 * runner.registerHooks(aggregated.runHooks);
 * runner.registerTools(aggregated.tools);
 * runner.registerMcpServers(aggregated.mcpServers);
 */

// Types
export {
  // Manifest types
  type PluginManifest,
  type PluginSetting,
  type ManifestHookDefinition,

  // Instance types
  type PluginInstance,
  type PluginSource,

  // Code-based plugin types
  type PluginContext,
  type PluginHooks,
  type PluginEvent,
  type Plugin,

  // Aggregation types
  type AggregatedPluginResults,

  // Config types
  type PluginConfig,

  // Constants
  PLUGIN_MANIFEST_FILE,
  PLUGIN_DIRECTORIES,
} from './types';

// Loader functions
export {
  parseManifest,
  substitutePluginPath,
  substituteMcpServers,
  loadPluginFromPath,
  discoverPluginsFromDir,
  loadPlugins,
  loadPluginContextFiles,
  getPluginSkillDirs,
} from './loader';

// Aggregator functions
export {
  mergeRunHooks,
  aggregatePlugins,
  aggregatePluginSkillDirs,
  resolvePluginEnv,
} from './aggregator';
