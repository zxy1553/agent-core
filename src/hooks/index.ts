/**
 * Hooks Module -- Feature 72 (Standalone Hooks Configuration)
 *
 * Public API for the hooks system.
 */

export {
  // Types and schemas
  HOOK_EVENTS,
  type HookEvent,
  HookCommandSchema,
  type HookCommand,
  HookDefinitionSchema,
  type HookDefinition,
  HooksSchema,
  type HooksConfig,
  HooksConfigSchema,
  type HooksSystemConfig,
  type HookInput,
  type ToolHookInput,
  type TurnHookInput,
  type SessionHookInput,
  type HookOutput,
  matchesPattern,
} from './types';

export {
  executeHookCommand,
  type HookExecutionResult,
} from './executor';

export {
  createConfigHooks,
  type ConfigHooksOptions,
} from './configHooks';
