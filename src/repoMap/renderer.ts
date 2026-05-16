/**
 * Token-Budgeted Map Renderer (Feature 17 - Analysis Layer)
 *
 * Renders a tree-structured output of ranked files with their definitions,
 * respecting a token budget.
 */

import type { Tag, RenderOptions } from './types';
import { getLogger } from '../logger';

const logger = getLogger().child('Renderer');

/**
 * Input item for rendering: a file with its score and tags.
 */
export interface RankedFileEntry {
  filePath: string;
  score: number;
  tags: Tag[];
}

/**
 * Estimate token count from text using byte-length / 4 heuristic.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, 'utf-8') / 4);
}

/**
 * Render a token-budgeted repository map.
 *
 * Algorithm:
 * 1. Sort files by score descending
 * 2. For each file, filter to 'def' tags, sort by line
 * 3. Render file header + indented definitions
 * 4. Track token budget; truncate or skip when exceeded
 *
 * @returns The rendered map text
 */
export function renderMap(
  rankedFiles: RankedFileEntry[],
  options: RenderOptions,
): string {
  if (!rankedFiles.length || options.maxTokens <= 0) {
    return '';
  }

  // Sort by score descending (verify caller's order)
  const sorted = [...rankedFiles].sort((a, b) => b.score - a.score);

  let usedTokens = 0;
  const blocks: string[] = [];

  if (options.groupByDirectory) {
    const rendered = renderGroupedByDirectory(sorted, options, usedTokens);
    return rendered;
  }

  for (const entry of sorted) {
    const defTags = entry.tags
      .filter((t) => t.kind === 'def')
      .sort((a, b) => a.line - b.line);

    // Skip files with no definitions
    if (defTags.length === 0) {
      continue;
    }

    const block = renderFileBlock(entry.filePath, defTags, options.displayMode);

    const blockTokens = estimateTokens(block);

    if (usedTokens + blockTokens <= options.maxTokens) {
      blocks.push(block);
      usedTokens += blockTokens;
    } else {
      // Try partial inclusion
      const partial = renderPartialBlock(
        entry.filePath,
        defTags,
        options.displayMode,
        options.maxTokens - usedTokens,
      );
      if (partial) {
        blocks.push(partial);
      }
      // Budget exhausted
      break;
    }
  }

  const result = blocks.join('\n');

  logger.debug('renderMap completed', {
    filesIncluded: blocks.length,
    estimatedTokens: estimateTokens(result),
    maxTokens: options.maxTokens,
  });

  return result;
}

/**
 * Render a complete file block with header and definitions.
 */
function renderFileBlock(
  filePath: string,
  defTags: Tag[],
  displayMode: 'signature' | 'name-only',
): string {
  const lines: string[] = [];
  lines.push(`${filePath}:`);

  let currentClass: string | undefined;

  for (const tag of defTags) {
    const isMethod = tag.symbolType === 'method';
    const isClassDef = tag.symbolType === 'class';

    if (isClassDef) {
      currentClass = tag.name;
      lines.push(`  ${formatTag(tag, displayMode)}`);
    } else if (isMethod && currentClass) {
      // Indent methods inside classes further
      lines.push(`    ${formatTag(tag, displayMode)}`);
    } else {
      // Reset class context for non-method, non-class tags
      if (!isMethod) {
        currentClass = undefined;
      }
      lines.push(`  ${formatTag(tag, displayMode)}`);
    }
  }

  return lines.join('\n');
}

/**
 * Render a partial file block that fits within the remaining token budget.
 * Returns null if even the header doesn't fit.
 */
function renderPartialBlock(
  filePath: string,
  defTags: Tag[],
  displayMode: 'signature' | 'name-only',
  remainingTokens: number,
): string | null {
  const header = `${filePath}:`;
  const headerTokens = estimateTokens(header + '\n');

  if (headerTokens > remainingTokens) {
    return null;
  }

  const lines: string[] = [header];
  let usedTokens = headerTokens;
  let currentClass: string | undefined;

  for (const tag of defTags) {
    const isMethod = tag.symbolType === 'method';
    const isClassDef = tag.symbolType === 'class';

    let line: string;
    if (isClassDef) {
      currentClass = tag.name;
      line = `  ${formatTag(tag, displayMode)}`;
    } else if (isMethod && currentClass) {
      line = `    ${formatTag(tag, displayMode)}`;
    } else {
      if (!isMethod) {
        currentClass = undefined;
      }
      line = `  ${formatTag(tag, displayMode)}`;
    }

    const lineTokens = estimateTokens(line + '\n');
    if (usedTokens + lineTokens > remainingTokens) {
      lines.push('  ...');
      break;
    }

    lines.push(line);
    usedTokens += lineTokens;
  }

  return lines.join('\n');
}

/**
 * Format a single tag for display.
 */
function formatTag(tag: Tag, displayMode: 'signature' | 'name-only'): string {
  if (displayMode === 'name-only') {
    return tag.name;
  }
  return tag.signature ?? tag.name;
}

/**
 * Render files grouped by directory.
 */
function renderGroupedByDirectory(
  sorted: RankedFileEntry[],
  options: RenderOptions,
  initialUsedTokens: number,
): string {
  // Group files by directory
  const dirGroups = new Map<string, RankedFileEntry[]>();
  for (const entry of sorted) {
    const lastSlash = entry.filePath.lastIndexOf('/');
    const dir = lastSlash >= 0 ? entry.filePath.slice(0, lastSlash) : '.';
    let group = dirGroups.get(dir);
    if (!group) {
      group = [];
      dirGroups.set(dir, group);
    }
    group.push(entry);
  }

  // Order directories by the highest-scoring file in each
  const dirOrder = Array.from(dirGroups.entries()).sort(
    (a, b) => b[1][0].score - a[1][0].score,
  );

  let usedTokens = initialUsedTokens;
  const blocks: string[] = [];
  let budgetExhausted = false;

  for (const [, entries] of dirOrder) {
    if (budgetExhausted) break;

    for (const entry of entries) {
      if (budgetExhausted) break;

      const defTags = entry.tags
        .filter((t) => t.kind === 'def')
        .sort((a, b) => a.line - b.line);

      if (defTags.length === 0) continue;

      const block = renderFileBlock(entry.filePath, defTags, options.displayMode);
      const blockTokens = estimateTokens(block);

      if (usedTokens + blockTokens <= options.maxTokens) {
        blocks.push(block);
        usedTokens += blockTokens;
      } else {
        const partial = renderPartialBlock(
          entry.filePath,
          defTags,
          options.displayMode,
          options.maxTokens - usedTokens,
        );
        if (partial) {
          blocks.push(partial);
        }
        budgetExhausted = true;
      }
    }
  }

  return blocks.join('\n');
}
