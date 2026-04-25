/**
 * Configuration System -- Feature 7 + Feature 71 (config separation)
 *
 * Multi-file JSON config with Zod schema validation, {env:VAR} variable
 * substitution, layered merge, env var overrides, and runtime overrides.
 *
 * Load order (lowest to highest priority):
 *   1. Default values (hardcoded)
 *   2. Home dir config (~/.agent-core/config.json)
 *   2.5. Home dir MCP config (~/.agent-core/mcp.json)
 *   3. CWD config (./agent-core.json)
 *   3.5. CWD MCP config (./mcp.json)
 *   4. AGENT_CORE_* environment variables
 *   5. Runtime overrides (passed programmatically)
 *
 * Config separation (Feature 71):
 *   - agent-core.json: runtime behavior (model, tools, context, logLevel)
 *   - mcp.json: MCP server definitions (may contain tokens)
 *   - ~/.agent-core/config.json: user-global settings (providers, apiKeys)
 *   - ~/.agent-core/mcp.json: user-global MCP servers
 *
 * Reference: Claude Code .mcp.json + settings.json separation,
 *            OpenCode model -- JSON + Zod + {env:} substitution.
 */
import { z } from 'zod';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { getLogger } from './logger';
import { PermissionRuleSchema } from './permissions';
import { McpServerConfigSchema } from './mcp/types';
import { AgentDefinitionSchema } from './agents';
import { HooksSchema, HooksConfigSchema } from './hooks/types';

function log() { return getLogger(); }

function parseBooleanEnv(value: string): boolean | undefined {
  const normalized = value.trim().toLowerCase();

  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;

  return undefined;
}

// ============================================================================
// Schema
// ============================================================================

const ModelConfigSchema = z.object({
  /** Human-readable display name (e.g. "Claude Opus 4.6") */
  name: z.string(),
  /** Context window size in tokens (e.g. 200_000) */
  contextWindow: z.number().positive().optional(),
  /** Maximum output tokens the model can generate (optional) */
  maxOutputTokens: z.number().positive().optional(),
});

export type ModelConfig = z.infer<typeof ModelConfigSchema>;

const ProviderConfigSchema = z.object({
  apiKey: z.string().optional(),
  baseURL: z.string().optional(),
  /** Default model for this provider */
  model: z.string().optional(),
  /** Human-readable label shown in the model picker, e.g. "Venus" */
  displayLabel: z.string().optional(),
  /** Available models on this provider: { modelSlug: ModelConfig } */
  models: z.record(z.string(), ModelConfigSchema).optional(),
});

export const ConfigSchema = z.object({
  // Active provider name (e.g. "venus", "timi")
  provider: z.string().optional(),

  // Per-provider settings
  providers: z.record(z.string(), ProviderConfigSchema.optional()).optional(),

  // Model override (takes priority over provider's default model)
  model: z.string().optional(),

  // Tool policies
  tools: z.object({
    approval: z.enum(['always', 'auto', 'never']).optional(),
    exclude: z.array(z.string()).optional(),
    rules: z.array(PermissionRuleSchema).optional(),
  }).optional(),

  // MCP servers (stdio + streamable HTTP)
  // NOTE (Feature 71): Prefer defining MCP servers in a separate mcp.json file.
  // This field is still supported for backward compatibility.
  mcpServers: z.record(z.string(), McpServerConfigSchema).optional(),

  // Context management
  context: z.object({
    maxTokens: z.number().optional(),
    compactThreshold: z.number().min(0).max(1).optional(),
    /** Override the built-in model context window (tokens). Takes priority over the model registry. */
    contextWindow: z.number().positive().optional(),
    /** Override the model's max output tokens (optional, for future use). */
    maxOutputTokens: z.number().positive().optional(),
    /** Token budget for recent messages protected from pruning (default: 40000). */
    pruneKeepTokens: z.number().int().min(0).optional(),
  }).optional(),

  // Retry / error recovery settings
  retry: z.object({
    /** Total attempts (including first). Default: 3. Range: 1-10. */
    maxAttempts: z.number().int().min(1).max(10).optional(),
    /** Base delay in ms before first retry. Default: 1000. */
    initialDelayMs: z.number().int().min(0).optional(),
    /** Maximum delay cap in ms. Default: 30000. */
    maxDelayMs: z.number().int().min(0).optional(),
  }).optional(),

  // Model fallback (Feature 50)
  fallback: z.object({
    /** Enable/disable fallback system. Default: true. */
    enabled: z.boolean().optional(),
    /** Ordered list of fallback models. First is primary, rest are fallbacks. */
    chain: z.array(z.object({
      /** Model identifier (e.g., "claude-3-5-sonnet", "gpt-4o") */
      model: z.string(),
      /** Whether this is a last-resort fallback (used even if marked terminal) */
      isLastResort: z.boolean().optional(),
    })).optional(),
    /** Emit model_fallback event to notify user. Default: true. */
    notifyUser: z.boolean().optional(),
    /** Auto-reset sticky_retry states on turn boundary. Default: true. */
    autoResetOnTurn: z.boolean().optional(),
  }).optional(),

  // Lint-after-edit (Feature 30)
  lint: z.object({
    /** Enable lint-after-edit. Default: false (opt-in). */
    enabled: z.boolean().optional(),
    /** Lint command to run (project-wide, no file arguments).
     *  Default: "npx tsc --noEmit" */
    command: z.string().optional(),
    /** Working directory for the lint command. Default: process.cwd() */
    cwd: z.string().optional(),
    /** Timeout in ms for lint command execution. Default: 30000 (30s) */
    timeout: z.number().int().positive().optional(),
  }).optional(),

  // Formatter Integration (Feature 53)
  formatter: z.object({
    /** Enable format-after-edit. Default: true. */
    enabled: z.boolean().optional(),
    /** Timeout in ms for formatter command execution. Default: 10000 (10s) */
    timeout: z.number().int().positive().optional(),
    /** Custom formatter definitions. Key is formatter name. */
    custom: z.record(z.string(), z.object({
      /** File extensions this formatter handles (e.g., [".ts", ".tsx"]) */
      extensions: z.array(z.string()),
      /** Command to run. Use $FILE as placeholder for file path. */
      command: z.array(z.string()),
      /** Environment variables to set when running the formatter */
      environment: z.record(z.string(), z.string()).optional(),
      /** Force enable this formatter (skip auto-detection) */
      force: z.boolean().optional(),
    })).optional(),
    /** Disable specific built-in formatters by name */
    disabled: z.array(z.string()).optional(),
  }).optional(),

  // Custom instructions injected into system prompt
  instructions: z.string().optional(),

  // Project instructions max byte budget (0 = disable, default: 32768)
  projectDocMaxBytes: z.number().int().min(0).optional(),

  // Skills / Custom Prompts (Feature 16)
  skills: z.object({
    /** Enable/disable skill discovery. Default: true. */
    enabled: z.boolean().optional(),
    /** Additional skill directories beyond standard tiers. */
    directories: z.array(z.string()).optional(),
  }).optional(),

  // Plugins / Extensions (Feature 48)
  plugins: z.object({
    /** Enable/disable plugin system. Default: true. */
    enabled: z.boolean().optional(),
    /** npm packages to load as plugins. */
    packages: z.array(z.string()).optional(),
    /** Per-plugin settings. Key is plugin name. */
    settings: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
    /** Additional plugin directories. */
    directories: z.array(z.string()).optional(),
  }).optional(),

  // Logging level
  logLevel: z.enum(['debug', 'info', 'warn', 'error']).optional(),

  // Collaboration mode (Feature 47)
  mode: z.enum(['plan', 'code', 'execute']).optional(),

  // Checkpointing (Feature 37)
  checkpointing: z.object({
    /** Enable/disable automatic checkpointing before file-modifying tools. Default: false. */
    enabled: z.boolean().optional(),
    /** Maximum number of checkpoints per session. Default: 50. */
    maxCheckpoints: z.number().int().min(1).optional(),
  }).optional(),

  // Sub-Agent / Multi-Agent System (Feature 18)
  subAgents: z.object({
    /** Enable/disable sub-agent spawning tools. Default: false (opt-in). */
    enabled: z.boolean().optional(),
    /** Maximum nesting depth for sub-agent spawning. Default: 1. */
    maxDepth: z.number().int().min(1).max(10).optional(),
    /** Maximum number of concurrent sub-agents per parent. Default: 5. */
    maxConcurrent: z.number().int().min(1).max(20).optional(),
  }).optional(),

  // Telemetry / Observability (Feature 39)
  telemetry: z.object({
    /** Enable/disable telemetry. Default: false (opt-in). */
    enabled: z.boolean().optional(),
    /** Service name for OTLP resource. Default: 'agent-core'. */
    serviceName: z.string().optional(),
    /** OTLP endpoint URL (e.g. 'http://localhost:4318/v1/traces'). If omitted, uses in-memory exporter. */
    otlpEndpoint: z.string().optional(),
    /** OTLP protocol. Default: 'http'. */
    otlpProtocol: z.enum(['grpc', 'http']).optional(),
    /** Custom resource attributes. */
    attributes: z.record(z.string(), z.string()).optional(),
    /** Export interval in ms. Default: 5000. */
    exportInterval: z.number().int().positive().optional(),
    /** Include prompt/tool previews in spans. Default: false. */
    includeSensitiveData: z.boolean().optional(),
    /** Flush pending spans before shutdown. Default: true. */
    flushOnShutdown: z.boolean().optional(),
  }).optional(),

  // Repository Map (Feature 17)
  repoMap: z.object({
    /** Enable/disable repo map generation. Default: true. */
    enabled: z.boolean().optional(),
    /** Maximum tokens for the rendered map. Default: 2048. */
    maxTokens: z.number().int().positive().optional(),
    /** Maximum files to scan. Default: 5000. */
    maxFiles: z.number().int().positive().optional(),
    /** Glob patterns for files to include. */
    include: z.array(z.string()).optional(),
    /** Glob patterns for files to exclude. */
    exclude: z.array(z.string()).optional(),
    /** Display mode: 'signature' or 'name-only'. Default: 'signature'. */
    displayMode: z.enum(['signature', 'name-only']).optional(),
    /** Group output by directory. Default: true. */
    groupByDirectory: z.boolean().optional(),
  }).optional(),

  // Dynamic Tool Selection (Feature 64)
  toolSelector: z.object({
    /** Enable dynamic tool selection based on intent. Default: false (backward compat). */
    enabled: z.boolean().optional(),
    /** Maximum tools to send per API request. Default: 100. */
    maxToolsPerRequest: z.number().int().min(10).max(128).optional(),
    /** Tool categories to always include. */
    alwaysIncludeCategories: z.array(z.string()).optional(),
    /** Tool categories to exclude. */
    excludeCategories: z.array(z.string()).optional(),
    /** Specific tool names to always include. */
    alwaysIncludeTools: z.array(z.string()).optional(),
    /** Maximum MCP tools per request. Default: 50. */
    maxMcpTools: z.number().int().min(0).optional(),
    /** Maximum plugin tools per request. Default: 30. */
    maxPluginTools: z.number().int().min(0).optional(),
    /** Enable meta-tool for LLM to request more tools. Default: true when enabled. */
    enableMetaTool: z.boolean().optional(),
    /** Compress MCP/plugin tool descriptions to reduce token cost. Default: auto (when >80 tools). */
    compressDescriptions: z.boolean().optional(),
  }).optional(),

  // Standalone Hooks Configuration (Feature 72)
  // Hooks are a first-class citizen -- no plugin required.
  // Reference: Claude Code settings.json hooks, Gemini CLI settings.json hooks.
  hooksConfig: HooksConfigSchema,
  hooks: HooksSchema,

  // Named Agent Definitions (Feature 69)
  // NOTE (Feature 71): Prefer defining agents as markdown files in
  // .agent-core/agents/ (project) or ~/.agent-core/agents/ (user).
  // This field is still supported for backward compatibility.
  agents: z.record(z.string(), AgentDefinitionSchema).optional(),

  // Default agent name (Feature 69)
  defaultAgent: z.string().optional(),

  // Daemon / Scheduled Tasks (Feature 70)
  daemon: z.object({
    enabled: z.boolean().default(false),
    tasks: z.array(z.object({
      name: z.string(),
      description: z.string().optional(),
      agent: z.string().optional(),
      prompt: z.string(),
      trigger: z.discriminatedUnion('type', [
        z.object({ type: z.literal('cron'), expression: z.string(), timezone: z.string().optional() }),
        z.object({ type: z.literal('interval'), intervalMs: z.number().int().min(10000) }),
      ]),
      cwd: z.string().optional(),
      enabled: z.boolean().optional(),
      timeoutMinutes: z.number().positive().optional(),
      maxConcurrent: z.number().int().min(1).optional(),
      onFailure: z.enum(['log', 'retry']).optional(),
      maxRetries: z.number().int().min(0).optional(),
    })).default([]),
  }).optional(),
}).strict();

export type AgentCoreConfig = z.infer<typeof ConfigSchema>;

// ============================================================================
// Defaults
// ============================================================================

export const DEFAULT_CONFIG: AgentCoreConfig = {};

// ============================================================================
// Config file names and paths
// ============================================================================

const CWD_CONFIG_FILENAME = 'agent-core.json';
const HOME_CONFIG_DIR = '.agent-core';
const HOME_CONFIG_FILENAME = 'config.json';

/**
 * Standalone MCP server config file (Feature 71).
 * Loaded from two locations (home + CWD), both take precedence over
 * mcpServers defined inside agent-core.json / config.json.
 *
 * Priority: home mcp.json < CWD mcp.json (CWD wins for same-named servers).
 *
 * Format: { "mcpServers": { ... } }
 *
 * Reference: Claude Code uses .mcp.json at project + user scope.
 */
export const MCP_CONFIG_FILENAME = 'mcp.json';

// ============================================================================
// Variable substitution
// ============================================================================

/**
 * Replace `{env:VAR_NAME}` tokens in a string with the corresponding
 * environment variable value. Unset variables become empty string.
 */
export function substituteEnvVars(text: string): string {
  return text.replace(/\{env:([^}]+)\}/g, (_, varName: string) => {
    return process.env[varName] || '';
  });
}

/**
 * Recursively walk a parsed JSON object and substitute {env:} tokens
 * in all string values.
 */
function substituteDeep(obj: unknown): unknown {
  if (typeof obj === 'string') {
    return substituteEnvVars(obj);
  }
  if (Array.isArray(obj)) {
    return obj.map(substituteDeep);
  }
  if (obj !== null && typeof obj === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      result[key] = substituteDeep(value);
    }
    return result;
  }
  return obj;
}

// ============================================================================
// File reading
// ============================================================================

/**
 * Zod schema for the standalone mcp.json file (Feature 71).
 * Only allows the mcpServers key.
 */
const McpFileSchema = z.object({
  mcpServers: z.record(z.string(), McpServerConfigSchema).optional(),
}).strict();

/**
 * Read and parse a JSON config file. Returns null if the file does not exist.
 * Throws on malformed JSON.
 */
function readConfigFile(filePath: string): Record<string, unknown> | null {
  if (!fs.existsSync(filePath)) {
    return null;
  }

  const raw = fs.readFileSync(filePath, 'utf-8');

  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const wrapped = new Error(
      `Failed to parse config file "${filePath}": ${message}`,
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (wrapped as any).cause = err;
    throw wrapped;
  }
}

// ============================================================================
// Deep merge
// ============================================================================

/**
 * Deep merge two plain objects. `b` values override `a` values.
 * Arrays are replaced, not concatenated.
 */
function deepMerge(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...a };

  for (const key of Object.keys(b)) {
    const aVal = a[key];
    const bVal = b[key];

    if (
      bVal !== null &&
      typeof bVal === 'object' &&
      !Array.isArray(bVal) &&
      aVal !== null &&
      typeof aVal === 'object' &&
      !Array.isArray(aVal)
    ) {
      result[key] = deepMerge(
        aVal as Record<string, unknown>,
        bVal as Record<string, unknown>,
      );
    } else {
      result[key] = bVal;
    }
  }

  return result;
}

// ============================================================================
// Env var overrides
// ============================================================================

/**
 * Apply AGENT_CORE_* environment variable overrides to a config object.
 */
function applyEnvOverrides(config: Record<string, unknown>): Record<string, unknown> {
  const result = { ...config };

  if (process.env.AGENT_CORE_MODEL) {
    result.model = process.env.AGENT_CORE_MODEL;
  }

  if (process.env.AGENT_CORE_PROVIDER) {
    result.provider = process.env.AGENT_CORE_PROVIDER;
  }

  if (process.env.AGENT_CORE_APPROVAL) {
    const tools = (result.tools as Record<string, unknown>) || {};
    result.tools = { ...tools, approval: process.env.AGENT_CORE_APPROVAL };
  }

  if (process.env.AGENT_CORE_LOG_LEVEL) {
    result.logLevel = process.env.AGENT_CORE_LOG_LEVEL;
  }

  if (process.env.AGENT_CORE_MODE) {
    result.mode = process.env.AGENT_CORE_MODE;
  }

  const currentTelemetry = (): Record<string, unknown> =>
    (result.telemetry as Record<string, unknown> | undefined) || {};

  const telemetryEnabled = process.env.AGENT_CORE_TELEMETRY_ENABLED
    ? parseBooleanEnv(process.env.AGENT_CORE_TELEMETRY_ENABLED)
    : undefined;
  if (telemetryEnabled !== undefined) {
    result.telemetry = { ...currentTelemetry(), enabled: telemetryEnabled };
  }

  if (process.env.AGENT_CORE_OTLP_ENDPOINT) {
    result.telemetry = {
      ...currentTelemetry(),
      otlpEndpoint: process.env.AGENT_CORE_OTLP_ENDPOINT,
    };
  }

  if (process.env.AGENT_CORE_OTLP_PROTOCOL) {
    result.telemetry = {
      ...currentTelemetry(),
      otlpProtocol: process.env.AGENT_CORE_OTLP_PROTOCOL,
    };
  }

  const includeSensitiveData = process.env.AGENT_CORE_TELEMETRY_INCLUDE_SENSITIVE
    ? parseBooleanEnv(process.env.AGENT_CORE_TELEMETRY_INCLUDE_SENSITIVE)
    : undefined;
  if (includeSensitiveData !== undefined) {
    result.telemetry = {
      ...currentTelemetry(),
      includeSensitiveData,
    };
  }

  const disableTracing = process.env.AGENT_CORE_DISABLE_TRACING
    ? parseBooleanEnv(process.env.AGENT_CORE_DISABLE_TRACING)
    : undefined;
  if (disableTracing === true) {
    result.telemetry = {
      ...currentTelemetry(),
      enabled: false,
    };
  }

  return result;
}

// ============================================================================
// Load options
// ============================================================================

export interface LoadConfigOptions {
  /** Override CWD (default: process.cwd()) */
  cwd?: string;
  /** Override home dir (default: os.homedir()) */
  homeDir?: string;
  /** Runtime overrides (highest priority) */
  overrides?: Partial<AgentCoreConfig>;
}

// ============================================================================
// loadConfig -- the main entry point
// ============================================================================

/**
 * Load the configuration from all sources and merge them.
 *
 * Priority (lowest to highest):
 *   1. DEFAULT_CONFIG
 *   2. Home dir config (~/.agent-core/config.json)
 *   2.5. Home dir MCP config (~/.agent-core/mcp.json)
 *   3. CWD config (./agent-core.json)
 *   3.5. CWD MCP config (./mcp.json)
 *   4. AGENT_CORE_* env var overrides
 *   5. Runtime overrides
 *
 * All string values undergo {env:VAR} substitution after file loading
 * but before schema validation.
 */
export async function loadConfig(
  options?: LoadConfigOptions,
): Promise<AgentCoreConfig> {
  const cwd = options?.cwd ?? process.cwd();
  const homeDir = options?.homeDir ?? os.homedir();
  const overrides = options?.overrides;

  // Layer 1: defaults
  let merged: Record<string, unknown> = { ...DEFAULT_CONFIG };

  // Layer 2: home dir config
  const homeConfigPath = path.join(homeDir, HOME_CONFIG_DIR, HOME_CONFIG_FILENAME);
  const homeRaw = readConfigFile(homeConfigPath);
  if (homeRaw) {
    log().debug(`Loaded home config from ${homeConfigPath}`);
    const homeSub = substituteDeep(homeRaw) as Record<string, unknown>;
    merged = deepMerge(merged, homeSub);
  }

  // Layer 2.5 (Feature 71): Home dir mcp.json -- user-global MCP servers.
  const homeMcpConfigPath = path.join(homeDir, HOME_CONFIG_DIR, MCP_CONFIG_FILENAME);
  const homeMcpRaw = readConfigFile(homeMcpConfigPath);
  if (homeMcpRaw) {
    const homeMcpSub = substituteDeep(homeMcpRaw) as Record<string, unknown>;
    const homeMcpParsed = McpFileSchema.safeParse(homeMcpSub);
    if (homeMcpParsed.success) {
      if (homeMcpParsed.data.mcpServers) {
        const existingMcp = (merged.mcpServers as Record<string, unknown>) || {};
        merged.mcpServers = { ...existingMcp, ...homeMcpParsed.data.mcpServers };
        log().debug(`Loaded home MCP config from ${homeMcpConfigPath}`, {
          serverCount: Object.keys(homeMcpParsed.data.mcpServers).length,
        });
      }
    } else {
      const issues = homeMcpParsed.error.issues
        .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
        .join('\n');
      log().warn(`Invalid home mcp.json at ${homeMcpConfigPath} (ignored):\n${issues}`);
    }
  }

  // Layer 3: CWD config
  const cwdConfigPath = path.join(cwd, CWD_CONFIG_FILENAME);
  const cwdRaw = readConfigFile(cwdConfigPath);
  if (cwdRaw) {
    log().debug(`Loaded CWD config from ${cwdConfigPath}`);
    const cwdSub = substituteDeep(cwdRaw) as Record<string, unknown>;
    merged = deepMerge(merged, cwdSub);
  }

  // Layer 3.5 (Feature 71): CWD mcp.json -- project-level MCP servers.
  // mcpServers from CWD mcp.json override those from agent-core.json and home mcp.json.
  const mcpConfigPath = path.join(cwd, MCP_CONFIG_FILENAME);
  const mcpRaw = readConfigFile(mcpConfigPath);
  if (mcpRaw) {
    const mcpSub = substituteDeep(mcpRaw) as Record<string, unknown>;
    // Validate mcp.json structure
    const mcpParsed = McpFileSchema.safeParse(mcpSub);
    if (mcpParsed.success) {
      if (mcpParsed.data.mcpServers) {
        // Merge MCP servers: mcp.json servers override same-named servers from agent-core.json
        const existingMcp = (merged.mcpServers as Record<string, unknown>) || {};
        merged.mcpServers = { ...existingMcp, ...mcpParsed.data.mcpServers };
        log().debug(`Loaded MCP config from ${mcpConfigPath}`, {
          serverCount: Object.keys(mcpParsed.data.mcpServers).length,
        });
      }
    } else {
      const issues = mcpParsed.error.issues
        .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
        .join('\n');
      log().warn(`Invalid mcp.json (ignored):\n${issues}`);
    }
  }

  // Layer 4: AGENT_CORE_* env var overrides
  merged = applyEnvOverrides(merged);

  // Layer 5: runtime overrides
  if (overrides) {
    merged = deepMerge(merged, overrides as Record<string, unknown>);
  }

  // Validate with Zod
  const parsed = ConfigSchema.safeParse(merged);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(
      `Invalid configuration:\n${issues}`,
    );
  }

  return parsed.data;
}

// ============================================================================
// Singleton management
// ============================================================================

let _config: AgentCoreConfig | null = null;

/**
 * Initialize the global config singleton.
 * Typically called once at application startup.
 */
export async function resolveConfig(
  options?: LoadConfigOptions,
): Promise<AgentCoreConfig> {
  _config = await loadConfig(options);
  return _config;
}

/**
 * Get the current config singleton.
 *
 * @deprecated Prefer receiving config via bootstrap() result or explicit
 * parameter passing. This global accessor will be removed in a future version.
 * Existing usage in plugins and tests is still supported.
 *
 * @throws Error if resolveConfig() has not been called.
 */
export function getConfig(): AgentCoreConfig {
  if (_config === null) {
    throw new Error(
      'Configuration not loaded. Call resolveConfig() first.',
    );
  }
  return _config;
}

/**
 * Reset the config singleton (for testing).
 */
export function resetConfig(): void {
  _config = null;
}
