/**
 * Plugin Loader -- Feature 48
 *
 * Discovers and loads plugins from various sources (npm, local, builtin).
 * Parses agent-plugin.json manifests and loads code-based plugins.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { getLogger } from '../logger';
import {
  type PluginManifest,
  type PluginInstance,
  type PluginHooks,
  type PluginContext,
  type PluginSource,
  type Plugin,
  type PluginConfig,
  PLUGIN_MANIFEST_FILE,
  PLUGIN_DIRECTORIES,
} from './types';

function log() { return getLogger().child('Plugins'); }

// ============================================================================
// Manifest Parsing
// ============================================================================

/**
 * Parse and validate a plugin manifest JSON.
 * Returns null if the manifest is invalid or missing required fields.
 */
export function parseManifest(content: string, filePath: string): PluginManifest | null {
  try {
    const parsed = JSON.parse(content);

    // Required fields check
    if (typeof parsed.name !== 'string' || typeof parsed.version !== 'string') {
      log().warn(`Invalid manifest: missing name or version in ${filePath}`);
      return null;
    }

    // Basic validation
    if (parsed.name.length === 0 || parsed.version.length === 0) {
      log().warn(`Invalid manifest: empty name or version in ${filePath}`);
      return null;
    }

    return parsed as PluginManifest;
  } catch (err) {
    log().warn(`Failed to parse manifest ${filePath}`, { error: String(err) });
    return null;
  }
}

/**
 * Substitute ${pluginPath} placeholders in a string.
 */
export function substitutePluginPath(str: string, pluginPath: string): string {
  return str.replace(/\$\{pluginPath\}/g, pluginPath);
}

/**
 * Substitute ${pluginPath} in MCP server configs.
 */
export function substituteMcpServers(
  servers: Record<string, unknown> | undefined,
  pluginPath: string,
): Record<string, unknown> | undefined {
  if (!servers) return undefined;

  const result: Record<string, unknown> = {};
  for (const [name, config] of Object.entries(servers)) {
    if (typeof config === 'object' && config !== null) {
      const substituted = { ...config } as Record<string, unknown>;
      // Substitute in command
      if (typeof substituted.command === 'string') {
        substituted.command = substitutePluginPath(substituted.command, pluginPath);
      }
      // Substitute in args
      if (Array.isArray(substituted.args)) {
        substituted.args = substituted.args.map((arg: unknown) =>
          typeof arg === 'string' ? substitutePluginPath(arg, pluginPath) : arg
        );
      }
      // Substitute in cwd
      if (typeof substituted.cwd === 'string') {
        substituted.cwd = substitutePluginPath(substituted.cwd, pluginPath);
      }
      result[name] = substituted;
    } else {
      result[name] = config;
    }
  }
  return result;
}

// ============================================================================
// Plugin Loading
// ============================================================================

/**
 * Load a plugin from a directory path.
 * Returns null if the directory does not contain a valid plugin.
 */
export async function loadPluginFromPath(
  pluginPath: string,
  source: PluginSource = 'local',
  settings?: Record<string, unknown>,
): Promise<PluginInstance | null> {
  const absolutePath = path.resolve(pluginPath);
  const manifestPath = path.join(absolutePath, PLUGIN_MANIFEST_FILE);

  // Check if manifest exists
  if (!fs.existsSync(manifestPath)) {
    log().debug(`No manifest found at ${manifestPath}`);
    return null;
  }

  // Parse manifest
  const manifestContent = fs.readFileSync(manifestPath, 'utf-8');
  const manifest = parseManifest(manifestContent, manifestPath);
  if (!manifest) {
    return null;
  }

  const id = `${manifest.name}@${manifest.version}`;
  const resolvedSettings = settings ?? {};

  // Substitute ${pluginPath} in MCP servers
  if (manifest.mcpServers) {
    manifest.mcpServers = substituteMcpServers(
      manifest.mcpServers as Record<string, unknown>,
      absolutePath,
    ) as PluginManifest['mcpServers'];
  }

  // Substitute ${pluginPath} in hooks
  if (manifest.hooks) {
    for (const hookType of Object.keys(manifest.hooks) as Array<keyof typeof manifest.hooks>) {
      const hooks = manifest.hooks[hookType];
      if (hooks) {
        for (const hook of hooks) {
          hook.command = substitutePluginPath(hook.command, absolutePath);
        }
      }
    }
  }

  // Load code-based plugin if main field is set
  let pluginHooks: PluginHooks | undefined;
  if (manifest.main) {
    try {
      const mainPath = path.join(absolutePath, manifest.main);
      const pluginModule = await import(mainPath);
      const pluginFn: Plugin = pluginModule.default || pluginModule;

      if (typeof pluginFn !== 'function') {
        log().warn(`Plugin ${id} main field does not export a function`);
      } else {
        const ctx: PluginContext = {
          cwd: process.cwd(),
          pluginPath: absolutePath,
          settings: resolvedSettings,
          logger: getLogger().child(`Plugin:${manifest.name}`),
          version: getVersion(),
        };

        pluginHooks = await pluginFn(ctx);
        log().info(`Loaded code-based plugin: ${id}`);
      }
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      log().error(`Failed to load code-based plugin ${id}`, { error: errorMsg });
      return {
        id,
        name: manifest.name,
        version: manifest.version,
        path: absolutePath,
        source,
        isActive: false,
        manifest,
        resolvedSettings,
        loadError: errorMsg,
      };
    }
  }

  log().info(`Loaded plugin: ${id} from ${absolutePath}`);

  return {
    id,
    name: manifest.name,
    version: manifest.version,
    path: absolutePath,
    source,
    isActive: true,
    manifest,
    pluginHooks,
    resolvedSettings,
  };
}

/**
 * Get agent-core version (from package.json or fallback).
 */
function getVersion(): string {
  try {
    const pkgPath = path.join(__dirname, '..', '..', 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
    return pkg.version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

// ============================================================================
// Plugin Discovery
// ============================================================================

/**
 * Discover plugins from a single directory.
 * Looks for agent-plugin.json in immediate subdirectories.
 */
export async function discoverPluginsFromDir(
  dir: string,
  source: PluginSource = 'local',
  settings?: Record<string, unknown>,
): Promise<PluginInstance[]> {
  const plugins: PluginInstance[] = [];

  if (!fs.existsSync(dir)) {
    return plugins;
  }

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;

    const pluginPath = path.join(dir, entry.name);
    const plugin = await loadPluginFromPath(pluginPath, source, settings);
    if (plugin) {
      plugins.push(plugin);
    }
  }

  return plugins;
}

/**
 * Load all plugins from configured sources.
 *
 * Discovery order (lowest to highest precedence):
 *   1. Built-in plugins (bundled with agent-core)
 *   2. Global npm plugins (~/.agent-core/plugins/node_modules/)
 *   3. Global local plugins (~/.agent-core/plugins/local/)
 *   4. Project npm plugins (from config.plugins.packages)
 *   5. Project local plugins (.agent-core/plugins/local/)
 *
 * Higher-precedence plugins override lower-precedence plugins with the same name.
 */
export async function loadPlugins(
  cwd?: string,
  config?: PluginConfig,
  homeDir?: string,
): Promise<PluginInstance[]> {
  const effectiveCwd = cwd ?? process.cwd();
  const effectiveHome = homeDir ?? os.homedir();
  const pluginMap = new Map<string, PluginInstance>();

  // Check if plugins are enabled
  if (config?.enabled === false) {
    log().info('Plugin system disabled by config');
    return [];
  }

  // Tier 1: Built-in plugins (lowest precedence)
  const builtinDir = path.join(__dirname, '..', '..', PLUGIN_DIRECTORIES.builtin);
  const builtinPlugins = await discoverPluginsFromDir(builtinDir, 'builtin');
  for (const plugin of builtinPlugins) {
    pluginMap.set(plugin.name, plugin);
  }

  // Tier 2: Global npm plugins
  const globalNpmDir = path.join(effectiveHome, PLUGIN_DIRECTORIES.global, 'node_modules');
  const globalNpmPlugins = await discoverPluginsFromDir(globalNpmDir, 'npm');
  for (const plugin of globalNpmPlugins) {
    pluginMap.set(plugin.name, plugin);
  }

  // Tier 3: Global local plugins
  const globalLocalDir = path.join(effectiveHome, PLUGIN_DIRECTORIES.global, 'local');
  const globalLocalPlugins = await discoverPluginsFromDir(globalLocalDir, 'local');
  for (const plugin of globalLocalPlugins) {
    pluginMap.set(plugin.name, plugin);
  }

  // Tier 4: Project npm plugins (from config.plugins.packages)
  if (config?.packages && config.packages.length > 0) {
    const projectNpmDir = path.join(effectiveCwd, 'node_modules');
    for (const packageName of config.packages) {
      // Extract package name (may include version: package@1.0.0)
      const name = packageName.split('@')[0];
      const pluginPath = path.join(projectNpmDir, name);
      const pluginSettings = config.settings?.[name];
      const plugin = await loadPluginFromPath(pluginPath, 'npm', pluginSettings);
      if (plugin) {
        pluginMap.set(plugin.name, plugin);
      }
    }
  }

  // Tier 5: Project local plugins (highest precedence)
  const projectLocalDir = path.join(effectiveCwd, PLUGIN_DIRECTORIES.local);
  const projectLocalPlugins = await discoverPluginsFromDir(projectLocalDir, 'local');
  for (const plugin of projectLocalPlugins) {
    pluginMap.set(plugin.name, plugin);
  }

  // Tier 6: Extra directories from config
  if (config?.directories) {
    for (const dir of config.directories) {
      const absoluteDir = path.resolve(effectiveCwd, dir);
      const extraPlugins = await discoverPluginsFromDir(absoluteDir, 'local');
      for (const plugin of extraPlugins) {
        pluginMap.set(plugin.name, plugin);
      }
    }
  }

  const result = Array.from(pluginMap.values());
  result.sort((a, b) => a.name.localeCompare(b.name));

  log().info(`Loaded ${result.length} plugin(s)`, {
    plugins: result.map((p) => p.id),
    active: result.filter((p) => p.isActive).length,
    errors: result.filter((p) => !p.isActive).map((p) => p.id),
  });

  return result;
}

// ============================================================================
// Context File Loading
// ============================================================================

/**
 * Load context file contents from a plugin.
 */
export function loadPluginContextFiles(plugin: PluginInstance): string[] {
  const contents: string[] = [];

  if (!plugin.manifest.contextFiles) {
    return contents;
  }

  for (const file of plugin.manifest.contextFiles) {
    const filePath = path.join(plugin.path, file);
    if (fs.existsSync(filePath)) {
      try {
        const content = fs.readFileSync(filePath, 'utf-8');
        contents.push(`<!-- Plugin: ${plugin.name} -->\n${content}`);
      } catch (err) {
        log().warn(`Failed to read context file ${filePath}`, { error: String(err) });
      }
    }
  }

  return contents;
}

// ============================================================================
// Skill Discovery
// ============================================================================

/**
 * Get skill directories from a plugin.
 */
export function getPluginSkillDirs(plugin: PluginInstance): string[] {
  if (!plugin.manifest.skills) {
    return [];
  }

  return plugin.manifest.skills.map((skillPath) =>
    path.join(plugin.path, skillPath)
  );
}
