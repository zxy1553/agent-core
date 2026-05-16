/**
 * Dependency Graph Builder (Feature 17 - Analysis Layer)
 *
 * Builds a directed dependency graph from extracted tags.
 * Edges represent "file A depends on file B" (A references something B defines).
 */

import type { Tag, FileParseResult, DependencyGraph, GraphNode, GraphEdge } from './types';
import { getLogger } from '../logger';

const logger = getLogger().child('Graph');

/**
 * Noise threshold: symbols appearing in more than this fraction of files are filtered out.
 */
const NOISE_THRESHOLD = 0.3;

/**
 * Self-loop weight for isolated definitions (prevents dangling nodes).
 */
const SELF_LOOP_WEIGHT = 0.1;

/**
 * Cross-file reference edge weight.
 */
const CROSS_REF_WEIGHT = 1.0;

/**
 * Build a definitions map: symbolName -> Set<filePath> from 'def' tags only.
 */
export function getDefinitionsMap(fileResults: FileParseResult[]): Map<string, Set<string>> {
  const defs = new Map<string, Set<string>>();
  for (const fr of fileResults) {
    for (const tag of fr.tags) {
      if (tag.kind === 'def') {
        let files = defs.get(tag.name);
        if (!files) {
          files = new Set<string>();
          defs.set(tag.name, files);
        }
        files.add(fr.filePath);
      }
    }
  }
  return defs;
}

/**
 * Build a dependency graph from file parse results.
 *
 * Algorithm:
 * 1. Collect all 'def' tags into a definitions map
 * 2. Collect all 'ref' tags by file
 * 3. Compute noise set: symbols referenced in >30% of files
 * 4. For each ref in file A referencing symbol X defined in file B (A != B), add edge A -> B
 * 5. For definitions with no incoming cross-file edges, add self-loop with weight 0.1
 * 6. Build GraphNode for each file with defCount
 */
export function buildGraph(fileResults: FileParseResult[]): DependencyGraph {
  if (fileResults.length === 0) {
    logger.debug('buildGraph called with empty input');
    return { nodes: new Map(), edges: [] };
  }

  const totalFiles = fileResults.length;

  // Step 1: Build definitions map
  const defsMap = getDefinitionsMap(fileResults);

  // Step 2: Collect ref symbols per file and compute ref symbol -> file appearance count
  const refsByFile = new Map<string, Tag[]>();
  const refSymbolFileCount = new Map<string, Set<string>>();

  for (const fr of fileResults) {
    const refs: Tag[] = [];
    for (const tag of fr.tags) {
      if (tag.kind === 'ref') {
        refs.push(tag);
        let fileSet = refSymbolFileCount.get(tag.name);
        if (!fileSet) {
          fileSet = new Set<string>();
          refSymbolFileCount.set(tag.name, fileSet);
        }
        fileSet.add(fr.filePath);
      }
    }
    if (refs.length > 0) {
      refsByFile.set(fr.filePath, refs);
    }
  }

  // Step 3: Determine noise symbols (appear in >30% of files)
  const noiseThresholdCount = NOISE_THRESHOLD * totalFiles;
  const noiseSymbols = new Set<string>();
  for (const [symbol, fileSet] of refSymbolFileCount) {
    if (fileSet.size > noiseThresholdCount) {
      noiseSymbols.add(symbol);
    }
  }

  if (noiseSymbols.size > 0) {
    logger.debug('Filtered noise symbols', {
      count: noiseSymbols.size,
      symbols: Array.from(noiseSymbols).slice(0, 20),
    });
  }

  // Step 4: Build edges (deduplicated)
  const edgeSet = new Set<string>(); // "from|to" for dedup
  const edges: GraphEdge[] = [];
  const filesWithIncomingEdges = new Set<string>();

  for (const [fromFile, refs] of refsByFile) {
    for (const ref of refs) {
      // Skip noise symbols
      if (noiseSymbols.has(ref.name)) {
        continue;
      }

      const defFiles = defsMap.get(ref.name);
      if (!defFiles) {
        continue;
      }

      for (const toFile of defFiles) {
        if (toFile === fromFile) {
          continue;
        }

        const edgeKey = `${fromFile}|${toFile}`;
        if (edgeSet.has(edgeKey)) {
          continue;
        }

        edgeSet.add(edgeKey);
        edges.push({ from: fromFile, to: toFile, weight: CROSS_REF_WEIGHT });
        filesWithIncomingEdges.add(toFile);
      }
    }
  }

  // Step 5: Count defs per file
  const defCountByFile = new Map<string, number>();
  for (const fr of fileResults) {
    let count = 0;
    for (const tag of fr.tags) {
      if (tag.kind === 'def') {
        count++;
      }
    }
    defCountByFile.set(fr.filePath, count);
  }

  // Step 6: Self-loops for definitions with no incoming edges
  const allDefFiles = new Set<string>();
  for (const fileSet of defsMap.values()) {
    for (const f of fileSet) {
      allDefFiles.add(f);
    }
  }

  for (const filePath of allDefFiles) {
    if (!filesWithIncomingEdges.has(filePath)) {
      edges.push({ from: filePath, to: filePath, weight: SELF_LOOP_WEIGHT });
    }
  }

  // Step 7: Build nodes for all files that appear in edges
  const allFilePaths = new Set<string>();
  for (const fr of fileResults) {
    allFilePaths.add(fr.filePath);
  }
  // Also add files that appear in edges but might not be in fileResults
  for (const edge of edges) {
    allFilePaths.add(edge.from);
    allFilePaths.add(edge.to);
  }

  const nodes = new Map<string, GraphNode>();
  for (const filePath of allFilePaths) {
    nodes.set(filePath, {
      filePath,
      defCount: defCountByFile.get(filePath) ?? 0,
      score: 0,
    });
  }

  logger.info('Dependency graph built', {
    nodeCount: nodes.size,
    edgeCount: edges.length,
    noiseSymbolsFiltered: noiseSymbols.size,
  });

  return { nodes, edges };
}
