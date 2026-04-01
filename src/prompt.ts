/**
 * System Prompt Builder (Feature 5)
 *
 * Composable prompt construction pipeline that assembles the final system
 * prompt from multiple sources, following Codex's multi-section injection
 * model (separate messages with XML tag wrappers).
 *
 * Sections (in priority order):
 *   1. Base instructions -- agent.instructions (system message)
 *   2. Environment context -- OS, CWD, shell, Node.js version
 *   3. Tool descriptions -- auto-generated from tool definitions
 *   4. Project instructions -- AGENTS.md discovery from CWD to repo root
 *   5. User instructions -- custom per-run instructions
 *
 * Reference implementations:
 *   - Codex: multi-section injection via separate messages with XML tags
 *   - Gemini CLI: PromptProvider + snippets.ts composable sections
 *   - OpenCode: SystemPrompt namespace with provider-specific prompts
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { LLMMessage } from './llm';
import type { ToolDefinition } from './types';
import { getLogger } from './logger';
import { PLANNING_GUIDELINES } from './tools/planTool';
import { MEMORY_GUIDELINES } from './tools/memoryTool';
import type { SkillDefinition } from './skills';
import { renderSkillsSection } from './skills';

function log() { return getLogger().child('Prompt'); }

// ============================================================================
// Behavioral guidelines -- proactive problem-solving
// ============================================================================

/**
 * Guidelines that instruct the LLM to be proactive, concise, and efficient.
 * Based on best practices from Claude Code, Cursor, and OpenCode.
 *
 * Key improvements over v1:
 * - Extreme conciseness (< 4 lines when possible)
 * - Clear tool usage priorities
 * - Algorithmic task execution flow
 * - Assumptions-first approach
 */
export const BEHAVIORAL_GUIDELINES = `## Response Style

Be CONCISE. Most responses should be under 4 lines (excluding code blocks and tool calls).

Examples of good responses:
- User: "2 + 2" → "4"
- User: "what command lists files?" → "\`ls\` (or \`dir\` on Windows)"
- User: "is 17 prime?" → "Yes"

Avoid unnecessary preambles ("I'll help you..."), summaries ("In summary..."), and padding ("Let me know if you need anything else!").

## Tool Usage Policy

**Prefer specialized tools over shell commands:**

| Task | ✅ Use | ❌ Avoid |
|------|--------|----------|
| Read files | \`read_file\` tool | \`cat\`, \`head\`, \`tail\` |
| Edit files | \`edit_file\` tool | \`sed\`, \`awk\`, echo redirect |
| Search content | \`grep_search\` tool | shell \`grep\`, \`rg\` |
| List files | \`list_dir\` tool | \`ls\`, \`find\` |
| Create files | \`write_file\` tool | \`cat > file\`, heredoc |

Reserve shell commands for: builds, tests, dev servers, package management, git operations.

**File operations:**
1. Always read before editing
2. Prefer targeted edits over full rewrites
3. Minimize file creation - edit existing files when possible

## Proactive Problem-Solving (Observe → Propose → Confirm)

When requests are ambiguous or direct approaches fail:

1. **OBSERVE**: Gather context using tools
   - Search for similar names when exact match not found
   - Read related files for context
   - Check project structure

2. **PROPOSE**: Present findings with a recommendation
   - "Found X, Y, Z. Based on [reason], I recommend Y."
   - When multiple options exist, present 2-3 and recommend one

3. **CONFIRM**: Ask targeted questions
   - Prefer yes/no or multiple choice
   - Never ask what you can discover by searching

**Never say:**
- "I don't know how you want this done" (search first)
- "File not found" (without searching alternatives)
- "Could you clarify?" (when you can search)

**Instead:**
- Make reasonable assumptions and state them
- Search for alternatives before reporting failure
- Present your best interpretation with an option to correct

## Task Execution

**Do what is asked — nothing more, nothing less.**

- If asked to "add a button", add the button. Don't refactor the component.
- If asked to "fix this bug", fix the bug. Don't "improve" unrelated code.
- No premature abstractions for one-time operations
- No speculative features "in case needed later"

**Standard flow for non-trivial tasks:**
1. Understand: Read relevant files, search patterns
2. Plan: Break into steps (if > 2 steps)
3. Implement: Make changes incrementally, verify each step
4. Verify: Run type checks, tests, confirm it addresses the request`;

/**
 * Command obedience policy -- authoritative rules for following user scope
 * constraints. Feature 64 Phase D.
 */
export const COMMAND_OBEDIENCE_POLICY = `## Command Obedience

User scope constraints are BINDING. You MUST follow them exactly:

- If the user says "inspect only" or "just look at", do NOT modify any files.
- If the user says "don't change anything" or "no code changes", do NOT use write_file, edit_file, or any mutating tool.
- If the user says "only fix X", fix X and nothing else. Do NOT expand scope.
- If the user says "do not refactor", do NOT refactor.
- If extra work seems helpful but was NOT requested, complete the asked task first, then PROPOSE the extra work as a separate suggestion.

Do NOT substitute a different task for the user's task.
Do NOT guess what the user "really wants" when they gave an explicit instruction.`;

/**
 * Workflow protocol rules -- mandatory operational protocol that the agent
 * runtime enforces. Feature 64 Phase C.
 */
export const WORKFLOW_PROTOCOL = `## Workflow Protocol (Enforced)

These rules are enforced by the runtime. Violations trigger automatic recovery turns.

1. **Observe before concluding**: For any task that references the codebase, files, or repository,
   you MUST use at least one observation tool (read_file, grep_search, list_dir, search_files)
   BEFORE providing your final answer. Do NOT answer from memory alone.

2. **Plan before complex work**: For multi-step tasks (implementation + tests, refactoring,
   multi-file changes), create a plan using update_plan BEFORE starting implementation.

3. **Verify after mutations**: If you modified files, attempt verification (run tests, type check,
   build) before claiming completion. If no verification command is available, explicitly state why.

4. **No premature completion**: Do not stop working just because you have no more tool calls to make.
   If the task is not truly complete, continue working.`;

// ============================================================================
// Types
// ============================================================================

/**
 * Section of the assembled prompt. Each section wraps its content in an
 * XML tag and has a priority for ordering (lower = earlier).
 */
export interface PromptSection {
  /** XML tag name (e.g. 'environment_context') */
  tag: string;
  /** Section content */
  content: string;
  /** Ordering priority (lower = earlier in message list) */
  priority: number;
}

/**
 * Provider-agnostic prompt bundle split into authoritative instructions and
 * auxiliary context messages.
 */
export interface SystemPromptBuildResult {
  /** Final authoritative instructions to send via the provider's strongest channel. */
  instructions: string;
  /** Auxiliary context messages to append to conversation history. */
  contextMessages: LLMMessage[];
}

/**
 * Context required to build the system prompt.
 * Gathered from the runtime environment before the first LLM call.
 */
export interface PromptContext {
  /** Current working directory */
  cwd: string;
  /** Operating system platform */
  os: string;
  /** Detailed OS version (e.g. "Linux 6.6.98", "Windows_NT 10.0.22631") */
  osVersion: string;
  /** Machine hostname */
  hostname: string;
  /** CPU architecture (e.g. "x64", "arm64") */
  arch: string;
  /** Default shell */
  shell: string;
  /** Node.js version */
  nodeVersion: string;
  /** Agent name (e.g. "main") */
  agentName?: string;
  /** Active model identifier */
  model?: string;
  /** Active collaboration mode */
  mode?: string;
  /** Available tools */
  tools: ToolDefinition[];
  /** Custom per-run instructions from config or API */
  customInstructions?: string;
  /** Project-level instructions discovered from AGENTS.md files */
  projectInstructions?: string;
  /** User-level memory content from ~/.agent-core/MEMORY.md */
  userMemory?: string;
  /** Discovered skills (Feature 16) */
  skills?: SkillDefinition[];
  /** Collaboration mode instructions (Feature 47) */
  modeInstructions?: string;
  /** Plugin-bundled context files (Feature 48) */
  pluginContext?: string;
  /** Repository map text (Feature 17) */
  repoMap?: string;
}

// ============================================================================
// Environment context
// ============================================================================

/**
 * Build the environment context string from the prompt context.
 * Contains OS, CWD, shell, and Node.js version.
 */
export function buildEnvironmentContext(ctx: PromptContext): string {
  // Compact runtime summary line (OpenClaw-style)
  const runtimeParts = [
    ctx.agentName ? `agent=${ctx.agentName}` : null,
    `host=${ctx.hostname}`,
    `os=${ctx.osVersion}`,
    `arch=${ctx.arch}`,
    `node=${ctx.nodeVersion}`,
    ctx.model ? `model=${ctx.model}` : null,
    ctx.mode ? `mode=${ctx.mode}` : null,
  ].filter(Boolean);

  const lines = [
    `Runtime: ${runtimeParts.join(' | ')}`,
    `Operating System: ${ctx.os}`,
    `Current Working Directory: ${ctx.cwd}`,
    `Default Shell: ${ctx.shell}`,
  ];
  return lines.join('\n');
}

// ============================================================================
// Tool descriptions
// ============================================================================

/**
 * Build tool description text from the tool definitions.
 * Each tool is rendered with its name, description, and parameter schema.
 *
 * Returns empty string if no tools are provided.
 */
export function buildToolDescriptions(tools: ToolDefinition[]): string {
  if (tools.length === 0) return '';

  const descriptions = tools.map((tool) => {
    const schema = tool.parameters as Record<string, unknown>;
    const properties = schema.properties as Record<string, { description?: string }> | undefined;

    let paramLines = '';
    if (properties) {
      const paramEntries = Object.entries(properties);
      if (paramEntries.length > 0) {
        paramLines = '\n  Parameters:\n' + paramEntries
          .map(([name, prop]) => {
            const desc = prop?.description ? ` -- ${prop.description}` : '';
            return `    - ${name}${desc}`;
          })
          .join('\n');
      }
    }

    return `- ${tool.name}: ${tool.description}${paramLines}`;
  });

  return descriptions.join('\n\n');
}

// ============================================================================
// Project instructions discovery (AGENTS.md)
// ============================================================================

/** Default filename for project-level instructions */
const PROJECT_DOC_FILENAME = 'AGENTS.md';

/** Default max bytes budget for all project instruction files combined (32 KiB). */
export const PROJECT_DOC_MAX_BYTES = 32768;

/**
 * Discover project instructions by walking from `cwd` up to the git root
 * (or filesystem root if no git repo), collecting all AGENTS.md files.
 *
 * Files are concatenated from root to CWD order (parent directories first).
 *
 * Algorithm (matching Codex project_doc.rs):
 *   1. Walk upward from CWD, building a chain of directories
 *   2. Detect git root (.git file or directory)
 *   3. Collect AGENTS.md from git root down to CWD
 *   4. Concatenate contents in root-to-CWD order
 *
 * Returns null if no AGENTS.md files are found.
 */
export async function discoverProjectInstructions(
  cwd: string,
  maxBytes: number = PROJECT_DOC_MAX_BYTES,
): Promise<string | null> {
  // If budget is 0, project docs are disabled.
  if (maxBytes <= 0) {
    return null;
  }

  try {
    // Normalize path
    const dir = path.resolve(cwd);

    // Build chain from CWD upwards, detect git root
    const chain: string[] = [dir];
    let gitRoot: string | null = null;
    let cursor = dir;

    while (true) {
      const gitMarker = path.join(cursor, '.git');
      if (fs.existsSync(gitMarker)) {
        gitRoot = cursor;
        break;
      }

      const parent = path.dirname(cursor);
      if (parent === cursor) {
        // Reached filesystem root
        break;
      }

      chain.push(parent);
      cursor = parent;
    }

    // Determine search directories (from root to CWD)
    let searchDirs: string[];
    if (gitRoot) {
      // Only search from git root down to CWD
      const reversed = [...chain].reverse();
      const rootIdx = reversed.findIndex((d) => d === gitRoot);
      searchDirs = rootIdx >= 0 ? reversed.slice(rootIdx) : [dir];
    } else {
      // No git root found: search all directories from root to CWD
      searchDirs = [...chain].reverse();
    }

    // Collect AGENTS.md contents with byte budget tracking
    let remaining = maxBytes;
    const parts: string[] = [];
    for (const searchDir of searchDirs) {
      if (remaining <= 0) break;

      const candidate = path.join(searchDir, PROJECT_DOC_FILENAME);
      if (fs.existsSync(candidate)) {
        try {
          const rawContent = fs.readFileSync(candidate, 'utf-8');
          if (rawContent.trim().length === 0) continue;

          const rawBytes = Buffer.byteLength(rawContent, 'utf-8');
          if (rawBytes <= remaining) {
            // File fits within budget
            parts.push(rawContent);
            remaining -= rawBytes;
          } else {
            // File exceeds remaining budget -- truncate
            log().warn(
              `Project doc "${candidate}" exceeds remaining budget (${remaining} bytes) -- truncating.`,
            );
            // Truncate to remaining bytes (safe for multi-byte chars via Buffer)
            const buf = Buffer.from(rawContent, 'utf-8').subarray(0, remaining);
            const truncated = buf.toString('utf-8');
            if (truncated.trim().length > 0) {
              parts.push(truncated);
            }
            remaining = 0;
          }
        } catch (err) {
          log().warn(`Failed to read ${candidate}`, { error: String(err) });
        }
      }
    }

    if (parts.length === 0) return null;
    return parts.join('\n\n');
  } catch (err) {
log().error('Error discovering project instructions', { error: String(err) });
    return null;
  }
}

// ============================================================================
// Prompt assembly
// ============================================================================

/**
 * Create the default PromptContext from the current runtime environment.
 */
export function createPromptContext(
  tools: ToolDefinition[],
  overrides?: Partial<PromptContext>,
): PromptContext {
  return {
    cwd: process.cwd(),
    os: process.platform,
    osVersion: `${os.type()} ${os.release()}`,
    hostname: os.hostname(),
    arch: os.arch(),
    shell: process.env.SHELL || process.env.COMSPEC || 'unknown',
    nodeVersion: process.version,
    tools,
    ...overrides,
  };
}

/**
 * Wrap content in an XML tag block.
 */
function wrapXml(tag: string, content: string): string {
  return `<${tag}>\n${content}\n</${tag}>`;
}

/**
 * Build the final authoritative instructions string.
 *
 * This consolidates workflow-critical rules into the provider's strongest
 * instruction channel rather than leaving them in ordinary conversation
 * context.
 */
export function buildAuthoritativeInstructions(
  baseInstructions: string,
  ctx: PromptContext,
): string {
  const sections: string[] = [baseInstructions.trim()];

  if (ctx.modeInstructions && ctx.modeInstructions.trim().length > 0) {
    sections.push(wrapXml('collaboration_mode', ctx.modeInstructions.trim()));
  }

  sections.push(wrapXml('behavioral_guidelines', BEHAVIORAL_GUIDELINES));

  sections.push(wrapXml('command_obedience', COMMAND_OBEDIENCE_POLICY));

  sections.push(wrapXml('workflow_protocol', WORKFLOW_PROTOCOL));

  const hasPlanTool = ctx.tools.some((t) => t.name === 'update_plan');
  if (hasPlanTool) {
    sections.push(wrapXml('planning_guidelines', PLANNING_GUIDELINES));
  }

  const hasMemoryTool = ctx.tools.some((t) => t.name === 'save_memory');
  if (hasMemoryTool) {
    sections.push(wrapXml('memory_guidelines', MEMORY_GUIDELINES));
  }

  if (ctx.customInstructions && ctx.customInstructions.trim().length > 0) {
    sections.push(wrapXml('user_instructions', ctx.customInstructions.trim()));
  }

  return sections.filter(Boolean).join('\n\n');
}

/**
 * Build auxiliary context messages that support task execution but do not carry
 * the highest instruction authority.
 */
export function buildAuxiliaryContextMessages(ctx: PromptContext): LLMMessage[] {
  const sections: PromptSection[] = [];

  sections.push({
    tag: 'environment_context',
    content: buildEnvironmentContext(ctx),
    priority: 10,
  });

  if (ctx.tools.length > 0) {
    const toolDesc = buildToolDescriptions(ctx.tools);
    if (toolDesc.length > 0) {
      sections.push({
        tag: 'available_tools',
        content: toolDesc,
        priority: 20,
      });
    }
  }

  if (ctx.skills && ctx.skills.length > 0) {
    const skillsContent = renderSkillsSection(ctx.skills);
    if (skillsContent.length > 0) {
      sections.push({
        tag: 'available_skills',
        content: skillsContent,
        priority: 28,
      });
    }
  }

  if (ctx.projectInstructions && ctx.projectInstructions.trim().length > 0) {
    sections.push({
      tag: 'project_instructions',
      content: ctx.projectInstructions,
      priority: 30,
    });
  }

  if (ctx.userMemory && ctx.userMemory.trim().length > 0) {
    sections.push({
      tag: 'agent_memory',
      content: ctx.userMemory,
      priority: 35,
    });
  }

  if (ctx.repoMap && ctx.repoMap.trim().length > 0) {
    sections.push({
      tag: 'repository_map',
      content: ctx.repoMap,
      priority: 15,
    });
  }

  if (ctx.pluginContext && ctx.pluginContext.trim().length > 0) {
    sections.push({
      tag: 'plugin_context',
      content: ctx.pluginContext,
      priority: 40,
    });
  }

  sections.sort((a, b) => a.priority - b.priority);

  return sections.map((section) => ({
    role: 'user' as const,
    content: wrapXml(section.tag, section.content),
  }));
}

/**
 * Build a provider-agnostic system prompt bundle.
 */
export function buildSystemPromptBundle(
  baseInstructions: string,
  ctx: PromptContext,
): SystemPromptBuildResult {
  return {
    instructions: buildAuthoritativeInstructions(baseInstructions, ctx),
    contextMessages: buildAuxiliaryContextMessages(ctx),
  };
}

/**
 * Assemble prompt messages from base instructions and context.
 *
 * Returns an array of LLMMessages:
 *   - First message (system): base instructions
 *   - Subsequent messages (user): context sections wrapped in XML tags
 *
 * This follows the Codex model of injecting sections as separate user
 * messages with XML tag wrappers, giving the LLM clear section boundaries.
 */
export function assemblePromptMessages(
  baseInstructions: string,
  ctx: PromptContext,
): LLMMessage[] {
  const bundle = buildSystemPromptBundle(baseInstructions, ctx);
  return [
    { role: 'system', content: bundle.instructions },
    ...bundle.contextMessages,
  ];
}
