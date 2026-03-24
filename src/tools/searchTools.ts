/**
 * Search Tools Module
 * @description Text search and file discovery tools for AI agents.
 *
 * - grep_search: regex/text search within file content
 * - search_files: find files by name pattern (glob-like)
 */
import type { ToolDefinition } from '../types';
import * as fs from 'fs/promises';
import * as path from 'path';
import { getLogger } from '../logger';
import { getIgnoreManagerSafe } from '../ignore';

function log() { return getLogger().child('Tool:Search'); }

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** Directories to always skip during recursive traversal.
 * When IgnoreManager is active, these are superseded by its patterns.
 * Kept as fallback when IgnoreManager is not initialized. */
const IGNORED_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'build', '.next',
  '__pycache__', '.cache', '.vscode', '.idea', 'coverage', '.nyc_output',
]);

/** Maximum results to return to avoid blowing up context. */
const MAX_GREP_MATCHES = 200;
const MAX_GLOB_RESULTS = 200;

/**
 * Recursively collect file paths under `dir`, skipping ignored directories.
 * Optionally filters by a file extension or glob-like pattern.
 */
async function walkDir(
  dir: string,
  filter?: (relativePath: string, name: string) => boolean,
  maxResults: number = MAX_GLOB_RESULTS,
  _results: string[] = [],
  _baseDir?: string,
): Promise<string[]> {
  const baseDir = _baseDir ?? dir;
  if (_results.length >= maxResults) return _results;

  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return _results;
  }

  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    if (_results.length >= maxResults) break;

    const fullPath = path.join(dir, entry.name);
    const relativePath = path.relative(baseDir, fullPath);

    if (entry.isDirectory()) {
      // Use IgnoreManager if available, fall back to IGNORED_DIRS
      const mgr = getIgnoreManagerSafe();
      const shouldSkip = mgr
        ? mgr.isIgnored(fullPath)
        : IGNORED_DIRS.has(entry.name);
      if (!shouldSkip) {
        await walkDir(fullPath, filter, maxResults, _results, baseDir);
      }
    } else if (entry.isFile()) {
      // Check file-level ignore too
      const mgr = getIgnoreManagerSafe();
      const fileIgnored = mgr ? mgr.isIgnored(fullPath) : false;
      if (!fileIgnored && (!filter || filter(relativePath, entry.name))) {
        _results.push(fullPath);
      }
    }
  }

  return _results;
}

/**
 * Simple glob pattern matcher.
 * Supports: * (any chars except /), ** (any path), ? (single char), {a,b} (alternation).
 */
function globToRegex(pattern: string, caseInsensitive: boolean = false): RegExp {
  let regexStr = '';
  let i = 0;

  while (i < pattern.length) {
    const ch = pattern[i];

    if (ch === '*' && pattern[i + 1] === '*') {
      // ** matches any path segment
      regexStr += '.*';
      i += 2;
      if (pattern[i] === '/' || pattern[i] === '\\') i++; // skip trailing slash
    } else if (ch === '*') {
      regexStr += '[^/\\\\]*';
      i++;
    } else if (ch === '?') {
      regexStr += '[^/\\\\]';
      i++;
    } else if (ch === '{') {
      // {a,b,c} alternation
      const closeIdx = pattern.indexOf('}', i);
      if (closeIdx !== -1) {
        const options = pattern.slice(i + 1, closeIdx).split(',').map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        regexStr += `(?:${options.join('|')})`;
        i = closeIdx + 1;
      } else {
        regexStr += '\\{';
        i++;
      }
    } else if ('.+^$|()[]\\'.includes(ch)) {
      regexStr += '\\' + ch;
      i++;
    } else {
      regexStr += ch;
      i++;
    }
  }

  const flags = caseInsensitive ? 'i' : '';
  return new RegExp(`^${regexStr}$`, flags);
}

// ============================================================================
// Tool: grep_search
// ============================================================================

export const grepSearchTool: ToolDefinition = {
  name: 'grep_search',
  description:
    'Search for a regular expression pattern within file contents in a directory (recursive). ' +
    'Returns matching lines with file paths and line numbers. ' +
    'Case-insensitive by default. Respects common ignore patterns (node_modules, .git, etc.).',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Regular expression pattern to search for in file contents.' },
      dir_path: { type: 'string', description: 'Absolute path to the directory to search in.' },
      include: { type: 'string', description: 'Glob pattern to filter which files are searched (e.g. "*.ts", "*.{js,jsx}"). If omitted, searches all files.' },
      case_sensitive: { type: 'boolean', description: 'If true, search is case-sensitive. Default: false.' },
    },
    required: ['pattern'],
  },
  execute: async (args) => {
    const {
      pattern,
      dir_path,
      include,
      case_sensitive,
    } = args as {
      pattern: string;
      dir_path?: string;
      include?: string;
      case_sensitive?: boolean;
    };

    const searchDir = dir_path || process.cwd();
log().debug(`grep_search pattern="${pattern}" dir="${searchDir}" include="${include || '*'}" case=${case_sensitive}`);

    try {
      if (dir_path && !path.isAbsolute(dir_path)) {
        return 'Error: dir_path must be an absolute path';
      }

      // Validate regex
      let regex: RegExp;
      try {
        regex = new RegExp(pattern, case_sensitive ? 'g' : 'gi');
      } catch (e) {
        return `Error: Invalid regular expression: ${(e as Error).message}`;
      }

      // Build file filter from include pattern
      let fileFilter: ((rel: string, name: string) => boolean) | undefined;
      if (include) {
        const includeRegex = globToRegex(include, true);
        fileFilter = (_rel, name) => includeRegex.test(name);
      }

      const files = await walkDir(searchDir, fileFilter, 10000);

      interface Match {
        filePath: string;
        lineNumber: number;
        line: string;
      }

      const matches: Match[] = [];
      let filesSearched = 0;

      for (const filePath of files) {
        if (matches.length >= MAX_GREP_MATCHES) break;

        let content: string;
        try {
          content = await fs.readFile(filePath, 'utf-8');
        } catch {
          continue; // skip unreadable files (binary, permission issues)
        }

        // Skip likely binary files
        if (content.includes('\0')) continue;

        filesSearched++;
        const lines = content.split('\n');

        for (let i = 0; i < lines.length; i++) {
          if (matches.length >= MAX_GREP_MATCHES) break;
          if (regex.test(lines[i])) {
            matches.push({
              filePath: path.relative(searchDir, filePath),
              lineNumber: i + 1,
              line: lines[i],
            });
          }
          // Reset lastIndex for global regex
          regex.lastIndex = 0;
        }
      }

      if (matches.length === 0) {
        const locationDesc = dir_path
          ? `in path "${path.relative(process.cwd(), searchDir) || '.'}"`
          : 'in the working directory';
        return `No matches found for pattern "${pattern}" ${locationDesc}.`;
      }

      // Group by file
      const byFile = new Map<string, Match[]>();
      for (const m of matches) {
        const existing = byFile.get(m.filePath) || [];
        existing.push(m);
        byFile.set(m.filePath, existing);
      }

      const truncated = matches.length >= MAX_GREP_MATCHES;
      const locationDesc = dir_path
        ? `in path "${path.relative(process.cwd(), searchDir) || '.'}"`
        : 'in the working directory';
      const filterDesc = include ? ` (filter: "${include}")` : '';
      const truncDesc = truncated ? ` (results limited to ${MAX_GREP_MATCHES} matches)` : '';

      let result = `Found ${matches.length} match${matches.length === 1 ? '' : 'es'} for pattern "${pattern}" ${locationDesc}${filterDesc}${truncDesc} (${filesSearched} files searched):\n---\n`;

      for (const [filePath, fileMatches] of byFile) {
        result += `File: ${filePath}\n`;
        for (const m of fileMatches) {
          const trimmed = m.line.trim();
          const display = trimmed.length > 200 ? trimmed.slice(0, 200) + '...' : trimmed;
          result += `L${m.lineNumber}: ${display}\n`;
        }
        result += '---\n';
      }

      return result.trim();
    } catch (err) {
      return `Error: ${(err as Error).message}`;
    }
  },
};

// ============================================================================
// Tool: search_files
// ============================================================================

export const searchFilesTool: ToolDefinition = {
  name: 'search_files',
  description:
    'Find files matching a glob pattern (e.g. "**/*.ts", "src/*.js"). ' +
    'Returns absolute paths sorted alphabetically. ' +
    'Respects common ignore patterns (node_modules, .git, etc.).',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Glob pattern to match files (e.g. "**/*.ts", "*.md", "src/**/*.{js,jsx}").' },
      dir_path: { type: 'string', description: 'Absolute path to the directory to search in. Defaults to CWD.' },
      case_sensitive: { type: 'boolean', description: 'Case-sensitive matching. Default: false.' },
    },
    required: ['pattern'],
  },
  execute: async (args) => {
    const {
      pattern,
      dir_path,
      case_sensitive,
    } = args as {
      pattern: string;
      dir_path?: string;
      case_sensitive?: boolean;
    };

    const searchDir = dir_path || process.cwd();
log().debug(`search_files pattern="${pattern}" dir="${searchDir}" case=${case_sensitive}`);

    try {
      if (dir_path && !path.isAbsolute(dir_path)) {
        return 'Error: dir_path must be an absolute path';
      }

      const globRegex = globToRegex(pattern, !case_sensitive);

      const fileFilter = (relativePath: string, _name: string) => {
        // Normalize to forward slashes for matching
        const normalized = relativePath.replace(/\\/g, '/');
        return globRegex.test(normalized);
      };

      const files = await walkDir(searchDir, fileFilter, MAX_GLOB_RESULTS);

      if (files.length === 0) {
        const locationDesc = dir_path
          ? `within ${path.relative(process.cwd(), searchDir) || '.'}`
          : 'in the working directory';
        return `No files found matching pattern "${pattern}" ${locationDesc}.`;
      }

      const truncated = files.length >= MAX_GLOB_RESULTS;
      const locationDesc = dir_path
        ? `within ${path.relative(process.cwd(), searchDir) || '.'}`
        : 'in the working directory';
      const truncDesc = truncated ? ` (limited to ${MAX_GLOB_RESULTS} results)` : '';

      let result = `Found ${files.length} file(s) matching "${pattern}" ${locationDesc}${truncDesc}:\n`;
      for (const f of files) {
        result += `${f}\n`;
      }

      return result.trim();
    } catch (err) {
      return `Error: ${(err as Error).message}`;
    }
  },
};

// ============================================================================
// Export
// ============================================================================

export const searchTools: ToolDefinition[] = [
  grepSearchTool,
  searchFilesTool,
];

export default searchTools;
