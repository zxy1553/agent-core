/**
 * Plugin Aggregator -- Feature 48
 *
 * Aggregates hooks, tools, MCP servers, and environment variables
 * from all loaded plugins into unified structures for the runner.
 */

import { getLogger } from '../logger';
import {
  type PluginInstance,
  type AggregatedPluginResults,
} from './types';
import { loadPluginContextFiles, getPluginSkillDirs } from './loader';
import type { RunHooks } from '../types';

function log() { return getLogger().child('Plugins'); }

// ============================================================================
// Hook Aggregation
// ============================================================================

/**
 * Merge multiple RunHooks into a single RunHooks that calls each in order.
 * Later hooks can override results from earlier hooks.
 */
export function mergeRunHooks(hooksList: Array<{ runHooks?: RunHooks }>): { runHooks?: RunHooks } {
  if (hooksList.length === 0) {
    return {};
  }

  const merged: RunHooks = {};

  for (const item of hooksList) {
    const hooks = item.runHooks;
    if (!hooks) continue;

    // Merge each hook type
    if (hooks.onBeforeTurn) {
      merged.onBeforeTurn = combineAsyncFunctions(merged.onBeforeTurn, hooks.onBeforeTurn);
    }
    if (hooks.onAfterTurn) {
      merged.onAfterTurn = combineAsyncFunctions(merged.onAfterTurn, hooks.onAfterTurn);
    }
    if (hooks.onBeforeToolExec) {
      merged.onBeforeToolExec = combineAsyncFunctions(merged.onBeforeToolExec, hooks.onBeforeToolExec);
    }
    if (hooks.onAfterToolExec) {
      merged.onAfterToolExec = combineAsyncFunctions(merged.onAfterToolExec, hooks.onAfterToolExec);
    }
    if (hooks.onToolApproval) {
      merged.onToolApproval = combineAsyncFunctions(merged.onToolApproval, hooks.onToolApproval);
    }
    if (hooks.onRunComplete) {
      merged.onRunComplete = combineAsyncFunctions(merged.onRunComplete, hooks.onRunComplete);
    }
  }

  return { runHooks: merged };
}

/**
 * Combine two async functions into one that calls both sequentially.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function combineAsyncFunctions<T extends (...args: any[]) => Promise<any> | any>(
  a: T | undefined,
  b: T,
): T {
  if (!a) return b;
  return (async (...args: Parameters<T>) => {
    await a(...args);
    await b(...args);
  }) as T;
}

// ============================================================================
// Main Aggregation Function
// ============================================================================

/**
 * Aggregate all plugin capabilities into a unified structure.
 */
export async function aggregatePlugins(
  plugins: PluginInstance[],
  cwd?: string,
): Promise<AggregatedPluginResults> {
  const result: AggregatedPluginResults = {
    plugins,
    runHooks: [],
    tools: [],
    mcpServers: {},
    shellEnv: {},
    excludeTools: new Set(),
    contextContents: [],
    errors: [],
  };

  const effectiveCwd = cwd ?? process.cwd();

  for (const plugin of plugins) {
    // Skip inactive plugins
    if (!plugin.isActive) {
      result.errors.push({
        pluginId: plugin.id,
        error: plugin.loadError || 'Plugin is inactive',
      });
      continue;
    }

    try {
      // Collect RunHooks from code-based plugins
      if (plugin.pluginHooks?.runHooks) {
        result.runHooks.push(plugin.pluginHooks.runHooks);
      }

      // Collect custom tools
      if (plugin.pluginHooks?.tools) {
        result.tools.push(...Object.values(plugin.pluginHooks.tools));
      }

      // Collect MCP servers
      if (plugin.pluginHooks?.mcpServers) {
        result.mcpServers = { ...result.mcpServers, ...plugin.pluginHooks.mcpServers };
      } else if (plugin.manifest.mcpServers) {
        result.mcpServers = { ...result.mcpServers, ...plugin.manifest.mcpServers };
      }

      // Collect shell environment variables
      if (plugin.pluginHooks?.shellEnv) {
        const env = typeof plugin.pluginHooks.shellEnv === 'function'
          ? plugin.pluginHooks.shellEnv(effectiveCwd)
          : plugin.pluginHooks.shellEnv;
        result.shellEnv = { ...result.shellEnv, ...env };
      }

      // Collect excluded tools
      if (plugin.manifest.excludeTools) {
        for (const tool of plugin.manifest.excludeTools) {
          result.excludeTools.add(tool);
        }
      }

      // Load context files
      const contextContents = loadPluginContextFiles(plugin);
      result.contextContents.push(...contextContents);

    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      log().error(`Error aggregating plugin ${plugin.id}`, { error: errorMsg });
      result.errors.push({ pluginId: plugin.id, error: errorMsg });
    }
  }

  log().debug('Plugin aggregation complete', {
    pluginCount: plugins.length,
    activeCount: plugins.filter((p) => p.isActive).length,
    toolCount: result.tools.length,
    mcpServerCount: Object.keys(result.mcpServers).length,
    envVarCount: Object.keys(result.shellEnv).length,
    excludeToolCount: result.excludeTools.size,
    contextFileCount: result.contextContents.length,
    errorCount: result.errors.length,
  });

  return result;
}

// ============================================================================
// Skill Directory Aggregation
// ============================================================================

/**
 * Get all skill directories from all plugins.
 */
export function aggregatePluginSkillDirs(plugins: PluginInstance[]): string[] {
  const dirs: string[] = [];

  for (const plugin of plugins) {
    if (plugin.isActive) {
      dirs.push(...getPluginSkillDirs(plugin));
    }
  }

  return dirs;
}

// ============================================================================
// Environment Variable Resolution
// ============================================================================

/**
 * Resolve shell environment from all plugins for a given cwd.
 */
export function resolvePluginEnv(
  plugins: PluginInstance[],
  cwd?: string,
): Record<string, string> {
  const effectiveCwd = cwd ?? process.cwd();
  const env: Record<string, string> = {};

  for (const plugin of plugins) {
    if (!plugin.isActive || !plugin.pluginHooks?.shellEnv) {
      continue;
    }

    try {
      const pluginEnv = typeof plugin.pluginHooks.shellEnv === 'function'
        ? plugin.pluginHooks.shellEnv(effectiveCwd)
        : plugin.pluginHooks.shellEnv;

      Object.assign(env, pluginEnv);
    } catch (err) {
      log().warn(`Failed to resolve env for plugin ${plugin.id}`, {
        error: String(err),
      });
    }
  }

  return env;
}
