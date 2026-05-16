/**
 * Bootstrap module -- single source of truth for agent-core initialization.
 *
 * Consolidates the startup sequence that was previously scattered across
 * chat.ts and start-server.ts into a deterministic, testable pipeline:
 *
 *   1. Create logger in buffer mode (captures early logs, no config yet)
 *   2. Load .env into process.env (built-in parser, zero dependencies)
 *   3. Resolve config (resolveConfig() -- reads agent-core.json, substitutes {env:VAR})
 *   4. Finalize logger from config.logLevel and flush buffered entries
 *   5. Initialize LLM provider (ensureClientInitialized(config))
 *   6. Create agent with allTools and DEFAULT_INSTRUCTIONS
 *
 * Part of the three-layer architecture: Presentation / Infra / Runtime.
 * Entry points (chat.ts, start-server.ts) will call bootstrap() instead
 * of duplicating this logic.
 */

import dotenv from 'dotenv';
import { configureLogger, getLogger } from './logger';
import { resolveConfig } from './config';
import type { AgentCoreConfig } from './config';
import { ensureClientInitialized, getProviderConfig, getActiveModelDisplay } from './client';
import { createAgent, unregisterAgent } from './agent';
import type { Agent } from './agent';
import { allTools } from './tools';
import { ConversationSession } from './session';
import type { ContextRuntimeConfig } from './contextRuntime';

// ---------------------------------------------------------------------------
// Context Runtime Config Factory
// ---------------------------------------------------------------------------

/**
 * Build a ContextRuntimeConfig from the resolved application config.
 * Used by adapters when constructing RuntimeController.
 */
export function createContextRuntimeConfig(
  appConfig?: AgentCoreConfig | null,
): ContextRuntimeConfig {
  return {
    contextWindow: appConfig?.context?.contextWindow ?? 128000,
    reservedOutputTokens: appConfig?.context?.maxOutputTokens ?? 8000,
    warningRatio: 0.7,
    compactRatio: appConfig?.context?.compactThreshold ?? 0.85,
    blockingRatio: 0.95,
    pruneKeepTokens: appConfig?.context?.pruneKeepTokens ?? 40000,
    keepRecentCount: 4,
    circuitBreakerThreshold: 3,
  };
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const DEFAULT_AGENT_NAME = 'AgentCore';

export const DEFAULT_INSTRUCTIONS = `You are a helpful development assistant with access to local file system tools, shell command execution, search tools, and structured editing tools.

Available tools include:
- read_file / write_file / edit_file / delete_file
- list_dir / file_exists
- execute_command
- grep_search / search_files
- apply_patch / multi_edit_file
- update_plan
- web_fetch / web_search / view_image
- save_memory

When the user asks you to inspect code, edit files, or run commands, use the tools directly and explain your progress clearly.`;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface BootstrapOptions {
  /** Path to .env file, or false to skip .env loading entirely. */
  dotenvPath?: string | false;
  /** Override CWD for config resolution. */
  cwd?: string;
  /** Override agent name (default: 'AgentCore'). */
  agentName?: string;
  /** Override agent instructions. */
  instructions?: string;
  /** Initial console log level (before config is loaded). */
  initialConsoleLevel?: 'debug' | 'info' | 'warn' | 'error' | 'silent';
}

export interface BootstrapResult {
  config: AgentCoreConfig;
  agent: Agent;
  modelDisplay: string | null;
}

// ---------------------------------------------------------------------------
// Lazy logger accessor
// ---------------------------------------------------------------------------

function log() { return getLogger(); }

// ---------------------------------------------------------------------------
// bootstrap()
// ---------------------------------------------------------------------------

/**
 * Initialize agent-core in a deterministic sequence.
 *
 * This is the **single entry point** for all initialization. Both the
 * interactive CLI and the HTTP server should call this once at startup.
 *
 * @param options - Optional overrides for paths, names, and log levels.
 * @returns The resolved config, created agent, and model display string.
 */
export async function bootstrap(options?: BootstrapOptions): Promise<BootstrapResult> {
  const opts = options ?? {};

  // ------------------------------------------------------------------
  // Step 1: Create logger in buffer mode
  // ------------------------------------------------------------------
  const logger = configureLogger({
    level: (process.env.LOG_LEVEL as 'debug' | 'info' | 'warn' | 'error') || 'info',
    consoleLevel: opts.initialConsoleLevel ?? 'silent',
  });
  logger.enableBuffer();

  // ------------------------------------------------------------------
  // Step 2: Load .env into process.env
  // ------------------------------------------------------------------
  if (opts.dotenvPath !== false) {
    const result = dotenv.config(
      typeof opts.dotenvPath === 'string' ? { path: opts.dotenvPath } : undefined,
    );
    if (result.error) {
      log().debug('.env not loaded', { error: String(result.error) });
    } else {
      log().debug('.env loaded');
    }
  }

  // ------------------------------------------------------------------
  // Step 3: Resolve config
  // ------------------------------------------------------------------
  const config = await resolveConfig(
    opts.cwd ? { cwd: opts.cwd } : undefined,
  );

  log().info('Configuration loaded', {
    provider: config.provider,
    model: config.model,
    logLevel: config.logLevel,
  });

  // ------------------------------------------------------------------
  // Step 4: Finalize logger and flush buffer
  // ------------------------------------------------------------------
  logger.reconfigure({
    level: config.logLevel || (process.env.LOG_LEVEL as 'debug' | 'info' | 'warn' | 'error') || 'info',
    consoleLevel: opts.initialConsoleLevel ?? 'silent',
  });

  // ------------------------------------------------------------------
  // Step 5: Initialize LLM provider
  // ------------------------------------------------------------------
  ensureClientInitialized(config);

  // ------------------------------------------------------------------
  // Step 6: Create agent with allTools and DEFAULT_INSTRUCTIONS
  // ------------------------------------------------------------------
  const agentName = opts.agentName ?? DEFAULT_AGENT_NAME;
  const instructions = opts.instructions ?? DEFAULT_INSTRUCTIONS;
  const providerConfig = getProviderConfig();

  // Ensure we get a fresh agent (in case a stale one is cached)
  unregisterAgent(agentName);

  const agent = createAgent({
    name: agentName,
    instructions,
    model: providerConfig.model,
    tools: allTools,
  });

  const modelDisplay = getActiveModelDisplay();

  log().info('Bootstrap complete', {
    agent: agentName,
    model: providerConfig.model,
    modelDisplay,
    toolCount: allTools.length,
  });

  return { config, agent, modelDisplay };
}

// ---------------------------------------------------------------------------
// Session helpers
// ---------------------------------------------------------------------------

/**
 * Create a new ConversationSession for the currently active provider model.
 */
export function createSession(): ConversationSession {
  const config = getProviderConfig();
  return new ConversationSession({
    model: config.model,
  });
}

/**
 * Resume a session from disk by its ID.
 *
 * @param id - The session ID (e.g. "session_1234567890_1")
 * @returns The restored session, or null if loading fails.
 */
export async function resumeSession(id: string): Promise<ConversationSession | null> {
  try {
    return await ConversationSession.loadFromDisk(id);
  } catch {
    return null;
  }
}

/**
 * Resume the most recently saved session.
 *
 * @returns The most recent session, or null if none exist or loading fails.
 */
export async function resumeLastSession(): Promise<ConversationSession | null> {
  try {
    const sessions = await ConversationSession.listSessions();
    if (sessions.length === 0) return null;
    return await ConversationSession.loadFromDisk(sessions[0].id);
  } catch {
    return null;
  }
}
