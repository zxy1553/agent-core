/**
 * Tests for repoMap/merkleTree.ts and repoMap/cache.ts
 */

import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { hashContent, hashFile, hashDirectory, build, diff } from '../repoMap/merkleTree';
import { TagCache } from '../repoMap/cache';
import type { MerkleTree, FileParseResult } from '../repoMap/types';

// ============================================================================
// Helpers
// ============================================================================

let tmpDir: string;

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'merkle-test-'));
}

function writeFile(dir: string, relativePath: string, content: string): void {
  const fullPath = path.join(dir, relativePath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
}

afterEach(async () => {
  if (tmpDir) {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// hashContent
// ============================================================================

describe('hashContent', () => {
  it('returns a 64-char hex string (SHA-256)', () => {
    const h = hashContent('hello');
    expect(h).toHaveLength(64);
    expect(/^[0-9a-f]{64}$/.test(h)).toBe(true);
  });

  it('is deterministic -- same input produces same hash', () => {
    expect(hashContent('test')).toBe(hashContent('test'));
  });

  it('different content produces different hash', () => {
    expect(hashContent('a')).not.toBe(hashContent('b'));
  });

  it('handles empty string', () => {
    const h = hashContent('');
    expect(h).toHaveLength(64);
  });
});

// ============================================================================
// hashFile
// ============================================================================

describe('hashFile', () => {
  it('hashes file content matching hashContent', async () => {
    tmpDir = makeTmpDir();
    const content = 'file content here';
    writeFile(tmpDir, 'test.txt', content);

    const h = await hashFile(path.join(tmpDir, 'test.txt'));
    expect(h).toBe(hashContent(content));
  });

  it('rejects for non-existent file', async () => {
    await expect(hashFile('/non/existent/file.txt')).rejects.toThrow();
  });
});

// ============================================================================
// hashDirectory
// ============================================================================

describe('hashDirectory', () => {
  it('is deterministic regardless of insertion order', () => {
    const map1 = new Map([
      ['b.ts', 'hash_b'],
      ['a.ts', 'hash_a'],
    ]);
    const map2 = new Map([
      ['a.ts', 'hash_a'],
      ['b.ts', 'hash_b'],
    ]);
    expect(hashDirectory(map1)).toBe(hashDirectory(map2));
  });

  it('different children produce different hash', () => {
    const map1 = new Map([['a.ts', 'hash_a']]);
    const map2 = new Map([['a.ts', 'hash_x']]);
    expect(hashDirectory(map1)).not.toBe(hashDirectory(map2));
  });

  it('handles empty map', () => {
    const h = hashDirectory(new Map());
    expect(h).toHaveLength(64);
  });
});

// ============================================================================
// build
// ============================================================================

describe('build', () => {
  it('builds a tree from filesystem', async () => {
    tmpDir = makeTmpDir();
    writeFile(tmpDir, 'a.ts', 'const a = 1;');
    writeFile(tmpDir, 'src/b.ts', 'const b = 2;');

    const tree = await build(tmpDir, () => true);

    expect(tree.fileCount).toBe(2);
    expect(tree.fileHashes.size).toBe(2);
    expect(tree.fileHashes.has('a.ts')).toBe(true);
    expect(tree.fileHashes.has('src/b.ts')).toBe(true);
    expect(tree.root.type).toBe('directory');
    expect(tree.root.hash).toHaveLength(64);
  });

  it('respects fileFilter', async () => {
    tmpDir = makeTmpDir();
    writeFile(tmpDir, 'include.ts', 'yes');
    writeFile(tmpDir, 'exclude.js', 'no');

    const tree = await build(tmpDir, (rp) => rp.endsWith('.ts'));

    expect(tree.fileCount).toBe(1);
    expect(tree.fileHashes.has('include.ts')).toBe(true);
    expect(tree.fileHashes.has('exclude.js')).toBe(false);
  });

  it('respects maxFiles limit', async () => {
    tmpDir = makeTmpDir();
    for (let i = 0; i < 10; i++) {
      writeFile(tmpDir, `file${i}.ts`, `content ${i}`);
    }

    const tree = await build(tmpDir, () => true, 3);

    expect(tree.fileCount).toBeLessThanOrEqual(3);
  });

  it('returns empty tree for empty directory', async () => {
    tmpDir = makeTmpDir();

    const tree = await build(tmpDir, () => true);

    expect(tree.fileCount).toBe(0);
    expect(tree.fileHashes.size).toBe(0);
  });

  it('skips hidden directories', async () => {
    tmpDir = makeTmpDir();
    writeFile(tmpDir, '.hidden/secret.ts', 'secret');
    writeFile(tmpDir, 'visible.ts', 'visible');

    const tree = await build(tmpDir, () => true);

    expect(tree.fileCount).toBe(1);
    expect(tree.fileHashes.has('visible.ts')).toBe(true);
    expect(tree.fileHashes.has('.hidden/secret.ts')).toBe(false);
  });

  it('produces deterministic hashes for same content', async () => {
    tmpDir = makeTmpDir();
    writeFile(tmpDir, 'a.ts', 'same');
    writeFile(tmpDir, 'b.ts', 'same');

    const tree = await build(tmpDir, () => true);

    expect(tree.fileHashes.get('a.ts')).toBe(tree.fileHashes.get('b.ts'));
  });
});

// ============================================================================
// diff
// ============================================================================

describe('diff', () => {
  it('treats null oldTree as all files added', async () => {
    tmpDir = makeTmpDir();
    writeFile(tmpDir, 'a.ts', 'content');
    writeFile(tmpDir, 'b.ts', 'content2');

    const newTree = await build(tmpDir, () => true);
    const result = diff(null, newTree);

    expect(result.added).toHaveLength(2);
    expect(result.changed).toHaveLength(0);
    expect(result.removed).toHaveLength(0);
    expect(result.unchanged).toHaveLength(0);
  });

  it('returns empty diff for identical trees', async () => {
    tmpDir = makeTmpDir();
    writeFile(tmpDir, 'a.ts', 'hello');

    const tree1 = await build(tmpDir, () => true);
    const tree2 = await build(tmpDir, () => true);
    const result = diff(tree1, tree2);

    expect(result.unchanged).toHaveLength(1);
    expect(result.changed).toHaveLength(0);
    expect(result.added).toHaveLength(0);
    expect(result.removed).toHaveLength(0);
  });

  it('detects single file change', async () => {
    tmpDir = makeTmpDir();
    writeFile(tmpDir, 'a.ts', 'version1');

    const tree1 = await build(tmpDir, () => true);

    writeFile(tmpDir, 'a.ts', 'version2');
    const tree2 = await build(tmpDir, () => true);

    const result = diff(tree1, tree2);

    expect(result.changed).toContain('a.ts');
    expect(result.unchanged).toHaveLength(0);
  });

  it('detects added files', async () => {
    tmpDir = makeTmpDir();
    writeFile(tmpDir, 'a.ts', 'old');

    const tree1 = await build(tmpDir, () => true);

    writeFile(tmpDir, 'b.ts', 'new');
    const tree2 = await build(tmpDir, () => true);

    const result = diff(tree1, tree2);

    expect(result.added).toContain('b.ts');
    expect(result.unchanged).toContain('a.ts');
  });

  it('detects removed files', async () => {
    tmpDir = makeTmpDir();
    writeFile(tmpDir, 'a.ts', 'content');
    writeFile(tmpDir, 'b.ts', 'content2');

    const tree1 = await build(tmpDir, () => true);

    fs.unlinkSync(path.join(tmpDir, 'b.ts'));
    const tree2 = await build(tmpDir, () => true);

    const result = diff(tree1, tree2);

    expect(result.removed).toContain('b.ts');
    expect(result.unchanged).toContain('a.ts');
  });

  it('skips unchanged subtrees efficiently', async () => {
    tmpDir = makeTmpDir();
    writeFile(tmpDir, 'stable/a.ts', 'stable');
    writeFile(tmpDir, 'stable/b.ts', 'stable2');
    writeFile(tmpDir, 'changing/c.ts', 'v1');

    const tree1 = await build(tmpDir, () => true);

    writeFile(tmpDir, 'changing/c.ts', 'v2');
    const tree2 = await build(tmpDir, () => true);

    const result = diff(tree1, tree2);

    // stable/ subtree should be entirely unchanged
    expect(result.unchanged).toContain('stable/a.ts');
    expect(result.unchanged).toContain('stable/b.ts');
    expect(result.changed).toContain('changing/c.ts');
    expect(result.added).toHaveLength(0);
    expect(result.removed).toHaveLength(0);
  });
});

// ============================================================================
// TagCache
// ============================================================================

describe('TagCache', () => {
  function makeResult(filePath: string, contentHash: string): FileParseResult {
    return {
      filePath,
      tags: [{ name: 'test', kind: 'def', line: 1, filePath }],
      contentHash,
    };
  }

  it('returns undefined on miss', () => {
    const cache = new TagCache();
    expect(cache.get('nope.ts', 'abc')).toBeUndefined();
  });

  it('stores and retrieves matching entry', () => {
    const cache = new TagCache();
    const result = makeResult('a.ts', 'hash123');
    cache.set('a.ts', result);

    expect(cache.get('a.ts', 'hash123')).toBe(result);
  });

  it('returns undefined when contentHash mismatches (stale)', () => {
    const cache = new TagCache();
    cache.set('a.ts', makeResult('a.ts', 'old_hash'));

    expect(cache.get('a.ts', 'new_hash')).toBeUndefined();
  });

  it('removeFiles removes specified entries', () => {
    const cache = new TagCache();
    cache.set('a.ts', makeResult('a.ts', 'h1'));
    cache.set('b.ts', makeResult('b.ts', 'h2'));
    cache.set('c.ts', makeResult('c.ts', 'h3'));

    cache.removeFiles(['a.ts', 'b.ts']);

    expect(cache.size()).toBe(1);
    expect(cache.get('a.ts', 'h1')).toBeUndefined();
    expect(cache.get('c.ts', 'h3')).toBeDefined();
  });

  it('clear removes all entries', () => {
    const cache = new TagCache();
    cache.set('a.ts', makeResult('a.ts', 'h1'));
    cache.set('b.ts', makeResult('b.ts', 'h2'));

    cache.clear();

    expect(cache.size()).toBe(0);
  });

  it('size returns correct count', () => {
    const cache = new TagCache();
    expect(cache.size()).toBe(0);

    cache.set('a.ts', makeResult('a.ts', 'h1'));
    expect(cache.size()).toBe(1);

    cache.set('b.ts', makeResult('b.ts', 'h2'));
    expect(cache.size()).toBe(2);
  });

  it('overwriting a key updates the entry', () => {
    const cache = new TagCache();
    cache.set('a.ts', makeResult('a.ts', 'old'));
    cache.set('a.ts', makeResult('a.ts', 'new'));

    expect(cache.size()).toBe(1);
    expect(cache.get('a.ts', 'new')).toBeDefined();
    expect(cache.get('a.ts', 'old')).toBeUndefined();
  });
});
