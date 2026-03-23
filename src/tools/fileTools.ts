/**
 * File Tools Module
 * @description Local file operation tools for AI agents
 */
import type { ToolDefinition } from '../types';
import * as fs from 'fs/promises';
import * as path from 'path';
import { z } from 'zod';
import { getLogger } from '../logger';
import { checkIgnoredGlobal, getIgnoreManagerSafe } from '../ignore';
import { isBinaryFile } from '../fileMedia';

function log() { return getLogger().child('Tool:FileTools'); }

// ============================================================================
// Tool: read_file
// ============================================================================

export const readFileTool: ToolDefinition = {
  name: 'read_file',
  description:
    'Read a local file and return its content with line numbers prefixed.',
  parameters: z.object({
    file_path: z.string().describe('Absolute path to the file to read'),
    offset: z.number().describe('Starting line number (1-indexed). Use 1 to read from the beginning.').default(1),
    limit: z.number().describe('Maximum lines to return. Use 0 to read all lines.').default(0),
  }),
  execute: async (args) => {
    const { file_path, offset, limit } = args as { file_path: string; offset?: number; limit?: number };
    const startLine = offset || 1;
    const effectiveLimit = limit || 0;
log().debug(`read_file file_path="${file_path}", offset=${startLine}, limit=${effectiveLimit || 'all'}`);
    try {
      if (!path.isAbsolute(file_path)) {
        return 'Error: file_path must be an absolute path';
      }

      const ignoreError = checkIgnoredGlobal(file_path);
      if (ignoreError) return ignoreError;

      // Binary file warning (Feature 56)
      const isBinary = isBinaryFile(file_path);
      if (isBinary) {
        log().warn(`Reading binary file: ${file_path}. Content may not be human-readable.`);
      }

      const content = await fs.readFile(file_path, 'utf-8');
      const lines = content.split('\n');
      const startIndex = startLine - 1;
      const endIndex = effectiveLimit ? Math.min(startIndex + effectiveLimit, lines.length) : lines.length;

      if (startIndex >= lines.length) {
        return `File has only ${lines.length} lines, but offset was ${startLine}`;
      }

      const selectedLines = lines.slice(startIndex, endIndex);
      const formattedLines = selectedLines.map(
        (line, idx) => `L${startIndex + idx + 1}: ${line}`
      );

      let result = formattedLines.join('\n');

      // Prepend binary warning (Feature 56)
      if (isBinary) {
        result = `WARNING: "${path.basename(file_path)}" is a binary file. Content may not be human-readable.\n\n${result}`;
      }

      if (effectiveLimit && endIndex < lines.length) {
        result += `\n... (${lines.length - endIndex} more lines)`;
      }

      return result;
    } catch (err) {
      const error = err as NodeJS.ErrnoException;
      if (error.code === 'ENOENT') return `Error: File not found: ${file_path}`;
      if (error.code === 'EACCES') return `Error: Permission denied: ${file_path}`;
      return `Error: ${error.message}`;
    }
  },
};

// ============================================================================
// Tool: write_file
// ============================================================================

export const writeFileTool: ToolDefinition = {
  name: 'write_file',
  description:
    'Write content to a local file. Creates the file if it does not exist, or overwrites it. Automatically creates parent directories.',
  parameters: z.object({
    file_path: z.string().describe('Absolute path to the file to write'),
    content: z.string().describe('Content to write to the file'),
  }),
  supportsParallel: false,
  execute: async (args) => {
    const { file_path, content } = args as { file_path: string; content: string };
    try {
      if (!path.isAbsolute(file_path)) {
        return 'Error: file_path must be an absolute path';
      }

      const ignoreError = checkIgnoredGlobal(file_path);
      if (ignoreError) return ignoreError;

      const dir = path.dirname(file_path);
      await fs.mkdir(dir, { recursive: true });

      let fileExists = false;
      try { await fs.access(file_path); fileExists = true; } catch { /* noop */ }

      await fs.writeFile(file_path, content, 'utf-8');

      const lineCount = content.split('\n').length;
      const byteSize = Buffer.byteLength(content, 'utf-8');

      return fileExists
        ? `Successfully updated file: ${file_path} (${lineCount} lines, ${byteSize} bytes)`
        : `Successfully created file: ${file_path} (${lineCount} lines, ${byteSize} bytes)`;
    } catch (err) {
      const error = err as NodeJS.ErrnoException;
      if (error.code === 'EACCES') return `Error: Permission denied: ${file_path}`;
      return `Error: ${error.message}`;
    }
  },
};

// ============================================================================
// Tool: edit_file
// ============================================================================

export const editFileTool: ToolDefinition = {
  name: 'edit_file',
  description:
    'Edit a file by replacing the first occurrence of old_string with new_string.',
  parameters: z.object({
    file_path: z.string().describe('Absolute path to the file to edit'),
    old_string: z.string().describe('The exact string to search for and replace'),
    new_string: z.string().describe('The string to replace old_string with'),
    replace_all: z.boolean().describe('Replace all occurrences or just the first one.').default(false),
  }),
  supportsParallel: false,
  execute: async (args) => {
    const { file_path, old_string, new_string, replace_all } = args as {
      file_path: string; old_string: string; new_string: string; replace_all?: boolean;
    };
    try {
      if (!path.isAbsolute(file_path)) {
        return 'Error: file_path must be an absolute path';
      }

      const ignoreError = checkIgnoredGlobal(file_path);
      if (ignoreError) return ignoreError;

      const content = await fs.readFile(file_path, 'utf-8');
      if (!content.includes(old_string)) {
        return `Error: String not found in file: "${old_string.substring(0, 100)}"`;
      }

      let newContent: string;
      let occurrences: number;

      if (replace_all) {
        const parts = content.split(old_string);
        occurrences = parts.length - 1;
        newContent = parts.join(new_string);
      } else {
        const index = content.indexOf(old_string);
        newContent = content.substring(0, index) + new_string + content.substring(index + old_string.length);
        occurrences = 1;
      }

      await fs.writeFile(file_path, newContent, 'utf-8');

      const lineCount = newContent.split('\n').length;
      const byteSize = Buffer.byteLength(newContent, 'utf-8');

      return `Successfully edited file: ${file_path} (${occurrences} occurrence${occurrences > 1 ? 's' : ''} replaced, ${lineCount} lines, ${byteSize} bytes)`;
    } catch (err) {
      const error = err as NodeJS.ErrnoException;
      if (error.code === 'ENOENT') return `Error: File not found: ${file_path}`;
      if (error.code === 'EACCES') return `Error: Permission denied: ${file_path}`;
      return `Error: ${error.message}`;
    }
  },
};

// ============================================================================
// Tool: delete_file
// ============================================================================

export const deleteFileTool: ToolDefinition = {
  name: 'delete_file',
  description:
    'Delete a local file. For directories, only empty directories can be deleted.',
  parameters: z.object({
    file_path: z.string().describe('Absolute path to the file or empty directory to delete'),
    recursive: z.boolean().describe('Delete non-empty directories recursively.').default(false),
  }),
  supportsParallel: false,
  execute: async (args) => {
    const { file_path, recursive } = args as { file_path: string; recursive?: boolean };
    const isRecursive = recursive ?? false;
    try {
      if (!path.isAbsolute(file_path)) {
        return 'Error: file_path must be an absolute path';
      }

      const ignoreError = checkIgnoredGlobal(file_path);
      if (ignoreError) return ignoreError;

      const stat = await fs.stat(file_path);

      if (stat.isDirectory()) {
        if (!isRecursive) {
          const entries = await fs.readdir(file_path);
          if (entries.length > 0) {
            return `Error: Directory is not empty. Set recursive=true to delete non-empty directories: ${file_path}`;
          }
          await fs.rmdir(file_path);
        } else {
          await fs.rm(file_path, { recursive: true });
        }
        return `Successfully deleted directory: ${file_path}`;
      } else {
        await fs.unlink(file_path);
        return `Successfully deleted file: ${file_path}`;
      }
    } catch (err) {
      const error = err as NodeJS.ErrnoException;
      if (error.code === 'ENOENT') return `Error: File or directory not found: ${file_path}`;
      if (error.code === 'EACCES') return `Error: Permission denied: ${file_path}`;
      return `Error: ${error.message}`;
    }
  },
};

// ============================================================================
// Tool: list_dir
// ============================================================================

interface DirEntry {
  name: string;
  type: 'file' | 'directory' | 'symlink' | 'other';
  depth: number;
}

async function collectDirEntries(
  dirPath: string,
  currentDepth: number,
  maxDepth: number,
  entries: DirEntry[]
): Promise<void> {
  if (currentDepth > maxDepth) return;

  const items = await fs.readdir(dirPath, { withFileTypes: true });
  items.sort((a, b) => a.name.localeCompare(b.name));

  for (const item of items) {
    let type: DirEntry['type'] = 'other';
    if (item.isDirectory()) type = 'directory';
    else if (item.isFile()) type = 'file';
    else if (item.isSymbolicLink()) type = 'symlink';

    entries.push({ name: item.name, type, depth: currentDepth });

    if (type === 'directory' && currentDepth < maxDepth) {
      await collectDirEntries(path.join(dirPath, item.name), currentDepth + 1, maxDepth, entries);
    }
  }
}

export const listDirTool: ToolDefinition = {
  name: 'list_dir',
  description:
    'List entries in a local directory. Entries are sorted alphabetically and labeled by type (/ for directories, @ for symlinks). Returns up to 100 entries.',
  parameters: z.object({
    dir_path: z.string().describe('Absolute path to the directory to list'),
    depth: z.number().describe('Traversal depth (1 = current level only).').default(1),
  }),
  execute: async (args) => {
    const { dir_path, depth } = args as { dir_path: string; depth?: number };
    const maxDepth = (depth || 1) - 1;
    const limit = 100;
    try {
      if (!path.isAbsolute(dir_path)) {
        return 'Error: dir_path must be an absolute path';
      }

      const stat = await fs.stat(dir_path);
      if (!stat.isDirectory()) {
        return `Error: Path is not a directory: ${dir_path}`;
      }

      const entries: DirEntry[] = [];
      await collectDirEntries(dir_path, 0, maxDepth, entries);

      // Filter out ignored entries
      const ignoreMgr = getIgnoreManagerSafe();
      const visibleEntries = ignoreMgr
        ? entries.filter(e => !ignoreMgr.isIgnored(path.join(dir_path, e.name)))
        : entries;

      const limitedEntries = visibleEntries.slice(0, limit);
      const lines: string[] = [`Absolute path: ${dir_path}`];

      for (const entry of limitedEntries) {
        const indent = '  '.repeat(entry.depth);
        let suffix = '';
        if (entry.type === 'directory') suffix = '/';
        else if (entry.type === 'symlink') suffix = '@';
        else if (entry.type === 'other') suffix = '?';
        lines.push(`${indent}${entry.name}${suffix}`);
      }

      if (visibleEntries.length > limit) {
        lines.push(`... (${visibleEntries.length - limit} more entries)`);
      }

      return lines.join('\n');
    } catch (err) {
      const error = err as NodeJS.ErrnoException;
      if (error.code === 'ENOENT') return `Error: Directory not found: ${dir_path}`;
      if (error.code === 'EACCES') return `Error: Permission denied: ${dir_path}`;
      return `Error: ${error.message}`;
    }
  },
};

// ============================================================================
// Tool: file_exists
// ============================================================================

export const fileExistsTool: ToolDefinition = {
  name: 'file_exists',
  description:
    'Check if a file or directory exists. Returns JSON with existence status, type, size, and modification time.',
  parameters: z.object({
    file_path: z.string().describe('Absolute path to check for existence'),
  }),
  execute: async (args) => {
    const { file_path } = args as { file_path: string };
    try {
      if (!path.isAbsolute(file_path)) {
        return 'Error: file_path must be an absolute path';
      }

      const ignoreError = checkIgnoredGlobal(file_path);
      if (ignoreError) return ignoreError;

      const stat = await fs.stat(file_path);
      return JSON.stringify({
        exists: true,
        type: stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other',
        size: stat.size,
        modified: stat.mtime.toISOString(),
      });
    } catch (err) {
      const error = err as NodeJS.ErrnoException;
      if (error.code === 'ENOENT') return JSON.stringify({ exists: false });
      return `Error: ${error.message}`;
    }
  },
};

// ============================================================================
// Export all file tools as array
// ============================================================================

export const fileTools: ToolDefinition[] = [
  readFileTool,
  writeFileTool,
  editFileTool,
  deleteFileTool,
  listDirTool,
  fileExistsTool,
];

export default fileTools;
