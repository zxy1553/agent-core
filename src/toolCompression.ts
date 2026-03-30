/**
 * Tool Description Compression (Feature 67, Phase B)
 *
 * Reduces per-tool token cost so more tools fit within the API limit.
 *
 * Strategies:
 * 1. Truncate MCP/plugin tool descriptions to a configurable max length.
 * 2. Prune parameter descriptions when the parameter name is self-explanatory.
 * 3. Built-in tool descriptions are NOT compressed.
 */

import type { LLMToolDefinition } from './llm';
import { getLogger } from './logger';

const log = () => getLogger().child('ToolCompression');

// ============================================================================
// Constants
// ============================================================================

/** Default max characters for compressed descriptions. */
export const DEFAULT_MAX_DESC_CHARS = 200;

/**
 * Parameter names considered self-explanatory.
 * If the description essentially restates the parameter name, it is pruned.
 */
const SELF_EXPLANATORY_PATTERNS: Array<{ namePattern: RegExp; descPatterns: RegExp[] }> = [
  { namePattern: /^file_?path$/i, descPatterns: [/^(the )?file ?path/i, /^path (to|of) (the )?file/i] },
  { namePattern: /^dir(ectory)?_?path$/i, descPatterns: [/^(the )?dir(ectory)? ?path/i, /^path (to|of) (the )?dir/i] },
  { namePattern: /^url$/i, descPatterns: [/^(the )?url/i, /^(the )?web ?address/i] },
  { namePattern: /^query$/i, descPatterns: [/^(the )?(search )?query/i] },
  { namePattern: /^content$/i, descPatterns: [/^(the )?(file |text )?content/i] },
  { namePattern: /^command$/i, descPatterns: [/^(the )?(shell )?command/i] },
  { namePattern: /^pattern$/i, descPatterns: [/^(the )?(search |regex )?pattern/i] },
  { namePattern: /^timeout$/i, descPatterns: [/^(the )?timeout/i] },
  { namePattern: /^max_?results?$/i, descPatterns: [/^(the )?max(imum)? ?(number of )?results?/i] },
  { namePattern: /^output$/i, descPatterns: [/^(the )?output/i] },
  { namePattern: /^input$/i, descPatterns: [/^(the )?input/i] },
  { namePattern: /^name$/i, descPatterns: [/^(the )?name/i] },
  { namePattern: /^description$/i, descPatterns: [/^(the )?description/i] },
  { namePattern: /^text$/i, descPatterns: [/^(the )?text/i] },
  { namePattern: /^message$/i, descPatterns: [/^(the )?message/i] },
  { namePattern: /^format$/i, descPatterns: [/^(the )?(output )?format/i] },
];

// ============================================================================
// Functions
// ============================================================================

/**
 * Check if a parameter description is self-explanatory given the param name.
 * Returns true if the description should be pruned.
 */
export function isSelfExplanatoryParam(paramName: string, description: string): boolean {
  if (!description || description.length === 0) return false;

  for (const { namePattern, descPatterns } of SELF_EXPLANATORY_PATTERNS) {
    if (namePattern.test(paramName)) {
      for (const descPattern of descPatterns) {
        if (descPattern.test(description.trim())) {
          return true;
        }
      }
    }
  }

  // Generic heuristic: if description is just "The <param_name>" (normalized), prune it
  const normalized = paramName.replace(/[_-]/g, ' ').toLowerCase();
  const descLower = description.trim().toLowerCase();
  if (
    descLower === normalized ||
    descLower === `the ${normalized}` ||
    descLower === `a ${normalized}` ||
    descLower === `the ${normalized}.` ||
    descLower === `a ${normalized}.`
  ) {
    return true;
  }

  return false;
}

/**
 * Prune parameter descriptions from a JSON Schema properties object.
 * Only prunes descriptions that are self-explanatory.
 * Returns a new object if any changes were made, or the original otherwise.
 */
export function pruneParameterDescriptions(
  parameters: Record<string, unknown>,
): Record<string, unknown> {
  const properties = parameters.properties as Record<string, Record<string, unknown>> | undefined;
  if (!properties) return parameters;

  let changed = false;
  const newProperties: Record<string, Record<string, unknown>> = {};

  for (const [name, prop] of Object.entries(properties)) {
    if (typeof prop.description === 'string' && isSelfExplanatoryParam(name, prop.description)) {
      // Prune description
      const { description: _, ...rest } = prop;
      newProperties[name] = rest;
      changed = true;
    } else {
      newProperties[name] = prop;
    }
  }

  if (!changed) return parameters;

  return {
    ...parameters,
    properties: newProperties,
  };
}

/**
 * Compress a single tool definition.
 *
 * @param tool The LLM tool definition to compress.
 * @param maxDescChars Maximum characters for the description.
 * @returns Compressed tool definition (may be the same object if no changes).
 */
export function compressToolDescription(
  tool: LLMToolDefinition,
  maxDescChars: number = DEFAULT_MAX_DESC_CHARS,
): LLMToolDefinition {
  const desc = tool.function.description;
  const params = tool.function.parameters;

  let newDesc = desc;
  let newParams = params;
  let changed = false;

  // Truncate description
  if (desc && desc.length > maxDescChars) {
    newDesc = desc.slice(0, maxDescChars).trimEnd() + '...';
    changed = true;
  }

  // Prune parameter descriptions
  if (params) {
    const pruned = pruneParameterDescriptions(params);
    if (pruned !== params) {
      newParams = pruned;
      changed = true;
    }
  }

  if (!changed) return tool;

  return {
    ...tool,
    function: {
      ...tool.function,
      description: newDesc,
      parameters: newParams,
    },
  };
}

/**
 * Set of built-in tool names that should NOT be compressed.
 * Built-in descriptions are carefully crafted for LLM understanding.
 */
const BUILTIN_TOOL_NAMES = new Set([
  'read_file', 'write_file', 'edit_file', 'delete_file', 'list_dir', 'file_exists',
  'multi_edit_file', 'apply_patch',
  'grep_search', 'search_files',
  'execute_command',
  'web_fetch', 'web_search',
  'update_plan',
  'save_memory',
  'view_image',
  'spawn_background_task', 'check_background_tasks', 'get_background_task_result',
  'spawn_agent', 'send_input', 'wait_agent', 'close_agent',
  'request_tools',
]);

/**
 * Check if a tool is a built-in tool (should not be compressed).
 */
export function isBuiltinTool(toolName: string): boolean {
  return BUILTIN_TOOL_NAMES.has(toolName);
}

/**
 * Compress all eligible tool descriptions in a tool list.
 * Built-in tools are NOT compressed.
 *
 * @param tools The full tool list.
 * @param maxDescChars Maximum description chars for compressed tools.
 * @returns New array with compressed tools (built-in tools unchanged).
 */
export function compressToolDescriptions(
  tools: LLMToolDefinition[],
  maxDescChars: number = DEFAULT_MAX_DESC_CHARS,
): LLMToolDefinition[] {
  let compressedCount = 0;

  const result = tools.map((tool) => {
    if (isBuiltinTool(tool.function.name)) {
      return tool; // Never compress built-in tools
    }
    const compressed = compressToolDescription(tool, maxDescChars);
    if (compressed !== tool) compressedCount++;
    return compressed;
  });

  if (compressedCount > 0) {
    log().info('Tool descriptions compressed', {
      total: tools.length,
      compressed: compressedCount,
      maxDescChars,
    });
  }

  return result;
}

/**
 * Estimate the approximate token count for a tool definition.
 * Uses a rough heuristic of chars/4 (same as session.estimateTokens).
 */
export function estimateToolTokens(tool: LLMToolDefinition): number {
  const json = JSON.stringify(tool);
  return Math.ceil(json.length / 4);
}

/**
 * Estimate total token cost for a tool list.
 */
export function estimateTotalToolTokens(tools: LLMToolDefinition[]): number {
  return tools.reduce((sum, t) => sum + estimateToolTokens(t), 0);
}
