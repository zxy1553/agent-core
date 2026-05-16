/**
 * PageRank Ranker (Feature 17 - Analysis Layer)
 *
 * Simplified PageRank with personalization vector for ranking
 * files in the dependency graph by importance and relevance.
 */

import type { DependencyGraph, RankOptions } from './types';
import { getLogger } from '../logger';

const logger = getLogger().child('Ranker');

/** Default damping factor */
const DEFAULT_DAMPING = 0.85;

/** Default max iterations */
const DEFAULT_MAX_ITERATIONS = 20;

/** Default convergence threshold */
const DEFAULT_EPSILON = 1e-6;

/**
 * Run PageRank on the dependency graph with optional personalization.
 *
 * Power iteration:
 *   PR_new(i) = (1-d) * personalization(i) + d * sum(PR(j) * weight(j->i) / outWeight(j))
 *
 * Dangling nodes (no outgoing edges) distribute their rank to all nodes uniformly.
 *
 * @returns Map<filePath, score> where scores sum to ~1.0
 */
export function pageRank(
  graph: DependencyGraph,
  options?: RankOptions,
): Map<string, number> {
  const nodes = Array.from(graph.nodes.keys());
  const N = nodes.length;

  if (N === 0) {
    logger.debug('pageRank called on empty graph');
    return new Map();
  }

  const d = options?.dampingFactor ?? DEFAULT_DAMPING;
  const maxIter = options?.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  const epsilon = options?.epsilon ?? DEFAULT_EPSILON;

  // Build index for fast lookup
  const nodeIndex = new Map<string, number>();
  for (let i = 0; i < N; i++) {
    nodeIndex.set(nodes[i], i);
  }

  // Build personalization vector
  const personalization = buildPersonalizationVector(nodes, options);

  // Compute outgoing weight per node
  const outWeight = new Float64Array(N);
  for (const edge of graph.edges) {
    const fromIdx = nodeIndex.get(edge.from);
    if (fromIdx !== undefined) {
      outWeight[fromIdx] += edge.weight;
    }
  }

  // Build incoming edges index: for each node, list of (fromIdx, weight)
  const inEdges: Array<Array<{ fromIdx: number; weight: number }>> = new Array(N);
  for (let i = 0; i < N; i++) {
    inEdges[i] = [];
  }
  for (const edge of graph.edges) {
    const fromIdx = nodeIndex.get(edge.from);
    const toIdx = nodeIndex.get(edge.to);
    if (fromIdx !== undefined && toIdx !== undefined) {
      inEdges[toIdx].push({ fromIdx, weight: edge.weight });
    }
  }

  // Identify dangling nodes (no outgoing edges)
  const isDangling = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    if (outWeight[i] === 0) {
      isDangling[i] = 1;
    }
  }

  // Initialize PR uniformly
  let pr = new Float64Array(N);
  const initVal = 1.0 / N;
  for (let i = 0; i < N; i++) {
    pr[i] = initVal;
  }

  // Power iteration
  let converged = false;
  let iterations = 0;

  for (let iter = 0; iter < maxIter; iter++) {
    iterations = iter + 1;
    const prNew = new Float64Array(N);

    // Compute dangling rank contribution (distributed uniformly)
    let danglingSum = 0;
    for (let i = 0; i < N; i++) {
      if (isDangling[i]) {
        danglingSum += pr[i];
      }
    }
    const danglingContrib = danglingSum / N;

    for (let i = 0; i < N; i++) {
      // Incoming link contributions
      let linkSum = 0;
      for (const { fromIdx, weight } of inEdges[i]) {
        linkSum += pr[fromIdx] * weight / outWeight[fromIdx];
      }

      prNew[i] =
        (1 - d) * personalization[i] +
        d * (linkSum + danglingContrib);
    }

    // Check convergence
    let maxDiff = 0;
    for (let i = 0; i < N; i++) {
      const diff = Math.abs(prNew[i] - pr[i]);
      if (diff > maxDiff) {
        maxDiff = diff;
      }
    }

    pr = prNew;

    if (maxDiff < epsilon) {
      converged = true;
      break;
    }
  }

  logger.debug('PageRank completed', {
    iterations,
    converged,
    nodeCount: N,
  });

  // Build result map
  const result = new Map<string, number>();
  for (let i = 0; i < N; i++) {
    result.set(nodes[i], pr[i]);
  }

  return result;
}

/**
 * Build a normalized personalization vector.
 *
 * - Default: uniform 1/N for all nodes
 * - contextFiles: those files get weight 100/len(contextFiles)
 * - contextKeywords: files whose path contains any keyword get weight 10
 * - All others get weight 1
 * - Normalized so sum = 1.0
 */
function buildPersonalizationVector(
  nodes: string[],
  options?: RankOptions,
): Float64Array {
  const N = nodes.length;
  const vec = new Float64Array(N);

  const contextFiles = options?.contextFiles;
  const contextKeywords = options?.contextKeywords;

  if (!contextFiles?.length && !contextKeywords?.length) {
    // Uniform
    const val = 1.0 / N;
    for (let i = 0; i < N; i++) {
      vec[i] = val;
    }
    return vec;
  }

  const contextFileSet = new Set(contextFiles ?? []);
  const contextFileWeight = contextFiles?.length
    ? 100 / contextFiles.length
    : 0;

  for (let i = 0; i < N; i++) {
    const filePath = nodes[i];

    if (contextFileSet.has(filePath)) {
      vec[i] = contextFileWeight;
      continue;
    }

    let keywordMatch = false;
    if (contextKeywords?.length) {
      const lowerPath = filePath.toLowerCase();
      for (const kw of contextKeywords) {
        if (lowerPath.includes(kw.toLowerCase())) {
          keywordMatch = true;
          break;
        }
      }
    }

    vec[i] = keywordMatch ? 10 : 1;
  }

  // Normalize
  let sum = 0;
  for (let i = 0; i < N; i++) {
    sum += vec[i];
  }
  if (sum > 0) {
    for (let i = 0; i < N; i++) {
      vec[i] /= sum;
    }
  }

  return vec;
}

/**
 * Convenience function: rank files based on the dependency graph and user input.
 *
 * Extracts potential file paths and keywords from userInput, then runs pageRank
 * with appropriate contextFiles and contextKeywords.
 */
export function rankFiles(
  graph: DependencyGraph,
  userInput: string,
): Map<string, number> {
  const { contextFiles, contextKeywords } = extractContext(userInput, graph);

  logger.debug('rankFiles context extraction', {
    contextFiles,
    contextKeywords,
    userInput: userInput.slice(0, 100),
  });

  return pageRank(graph, { contextFiles, contextKeywords });
}

/**
 * Extract context files and keywords from user input.
 *
 * - Split on whitespace and common separators
 * - Words containing '.' or '/' are treated as potential file paths
 * - Words in camelCase or snake_case are treated as code identifiers/keywords
 * - File paths that exist in the graph are returned as contextFiles
 * - Everything else is returned as contextKeywords
 */
function extractContext(
  userInput: string,
  graph: DependencyGraph,
): { contextFiles: string[]; contextKeywords: string[] } {
  // Split on whitespace and common separators
  const tokens = userInput.split(/[\s,;:'"()[\]{}]+/).filter(Boolean);

  const contextFiles: string[] = [];
  const contextKeywords: string[] = [];

  // Patterns for code-like identifiers
  const filePathPattern = /[./\\]/;
  const camelCasePattern = /[a-z][A-Z]/;
  const snakeCasePattern = /_[a-z]/;

  for (const token of tokens) {
    // Skip very short tokens
    if (token.length < 2) {
      continue;
    }

    // Check if it looks like a file path
    if (filePathPattern.test(token)) {
      // Normalize path separators
      const normalized = token.replace(/\\/g, '/');

      // Check if it matches any node in the graph
      if (graph.nodes.has(normalized)) {
        contextFiles.push(normalized);
      } else {
        // Try as a keyword (partial path match)
        contextKeywords.push(normalized);
      }
      continue;
    }

    // Check if it looks like a code identifier
    if (camelCasePattern.test(token) || snakeCasePattern.test(token)) {
      contextKeywords.push(token);
    }
  }

  return { contextFiles, contextKeywords };
}
