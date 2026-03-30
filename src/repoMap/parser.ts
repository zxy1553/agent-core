/**
 * Tree-sitter WASM Parser for Repository Map (Feature 17 - Parse Layer)
 *
 * Parses source files using tree-sitter WASM bindings and .scm query patterns
 * to extract code tags (definitions and references).
 */

import Parser from 'web-tree-sitter';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { Tag, FileParseResult } from './types';
import { getLogger } from '../logger';

const logger = getLogger().child('TreeSitterParser');

// ---------------------------------------------------------------------------
// Language Mapping
// ---------------------------------------------------------------------------

/** Maps file extensions to tree-sitter language identifiers. */
export const EXTENSION_TO_LANGUAGE: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
};

/**
 * Maps a definition capture name suffix to a symbolType.
 * e.g., capture name "definition.function" -> symbolType "function"
 */
const DEFINITION_SYMBOL_MAP: Record<string, Tag['symbolType']> = {
  function: 'function',
  class: 'class',
  interface: 'interface',
  type: 'type',
  method: 'method',
  variable: 'variable',
  enum: 'enum',
};

// ---------------------------------------------------------------------------
// TreeSitterParser
// ---------------------------------------------------------------------------

export class TreeSitterParser {
  private parser: Parser | null = null;
  private languages: Map<string, Parser.Language> = new Map();
  private queryCache: Map<string, string> = new Map();
  private initialized: boolean = false;

  // -----------------------------------------------------------------------
  // Public API
  // -----------------------------------------------------------------------

  /** Initialize the WASM parser. Must be called once before parsing. */
  async init(): Promise<void> {
    if (this.initialized) return;

    const wasmPath = this.resolveTreeSitterWasm();
    if (wasmPath) {
      logger.debug('Initializing web-tree-sitter', { wasmPath });
      await Parser.init({
        locateFile: () => wasmPath,
      });
    } else {
      logger.debug('Initializing web-tree-sitter with default WASM resolution');
      await Parser.init();
    }

    this.parser = new Parser();
    this.initialized = true;
    logger.info('Tree-sitter parser initialized');
  }

  /** Load a language grammar. Returns false if grammar not available. */
  async loadLanguage(languageId: string): Promise<boolean> {
    if (this.languages.has(languageId)) {
      return true;
    }

    const wasmPath = this.resolveLanguageWasm(languageId);
    if (!wasmPath) {
      logger.warn('Language grammar WASM not found', { languageId });
      return false;
    }

    try {
      logger.debug('Loading language grammar', { languageId, wasmPath });
      const language = await Parser.Language.load(wasmPath);
      this.languages.set(languageId, language);
      logger.info('Language grammar loaded', { languageId });
      return true;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error('Failed to load language grammar', { languageId, error: message });
      return false;
    }
  }

  /** Parse a single file and extract tags (definitions + references). */
  async parseFile(filePath: string, content: string, rootDir: string): Promise<FileParseResult> {
    const relativePath = path.relative(rootDir, filePath).replace(/\\/g, '/');
    const contentHash = crypto.createHash('sha256').update(content).digest('hex');

    const languageId = this.getLanguageId(filePath);
    if (!languageId) {
      logger.debug('Unsupported file extension, returning empty tags', { filePath: relativePath });
      return { filePath: relativePath, tags: [], contentHash };
    }

    if (!this.parser) {
      logger.error('Parser not initialized. Call init() first.');
      return { filePath: relativePath, tags: [], contentHash };
    }

    const loaded = await this.loadLanguage(languageId);
    if (!loaded) {
      logger.debug('Could not load language, returning empty tags', { filePath: relativePath, languageId });
      return { filePath: relativePath, tags: [], contentHash };
    }

    const language = this.languages.get(languageId);
    if (!language) {
      return { filePath: relativePath, tags: [], contentHash };
    }

    this.parser.setLanguage(language);
    const tree = this.parser.parse(content);

    const tags = this.extractTags(tree, language, languageId, content, relativePath);
    tree.delete();

    logger.debug('Parsed file', { filePath: relativePath, tagCount: tags.length });
    return { filePath: relativePath, tags, contentHash };
  }

  /** Get the language ID for a file extension. Returns null for unsupported. */
  getLanguageId(filePath: string): string | null {
    const ext = path.extname(filePath).toLowerCase();
    return EXTENSION_TO_LANGUAGE[ext] ?? null;
  }

  /** Check if parser is initialized */
  isInitialized(): boolean {
    return this.initialized;
  }

  /** Cleanup resources */
  dispose(): void {
    if (this.parser) {
      this.parser.delete();
      this.parser = null;
    }
    this.languages.clear();
    this.queryCache.clear();
    this.initialized = false;
    logger.debug('Parser disposed');
  }

  // -----------------------------------------------------------------------
  // Private: WASM Resolution
  // -----------------------------------------------------------------------

  /** Resolve the core tree-sitter.wasm path. */
  private resolveTreeSitterWasm(): string | null {
    const candidates = [
      path.resolve(__dirname, '../../node_modules/web-tree-sitter/tree-sitter.wasm'),
      path.resolve(process.cwd(), 'node_modules/web-tree-sitter/tree-sitter.wasm'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  /** Resolve the WASM file for a specific language grammar. */
  private resolveLanguageWasm(languageId: string): string | null {
    const wasmName = `tree-sitter-${languageId}.wasm`;
    const candidates = [
      // Bundled grammars alongside the source
      path.resolve(__dirname, 'grammars', wasmName),
      // Grammars at project root
      path.resolve(process.cwd(), 'grammars', wasmName),
      // node_modules fallback (some packages put .wasm here)
      path.resolve(process.cwd(), 'node_modules', `tree-sitter-${languageId}`, wasmName),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  // -----------------------------------------------------------------------
  // Private: Tag Extraction
  // -----------------------------------------------------------------------

  /** Load the .scm query file for a given language. Returns null if not found. */
  private loadQuerySource(languageId: string): string | null {
    if (this.queryCache.has(languageId)) {
      return this.queryCache.get(languageId)!;
    }

    const candidates = [
      path.resolve(__dirname, 'queries', `${languageId}.scm`),
      path.resolve(process.cwd(), 'src', 'repoMap', 'queries', `${languageId}.scm`),
    ];

    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) {
          const source = fs.readFileSync(candidate, 'utf-8');
          this.queryCache.set(languageId, source);
          logger.debug('Loaded query file', { languageId, path: candidate });
          return source;
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        logger.warn('Failed to read query file', { languageId, path: candidate, error: message });
      }
    }

    logger.warn('Query file not found for language', { languageId });
    return null;
  }

  /** Extract tags from a parsed tree using .scm queries. */
  private extractTags(
    tree: Parser.Tree,
    language: Parser.Language,
    languageId: string,
    content: string,
    relativePath: string,
  ): Tag[] {
    const querySource = this.loadQuerySource(languageId);
    if (!querySource) {
      return [];
    }

    let query: Parser.Query;
    try {
      query = language.query(querySource);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error('Failed to compile query', { languageId, error: message });
      return [];
    }

    const lines = content.split('\n');
    const matches = query.matches(tree.rootNode);
    const tags: Tag[] = [];
    const seenDefs = new Set<string>(); // dedupe: "name:line"

    for (const match of matches) {
      const tag = this.matchToTag(match, lines, relativePath);
      if (tag) {
        if (tag.kind === 'def') {
          const key = `${tag.name}:${tag.line}`;
          if (seenDefs.has(key)) continue;
          seenDefs.add(key);
        }
        tags.push(tag);
      }
    }

    query.delete();
    return tags;
  }

  /** Convert a single query match into a Tag, or null if not applicable. */
  private matchToTag(
    match: Parser.QueryMatch,
    lines: string[],
    relativePath: string,
  ): Tag | null {
    // A match may have multiple captures. We need to find the @name capture
    // and the outer @definition.* or @reference capture.
    let nameNode: Parser.SyntaxNode | null = null;
    let kind: 'def' | 'ref' | null = null;
    let symbolType: Tag['symbolType'] | undefined;

    for (const capture of match.captures) {
      if (capture.name === 'name') {
        nameNode = capture.node;
      } else if (capture.name.startsWith('definition.')) {
        kind = 'def';
        const suffix = capture.name.slice('definition.'.length);
        symbolType = DEFINITION_SYMBOL_MAP[suffix];
        // If there's no separate @name, use the definition node's first named child or itself
        if (!nameNode) {
          nameNode = capture.node;
        }
      } else if (capture.name === 'reference') {
        kind = 'ref';
        nameNode = capture.node;
      }
    }

    if (!nameNode || !kind) {
      return null;
    }

    // For definitions, prefer the @name capture for the symbol name
    const actualNameNode = match.captures.find(c => c.name === 'name')?.node ?? nameNode;
    const name = actualNameNode.text;
    const line = actualNameNode.startPosition.row + 1; // tree-sitter rows are 0-based

    const tag: Tag = {
      name,
      kind,
      line,
      filePath: relativePath,
    };

    if (kind === 'def') {
      // Extract the full line as signature
      const lineIdx = actualNameNode.startPosition.row;
      if (lineIdx >= 0 && lineIdx < lines.length) {
        tag.signature = lines[lineIdx].trimEnd();
      }
      if (symbolType) {
        tag.symbolType = symbolType;
      }
    }

    return tag;
  }
}
