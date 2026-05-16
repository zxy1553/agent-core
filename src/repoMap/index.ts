/**
 * Repository Map -- Generator Facade (Feature 17)
 *
 * RepoMapGenerator orchestrates all sub-modules:
 *   1. Merkle tree build + diff (incremental detection)
 *   2. Tree-sitter parsing (tag extraction)
 *   3. Tag cache (skip unchanged files)
 *   4. Dependency graph (cross-file references)
 *   5. PageRank ranking (relevance scoring)
 *   6. Token-budgeted rendering (map output)
 *
 * Usage:
 *   const generator = new RepoMapGenerator(config);
 *   await generator.init();
 *   const result = await generator.generate(rootDir, userInput);
 *   generator.dispose();
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import type {
  RepoMapConfig,
  RepoMapResult,
  FileParseResult,
  MerkleTree,
} from './types';
import { build as buildMerkleTree, diff as diffMerkleTree } from './merkleTree';
import { TagCache } from './cache';
import { TreeSitterParser } from './parser';
import { buildGraph } from './graph';
import { rankFiles, pageRank } from './ranker';
import { renderMap, estimateTokens, type RankedFileEntry } from './renderer';
import { getLogger } from '../logger';

const logger = getLogger().child('RepoMap');

// ============================================================================
// Default configuration
// ============================================================================

const DEFAULT_REPO_MAP_CONFIG: Required<RepoMapConfig> = {
  enabled: true,
  maxTokens: 2048,
  maxFiles: 5000,
  include: [],
  exclude: [],
  displayMode: 'signature',
  groupByDirectory: true,
};

// Supported file extensions for parsing
const SUPPORTED_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
]);

// ============================================================================
// RepoMapGenerator
// ============================================================================

export class RepoMapGenerator {
  private config: Required<RepoMapConfig>;
  private parser: TreeSitterParser;
  private cache: TagCache;
  private cachedMerkleTree: MerkleTree | null = null;
  private cachedMapText: string | null = null;
  private cachedResult: RepoMapResult | null = null;

  constructor(config?: RepoMapConfig) {
    this.config = { ...DEFAULT_REPO_MAP_CONFIG, ...config };
    this.parser = new TreeSitterParser();
    this.cache = new TagCache();
  }

  /**
   * Initialize the generator (loads tree-sitter WASM).
   * Must be called before generate().
   */
  async init(): Promise<void> {
    if (!this.config.enabled) {
      logger.debug('RepoMap disabled by config');
      return;
    }
    await this.parser.init();
    logger.info('RepoMapGenerator initialized');
  }

  /**
   * Generate a repository map for the given project root.
   *
   * Incremental: uses Merkle tree diff to only re-parse changed files.
   * Results are cached; calling with no file changes returns instantly.
   */
  async generate(rootDir: string, userInput?: string): Promise<RepoMapResult> {
    if (!this.config.enabled) {
      return emptyResult();
    }

    const startMs = Date.now();

    // Step 1: Build Merkle tree from filesystem
    const fileFilter = this.createFileFilter();
    const newTree = await buildMerkleTree(rootDir, fileFilter, this.config.maxFiles);

    logger.debug('Merkle tree built', {
      fileCount: newTree.fileCount,
      rootHash: newTree.root.hash.substring(0, 12),
    });

    // Step 2: Diff against cached tree
    const merkleDiff = diffMerkleTree(this.cachedMerkleTree, newTree);
    const hasChanges = merkleDiff.changed.length > 0 ||
      merkleDiff.added.length > 0 ||
      merkleDiff.removed.length > 0;

    logger.debug('Merkle diff', {
      changed: merkleDiff.changed.length,
      added: merkleDiff.added.length,
      removed: merkleDiff.removed.length,
      unchanged: merkleDiff.unchanged.length,
      hasChanges,
    });

    // Fast path: nothing changed and we have a cached result
    if (!hasChanges && this.cachedResult) {
      logger.info('No changes detected, returning cached map');
      return {
        ...this.cachedResult,
        fromCache: true,
        filesReparsed: 0,
        generationTimeMs: Date.now() - startMs,
      };
    }

    // Step 3: Parse files (incremental)
    const filesToParse = [...merkleDiff.changed, ...merkleDiff.added];
    const fileResults: FileParseResult[] = [];
    let filesReparsed = 0;

    // Reuse cached results for unchanged files
    for (const filePath of merkleDiff.unchanged) {
      const contentHash = newTree.fileHashes.get(filePath);
      if (contentHash) {
        const cached = this.cache.get(filePath, contentHash);
        if (cached) {
          fileResults.push(cached);
        }
      }
    }

    // Parse changed/added files
    for (const filePath of filesToParse) {
      const absPath = path.resolve(rootDir, filePath);
      try {
        const content = await fs.readFile(absPath, 'utf-8');
        const result = await this.parser.parseFile(absPath, content, rootDir);
        fileResults.push(result);
        this.cache.set(filePath, result);
        filesReparsed++;
      } catch (err) {
        logger.warn('Failed to parse file', { filePath, error: String(err) });
      }
    }

    // Remove deleted files from cache
    if (merkleDiff.removed.length > 0) {
      this.cache.removeFiles(merkleDiff.removed);
    }

    // Update cached Merkle tree
    this.cachedMerkleTree = newTree;

    logger.info('Parse phase complete', {
      total: fileResults.length,
      reparsed: filesReparsed,
      cached: fileResults.length - filesReparsed,
    });

    // Step 4: Build dependency graph
    const graph = buildGraph(fileResults);

    // Step 5: Rank files
    const scores = userInput
      ? rankFiles(graph, userInput)
      : pageRank(graph);

    // Step 6: Prepare ranked entries for renderer
    const resultsByPath = new Map<string, FileParseResult>();
    for (const fr of fileResults) {
      resultsByPath.set(fr.filePath, fr);
    }

    const rankedEntries: RankedFileEntry[] = [];
    for (const [filePath, score] of scores) {
      const fr = resultsByPath.get(filePath);
      if (fr) {
        rankedEntries.push({
          filePath,
          score,
          tags: fr.tags,
        });
      }
    }

    // Sort by score descending
    rankedEntries.sort((a, b) => b.score - a.score);

    // Step 7: Render token-budgeted map
    const mapText = renderMap(rankedEntries, {
      maxTokens: this.config.maxTokens,
      displayMode: this.config.displayMode,
      groupByDirectory: this.config.groupByDirectory,
    });

    // Count total definitions
    let totalDefinitions = 0;
    for (const fr of fileResults) {
      for (const tag of fr.tags) {
        if (tag.kind === 'def') totalDefinitions++;
      }
    }

    const result: RepoMapResult = {
      mapText,
      filesIncluded: rankedEntries.filter(e =>
        e.tags.some(t => t.kind === 'def')).length,
      filesScanned: newTree.fileCount,
      totalDefinitions,
      estimatedTokens: estimateTokens(mapText),
      fromCache: false,
      filesReparsed,
      generationTimeMs: Date.now() - startMs,
    };

    // Cache the result
    this.cachedMapText = mapText;
    this.cachedResult = result;

    logger.info('Repository map generated', {
      filesScanned: result.filesScanned,
      filesIncluded: result.filesIncluded,
      totalDefinitions: result.totalDefinitions,
      estimatedTokens: result.estimatedTokens,
      filesReparsed: result.filesReparsed,
      generationTimeMs: result.generationTimeMs,
    });

    return result;
  }

  /**
   * Get the last generated map text (for prompt injection).
   */
  getMapText(): string | null {
    return this.cachedMapText;
  }

  /**
   * Clear all caches and reset state.
   */
  reset(): void {
    this.cache.clear();
    this.cachedMerkleTree = null;
    this.cachedMapText = null;
    this.cachedResult = null;
    logger.debug('RepoMapGenerator reset');
  }

  /**
   * Cleanup resources.
   */
  dispose(): void {
    this.parser.dispose();
    this.reset();
    logger.debug('RepoMapGenerator disposed');
  }

  /**
   * Check if the generator is enabled.
   */
  isEnabled(): boolean {
    return this.config.enabled;
  }

  // --------------------------------------------------------------------------
  // Private helpers
  // --------------------------------------------------------------------------

  /**
   * Create a file filter based on config include/exclude and supported extensions.
   */
  private createFileFilter(): (relativePath: string) => boolean {
    const includePatterns = this.config.include;
    const excludePatterns = this.config.exclude;

    return (relativePath: string): boolean => {
      const ext = path.extname(relativePath).toLowerCase();

      // Must be a supported extension
      if (!SUPPORTED_EXTENSIONS.has(ext)) {
        return false;
      }

      // Check exclude patterns (simple glob matching)
      if (excludePatterns.length > 0) {
        for (const pattern of excludePatterns) {
          if (simpleGlobMatch(relativePath, pattern)) {
            return false;
          }
        }
      }

      // Check include patterns (if specified, file must match at least one)
      if (includePatterns.length > 0) {
        return includePatterns.some(pattern =>
          simpleGlobMatch(relativePath, pattern));
      }

      return true;
    };
  }
}

// ============================================================================
// Helpers
// ============================================================================

function emptyResult(): RepoMapResult {
  return {
    mapText: '',
    filesIncluded: 0,
    filesScanned: 0,
    totalDefinitions: 0,
    estimatedTokens: 0,
    fromCache: false,
    filesReparsed: 0,
    generationTimeMs: 0,
  };
}

/**
 * Simple glob matching for include/exclude patterns.
 * Supports: * (any chars in segment), ** (any path segments).
 */
function simpleGlobMatch(filePath: string, pattern: string): boolean {
  // Normalize separators
  const normalizedPath = filePath.replace(/\\/g, '/');
  const normalizedPattern = pattern.replace(/\\/g, '/');

  // Convert glob to regex
  const regexStr = normalizedPattern
    .replace(/\*\*/g, '<<<DOUBLESTAR>>>')
    .replace(/\*/g, '[^/]*')
    .replace(/<<<DOUBLESTAR>>>/g, '.*')
    .replace(/\?/g, '[^/]')
    .replace(/\./g, '\\.');

  const regex = new RegExp(`^${regexStr}$`);
  return regex.test(normalizedPath);
}

// ============================================================================
// Barrel exports
// ============================================================================

export { TreeSitterParser, EXTENSION_TO_LANGUAGE } from './parser';
export { TagCache } from './cache';
export {
  hashContent,
  hashFile,
  hashDirectory,
  build as buildMerkleTree,
  diff as diffMerkleTree,
} from './merkleTree';
export { buildGraph, getDefinitionsMap } from './graph';
export { pageRank, rankFiles } from './ranker';
export { renderMap, estimateTokens } from './renderer';
export type { RankedFileEntry } from './renderer';

// Re-export all types
export type {
  Tag,
  FileParseResult,
  MerkleNode,
  MerkleTree,
  MerkleDiff,
  GraphNode,
  GraphEdge,
  DependencyGraph,
  RankOptions,
  RenderOptions,
  RepoMapConfig,
  RepoMapResult,
} from './types';
