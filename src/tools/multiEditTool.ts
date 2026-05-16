/**
 * Multi-Edit Tool Module
 * @description Apply multiple edits to a single file atomically.
 * All edits succeed or none are applied (rollback on failure).
 *
 * Reference: OpenCode multiedit tool, Codex apply_patch multi-hunk editing.
 */
import type { ToolDefinition } from '../types';
import * as fs from 'fs/promises';
import * as path from 'path';
import { getLogger } from '../logger';
import { checkIgnoredGlobal } from '../ignore';

function log() { return getLogger().child('Tool:MultiEdit'); }

// ---------------------------------------------------------------------------
// Edit operation type
// ---------------------------------------------------------------------------

export interface EditOperation {
  old_string: string;
  new_string: string;
  replace_all?: boolean;
}

/** JSON Schema for a single edit operation (used within the tool parameters). */
const editOperationJsonSchema = {
  type: 'object',
  properties: {
    old_string: { type: 'string', description: 'The exact string to search for and replace' },
    new_string: { type: 'string', description: 'The string to replace old_string with' },
    replace_all: { type: 'boolean', description: 'Replace all occurrences or just the first one.' },
  },
  required: ['old_string', 'new_string'],
};

// ---------------------------------------------------------------------------
// Core edit application logic (pure function, no I/O)
// ---------------------------------------------------------------------------

interface ApplyEditsResult {
  success: boolean;
  content: string;
  /** 1-indexed edit number where the failure occurred. */
  failedEditIndex?: number;
  errorMessage?: string;
}

/**
 * Apply a sequence of edits to a string content.
 * Returns the modified content on success, or an error with the index of
 * the failing edit.
 */
export function applyEditsToContent(
  content: string,
  edits: EditOperation[],
): ApplyEditsResult {
  let current = content;

  for (let i = 0; i < edits.length; i++) {
    const edit = edits[i];
    const editNum = i + 1;

    // Validate: old_string must differ from new_string
    if (edit.old_string === edit.new_string) {
      return {
        success: false,
        content: content, // return original
        failedEditIndex: editNum,
        errorMessage: `old_string and new_string are the same in edit #${editNum}`,
      };
    }

    // Special case: empty old_string means "prepend" (used for file creation)
    if (edit.old_string === '') {
      current = edit.new_string + current;
      continue;
    }

    // Check that old_string exists in current content
    if (!current.includes(edit.old_string)) {
      return {
        success: false,
        content: content, // return original
        failedEditIndex: editNum,
        errorMessage: `String not found in edit #${editNum}: "${edit.old_string.substring(0, 100)}"`,
      };
    }

    // Apply the replacement
    if (edit.replace_all) {
      current = current.split(edit.old_string).join(edit.new_string);
    } else {
      const index = current.indexOf(edit.old_string);
      current = current.substring(0, index) + edit.new_string + current.substring(index + edit.old_string.length);
    }
  }

  return { success: true, content: current };
}

// ---------------------------------------------------------------------------
// Tool: multi_edit_file
// ---------------------------------------------------------------------------

export const multiEditFileTool: ToolDefinition = {
  name: 'multi_edit_file',
  description:
    'Apply multiple edits to a single file atomically. Accepts an array of {old_string, new_string} pairs applied sequentially. If any edit fails, no changes are written (rollback). More efficient than repeated single edit_file calls.',
  parameters: {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: 'Absolute path to the file to edit' },
      edits: { type: 'array', items: editOperationJsonSchema, description: 'Ordered list of edit operations to apply sequentially' },
    },
    required: ['file_path', 'edits'],
  },
  supportsParallel: false,
  execute: async (args) => {
    const { file_path, edits } = args as {
      file_path: string;
      edits: EditOperation[];
    };

    log().info('multi_edit_file invoked', {
      filePath: file_path,
      editCount: edits.length,
    });

    try {
      // Validate absolute path
      if (!path.isAbsolute(file_path)) {
        log().warn('Rejected: not an absolute path', { file_path });
        return 'Error: file_path must be an absolute path';
      }

      // Check ignore rules
      const ignoreError = checkIgnoredGlobal(file_path);
      if (ignoreError) return ignoreError;

      // Validate non-empty edits array
      if (!edits || edits.length === 0) {
        return 'Error: edits array must contain at least one edit operation';
      }

      // Read existing file content, or handle file creation
      let originalContent: string;
      let isCreation = false;

      try {
        originalContent = await fs.readFile(file_path, 'utf-8');
      } catch (err) {
        const error = err as NodeJS.ErrnoException;
        if (error.code === 'ENOENT') {
          // Allow file creation if first edit has empty old_string
          if (edits[0].old_string === '') {
            originalContent = '';
            isCreation = true;
          } else {
            return `Error: File not found: ${file_path}`;
          }
        } else if (error.code === 'EACCES') {
          return `Error: Permission denied: ${file_path}`;
        } else {
          return `Error: ${error.message}`;
        }
      }

      // Apply all edits
      const result = applyEditsToContent(originalContent, edits);

      if (!result.success) {
        log().info('Edit failed, rolling back (no changes written)', {
          filePath: file_path,
          failedEditIndex: result.failedEditIndex,
          error: result.errorMessage,
        });
        return `Error: ${result.errorMessage}`;
      }

      // Write the result to disk
      if (isCreation) {
        const dir = path.dirname(file_path);
        await fs.mkdir(dir, { recursive: true });
      }
      await fs.writeFile(file_path, result.content, 'utf-8');

      const lineCount = result.content.split('\n').length;
      const byteSize = Buffer.byteLength(result.content, 'utf-8');
      const editLabel = edits.length === 1 ? '1 edit' : `${edits.length} edits`;

      log().info(`Successfully applied ${editLabel}`, {
        filePath: file_path,
        editCount: edits.length,
        isCreation,
        lineCount,
        byteSize,
      });

      return `Successfully applied ${editLabel} to ${file_path} (${lineCount} lines, ${byteSize} bytes)`;
    } catch (err) {
      const error = err as NodeJS.ErrnoException;
      if (error.code === 'EACCES') return `Error: Permission denied: ${file_path}`;
      return `Error: ${error.message}`;
    }
  },
};

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export const multiEditTools: ToolDefinition[] = [multiEditFileTool];

export default multiEditTools;
