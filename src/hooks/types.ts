/**
 * Hooks Types -- Feature 72 (Standalone Hooks Configuration)
 *
 * Defines the schema and types for declarative hook configuration.
 * Hooks are a first-class citizen in the config system, independent
 * of the plugin system.
 *
 * Reference: Claude Code HooksSchema, Gemini CLI HookDefinition.
 */

import { z } from 'zod';

// ============================================================================
// Hook Events
// ============================================================================

/**
 * Supported hook event names.
 * Aligned with the existing RunHooks interface in types.ts.
 */
export const HOOK_EVENTS = [
  'BeforeTurn',
  'AfterTurn',
  'BeforeTool',
  'AfterTool',
  'SessionStart',
  'RunComplete',
] as const;

export type HookEvent = typeof HOOK_EVENTS[number];

// ============================================================================
// Hook Configuration Schemas
// ============================================================================

/**
 * Individual hook command configuration.
 * Currently only "command" type is supported (shell command execution).
 * Future: "prompt" (LLM evaluation), "agent" (sub-agent verification).
 */
export const HookCommandSchema = z.object({
  /** Hook type. Currently only "command" is supported. */
  type: z.literal('command'),

  /** Shell command to execute. Receives JSON input via stdin. */
  command: z.string().min(1),

  /** Optional human-readable name for logging and debugging. */
  name: z.string().optional(),

  /** Optional description of what this hook does. */
  description: z.string().optional(),

  /** Timeout in milliseconds for hook execution. Default: 30000 (30s). */
  timeout: z.number().int().positive().optional(),

  /** Environment variables to set when running the command. */
  env: z.record(z.string(), z.string()).optional(),
});

export type HookCommand = z.infer<typeof HookCommandSchema>;

/**
 * Hook definition with matcher pattern and hook commands.
 * A matcher filters which events trigger the hooks (e.g., tool name for BeforeTool).
 */
export const HookDefinitionSchema = z.object({
  /**
   * Pattern to match against the event context.
   * - For tool events: matches tool name
   * - Exact match: "execute_command"
   * - Pipe-separated: "write_file|edit_file"
   * - Wildcard: "*" matches all
   * - Regex: "/^mcp_/" matches tools starting with mcp_
   * - Omitted: matches all (same as "*")
   */
  matcher: z.string().optional(),

  /** Whether hooks in this definition should run sequentially (default: false = parallel). */
  sequential: z.boolean().optional(),

  /** List of hooks to execute when the matcher matches. */
  hooks: z.array(HookCommandSchema),
});

export type HookDefinition = z.infer<typeof HookDefinitionSchema>;

/**
 * Top-level hooks configuration: event name -> array of hook definitions.
 */
export const HooksSchema = z.object({
  BeforeTurn: z.array(HookDefinitionSchema).optional(),
  AfterTurn: z.array(HookDefinitionSchema).optional(),
  BeforeTool: z.array(HookDefinitionSchema).optional(),
  AfterTool: z.array(HookDefinitionSchema).optional(),
  SessionStart: z.array(HookDefinitionSchema).optional(),
  RunComplete: z.array(HookDefinitionSchema).optional(),
}).strict().optional();

export type HooksConfig = Partial<Record<HookEvent, HookDefinition[]>>;

/**
 * Hooks system configuration (enable/disable, disabled commands).
 * Separate from the hook definitions themselves.
 */
export const HooksConfigSchema = z.object({
  /** Enable/disable the entire hooks system. Default: true. */
  enabled: z.boolean().optional(),

  /** List of hook commands to disable. Hooks matching these commands will not execute. */
  disabled: z.array(z.string()).optional(),

  /** Show notifications when hooks are executing. Default: true. */
  notifications: z.boolean().optional(),
}).optional();

export type HooksSystemConfig = z.infer<typeof HooksConfigSchema> & {};

// ============================================================================
// Hook Input/Output Protocol
// ============================================================================

/**
 * Base hook input -- common fields sent to all hook commands via stdin.
 */
export interface HookInput {
  session_id: string;
  hook_event_name: HookEvent;
  cwd: string;
  timestamp: string;
}

/**
 * BeforeTool / AfterTool hook input.
 */
export interface ToolHookInput extends HookInput {
  hook_event_name: 'BeforeTool' | 'AfterTool';
  tool_name: string;
  tool_input: Record<string, unknown>;
  /** Only present for AfterTool events. */
  tool_response?: string;
}

/**
 * Turn lifecycle hook input.
 */
export interface TurnHookInput extends HookInput {
  hook_event_name: 'BeforeTurn' | 'AfterTurn';
  turn_index: number;
  model: string;
}

/**
 * Session/Run lifecycle hook input.
 */
export interface SessionHookInput extends HookInput {
  hook_event_name: 'SessionStart' | 'RunComplete';
}

/**
 * Hook command output -- JSON returned on stdout.
 */
export interface HookOutput {
  /** Set to false to block/stop execution. Default: true. */
  continue?: boolean;

  /** Reason for blocking (shown when continue=false). */
  reason?: string;

  /** Message displayed to the user. */
  systemMessage?: string;

  /** Suppress stdout from being shown. Default: false. */
  suppressOutput?: boolean;

  /** Replacement result for AfterTool hooks. */
  transformedResult?: string;
}

// ============================================================================
// Matcher Utilities
// ============================================================================

/**
 * Test whether a value matches a hook matcher pattern.
 *
 * Supports:
 * - undefined / "*" -> matches everything
 * - "exact" -> exact string match
 * - "a|b|c" -> pipe-separated alternatives
 * - "/regex/" -> regex pattern
 */
export function matchesPattern(pattern: string | undefined, value: string): boolean {
  if (!pattern || pattern === '*') {
    return true;
  }

  // Regex pattern: /pattern/
  if (pattern.startsWith('/') && pattern.endsWith('/') && pattern.length > 2) {
    try {
      const regex = new RegExp(pattern.slice(1, -1));
      return regex.test(value);
    } catch {
      // Invalid regex -- fall through to exact match
      return pattern === value;
    }
  }

  // Pipe-separated alternatives
  if (pattern.includes('|')) {
    return pattern.split('|').some((alt) => alt.trim() === value);
  }

  // Exact match
  return pattern === value;
}
