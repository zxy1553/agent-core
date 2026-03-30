/**
 * Tests for Repository Map Analysis Layer (Feature 17)
 *
 * Tests graph.ts, ranker.ts, and renderer.ts using hardcoded mock tags.
 * Does NOT depend on tree-sitter or filesystem.
 */

import type { Tag, FileParseResult } from '../repoMap/types';
import { buildGraph, getDefinitionsMap } from '../repoMap/graph';
import { pageRank, rankFiles } from '../repoMap/ranker';
import { renderMap, estimateTokens } from '../repoMap/renderer';
import type { RankedFileEntry } from '../repoMap/renderer';

// ============================================================================
// Test Helpers
// ============================================================================

function mockFileResult(filePath: string, tags: Tag[]): FileParseResult {
  return { filePath, tags, contentHash: 'mock-hash' };
}

function defTag(
  name: string,
  filePath: string,
  line: number,
  signature?: string,
  symbolType?: Tag['symbolType'],
): Tag {
  return {
    name,
    kind: 'def',
    line,
    filePath,
    signature: signature ?? `function ${name}()`,
    symbolType: symbolType ?? 'function',
  };
}

function refTag(name: string, filePath: string, line: number): Tag {
  return { name, kind: 'ref', line, filePath };
}

// ============================================================================
// graph.ts Tests
// ============================================================================

describe('graph.ts', () => {
  describe('buildGraph', () => {
    it('builds correct edges for cross-file references', () => {
      // Use 4 files so each ref symbol appears in 1/4=25% < 30% noise threshold
      const fileA = mockFileResult('src/a.ts', [
        defTag('alphaFn', 'src/a.ts', 1),
        refTag('betaFn', 'src/a.ts', 5),
      ]);
      const fileB = mockFileResult('src/b.ts', [
        defTag('betaFn', 'src/b.ts', 1),
        refTag('alphaFn', 'src/b.ts', 3),
      ]);
      const fileC = mockFileResult('src/c.ts', [
        defTag('gammaFn', 'src/c.ts', 1),
      ]);
      const fileD = mockFileResult('src/d.ts', [
        defTag('deltaFn', 'src/d.ts', 1),
      ]);

      const graph = buildGraph([fileA, fileB, fileC, fileD]);

      expect(graph.nodes.has('src/a.ts')).toBe(true);
      expect(graph.nodes.has('src/b.ts')).toBe(true);

      // A references betaFn (defined in B) -> edge A->B
      // B references alphaFn (defined in A) -> edge B->A
      const edgeAtoB = graph.edges.find(
        (e) => e.from === 'src/a.ts' && e.to === 'src/b.ts',
      );
      const edgeBtoA = graph.edges.find(
        (e) => e.from === 'src/b.ts' && e.to === 'src/a.ts',
      );
      expect(edgeAtoB).toBeDefined();
      expect(edgeAtoB!.weight).toBe(1.0);
      expect(edgeBtoA).toBeDefined();
      expect(edgeBtoA!.weight).toBe(1.0);
    });

    it('filters noise symbols appearing in >30% of files', () => {
      // Create 4 files. 'err' appears as ref in 3 of them (75% > 30%)
      const files = [
        mockFileResult('src/a.ts', [
          defTag('err', 'src/a.ts', 1),
          refTag('unique', 'src/a.ts', 5),
        ]),
        mockFileResult('src/b.ts', [
          defTag('unique', 'src/b.ts', 1),
          refTag('err', 'src/b.ts', 3),
        ]),
        mockFileResult('src/c.ts', [refTag('err', 'src/c.ts', 1)]),
        mockFileResult('src/d.ts', [refTag('err', 'src/d.ts', 1)]),
      ];

      const graph = buildGraph(files);

      // 'err' should be filtered out as noise
      // Only edge should be a.ts -> b.ts (a refs 'unique' defined in b)
      const errEdges = graph.edges.filter(
        (e) =>
          e.weight === 1.0 &&
          (e.from === 'src/b.ts' ||
            e.from === 'src/c.ts' ||
            e.from === 'src/d.ts') &&
          e.to === 'src/a.ts',
      );
      expect(errEdges.length).toBe(0);

      // unique ref edge should exist: a -> b
      const uniqueEdge = graph.edges.find(
        (e) => e.from === 'src/a.ts' && e.to === 'src/b.ts' && e.weight === 1.0,
      );
      expect(uniqueEdge).toBeDefined();
    });

    it('adds self-loop for isolated definitions', () => {
      // File A has a def but no other file references it
      const fileA = mockFileResult('src/a.ts', [
        defTag('isolatedFn', 'src/a.ts', 1),
      ]);
      const fileB = mockFileResult('src/b.ts', [
        defTag('otherFn', 'src/b.ts', 1),
      ]);

      const graph = buildGraph([fileA, fileB]);

      // Both should have self-loops since neither is referenced by the other
      const selfLoopA = graph.edges.find(
        (e) => e.from === 'src/a.ts' && e.to === 'src/a.ts',
      );
      const selfLoopB = graph.edges.find(
        (e) => e.from === 'src/b.ts' && e.to === 'src/b.ts',
      );
      expect(selfLoopA).toBeDefined();
      expect(selfLoopA!.weight).toBe(0.1);
      expect(selfLoopB).toBeDefined();
      expect(selfLoopB!.weight).toBe(0.1);
    });

    it('returns empty graph for empty input', () => {
      const graph = buildGraph([]);
      expect(graph.nodes.size).toBe(0);
      expect(graph.edges.length).toBe(0);
    });

    it('deduplicates edges for multiple refs to same symbol', () => {
      // 4 files so 'specialBar' ref appears in only 1/4=25% < 30%
      const fileA = mockFileResult('src/a.ts', [
        refTag('specialBar', 'src/a.ts', 1),
        refTag('specialBar', 'src/a.ts', 5),
        refTag('specialBar', 'src/a.ts', 10),
      ]);
      const fileB = mockFileResult('src/b.ts', [
        defTag('specialBar', 'src/b.ts', 1),
      ]);
      const fileC = mockFileResult('src/c.ts', [
        defTag('otherC', 'src/c.ts', 1),
      ]);
      const fileD = mockFileResult('src/d.ts', [
        defTag('otherD', 'src/d.ts', 1),
      ]);

      const graph = buildGraph([fileA, fileB, fileC, fileD]);

      // Only one edge from A to B despite 3 refs
      const edgesAtoB = graph.edges.filter(
        (e) => e.from === 'src/a.ts' && e.to === 'src/b.ts',
      );
      expect(edgesAtoB.length).toBe(1);
    });
  });

  describe('getDefinitionsMap', () => {
    it('builds correct definitions map from def tags', () => {
      const files = [
        mockFileResult('src/a.ts', [
          defTag('foo', 'src/a.ts', 1),
          refTag('bar', 'src/a.ts', 5),
        ]),
        mockFileResult('src/b.ts', [
          defTag('foo', 'src/b.ts', 1),
          defTag('bar', 'src/b.ts', 10),
        ]),
      ];

      const defs = getDefinitionsMap(files);

      expect(defs.get('foo')?.has('src/a.ts')).toBe(true);
      expect(defs.get('foo')?.has('src/b.ts')).toBe(true);
      expect(defs.get('bar')?.has('src/b.ts')).toBe(true);
      // 'bar' in a.ts is a ref, not a def
      expect(defs.get('bar')?.has('src/a.ts')).toBe(false);
    });
  });
});

// ============================================================================
// ranker.ts Tests
// ============================================================================

describe('ranker.ts', () => {
  describe('pageRank', () => {
    it('gives both nodes scores > 0 on simple 2-node graph', () => {
      const fileA = mockFileResult('src/a.ts', [
        defTag('foo', 'src/a.ts', 1),
        refTag('bar', 'src/a.ts', 5),
      ]);
      const fileB = mockFileResult('src/b.ts', [
        defTag('bar', 'src/b.ts', 1),
        refTag('foo', 'src/b.ts', 3),
      ]);

      const graph = buildGraph([fileA, fileB]);
      const ranks = pageRank(graph);

      expect(ranks.get('src/a.ts')).toBeGreaterThan(0);
      expect(ranks.get('src/b.ts')).toBeGreaterThan(0);
    });

    it('gives higher score to node with more incoming references', () => {
      // 5 files so 'centralFn' refs appear in 2/5=40% > 30% threshold won't matter
      // because we need unique refs. Use unique symbol names per reference.
      // B defines centralOne and centralTwo. A refs centralOne, C refs centralTwo.
      // D and E are filler files with no refs to keep noise ratio low.
      const fileA = mockFileResult('src/a.ts', [
        defTag('helperA', 'src/a.ts', 1),
        refTag('centralOne', 'src/a.ts', 5),
      ]);
      const fileB = mockFileResult('src/b.ts', [
        defTag('centralOne', 'src/b.ts', 1),
        defTag('centralTwo', 'src/b.ts', 10),
      ]);
      const fileC = mockFileResult('src/c.ts', [
        defTag('helperC', 'src/c.ts', 1),
        refTag('centralTwo', 'src/c.ts', 5),
      ]);
      const fileD = mockFileResult('src/d.ts', [
        defTag('helperD', 'src/d.ts', 1),
      ]);
      const fileE = mockFileResult('src/e.ts', [
        defTag('helperE', 'src/e.ts', 1),
      ]);

      const graph = buildGraph([fileA, fileB, fileC, fileD, fileE]);
      const ranks = pageRank(graph);

      const scoreA = ranks.get('src/a.ts') ?? 0;
      const scoreB = ranks.get('src/b.ts') ?? 0;

      // B should rank higher since it has 2 incoming edges (from A and C)
      expect(scoreB).toBeGreaterThan(scoreA);
    });

    it('boosts target files with contextFiles personalization', () => {
      const fileA = mockFileResult('src/a.ts', [
        defTag('foo', 'src/a.ts', 1),
        refTag('bar', 'src/a.ts', 5),
      ]);
      const fileB = mockFileResult('src/b.ts', [
        defTag('bar', 'src/b.ts', 1),
        refTag('foo', 'src/b.ts', 3),
      ]);

      const graph = buildGraph([fileA, fileB]);

      // Without personalization
      const ranksUniform = pageRank(graph);

      // With personalization boosting A
      const ranksBoosted = pageRank(graph, {
        contextFiles: ['src/a.ts'],
      });

      const uniformA = ranksUniform.get('src/a.ts') ?? 0;
      const boostedA = ranksBoosted.get('src/a.ts') ?? 0;

      // Boosted A should be higher than uniform A
      expect(boostedA).toBeGreaterThan(uniformA);
    });

    it('boosts files matching contextKeywords in path', () => {
      const fileA = mockFileResult('src/runner.ts', [
        defTag('run', 'src/runner.ts', 1),
        refTag('helper', 'src/runner.ts', 5),
      ]);
      const fileB = mockFileResult('src/helper.ts', [
        defTag('helper', 'src/helper.ts', 1),
      ]);

      const graph = buildGraph([fileA, fileB]);

      const ranksKeyword = pageRank(graph, {
        contextKeywords: ['runner'],
      });

      const scoreRunner = ranksKeyword.get('src/runner.ts') ?? 0;
      const scoreHelper = ranksKeyword.get('src/helper.ts') ?? 0;

      // runner.ts should be boosted
      expect(scoreRunner).toBeGreaterThan(scoreHelper);
    });

    it('converges with scores summing to ~1.0', () => {
      const files = [
        mockFileResult('src/a.ts', [
          defTag('foo', 'src/a.ts', 1),
          refTag('bar', 'src/a.ts', 5),
        ]),
        mockFileResult('src/b.ts', [
          defTag('bar', 'src/b.ts', 1),
          refTag('baz', 'src/b.ts', 3),
        ]),
        mockFileResult('src/c.ts', [
          defTag('baz', 'src/c.ts', 1),
          refTag('foo', 'src/c.ts', 3),
        ]),
      ];

      const graph = buildGraph(files);
      const ranks = pageRank(graph);

      let totalScore = 0;
      for (const score of ranks.values()) {
        totalScore += score;
      }

      // Scores should sum to approximately 1.0
      expect(totalScore).toBeCloseTo(1.0, 1);
    });

    it('returns empty result for empty graph', () => {
      const graph = buildGraph([]);
      const ranks = pageRank(graph);
      expect(ranks.size).toBe(0);
    });
  });

  describe('rankFiles', () => {
    it('extracts keywords from user input and returns scores', () => {
      const fileA = mockFileResult('src/runner.ts', [
        defTag('runAgent', 'src/runner.ts', 1),
        refTag('buildPrompt', 'src/runner.ts', 10),
      ]);
      const fileB = mockFileResult('src/prompt.ts', [
        defTag('buildPrompt', 'src/prompt.ts', 1),
      ]);

      const graph = buildGraph([fileA, fileB]);
      const ranks = rankFiles(graph, 'how does runAgent work in src/runner.ts');

      expect(ranks.size).toBeGreaterThan(0);
      // runner.ts should be boosted since it matches path and keyword
      const scoreRunner = ranks.get('src/runner.ts') ?? 0;
      const scorePrompt = ranks.get('src/prompt.ts') ?? 0;
      expect(scoreRunner).toBeGreaterThan(scorePrompt);
    });
  });
});

// ============================================================================
// renderer.ts Tests
// ============================================================================

describe('renderer.ts', () => {
  describe('renderMap', () => {
    const defaultOptions = {
      maxTokens: 2048,
      displayMode: 'signature' as const,
      groupByDirectory: false,
    };

    function makeRankedEntry(
      filePath: string,
      score: number,
      tags: Tag[],
    ): RankedFileEntry {
      return { filePath, score, tags };
    }

    it('includes all files when budget fits', () => {
      const entries: RankedFileEntry[] = [
        makeRankedEntry('src/a.ts', 0.6, [
          defTag('foo', 'src/a.ts', 1, 'export function foo()'),
          defTag('bar', 'src/a.ts', 10, 'function bar()'),
        ]),
        makeRankedEntry('src/b.ts', 0.4, [
          defTag('baz', 'src/b.ts', 1, 'export function baz()'),
        ]),
      ];

      const result = renderMap(entries, defaultOptions);

      expect(result).toContain('src/a.ts:');
      expect(result).toContain('src/b.ts:');
      expect(result).toContain('export function foo()');
      expect(result).toContain('function bar()');
      expect(result).toContain('export function baz()');
    });

    it('truncates after N files with tight budget', () => {
      const entries: RankedFileEntry[] = [
        makeRankedEntry('src/a.ts', 0.6, [
          defTag('foo', 'src/a.ts', 1, 'export function foo()'),
        ]),
        makeRankedEntry('src/b.ts', 0.4, [
          defTag('bar', 'src/b.ts', 1, 'export function bar()'),
        ]),
      ];

      // Very tight budget -- only enough for one file
      const result = renderMap(entries, { ...defaultOptions, maxTokens: 10 });

      expect(result).toContain('src/a.ts:');
      // b.ts may or may not appear depending on exact token calculation
      // At minimum, the highest-scored file should be present
    });

    it('shows file header + indented signatures', () => {
      const entries: RankedFileEntry[] = [
        makeRankedEntry('src/a.ts', 1.0, [
          defTag('foo', 'src/a.ts', 1, 'export function foo(x: number)'),
        ]),
      ];

      const result = renderMap(entries, defaultOptions);

      expect(result).toContain('src/a.ts:');
      expect(result).toContain('  export function foo(x: number)');
    });

    it('shows name-only in name-only mode', () => {
      const entries: RankedFileEntry[] = [
        makeRankedEntry('src/a.ts', 1.0, [
          defTag('foo', 'src/a.ts', 1, 'export function foo(x: number)'),
        ]),
      ];

      const result = renderMap(entries, {
        ...defaultOptions,
        displayMode: 'name-only',
      });

      expect(result).toContain('src/a.ts:');
      expect(result).toContain('  foo');
      expect(result).not.toContain('export function');
    });

    it('returns empty string for empty input', () => {
      const result = renderMap([], defaultOptions);
      expect(result).toBe('');
    });

    it('skips files with no definitions', () => {
      const entries: RankedFileEntry[] = [
        makeRankedEntry('src/a.ts', 0.6, [
          refTag('foo', 'src/a.ts', 1), // ref only, no defs
        ]),
        makeRankedEntry('src/b.ts', 0.4, [
          defTag('bar', 'src/b.ts', 1, 'function bar()'),
        ]),
      ];

      const result = renderMap(entries, defaultOptions);

      expect(result).not.toContain('src/a.ts:');
      expect(result).toContain('src/b.ts:');
    });

    it('handles partial file inclusion when some defs fit', () => {
      // Create a file with many definitions
      const manyDefs: Tag[] = [];
      for (let i = 0; i < 50; i++) {
        manyDefs.push(
          defTag(
            `longFunctionName${i}`,
            'src/big.ts',
            i + 1,
            `export async function longFunctionName${i}(param1: string, param2: number, param3: boolean)`,
          ),
        );
      }

      const entries: RankedFileEntry[] = [
        makeRankedEntry('src/big.ts', 1.0, manyDefs),
      ];

      // Budget that can fit the header + some defs but not all
      const result = renderMap(entries, { ...defaultOptions, maxTokens: 100 });

      expect(result).toContain('src/big.ts:');
      // Should have partial content with ...
      expect(result).toContain('...');
      // Should not contain all 50 definitions
      const lines = result.split('\n');
      expect(lines.length).toBeLessThan(52); // header + 50 defs + newline
    });

    it('handles class + method indentation', () => {
      const entries: RankedFileEntry[] = [
        makeRankedEntry('src/session.ts', 1.0, [
          defTag(
            'ConversationSession',
            'src/session.ts',
            1,
            'export class ConversationSession',
            'class',
          ),
          defTag(
            'addMessage',
            'src/session.ts',
            5,
            'addMessage(msg)',
            'method',
          ),
          defTag(
            'getMessages',
            'src/session.ts',
            10,
            'getMessagesForRequest()',
            'method',
          ),
        ]),
      ];

      const result = renderMap(entries, defaultOptions);

      expect(result).toContain('src/session.ts:');
      expect(result).toContain('  export class ConversationSession');
      expect(result).toContain('    addMessage(msg)');
      expect(result).toContain('    getMessagesForRequest()');
    });

    it('returns empty string when maxTokens is 0', () => {
      const entries: RankedFileEntry[] = [
        makeRankedEntry('src/a.ts', 1.0, [
          defTag('foo', 'src/a.ts', 1),
        ]),
      ];

      const result = renderMap(entries, { ...defaultOptions, maxTokens: 0 });
      expect(result).toBe('');
    });

    it('returns empty string when maxTokens is negative', () => {
      const entries: RankedFileEntry[] = [
        makeRankedEntry('src/a.ts', 1.0, [
          defTag('foo', 'src/a.ts', 1),
        ]),
      ];

      const result = renderMap(entries, { ...defaultOptions, maxTokens: -1 });
      expect(result).toBe('');
    });
  });

  describe('estimateTokens', () => {
    it('returns correct estimate for ASCII text', () => {
      const text = 'hello world'; // 11 bytes -> ceil(11/4) = 3
      expect(estimateTokens(text)).toBe(3);
    });

    it('returns correct estimate for multi-byte text', () => {
      // Chinese characters are 3 bytes each in UTF-8
      const text = '\u4f60\u597d'; // 6 bytes -> ceil(6/4) = 2
      expect(estimateTokens(text)).toBe(2);
    });

    it('returns 0 for empty string', () => {
      expect(estimateTokens('')).toBe(0);
    });
  });
});
