/**
 * Config-Based Hooks -- Feature 72
 *
 * Converts declarative hook definitions from config into RunHooks
 * that can be merged with programmatic and plugin hooks.
 *
 * This is the bridge between the config system (JSON declarations)
 * and the runner's hook interface (TypeScript callbacks).
 *
 * Reference: Claude Code hooksConfigManager.ts, Gemini CLI hookRegistry.ts
 */

import { getLogger } from '../logger';
import type { RunHooks, TurnContext, TurnResult, AgentRunResult } from '../types';
import type {
  HooksConfig,
  HooksSystemConfig,
  HookDefinition,
  HookEvent,
  HookInput,
  ToolHookInput,
  TurnHookInput,
  SessionHookInput,
} from './types';
import { matchesPattern } from './types';
import { executeHookCommand } from './executor';

function log() { return getLogger().child('ConfigHooks'); }

/**
 * Options for creating config-based hooks.
 */
export interface ConfigHooksOptions {
  /** The hooks event definitions from config. */
  hooks: HooksConfig;

  /** The hooks system configuration (enabled, disabled list). */
  hooksConfig?: HooksSystemConfig;

  /** Working directory for hook commands. Default: process.cwd(). */
  cwd?: string;

  /** Session ID for hook input. */
  sessionId?: string;
}

/**
 * Create RunHooks from declarative config-based hook definitions.
 *
 * Returns undefined if hooks are disabled or no hooks are configured.
 */
export function createConfigHooks(options: ConfigHooksOptions): RunHooks | undefined {
  const { hooks, hooksConfig, cwd = process.cwd(), sessionId = '' } = options;

  // Check if hooks system is disabled
  if (hooksConfig?.enabled === false) {
    log().debug('Hooks system disabled via hooksConfig.enabled=false');
    return undefined;
  }

  // Check if there are any hooks defined
  const hasAnyHooks = Object.values(hooks).some(
    (defs) => defs && defs.length > 0,
  );
  if (!hasAnyHooks) {
    log().debug('No hooks configured');
    return undefined;
  }

  const disabledCommands = new Set(hooksConfig?.disabled ?? []);

  /**
   * Find matching hook definitions for an event and optional matcher value.
   */
  function findMatchingHooks(
    event: HookEvent,
    matchValue?: string,
  ): HookDefinition[] {
    const definitions = hooks[event];
    if (!definitions || definitions.length === 0) return [];

    return definitions.filter((def) => {
      if (matchValue === undefined) {
        // Non-tool events: all definitions match
        return true;
      }
      return matchesPattern(def.matcher, matchValue);
    });
  }

  /**
   * Execute all hooks for a given event, filtering disabled commands.
   */
  async function executeEventHooks(
    event: HookEvent,
    input: HookInput,
    matchValue?: string,
  ): Promise<{
    blocked: boolean;
    reason?: string;
    transformedResult?: string;
  }> {
    const matchingDefs = findMatchingHooks(event, matchValue);
    if (matchingDefs.length === 0) return { blocked: false };

    for (const def of matchingDefs) {
      const activeHooks = def.hooks.filter(
        (h) => !disabledCommands.has(h.command),
      );

      if (activeHooks.length === 0) continue;

      // Execute hooks (sequential by default for safety)
      const sequential = def.sequential !== false;

      if (sequential) {
        for (const hookCmd of activeHooks) {
          const result = await executeHookCommand(hookCmd, input, cwd);

          // Check for blocking
          if (result.output?.continue === false || result.exitCode === 2) {
            const reason = result.output?.reason
              ?? result.stderr
              ?? `Hook "${hookCmd.name ?? hookCmd.command}" blocked execution`;
            log().info('Hook blocked execution', {
              hook: hookCmd.name ?? hookCmd.command,
              event,
              reason,
            });
            return { blocked: true, reason };
          }

          // Check for result transformation (AfterTool)
          if (result.output?.transformedResult !== undefined) {
            return {
              blocked: false,
              transformedResult: result.output.transformedResult,
            };
          }
        }
      } else {
        // Parallel execution
        const results = await Promise.all(
          activeHooks.map((hookCmd) => executeHookCommand(hookCmd, input, cwd)),
        );

        for (const result of results) {
          if (result.output?.continue === false || result.exitCode === 2) {
            const hookCmd = activeHooks[results.indexOf(result)];
            const reason = result.output?.reason
              ?? result.stderr
              ?? `Hook "${hookCmd.name ?? hookCmd.command}" blocked execution`;
            log().info('Hook blocked execution', {
              hook: hookCmd.name ?? hookCmd.command,
              event,
              reason,
            });
            return { blocked: true, reason };
          }

          if (result.output?.transformedResult !== undefined) {
            return {
              blocked: false,
              transformedResult: result.output.transformedResult,
            };
          }
        }
      }
    }

    return { blocked: false };
  }

  /**
   * Build the base hook input with common fields.
   */
  function baseInput(event: HookEvent): HookInput {
    return {
      session_id: sessionId,
      hook_event_name: event,
      cwd,
      timestamp: new Date().toISOString(),
    };
  }

  // Build the RunHooks object
  const runHooks: RunHooks = {};

  // --- BeforeTurn ---
  if (hooks.BeforeTurn && hooks.BeforeTurn.length > 0) {
    runHooks.onBeforeTurn = async (ctx: TurnContext) => {
      const input: TurnHookInput = {
        ...baseInput('BeforeTurn'),
        hook_event_name: 'BeforeTurn' as const,
        turn_index: ctx.turnIndex,
        model: ctx.model,
      };
      await executeEventHooks('BeforeTurn', input);
    };
  }

  // --- AfterTurn ---
  if (hooks.AfterTurn && hooks.AfterTurn.length > 0) {
    runHooks.onAfterTurn = async (ctx: TurnContext, _result: TurnResult) => {
      const input: TurnHookInput = {
        ...baseInput('AfterTurn'),
        hook_event_name: 'AfterTurn' as const,
        turn_index: ctx.turnIndex,
        model: ctx.model,
      };
      await executeEventHooks('AfterTurn', input);
    };
  }

  // --- BeforeTool ---
  if (hooks.BeforeTool && hooks.BeforeTool.length > 0) {
    runHooks.onBeforeToolExec = async (
      toolName: string,
      args: Record<string, unknown>,
      _ctx: TurnContext,
    ): Promise<boolean> => {
      const input: ToolHookInput = {
        ...baseInput('BeforeTool'),
        hook_event_name: 'BeforeTool' as const,
        tool_name: toolName,
        tool_input: args,
      };
      const result = await executeEventHooks('BeforeTool', input, toolName);
      if (result.blocked) {
        log().info('BeforeTool hook blocked tool execution', {
          tool: toolName,
          reason: result.reason,
        });
        return false;
      }
      return true;
    };
  }

  // --- AfterTool ---
  if (hooks.AfterTool && hooks.AfterTool.length > 0) {
    runHooks.onAfterToolExec = async (
      toolName: string,
      args: Record<string, unknown>,
      result: string,
      _ctx: TurnContext,
    ): Promise<string | void> => {
      const input: ToolHookInput = {
        ...baseInput('AfterTool'),
        hook_event_name: 'AfterTool' as const,
        tool_name: toolName,
        tool_input: args,
        tool_response: result,
      };
      const hookResult = await executeEventHooks('AfterTool', input, toolName);
      if (hookResult.transformedResult !== undefined) {
        return hookResult.transformedResult;
      }
      return undefined;
    };
  }

  // --- RunComplete ---
  if (hooks.RunComplete && hooks.RunComplete.length > 0) {
    runHooks.onRunComplete = async (_result: AgentRunResult) => {
      const input: SessionHookInput = {
        ...baseInput('RunComplete'),
        hook_event_name: 'RunComplete' as const,
      };
      await executeEventHooks('RunComplete', input);
    };
  }

  log().info('Config-based hooks created', {
    events: Object.entries(hooks)
      .filter(([, defs]) => defs && defs.length > 0)
      .map(([event]) => event),
    disabledCount: disabledCommands.size,
  });

  return runHooks;
}
