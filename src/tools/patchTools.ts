/**
 * Apply Patch Tool Module
 * @description Codex-style structured patch tool for creating, updating, and deleting files.
 *
 * Patch format:
 *   *** Begin Patch
 *   *** Add File: <path>
 *   +line1
 *   +line2
 *   *** Update File: <path>
 *   @@ [optional context header]
 *    context line
 *   -old line
 *   +new line
 *    context line
 *   *** Delete File: <path>
 *   *** End Patch
 */
import type { ToolDefinition } from '../types';
import * as fs from 'fs/promises';
import * as path from 'path';
import { getLogger } from '../logger';
import { checkIgnoredGlobal } from '../ignore';

function log() { return getLogger().child('Tool:Patch'); }

// ---------------------------------------------------------------------------
// Patch parser types
// ---------------------------------------------------------------------------

interface AddFileOp {
  type: 'add';
  path: string;
  content: string;
}

interface DeleteFileOp {
  type: 'delete';
  path: string;
}

interface HunkLine {
  kind: 'context' | 'remove' | 'add';
  text: string;
}

interface Hunk {
  header?: string; // optional @@ context header (class/function name)
  lines: HunkLine[];
}

interface UpdateFileOp {
  type: 'update';
  path: string;
  moveTo?: string;
  hunks: Hunk[];
}

type FileOp = AddFileOp | DeleteFileOp | UpdateFileOp;

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

function parsePatch(patch: string): FileOp[] {
  const rawLines = patch.split('\n');
  const ops: FileOp[] = [];

  let i = 0;

  // Find *** Begin Patch
  while (i < rawLines.length && !rawLines[i].trim().startsWith('*** Begin Patch')) {
    i++;
  }
  if (i >= rawLines.length) {
    throw new Error('Patch must start with "*** Begin Patch"');
  }
  i++; // skip Begin Patch line

  while (i < rawLines.length) {
    const line = rawLines[i];

    if (line.trim().startsWith('*** End Patch')) {
      break;
    }

    if (line.startsWith('*** Add File: ')) {
      const filePath = line.slice('*** Add File: '.length).trim();
      i++;
      const contentLines: string[] = [];
      while (i < rawLines.length && rawLines[i].startsWith('+')) {
        contentLines.push(rawLines[i].slice(1)); // remove leading +
        i++;
      }
      ops.push({ type: 'add', path: filePath, content: contentLines.join('\n') });
    } else if (line.startsWith('*** Delete File: ')) {
      const filePath = line.slice('*** Delete File: '.length).trim();
      ops.push({ type: 'delete', path: filePath });
      i++;
    } else if (line.startsWith('*** Update File: ')) {
      const filePath = line.slice('*** Update File: '.length).trim();
      i++;

      let moveTo: string | undefined;
      if (i < rawLines.length && rawLines[i].startsWith('*** Move to: ')) {
        moveTo = rawLines[i].slice('*** Move to: '.length).trim();
        i++;
      }

      const hunks: Hunk[] = [];
      while (
        i < rawLines.length &&
        !rawLines[i].trim().startsWith('*** ') // next file op or End Patch
      ) {
        if (rawLines[i].startsWith('@@')) {
          const headerMatch = rawLines[i].match(/^@@\s*(.*)/);
          const header = headerMatch?.[1]?.trim() || undefined;
          i++;

          const hunkLines: HunkLine[] = [];
          while (
            i < rawLines.length &&
            !rawLines[i].startsWith('@@') &&
            !rawLines[i].trim().startsWith('*** ')
          ) {
            const hLine = rawLines[i];
            if (hLine.startsWith(' ')) {
              hunkLines.push({ kind: 'context', text: hLine.slice(1) });
            } else if (hLine.startsWith('-')) {
              hunkLines.push({ kind: 'remove', text: hLine.slice(1) });
            } else if (hLine.startsWith('+')) {
              hunkLines.push({ kind: 'add', text: hLine.slice(1) });
            } else if (hLine.trim() === '') {
              // Treat empty line as context with empty content
              hunkLines.push({ kind: 'context', text: '' });
            }
            i++;
          }

          hunks.push({ header, lines: hunkLines });
        } else {
          i++;
        }
      }

      ops.push({ type: 'update', path: filePath, moveTo, hunks });
    } else {
      i++;
    }
  }

  return ops;
}

// ---------------------------------------------------------------------------
// Hunk application
// ---------------------------------------------------------------------------

/**
 * Find the best location in `fileLines` that matches the context lines
 * in a hunk. Uses context lines (unchanged lines) as anchors.
 */
function findHunkLocation(fileLines: string[], hunk: Hunk): number {
  // Extract context + remove lines as the "old" block that should exist in the file
  const oldBlock: string[] = [];
  for (const line of hunk.lines) {
    if (line.kind === 'context' || line.kind === 'remove') {
      oldBlock.push(line.text);
    }
  }

  if (oldBlock.length === 0) {
    // No context or removals -- append at end
    return fileLines.length;
  }

  // Sliding window search for the old block
  for (let start = 0; start <= fileLines.length - oldBlock.length; start++) {
    let match = true;
    for (let j = 0; j < oldBlock.length; j++) {
      if (fileLines[start + j].trimEnd() !== oldBlock[j].trimEnd()) {
        match = false;
        break;
      }
    }
    if (match) return start;
  }

  // Fuzzy fallback: try trimmed comparison
  for (let start = 0; start <= fileLines.length - oldBlock.length; start++) {
    let match = true;
    for (let j = 0; j < oldBlock.length; j++) {
      if (fileLines[start + j].trim() !== oldBlock[j].trim()) {
        match = false;
        break;
      }
    }
    if (match) return start;
  }

  return -1; // not found
}

/**
 * Apply a single hunk to file lines, returning new lines.
 */
function applyHunk(fileLines: string[], hunk: Hunk): string[] {
  const location = findHunkLocation(fileLines, hunk);

  if (location === -1) {
    throw new Error(
      `Could not find matching location for hunk. ` +
      `First context line: "${hunk.lines.find(l => l.kind === 'context')?.text || '(none)'}"`,
    );
  }

  // Calculate how many old lines to replace
  let oldLineCount = 0;
  for (const line of hunk.lines) {
    if (line.kind === 'context' || line.kind === 'remove') {
      oldLineCount++;
    }
  }

  // Build new lines for this section
  const newSection: string[] = [];
  for (const line of hunk.lines) {
    if (line.kind === 'context') {
      newSection.push(line.text);
    } else if (line.kind === 'add') {
      newSection.push(line.text);
    }
    // 'remove' lines are skipped (they get removed)
  }

  // Splice
  const result = [...fileLines];
  result.splice(location, oldLineCount, ...newSection);
  return result;
}

// ---------------------------------------------------------------------------
// Tool definition
// ---------------------------------------------------------------------------

export const applyPatchTool: ToolDefinition = {
  name: 'apply_patch',
  description:
    'Apply a structured patch to create, update, or delete files. ' +
    'Uses a simple diff format with context lines for precise editing. ' +
    'Supports multiple file operations in a single patch.\n\n' +
    'Format:\n' +
    '*** Begin Patch\n' +
    '*** Add File: <path>     -- create new file (lines prefixed with +)\n' +
    '*** Update File: <path>  -- edit existing file (hunks with context/+/- lines)\n' +
    '*** Delete File: <path>  -- remove a file\n' +
    '*** End Patch\n\n' +
    'Update hunks use @@ headers and context lines to locate changes:\n' +
    '@@ optional class/function context\n' +
    ' context_line\n' +
    '-old_line\n' +
    '+new_line\n' +
    ' context_line',
  parameters: {
    type: 'object',
    properties: {
      patch: { type: 'string', description: 'The patch content in the structured format. Must start with "*** Begin Patch" and end with "*** End Patch".' },
      cwd: { type: 'string', description: 'Working directory for resolving relative file paths. Defaults to process CWD.' },
    },
    required: ['patch'],
  },
  requiresApproval: 'auto',
  supportsParallel: false,
  execute: async (args) => {
    const { patch, cwd: cwdArg } = args as { patch: string; cwd?: string };
    const workDir = cwdArg || process.cwd();

log().info('apply_patch invoked', { workDir, patchLength: patch.length });

    try {
      const ops = parsePatch(patch);

      if (ops.length === 0) {
        return 'Error: No file operations found in patch.';
      }

      const results: string[] = [];

      for (const op of ops) {
        const filePath = path.isAbsolute(op.path)
          ? op.path
          : path.resolve(workDir, op.path);

        // Check ignore rules before any file operation
        const ignoreError = checkIgnoredGlobal(filePath);
        if (ignoreError) return ignoreError;

        switch (op.type) {
          case 'add': {
            const dir = path.dirname(filePath);
            await fs.mkdir(dir, { recursive: true });
            await fs.writeFile(filePath, op.content + '\n', 'utf-8');
            results.push(`A ${op.path}`);
log().info(`apply_patch: added ${op.path}`);
            break;
          }

          case 'delete': {
            try {
              await fs.unlink(filePath);
              results.push(`D ${op.path}`);
log().info(`apply_patch: deleted ${op.path}`);
            } catch (err) {
              const e = err as NodeJS.ErrnoException;
              if (e.code === 'ENOENT') {
                results.push(`D ${op.path} (already absent)`);
              } else {
                throw err;
              }
            }
            break;
          }

          case 'update': {
            let content: string;
            try {
              content = await fs.readFile(filePath, 'utf-8');
            } catch (err) {
              const e = err as NodeJS.ErrnoException;
              if (e.code === 'ENOENT') {
                return `Error: File not found for update: ${op.path}`;
              }
              throw err;
            }

            let fileLines = content.split('\n');

            // Apply hunks sequentially
            for (const hunk of op.hunks) {
              try {
                fileLines = applyHunk(fileLines, hunk);
              } catch (hunkErr) {
                return `Error applying hunk to ${op.path}: ${(hunkErr as Error).message}`;
              }
            }

            const newContent = fileLines.join('\n');

            // Handle move
            if (op.moveTo) {
              const newPath = path.isAbsolute(op.moveTo)
                ? op.moveTo
                : path.resolve(workDir, op.moveTo);
              const newDir = path.dirname(newPath);
              await fs.mkdir(newDir, { recursive: true });
              await fs.writeFile(newPath, newContent, 'utf-8');
              await fs.unlink(filePath);
              results.push(`M ${op.path} -> ${op.moveTo}`);
log().info(`apply_patch: moved ${op.path} -> ${op.moveTo}`);
            } else {
              await fs.writeFile(filePath, newContent, 'utf-8');
              results.push(`M ${op.path}`);
log().info(`apply_patch: updated ${op.path}`);
            }
            break;
          }
        }
      }

      return `Success. Updated the following files:\n${results.join('\n')}`;
    } catch (err) {
      const msg = (err as Error).message;
log().error(`apply_patch failed: ${msg}`);
      return `Error: ${msg}`;
    }
  },
};

// ============================================================================
// Export
// ============================================================================

export const patchTools: ToolDefinition[] = [applyPatchTool];

// Also export internals for testing
export { parsePatch, findHunkLocation, applyHunk };
export type { FileOp, Hunk, HunkLine, AddFileOp, DeleteFileOp, UpdateFileOp };

export default patchTools;
