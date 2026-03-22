/**
 * File Ignore System -- Feature 51
 *
 * Centralized .agentignore support with gitignore-compatible syntax.
 * Uses the `ignore` npm package for pattern matching.
 *
 * Architecture:
 * - IgnoreManager: loads patterns from .agentignore + defaults + config
 * - checkIgnored(): helper for tools to quickly check a path
 * - Singleton management: initIgnoreManager / getIgnoreManager / resetIgnoreManager
 *
 * Reference: gemini-cli IgnoreFileParser, aider .aiderignore, opencode FileIgnore.
 */
import * as fs from 'fs';
import * as path from 'path';
import ignore, { type Ignore } from 'ignore';
import { getLogger } from './logger';

function log() { return getLogger().child('Ignore'); }

// ============================================================================
// Constants
// ============================================================================

/** Default filename for the agent ignore file. */
export const AGENTIGNORE_FILENAME = '.agentignore';

/** Directories that are always ignored by default. */
export const DEFAULT_IGNORED_DIRS: readonly string[] = [
  'node_modules',
  'bower_components',
  '.pnpm-store',
  'vendor',
  '.npm',
  'dist',
  'build',
  'out',
  '.next',
  'target',
  'bin',
  'obj',
  '.git',
  '.hg',
  '.svn',
  '.vscode',
  '.idea',
  '.turbo',
  '.output',
  '.sst',
  '.cache',
  '.webkit-cache',
  '__pycache__',
  '.pytest_cache',
  'mypy_cache',
  '.history',
  '.gradle',
  'coverage',
  '.nyc_output',
];

/** File patterns that are always ignored by default. */
export const DEFAULT_IGNORED_FILE_PATTERNS: readonly string[] = [
  '*.swp',
  '*.swo',
  '*.pyc',
  '.DS_Store',
  'Thumbs.db',
];

// ============================================================================
// IgnoreManager Options
// ============================================================================

export interface IgnoreManagerOptions {
  /** Project root directory. Paths are resolved relative to this. */
  projectRoot: string;

  /** Master toggle. When false, isIgnored() always returns false. Default: true. */
  enabled?: boolean;

  /**
   * List of ignore file names to parse (relative to projectRoot).
   * Default: ['.agentignore'].
   */
  customIgnoreFiles?: string[];

  /** Additional patterns to add programmatically. Default: []. */
  extraPatterns?: string[];

  /** Whether to also respect .gitignore. Default: false. */
  respectGitignore?: boolean;
}

// ============================================================================
// IgnoreManager class
// ============================================================================

/**
 * Centralized file ignore system.
 *
 * Loads patterns from:
 * 1. Built-in default directory/file patterns
 * 2. .agentignore (or custom ignore files)
 * 3. Extra patterns from config/runtime
 *
 * Provides isIgnored(path) for all tools to check before file access.
 */
export class IgnoreManager {
  private readonly projectRoot: string;
  private readonly enabled: boolean;
  private readonly customIgnoreFiles: string[];
  private readonly extraPatterns: string[];
  private readonly respectGitignore: boolean;
  private ig: Ignore;
  private patterns: string[];

  constructor(options: IgnoreManagerOptions) {
    this.projectRoot = path.resolve(options.projectRoot);
    this.enabled = options.enabled !== false; // default true
    this.customIgnoreFiles = options.customIgnoreFiles ?? [AGENTIGNORE_FILENAME];
    this.extraPatterns = options.extraPatterns ?? [];
    this.respectGitignore = options.respectGitignore ?? false;

    this.ig = ignore();
    this.patterns = [];
    this.loadPatterns();
  }

  // --------------------------------------------------------------------------
  // Pattern loading
  // --------------------------------------------------------------------------

  private loadPatterns(): void {
    this.ig = ignore();
    this.patterns = [];

    // 1. Default directory patterns (as "dirname/" to match the directory)
    const dirPatterns = DEFAULT_IGNORED_DIRS.map(d => `${d}/`);
    this.ig.add(dirPatterns);
    this.patterns.push(...dirPatterns);

    // 2. Default file patterns
    this.ig.add([...DEFAULT_IGNORED_FILE_PATTERNS]);
    this.patterns.push(...DEFAULT_IGNORED_FILE_PATTERNS);

    // 3. .gitignore (if enabled)
    if (this.respectGitignore) {
      const gitignorePatterns = this.readIgnoreFile('.gitignore');
      if (gitignorePatterns.length > 0) {
        this.ig.add(gitignorePatterns);
        this.patterns.push(...gitignorePatterns);
      }
    }

    // 4. Custom ignore files (.agentignore by default)
    for (const fileName of this.customIgnoreFiles) {
      const filePatterns = this.readIgnoreFile(fileName);
      if (filePatterns.length > 0) {
        this.ig.add(filePatterns);
        this.patterns.push(...filePatterns);
      }
    }

    // 5. Extra patterns from config/runtime
    if (this.extraPatterns.length > 0) {
      this.ig.add([...this.extraPatterns]);
      this.patterns.push(...this.extraPatterns);
    }

    log().debug(`Loaded ${this.patterns.length} ignore patterns for ${this.projectRoot}`);
  }

  /**
   * Read and parse an ignore file, returning non-empty, non-comment lines.
   */
  private readIgnoreFile(fileName: string): string[] {
    const filePath = path.join(this.projectRoot, fileName);
    let content: string;

    try {
      content = fs.readFileSync(filePath, 'utf-8');
    } catch {
      // File does not exist -- that is fine
      return [];
    }

    log().debug(`Loaded ignore file: ${filePath}`);

    return content
      .split('\n')
      .map(line => line.trim())
      .filter(line => line !== '' && !line.startsWith('#'));
  }

  // --------------------------------------------------------------------------
  // Public API
  // --------------------------------------------------------------------------

  /**
   * Check whether a given file path should be ignored.
   *
   * @param filePath - Absolute or relative path to check.
   * @returns true if the path matches ignore rules, false otherwise.
   */
  isIgnored(filePath: string): boolean {
    if (!this.enabled) {
      return false;
    }

    if (!filePath || typeof filePath !== 'string') {
      return false;
    }

    // Resolve to get a clean absolute path, then make it relative to project root
    let relativePath: string;

    if (path.isAbsolute(filePath)) {
      const resolved = path.resolve(filePath);
      relativePath = path.relative(this.projectRoot, resolved);

      // Path is outside project root -- do not ignore
      if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
        return false;
      }
    } else {
      relativePath = filePath;
    }

    // Empty relative path means project root itself -- do not ignore
    if (relativePath === '' || relativePath === '.') {
      return false;
    }

    // Normalize to forward slashes (the `ignore` package requires posix paths)
    const normalized = relativePath.split(path.sep).join('/');

    if (normalized === '' || normalized.startsWith('/')) {
      return false;
    }

    return this.ig.ignores(normalized);
  }

  /**
   * Return all currently loaded patterns (for debugging/introspection).
   */
  getPatterns(): string[] {
    return [...this.patterns];
  }

  /**
   * Reload patterns from disk (hot-reload support).
   * Re-reads all ignore files and re-applies all patterns.
   */
  reload(): void {
    this.loadPatterns();
    log().info('Ignore patterns reloaded');
  }

  /**
   * Whether the ignore system is enabled.
   */
  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * The project root this manager was initialized with.
   */
  getProjectRoot(): string {
    return this.projectRoot;
  }
}

// ============================================================================
// checkIgnored helper
// ============================================================================

/**
 * Convenience function for tools: check a path against the ignore manager.
 *
 * @returns null if allowed, or an error message string if ignored.
 */
export function checkIgnored(manager: IgnoreManager, filePath: string): string | null {
  if (!manager.isEnabled()) {
    return null;
  }

  if (manager.isIgnored(filePath)) {
    // Build a user-friendly relative path for the error message
    let displayPath = filePath;
    try {
      const root = manager.getProjectRoot();
      if (path.isAbsolute(filePath)) {
        displayPath = path.relative(root, filePath) || filePath;
      }
    } catch {
      // keep original
    }

    return `Error: Access denied -- path '${displayPath}' is ignored by .agentignore rules.`;
  }

  return null;
}

// ============================================================================
// Singleton management
// ============================================================================

let _ignoreManager: IgnoreManager | null = null;

/**
 * Initialize the global IgnoreManager singleton.
 * Called once at application startup (in runner.ts).
 */
export function initIgnoreManager(options: IgnoreManagerOptions): IgnoreManager {
  _ignoreManager = new IgnoreManager(options);
  return _ignoreManager;
}

/**
 * Get the current IgnoreManager singleton.
 * @throws Error if initIgnoreManager() has not been called.
 */
export function getIgnoreManager(): IgnoreManager {
  if (_ignoreManager === null) {
    throw new Error('IgnoreManager not initialized. Call initIgnoreManager() first.');
  }
  return _ignoreManager;
}

/**
 * Get the current IgnoreManager singleton, or null if not initialized.
 * Used by tools for optional ignore checking -- tools still work
 * if the ignore system has not been initialized (e.g. in tests).
 */
export function getIgnoreManagerSafe(): IgnoreManager | null {
  return _ignoreManager;
}

/**
 * Convenience: check a file path against the global IgnoreManager singleton.
 * Returns null (allowed) or error string (blocked).
 * Returns null if the IgnoreManager is not initialized.
 */
export function checkIgnoredGlobal(filePath: string): string | null {
  const mgr = getIgnoreManagerSafe();
  if (!mgr) return null;
  return checkIgnored(mgr, filePath);
}

/**
 * Reset the singleton (for testing).
 */
export function resetIgnoreManager(): void {
  _ignoreManager = null;
}
