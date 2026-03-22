/**
 * File Ignore System -- Feature 51 (simplified)
 *
 * Pattern sources (in order):
 * 1. Hardcoded: .git/ (always ignored, the only hardcoded rule)
 * 2. .gitignore (read by default if present)
 * 3. .agentignore (agent-specific rules, gitignore syntax)
 *
 * Uses the `ignore` npm package for pattern matching.
 *
 * Architecture:
 * - IgnoreManager: loads patterns from .git/ hardcode + .gitignore + .agentignore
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

/** The only hardcoded ignore rule -- .git/ is never useful for an agent. */
const HARDCODED_PATTERNS: readonly string[] = ['.git/'];

// ============================================================================
// IgnoreManager Options
// ============================================================================

export interface IgnoreManagerOptions {
  /** Project root directory. Paths are resolved relative to this. */
  projectRoot: string;
}

// ============================================================================
// IgnoreManager class
// ============================================================================

/**
 * Centralized file ignore system.
 *
 * Loads patterns from:
 * 1. Hardcoded: .git/ (the only built-in rule)
 * 2. .gitignore (always read if present)
 * 3. .agentignore (always read if present)
 *
 * Provides isIgnored(path) for all tools to check before file access.
 */
export class IgnoreManager {
  private readonly projectRoot: string;
  private ig: Ignore;
  private patterns: string[];

  constructor(options: IgnoreManagerOptions) {
    this.projectRoot = path.resolve(options.projectRoot);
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

    // 1. Hardcoded: .git/ only
    this.ig.add([...HARDCODED_PATTERNS]);
    this.patterns.push(...HARDCODED_PATTERNS);

    // 2. .gitignore (always read if present)
    const gitignorePatterns = this.readIgnoreFile('.gitignore');
    if (gitignorePatterns.length > 0) {
      this.ig.add(gitignorePatterns);
      this.patterns.push(...gitignorePatterns);
    }

    // 3. .agentignore (always read if present)
    const agentignorePatterns = this.readIgnoreFile(AGENTIGNORE_FILENAME);
    if (agentignorePatterns.length > 0) {
      this.ig.add(agentignorePatterns);
      this.patterns.push(...agentignorePatterns);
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

    return `Error: Access denied -- path '${displayPath}' is ignored by ignore rules (.gitignore / .agentignore).`;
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
