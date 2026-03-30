/**
 * Tests for TreeSitterParser (Feature 17 - Parse Layer)
 *
 * Tests the tree-sitter WASM parser integration, language detection,
 * and tag extraction from TypeScript/JavaScript source files.
 *
 * NOTE: Tests that require actual WASM grammar files are conditionally
 * skipped if the grammars are not available on disk.
 */

import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';
import { TreeSitterParser, EXTENSION_TO_LANGUAGE } from '../repoMap/parser';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Check whether a WASM grammar file is available for a given language. */
function grammarAvailable(languageId: string): boolean {
  const wasmName = `tree-sitter-${languageId}.wasm`;
  const candidates = [
    path.resolve(__dirname, '..', 'repoMap', 'grammars', wasmName),
    path.resolve(process.cwd(), 'grammars', wasmName),
    path.resolve(process.cwd(), 'node_modules', `tree-sitter-${languageId}`, wasmName),
  ];
  return candidates.some(c => fs.existsSync(c));
}

const hasTypeScriptGrammar = grammarAvailable('typescript');
const hasTsxGrammar = grammarAvailable('tsx');
const hasJavaScriptGrammar = grammarAvailable('javascript');
const hasAnyGrammar = hasTypeScriptGrammar || hasJavaScriptGrammar;

// Conditional test: runs only when grammar WASM is available
const itWithGrammar = (langId: string) => {
  const available = grammarAvailable(langId);
  return available ? it : it.skip;
};

// ---------------------------------------------------------------------------
// Test Suites
// ---------------------------------------------------------------------------

describe('TreeSitterParser', () => {
  let parser: TreeSitterParser;

  beforeEach(() => {
    parser = new TreeSitterParser();
  });

  afterEach(() => {
    parser.dispose();
  });

  // =========================================================================
  // Initialization
  // =========================================================================

  describe('init()', () => {
    it('should initialize without throwing', async () => {
      await expect(parser.init()).resolves.not.toThrow();
      expect(parser.isInitialized()).toBe(true);
    });

    it('should be idempotent (calling init twice is safe)', async () => {
      await parser.init();
      await expect(parser.init()).resolves.not.toThrow();
      expect(parser.isInitialized()).toBe(true);
    });
  });

  // =========================================================================
  // Language ID Detection
  // =========================================================================

  describe('getLanguageId()', () => {
    it('should return "typescript" for .ts files', () => {
      expect(parser.getLanguageId('src/runner.ts')).toBe('typescript');
    });

    it('should return "tsx" for .tsx files', () => {
      expect(parser.getLanguageId('components/App.tsx')).toBe('tsx');
    });

    it('should return "javascript" for .js files', () => {
      expect(parser.getLanguageId('index.js')).toBe('javascript');
    });

    it('should return "javascript" for .jsx files', () => {
      expect(parser.getLanguageId('App.jsx')).toBe('javascript');
    });

    it('should return "javascript" for .mjs files', () => {
      expect(parser.getLanguageId('utils.mjs')).toBe('javascript');
    });

    it('should return "javascript" for .cjs files', () => {
      expect(parser.getLanguageId('config.cjs')).toBe('javascript');
    });

    it('should return null for unsupported extensions', () => {
      expect(parser.getLanguageId('style.css')).toBeNull();
      expect(parser.getLanguageId('data.json')).toBeNull();
      expect(parser.getLanguageId('readme.md')).toBeNull();
      expect(parser.getLanguageId('image.png')).toBeNull();
    });

    it('should be case-insensitive for extensions', () => {
      expect(parser.getLanguageId('file.TS')).toBe('typescript');
      expect(parser.getLanguageId('file.Js')).toBe('javascript');
    });
  });

  // =========================================================================
  // EXTENSION_TO_LANGUAGE export
  // =========================================================================

  describe('EXTENSION_TO_LANGUAGE', () => {
    it('should contain all expected extensions', () => {
      expect(EXTENSION_TO_LANGUAGE['.ts']).toBe('typescript');
      expect(EXTENSION_TO_LANGUAGE['.tsx']).toBe('tsx');
      expect(EXTENSION_TO_LANGUAGE['.js']).toBe('javascript');
      expect(EXTENSION_TO_LANGUAGE['.jsx']).toBe('javascript');
      expect(EXTENSION_TO_LANGUAGE['.mjs']).toBe('javascript');
      expect(EXTENSION_TO_LANGUAGE['.cjs']).toBe('javascript');
    });
  });

  // =========================================================================
  // loadLanguage()
  // =========================================================================

  describe('loadLanguage()', () => {
    beforeEach(async () => {
      await parser.init();
    });

    itWithGrammar('typescript')('should load TypeScript grammar successfully', async () => {
      const result = await parser.loadLanguage('typescript');
      expect(result).toBe(true);
    });

    it('should return false for unavailable grammar', async () => {
      const result = await parser.loadLanguage('nonexistent-language-xyz');
      expect(result).toBe(false);
    });

    itWithGrammar('typescript')('should be idempotent (loading same language twice)', async () => {
      const first = await parser.loadLanguage('typescript');
      const second = await parser.loadLanguage('typescript');
      expect(first).toBe(true);
      expect(second).toBe(true);
    });
  });

  // =========================================================================
  // parseFile() -- with real grammars
  // =========================================================================

  describe('parseFile() with grammar', () => {
    const rootDir = '/project';

    beforeEach(async () => {
      await parser.init();
    });

    // -- Function definitions ------------------------------------------------

    itWithGrammar('typescript')('should extract function definitions from TypeScript', async () => {
      const code = `
function greet(name: string): string {
  return 'Hello ' + name;
}

export async function runAgent(agent: Agent, input: string): Promise<void> {
  await agent.process(input);
}
`;
      const result = await parser.parseFile('/project/src/utils.ts', code, rootDir);

      expect(result.filePath).toBe('src/utils.ts');
      const defs = result.tags.filter(t => t.kind === 'def');
      const defNames = defs.map(t => t.name);
      expect(defNames).toContain('greet');
      expect(defNames).toContain('runAgent');

      // Check symbolType
      const greetTag = defs.find(t => t.name === 'greet');
      expect(greetTag?.symbolType).toBe('function');
    });

    // -- Class definitions ---------------------------------------------------

    itWithGrammar('typescript')('should extract class definitions from TypeScript', async () => {
      const code = `
export class ConversationSession {
  private history: Message[] = [];

  addMessage(msg: Message): void {
    this.history.push(msg);
  }

  getHistory(): Message[] {
    return this.history;
  }
}
`;
      const result = await parser.parseFile('/project/src/session.ts', code, rootDir);
      const defs = result.tags.filter(t => t.kind === 'def');
      const defNames = defs.map(t => t.name);
      expect(defNames).toContain('ConversationSession');

      const classTag = defs.find(t => t.name === 'ConversationSession');
      expect(classTag?.symbolType).toBe('class');

      // Methods
      expect(defNames).toContain('addMessage');
      expect(defNames).toContain('getHistory');
    });

    // -- Interface definitions -----------------------------------------------

    itWithGrammar('typescript')('should extract interface definitions from TypeScript', async () => {
      const code = `
export interface Tag {
  name: string;
  kind: 'def' | 'ref';
  line: number;
  filePath: string;
  signature?: string;
}

interface InternalConfig {
  debug: boolean;
}
`;
      const result = await parser.parseFile('/project/src/types.ts', code, rootDir);
      const defs = result.tags.filter(t => t.kind === 'def');
      const defNames = defs.map(t => t.name);
      expect(defNames).toContain('Tag');
      expect(defNames).toContain('InternalConfig');

      const tagDef = defs.find(t => t.name === 'Tag');
      expect(tagDef?.symbolType).toBe('interface');
    });

    // -- References ----------------------------------------------------------

    itWithGrammar('typescript')('should extract references', async () => {
      const code = `
import { Tag } from './types';
import { getLogger } from '../logger';

const logger = getLogger();

function processTags(tags: Tag[]): void {
  logger.info('Processing');
}
`;
      const result = await parser.parseFile('/project/src/processor.ts', code, rootDir);
      const refs = result.tags.filter(t => t.kind === 'ref');
      const refNames = refs.map(t => t.name);
      expect(refNames).toContain('Tag');
      expect(refNames).toContain('getLogger');
      expect(refNames).toContain('logger');
    });

    // -- Line numbers --------------------------------------------------------

    itWithGrammar('typescript')('should include correct 1-based line numbers', async () => {
      const code = `function foo() {}
function bar() {}
function baz() {}
`;
      const result = await parser.parseFile('/project/src/fns.ts', code, rootDir);
      const defs = result.tags.filter(t => t.kind === 'def' && t.symbolType === 'function');

      const fooTag = defs.find(t => t.name === 'foo');
      const barTag = defs.find(t => t.name === 'bar');
      const bazTag = defs.find(t => t.name === 'baz');

      expect(fooTag?.line).toBe(1);
      expect(barTag?.line).toBe(2);
      expect(bazTag?.line).toBe(3);
    });

    // -- Signatures ----------------------------------------------------------

    itWithGrammar('typescript')('should include correct signatures for definitions', async () => {
      const code = `export async function runAgent(agent: Agent, input: string): Promise<void> {
  await agent.process(input);
}`;
      const result = await parser.parseFile('/project/src/runner.ts', code, rootDir);
      const defs = result.tags.filter(t => t.kind === 'def');
      const runAgentTag = defs.find(t => t.name === 'runAgent');
      expect(runAgentTag?.signature).toContain('runAgent');
      expect(runAgentTag?.signature).toContain('agent');
    });

    // -- Content hash --------------------------------------------------------

    itWithGrammar('typescript')('should compute correct SHA-256 content hash', async () => {
      const code = 'const x = 42;\n';
      const expectedHash = crypto.createHash('sha256').update(code).digest('hex');
      const result = await parser.parseFile('/project/src/constant.ts', code, rootDir);
      expect(result.contentHash).toBe(expectedHash);
    });

    // -- Enum and type alias -------------------------------------------------

    itWithGrammar('typescript')('should extract enum and type alias definitions', async () => {
      const code = `
export enum LogLevel {
  Debug = 'debug',
  Info = 'info',
}

export type Handler = (input: string) => Promise<void>;
`;
      const result = await parser.parseFile('/project/src/enums.ts', code, rootDir);
      const defs = result.tags.filter(t => t.kind === 'def');
      const defNames = defs.map(t => t.name);
      expect(defNames).toContain('LogLevel');
      expect(defNames).toContain('Handler');

      const enumTag = defs.find(t => t.name === 'LogLevel');
      expect(enumTag?.symbolType).toBe('enum');

      const typeTag = defs.find(t => t.name === 'Handler');
      expect(typeTag?.symbolType).toBe('type');
    });
  });

  // =========================================================================
  // parseFile() -- without grammar (graceful degradation)
  // =========================================================================

  describe('parseFile() without grammar', () => {
    const rootDir = '/project';

    beforeEach(async () => {
      await parser.init();
    });

    it('should return empty tags for unsupported file extensions', async () => {
      const result = await parser.parseFile('/project/style.css', 'body { color: red; }', rootDir);
      expect(result.tags).toEqual([]);
      expect(result.filePath).toBe('style.css');
    });

    it('should compute content hash even for unsupported files', async () => {
      const content = 'body { color: red; }';
      const expectedHash = crypto.createHash('sha256').update(content).digest('hex');
      const result = await parser.parseFile('/project/style.css', content, rootDir);
      expect(result.contentHash).toBe(expectedHash);
    });
  });

  // =========================================================================
  // dispose()
  // =========================================================================

  describe('dispose()', () => {
    it('should reset initialization state', async () => {
      await parser.init();
      expect(parser.isInitialized()).toBe(true);
      parser.dispose();
      expect(parser.isInitialized()).toBe(false);
    });
  });

  // =========================================================================
  // JavaScript parsing (if grammar available)
  // =========================================================================

  describe('parseFile() with JavaScript grammar', () => {
    const rootDir = '/project';

    beforeEach(async () => {
      await parser.init();
    });

    itWithGrammar('javascript')('should extract function definitions from JavaScript', async () => {
      const code = `
function greet(name) {
  return 'Hello ' + name;
}

export function processItems(items) {
  return items.map(transform);
}
`;
      const result = await parser.parseFile('/project/src/utils.js', code, rootDir);
      const defs = result.tags.filter(t => t.kind === 'def');
      const defNames = defs.map(t => t.name);
      expect(defNames).toContain('greet');
      expect(defNames).toContain('processItems');
    });

    itWithGrammar('javascript')('should extract class definitions from JavaScript', async () => {
      const code = `
export class EventEmitter {
  constructor() {
    this.listeners = {};
  }

  on(event, handler) {
    this.listeners[event] = handler;
  }
}
`;
      const result = await parser.parseFile('/project/src/events.js', code, rootDir);
      const defs = result.tags.filter(t => t.kind === 'def');
      const defNames = defs.map(t => t.name);
      expect(defNames).toContain('EventEmitter');
      expect(defNames).toContain('on');
    });
  });
});
