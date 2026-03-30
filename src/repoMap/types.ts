/**
 * Repository Map -- Shared Types (Feature 17)
 *
 * All type definitions shared across the repoMap module:
 * merkleTree, parser, cache, graph, ranker, renderer.
 */

// ============================================================================
// Tag Extraction Types
// ============================================================================

/**
 * A code tag extracted from a source file.
 * Represents either a definition (function, class, etc.) or a reference (usage).
 */
export interface Tag {
  /** Symbol name (e.g., "runAgent", "ConversationSession") */
  name: string;
  /** 'def' for definition, 'ref' for reference */
  kind: 'def' | 'ref';
  /** 1-based line number */
  line: number;
  /** Relative file path from project root */
  filePath: string;
  /** Full signature line for definitions (e.g., "export async function runAgent(agent, input, options)") */
  signature?: string;
  /** Symbol type classification */
  symbolType?: 'function' | 'class' | 'interface' | 'type' | 'method' | 'variable' | 'export' | 'enum';
}

/**
 * Result of parsing a single file with tree-sitter.
 */
export interface FileParseResult {
  /** Relative file path from project root */
  filePath: string;
  /** All tags extracted from this file */
  tags: Tag[];
  /** SHA-256 hash of the file content (for cache invalidation) */
  contentHash: string;
}

// ============================================================================
// Merkle Tree Types
// ============================================================================

/**
 * A node in the Merkle tree.
 * Leaf nodes represent files; internal nodes represent directories.
 */
export interface MerkleNode {
  /** Relative path from project root (e.g., "src/runner.ts" or "src/tools") */
  path: string;
  /** SHA-256 hash. Leaf = hash(fileContent). Directory = hash(sorted child hashes) */
  hash: string;
  /** Node type */
  type: 'file' | 'directory';
  /** Children (only for directory nodes), keyed by entry name */
  children?: Map<string, MerkleNode>;
}

/**
 * A complete Merkle tree for a project directory.
 */
export interface MerkleTree {
  /** Root node of the tree */
  root: MerkleNode;
  /** Quick lookup: relative file path -> content hash (leaf nodes only) */
  fileHashes: Map<string, string>;
  /** Total number of files in the tree */
  fileCount: number;
}

/**
 * Result of comparing two Merkle trees.
 */
export interface MerkleDiff {
  /** Files present in both trees but with different content hash */
  changed: string[];
  /** Files present in new tree but not in old tree */
  added: string[];
  /** Files present in old tree but not in new tree */
  removed: string[];
  /** Files present in both trees with identical content hash */
  unchanged: string[];
}

// ============================================================================
// Dependency Graph Types
// ============================================================================

/**
 * A node in the dependency graph (represents a file).
 */
export interface GraphNode {
  /** Relative file path */
  filePath: string;
  /** Number of definitions in this file */
  defCount: number;
  /** PageRank score (set after ranking) */
  score: number;
}

/**
 * A directed edge in the dependency graph.
 * Means: `from` file references a symbol defined in `to` file.
 */
export interface GraphEdge {
  /** File that contains the reference */
  from: string;
  /** File that contains the definition */
  to: string;
  /** Edge weight (default: 1.0 for cross-file refs, 0.1 for self-loops) */
  weight: number;
}

/**
 * The complete dependency graph for the project.
 */
export interface DependencyGraph {
  /** All file nodes, keyed by relative path */
  nodes: Map<string, GraphNode>;
  /** All directed edges */
  edges: GraphEdge[];
}

// ============================================================================
// Ranking Types
// ============================================================================

/**
 * Options for the PageRank ranking algorithm.
 */
export interface RankOptions {
  /** Damping factor (default: 0.85) */
  dampingFactor?: number;
  /** Maximum iterations (default: 20) */
  maxIterations?: number;
  /** Convergence threshold (default: 1e-6) */
  epsilon?: number;
  /** Files to boost in personalization vector (from user input mentions) */
  contextFiles?: string[];
  /** Keywords from user input for path-based boosting */
  contextKeywords?: string[];
}

// ============================================================================
// Rendering Types
// ============================================================================

/**
 * Options for the token-budgeted map renderer.
 */
export interface RenderOptions {
  /** Max tokens for the map output (default: 2048) */
  maxTokens: number;
  /** Display full signatures or just names (default: 'signature') */
  displayMode: 'signature' | 'name-only';
  /** Group output by directory (default: true) */
  groupByDirectory: boolean;
}

// ============================================================================
// Configuration Types
// ============================================================================

/**
 * Configuration for the Repository Map feature.
 * Matches the `repoMap` section in agent-core.json.
 */
export interface RepoMapConfig {
  /** Enable/disable repo map generation (default: true) */
  enabled?: boolean;
  /** Maximum tokens for the rendered map (default: 2048) */
  maxTokens?: number;
  /** Maximum files to scan (default: 5000) */
  maxFiles?: number;
  /** Glob patterns for files to include */
  include?: string[];
  /** Glob patterns for files to exclude */
  exclude?: string[];
  /** Display mode: 'signature' or 'name-only' (default: 'signature') */
  displayMode?: 'signature' | 'name-only';
  /** Group output by directory (default: true) */
  groupByDirectory?: boolean;
}

// ============================================================================
// Generator Types
// ============================================================================

/**
 * Result of generating a repository map.
 */
export interface RepoMapResult {
  /** The rendered map text (for prompt injection) */
  mapText: string;
  /** Number of files included in the map */
  filesIncluded: number;
  /** Total files scanned */
  filesScanned: number;
  /** Number of definitions extracted */
  totalDefinitions: number;
  /** Estimated token count of the map */
  estimatedTokens: number;
  /** Whether cached data was used */
  fromCache: boolean;
  /** Number of files re-parsed (0 if fully cached) */
  filesReparsed: number;
  /** Generation time in milliseconds */
  generationTimeMs: number;
}
