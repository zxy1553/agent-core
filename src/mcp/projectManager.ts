/**
 * MCP Project Manager -- Feature 63: Per-Project Persistent Connection Mode
 *
 * Manages the lifecycle of McpConnectionManager at PROJECT scope.
 * Connections are created once per working directory and reused across:
 *   - Multiple runAgent() calls
 *   - Multiple sessions (/new command doesn't disconnect)
 *
 * Key difference from Session-level:
 *   - `/new` starts a new session → MCP connections STAY ALIVE
 *   - Only process exit or directory change → connections shut down
 *
 * Design patterns from industry research:
 *   - Codex: Session-level Arc<RwLock<McpConnectionManager>>, shared future init
 *   - OpenCode: Instance.state() project-level singleton cache
 *   - Gemini CLI: McpClientManager with Map<string, McpClient>
 *
 * Key principles:
 *   - One connection per server per project (P1)
 *   - Lazy initialization (P2)
 *   - Replace, don't reconnect (P3)
 *   - Config-change detection via fingerprint (P4)
 *   - Graceful degradation at call time (P5)
 *   - Backward compatible (P6)
 */

import * as path from 'path';
import { McpConnectionManager } from './client';
import type { McpServerConfig } from './types';
import type { ToolDefinition } from '../types';
import { getLogger } from '../logger';

// ============================================================================
// Logger
// ============================================================================

function log() { return getLogger().child('McpProject'); }

// ============================================================================
// Module-level cache
// ============================================================================

/**
 * Module-level cache: cwd → McpProjectManager
 * Ensures one manager per working directory per process.
 */
const projectCache = new Map<string, McpProjectManager>();

/**
 * Normalize a path for consistent cache keys.
 * Resolves to absolute path and removes trailing slashes.
 */
function normalizeCwd(cwd: string): string {
  return path.resolve(cwd).replace(/[/\\]+$/, '');
}

/**
 * Get or create the McpProjectManager for a given working directory.
 * This is the main entry point for runner.ts.
 *
 * @param cwd - Working directory (will be normalized)
 * @param servers - MCP server configurations
 * @returns The cached or newly created McpProjectManager
 */
export function getMcpProjectManager(
  cwd: string,
  servers: Record<string, McpServerConfig>,
): McpProjectManager {
  const normalized = normalizeCwd(cwd);

  let manager = projectCache.get(normalized);
  if (!manager) {
    manager = new McpProjectManager({ cwd: normalized, servers });
    projectCache.set(normalized, manager);
    log().debug('Created new McpProjectManager', { cwd: normalized });
  }

  // Update servers if config changed (e.g., plugin MCP servers)
  manager.updateServersIfChanged(servers);

  return manager;
}

/**
 * Shutdown all project managers. Called on process exit.
 * Fire-and-forget — does not block exit.
 */
export async function shutdownAllMcpManagers(): Promise<void> {
  const managers = Array.from(projectCache.values());
  projectCache.clear();

  if (managers.length === 0) return;

  log().info('Shutting down all MCP project managers', { count: managers.length });

  const shutdowns = managers.map(m =>
    m.shutdown().catch((err) => {
      log().warn('MCP project manager shutdown error (non-fatal)', {
        error: err instanceof Error ? err.message : String(err),
      });
    })
  );

  await Promise.all(shutdowns);
}

/**
 * Clear the project cache (for testing).
 */
export function clearProjectCache(): void {
  projectCache.clear();
}

/**
 * Get the number of cached project managers (for testing/debugging).
 */
export function getProjectCacheSize(): number {
  return projectCache.size;
}

// ============================================================================
// Config fingerprinting
// ============================================================================

/**
 * Compute a lightweight fingerprint for a set of MCP server configs.
 * Used to detect when the config has changed and re-initialization is needed.
 *
 * The fingerprint is based on:
 *   - Sorted server names (order-independent)
 *   - Transport type + key connection fields (command/args or url)
 *
 * This is NOT a cryptographic hash — it's a fast equality check.
 */
export function computeConfigFingerprint(
  servers: Record<string, McpServerConfig>,
): string {
  const keys = Object.keys(servers).sort();
  if (keys.length === 0) return '';

  const parts = keys.map(k => {
    const s = servers[k];
    if ('command' in s && s.command) {
      const args = ('args' in s && Array.isArray(s.args)) ? s.args.join(',') : '';
      return `${k}:stdio:${s.command}:${args}`;
    }
    if ('url' in s && s.url) {
      return `${k}:http:${s.url}`;
    }
    return `${k}:unknown`;
  });
  return parts.join('|');
}

// ============================================================================
// McpProjectManager
// ============================================================================

export interface McpProjectManagerOptions {
  /** Working directory this manager is associated with */
  cwd: string;
  /** MCP server configurations from mcp.json / agent-core.json / ~/.agent-core/ + plugins */
  servers: Record<string, McpServerConfig>;
}

/**
 * Project-level MCP connection manager.
 *
 * Wraps McpConnectionManager with:
 *   - Lazy initialization (ensureInitialized)
 *   - Tool caching (getTools returns cached list)
 *   - Config change detection (updateServersIfChanged checks fingerprint)
 *   - Replace-on-error (replace() swaps manager)
 *   - Concurrent-safe init (shared promise)
 *
 * Typical usage:
 *
 *   const mgr = getMcpProjectManager(process.cwd(), config.mcpServers);
 *   const tools = await mgr.getTools();
 *   // On process exit (automatic via process handlers):
 *   // shutdownAllMcpManagers();
 */
export class McpProjectManager {
  private manager: McpConnectionManager | null = null;
  private cachedTools: ToolDefinition[] | null = null;
  private configFingerprint: string = '';
  private initPromise: Promise<void> | null = null;
  private servers: Record<string, McpServerConfig>;
  private isShutDown = false;
  private readonly cwd: string;

  constructor(options: McpProjectManagerOptions) {
    this.cwd = options.cwd;
    this.servers = { ...options.servers };
    this.configFingerprint = computeConfigFingerprint(this.servers);
  }

  // --------------------------------------------------------------------------
  // Lazy initialization with shared promise (Codex pattern)
  // --------------------------------------------------------------------------

  /**
   * Ensure the underlying McpConnectionManager is initialized.
   *
   * - Idempotent: no-op if already connected.
   * - Safe for concurrent calls: multiple callers share the same init promise
   *   (prevents double initialization).
   * - Skips initialization if no servers are configured.
   */
  async ensureInitialized(): Promise<void> {
    // Already ready
    if (this.manager?.isInitialized()) return;

    // No servers configured
    if (Object.keys(this.servers).length === 0) return;

    // Another caller is already initializing — join their promise
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = this._doInitialize();
    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  /**
   * Internal: perform the actual initialization.
   */
  private async _doInitialize(): Promise<void> {
    this.isShutDown = false;

    log().info('Creating project-level MCP manager', {
      cwd: this.cwd,
      serverCount: Object.keys(this.servers).length,
    });

    const mgr = new McpConnectionManager();
    await mgr.initialize(this.servers);
    this.manager = mgr;
    this.cachedTools = null; // Invalidate cache so getTools() re-discovers
  }

  // --------------------------------------------------------------------------
  // Tool access (with caching)
  // --------------------------------------------------------------------------

  /**
   * Get all MCP tools as ToolDefinition[].
   *
   * - Calls ensureInitialized() if needed (lazy).
   * - Caches the tool list; subsequent calls return the cached array.
   * - Returns empty array if no servers are configured.
   */
  async getTools(): Promise<ToolDefinition[]> {
    if (Object.keys(this.servers).length === 0) return [];

    await this.ensureInitialized();

    if (this.cachedTools) return this.cachedTools;

    if (this.manager) {
      this.cachedTools = this.manager.listAllTools();
      return this.cachedTools;
    }

    return [];
  }

  /**
   * Get the underlying McpConnectionManager (for callTool, etc.).
   * Returns null if not initialized.
   */
  getConnectionManager(): McpConnectionManager | null {
    return this.manager;
  }

  // --------------------------------------------------------------------------
  // Config change detection
  // --------------------------------------------------------------------------

  /**
   * Update the server configuration if it has changed.
   * Called by getMcpProjectManager() on every access.
   *
   * If the new config fingerprint differs from the current one, the manager
   * will be replaced on the next getTools() call.
   */
  updateServersIfChanged(servers: Record<string, McpServerConfig>): void {
    const newFingerprint = computeConfigFingerprint(servers);

    if (newFingerprint === this.configFingerprint) {
      // No change
      return;
    }

    log().info('MCP config changed, will re-initialize on next getTools()', {
      cwd: this.cwd,
      oldFingerprint: this.configFingerprint.substring(0, 50),
      newFingerprint: newFingerprint.substring(0, 50),
    });

    // Mark for re-initialization
    this._invalidateManager();
    this.servers = { ...servers };
    this.configFingerprint = newFingerprint;
  }

  /**
   * Merge additional servers (e.g., from plugins).
   * If fingerprint changed, triggers re-initialization.
   *
   * @returns The updated tool list.
   */
  async mergeServers(
    additionalServers: Record<string, McpServerConfig>,
  ): Promise<ToolDefinition[]> {
    const merged = { ...this.servers, ...additionalServers };
    const newFingerprint = computeConfigFingerprint(merged);

    if (newFingerprint === this.configFingerprint) {
      // No change — return cached tools
      return this.getTools();
    }

    log().info('MCP config changed via mergeServers, re-initializing', {
      cwd: this.cwd,
      addedServers: Object.keys(additionalServers).length,
    });

    // Invalidate and update
    this._invalidateManager();
    this.servers = merged;
    this.configFingerprint = newFingerprint;

    // Re-initialize and return new tools
    return this.getTools();
  }

  /**
   * Internal: invalidate the current manager (fire-and-forget shutdown).
   */
  private _invalidateManager(): void {
    if (this.manager) {
      this.manager.shutdown().catch((err) => {
        log().warn('Old MCP manager shutdown error during invalidation (non-fatal)', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }

    this.manager = null;
    this.cachedTools = null;
    this.isShutDown = false;
  }

  // --------------------------------------------------------------------------
  // Replace-on-error (Codex/OpenCode pattern)
  // --------------------------------------------------------------------------

  /**
   * Replace the current manager with a fresh one.
   *
   * Used when a connection error is detected at tool-call time.
   * The old manager is shut down (fire-and-forget) and a new one is created.
   */
  async replace(): Promise<void> {
    const oldManager = this.manager;
    this.manager = null;
    this.cachedTools = null;

    // Fire-and-forget cleanup of old manager
    if (oldManager) {
      log().info('Replacing MCP project manager (shutting down old)', { cwd: this.cwd });
      oldManager.shutdown().catch((err) => {
        log().warn('Old MCP manager shutdown error during replace (non-fatal)', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }

    // Create fresh manager
    await this.ensureInitialized();
  }

  // --------------------------------------------------------------------------
  // Status
  // --------------------------------------------------------------------------

  /**
   * Check if the manager is initialized and has active connections.
   */
  isReady(): boolean {
    return this.manager?.isInitialized() === true && !this.isShutDown;
  }

  /**
   * Get the cwd this manager is associated with.
   */
  getCwd(): string {
    return this.cwd;
  }

  // --------------------------------------------------------------------------
  // Shutdown
  // --------------------------------------------------------------------------

  /**
   * Shut down all connections. Called on process exit.
   *
   * Safe to call multiple times (idempotent).
   * Safe to call without prior initialization (no-op).
   */
  async shutdown(): Promise<void> {
    if (this.isShutDown) return;
    this.isShutDown = true;

    if (this.manager) {
      log().info('Shutting down project-level MCP manager', { cwd: this.cwd });
      try {
        await this.manager.shutdown();
      } catch (err) {
        log().warn('MCP project manager shutdown error (non-fatal)', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      this.manager = null;
    }

    this.cachedTools = null;
  }

  /**
   * Sync shutdown for process exit handler.
   * Best-effort — can't truly await in sync context.
   */
  shutdownSync(): void {
    if (this.isShutDown) return;
    this.isShutDown = true;

    if (this.manager) {
      // Fire and forget — we can't await in sync context
      this.manager.shutdown().catch(() => {});
      this.manager = null;
    }
    this.cachedTools = null;
  }
}

// ============================================================================
// Process exit handlers
// ============================================================================

// Only register handlers in non-test environment
if (process.env.NODE_ENV !== 'test') {
  process.on('SIGINT', () => {
    shutdownAllMcpManagers().finally(() => process.exit(0));
  });

  process.on('SIGTERM', () => {
    shutdownAllMcpManagers().finally(() => process.exit(0));
  });

  // Note: 'exit' event is synchronous, can't await. Use shutdownSync.
  process.on('exit', () => {
    for (const manager of projectCache.values()) {
      manager.shutdownSync();
    }
  });
}
