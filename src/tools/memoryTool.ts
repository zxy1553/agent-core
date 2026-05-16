/**
 * Memory Tool (Feature 33)
 *
 * A `save_memory` tool that persists facts to Markdown files with two scopes:
 *   - user: ~/.agent-core/MEMORY.md (cross-project preferences)
 *   - project: <cwd>/AGENTS.md ## Agent Memories (project-specific facts)
 *
 * The LLM decides which scope is appropriate based on the content.
 * Both files use a `## Agent Memories` section with `- fact` list items.
 *
 * Reference: gemini-cli memoryTool.ts (GEMINI.md + ## Gemini Added Memories)
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { ToolDefinition, ToolResultInput } from '../types';
import { getLogger } from '../logger';

function log() { return getLogger().child('MemoryTool'); }

// ============================================================================
// Constants
// ============================================================================

/** Filename for user-level memory in the global config directory. */
export const USER_MEMORY_FILENAME = 'MEMORY.md';

/** Global config directory name under homedir. */
const GLOBAL_DIR = '.agent-core';

/** Section header used in both user-level and project-level memory files. */
export const MEMORY_SECTION_HEADER = '## Agent Memories';

/** Filename for project-level instructions (where project memories are appended). */
const PROJECT_DOC_FILENAME = 'AGENTS.md';

/** Maximum bytes for user-level memory injection into system prompt (4 KiB). */
export const USER_MEMORY_MAX_BYTES = 4096;

// ============================================================================
// Memory guidelines (for system prompt injection)
// ============================================================================

/**
 * Guidelines text injected into the system prompt when the save_memory tool
 * is available. Teaches the LLM when and how to use the tool.
 */
export const MEMORY_GUIDELINES = `You have access to a \`save_memory\` tool that persists facts across sessions.

Use \`save_memory\` when:
- The user explicitly asks you to remember something (e.g., "Remember that...", "Save this...").
- The user states a clear preference or convention worth retaining for future interactions.
- You discover an important project fact during the conversation that would benefit future sessions.

Do NOT use \`save_memory\` for:
- Transient conversational context only relevant to the current session.
- Long, complex text. Keep facts concise and self-contained.
- Information you are unsure about. If in doubt, ask the user first.

Scope selection:
- \`scope: "user"\` -- Personal preferences that apply across all projects (e.g., "I prefer tabs", "respond in Chinese", "my name is Zhang San").
- \`scope: "project"\` -- Project-specific conventions and facts (e.g., "uses PostgreSQL 15", "never use any type", "run lint before committing").`;

// ============================================================================
// File path helpers
// ============================================================================

/**
 * Get the path to the user-level memory file (~/.agent-core/MEMORY.md).
 * Accepts optional homeDir override for testing.
 */
export function getUserMemoryFilePath(homeDir?: string): string {
  const home = homeDir ?? os.homedir();
  return path.join(home, GLOBAL_DIR, USER_MEMORY_FILENAME);
}

/**
 * Get the path to the project-level memory file (<cwd>/AGENTS.md).
 * Accepts optional cwd override for testing.
 */
export function getProjectMemoryFilePath(cwd?: string): string {
  const dir = cwd ?? process.cwd();
  return path.join(dir, PROJECT_DOC_FILENAME);
}

// ============================================================================
// Read / write helpers
// ============================================================================

/**
 * Read the contents of a memory file. Returns empty string if the file
 * does not exist.
 */
export function readMemoryFile(filePath: string): string {
  try {
    return fs.readFileSync(filePath, 'utf-8');
  } catch (err) {
    const error = err as NodeJS.ErrnoException;
    if (error.code === 'ENOENT') {
      return '';
    }
    throw err;
  }
}

/**
 * Compute the new file content after appending a memory entry.
 *
 * Rules:
 *   1. If the file has a `## Agent Memories` section, append to it.
 *   2. If not, append the section header and the entry at the end.
 *   3. Strip leading dashes from the fact (we add our own).
 */
export function computeNewContent(currentContent: string, fact: string): string {
  // Normalize the fact: strip leading dashes/whitespace
  let processed = fact.trim();
  processed = processed.replace(/^(-+\s*)+/, '').trim();
  const newEntry = `- ${processed}`;

  const headerIndex = currentContent.indexOf(MEMORY_SECTION_HEADER);

  if (headerIndex === -1) {
    // No existing section -- append header + entry
    if (currentContent.length === 0) {
      return `${MEMORY_SECTION_HEADER}\n${newEntry}\n`;
    }
    // Ensure proper separation from existing content
    const separator = currentContent.endsWith('\n\n')
      ? ''
      : currentContent.endsWith('\n')
        ? '\n'
        : '\n\n';
    return `${currentContent}${separator}${MEMORY_SECTION_HEADER}\n${newEntry}\n`;
  }

  // Section exists -- find insertion point (end of section)
  const afterHeader = headerIndex + MEMORY_SECTION_HEADER.length;

  // Find the next ## heading after our section (if any)
  let nextSectionIndex = currentContent.indexOf('\n## ', afterHeader);
  if (nextSectionIndex === -1) {
    nextSectionIndex = currentContent.length;
  }

  // Split: before-section-content | section-content | after-section
  const beforeAndHeader = currentContent.substring(0, afterHeader);
  let sectionBody = currentContent.substring(afterHeader, nextSectionIndex);
  const afterSection = currentContent.substring(nextSectionIndex);

  // Append the new entry to the section body
  // Trim trailing whitespace from section body, then append
  sectionBody = sectionBody.trimEnd();
  sectionBody += `\n${newEntry}`;

  // Reassemble
  const result = `${beforeAndHeader}\n${sectionBody.trimStart()}\n${afterSection}`;
  return result.trimEnd() + '\n';
}

/**
 * Write a memory entry to the specified file.
 * Creates parent directories if needed.
 */
export function writeMemoryEntry(filePath: string, fact: string): void {
  // Ensure parent directory exists
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const currentContent = readMemoryFile(filePath);
  const newContent = computeNewContent(currentContent, fact);
  fs.writeFileSync(filePath, newContent, 'utf-8');
}

// ============================================================================
// User memory reading (for prompt injection)
// ============================================================================

/**
 * Read user-level memory content for injection into the system prompt.
 *
 * Returns null if no user memory file exists or it is empty.
 * Truncates to maxBytes (default 4 KiB) by dropping oldest entries first.
 */
export function readUserMemory(
  homeDir?: string,
  maxBytes: number = USER_MEMORY_MAX_BYTES,
): string | null {
  const filePath = getUserMemoryFilePath(homeDir);
  const content = readMemoryFile(filePath);

  if (content.trim().length === 0) {
    return null;
  }

  const bytes = Buffer.byteLength(content, 'utf-8');
  if (bytes <= maxBytes) {
    return content;
  }

  // Truncate: keep the section header and as many recent entries as fit.
  // Strategy: split into lines, keep header, then take lines from the end.
  const lines = content.split('\n');
  const headerLineIdx = lines.findIndex((l) => l.trim() === MEMORY_SECTION_HEADER);

  if (headerLineIdx === -1) {
    // No header found, just truncate from the end of the buffer
    const buf = Buffer.from(content, 'utf-8').subarray(bytes - maxBytes);
    return buf.toString('utf-8');
  }

  // Keep header, then greedily add lines from the end
  const header = lines[headerLineIdx];
  const entryLines = lines.slice(headerLineIdx + 1).filter((l) => l.trim().length > 0);

  const headerBytes = Buffer.byteLength(header + '\n', 'utf-8');
  let remaining = maxBytes - headerBytes;
  const kept: string[] = [];

  // Walk from the end (newest) to the beginning (oldest)
  for (let i = entryLines.length - 1; i >= 0; i--) {
    const lineBytes = Buffer.byteLength(entryLines[i] + '\n', 'utf-8');
    if (lineBytes > remaining) break;
    kept.unshift(entryLines[i]);
    remaining -= lineBytes;
  }

  if (kept.length === 0) {
    return header + '\n';
  }

  return header + '\n' + kept.join('\n') + '\n';
}

// ============================================================================
// Tool definition
// ============================================================================

/** JSON Schema for the save_memory tool parameters. */
const saveMemorySchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    fact: { type: 'string', description: 'The specific fact or piece of information to remember. Should be a clear, self-contained statement.' },
    scope: { type: 'string', enum: ['user', 'project'], description: 'Where to store the memory. "user" for cross-project preferences (stored globally). "project" for project-specific facts (stored in AGENTS.md).' },
  },
  required: ['fact', 'scope'],
};

/**
 * The save_memory tool definition.
 */
export const saveMemoryTool: ToolDefinition = {
  name: 'save_memory',
  description:
    'Saves a fact to long-term memory. Use scope "user" for personal preferences ' +
    'that apply across projects, or "project" for project-specific conventions. ' +
    'The fact should be a clear, self-contained statement.',
  parameters: saveMemorySchema,
  requiresApproval: 'always',
  supportsParallel: false,

  execute: (args: Record<string, unknown>): ToolResultInput => {
    const fact = args.fact as string;
    const scope = args.scope as 'user' | 'project';

    // Validate fact is non-empty
    if (!fact || fact.trim().length === 0) {
      return {
        llmContent: JSON.stringify({ success: false, error: 'Parameter "fact" must be a non-empty string.' }),
        displayContent: 'Error: fact must be non-empty.',
        error: {
          message: 'Parameter "fact" must be a non-empty string.',
          type: 'INVALID_ARGS' as import('../types').ToolErrorType,
        },
      };
    }

    try {
      let filePath: string;
      if (scope === 'user') {
        filePath = getUserMemoryFilePath();
      } else {
        filePath = getProjectMemoryFilePath();
      }

      writeMemoryEntry(filePath, fact);

      const scopeLabel = scope === 'user' ? 'user-level' : 'project-level';
      const successMessage = `Saved to ${scopeLabel} memory: "${fact.trim()}"`;

      log().info('Memory saved', { scope, fact: fact.trim(), filePath });

      return {
        llmContent: JSON.stringify({ success: true, message: successMessage }),
        displayContent: successMessage,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      log().error('Failed to save memory', { scope, error: errorMessage });
      return {
        llmContent: JSON.stringify({ success: false, error: `Failed to save memory: ${errorMessage}` }),
        displayContent: `Error saving memory: ${errorMessage}`,
        error: {
          message: errorMessage,
          type: 'EXECUTION_FAILED' as import('../types').ToolErrorType,
        },
      };
    }
  },
};

/**
 * All memory tools (array for consistency with other tool modules).
 */
export const memoryTools: ToolDefinition[] = [saveMemoryTool];
