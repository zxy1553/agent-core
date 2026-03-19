/**
 * Tests for Search Tools (grep_search, search_files)
 */
import { grepSearchTool, searchFilesTool } from '../tools/searchTools';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';

// ---------------------------------------------------------------------------
// Test setup -- create a temporary directory structure
// ---------------------------------------------------------------------------

let tempDir: string;

beforeAll(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'search-tools-test-'));

  // Create file structure:
  // tempDir/
  //   fileA.ts     -- "export function hello() { return 'world'; }"
  //   fileB.js     -- "const foo = 'bar';\nfunction baz() { return foo; }"
  //   readme.md    -- "# Title\nSome documentation"
  //   sub/
  //     fileC.ts   -- "import { hello } from '../fileA';\nhello();"
  //     deep/
  //       fileD.json -- '{"key": "value"}'
  //   node_modules/
  //     pkg/
  //       index.js -- "module.exports = {};"

  await fs.writeFile(path.join(tempDir, 'fileA.ts'), "export function hello() { return 'world'; }\nexport const PI = 3.14;\n");
  await fs.writeFile(path.join(tempDir, 'fileB.js'), "const foo = 'bar';\nfunction baz() { return foo; }\n");
  await fs.writeFile(path.join(tempDir, 'readme.md'), '# Title\nSome documentation about hello world\n');
  await fs.mkdir(path.join(tempDir, 'sub', 'deep'), { recursive: true });
  await fs.writeFile(path.join(tempDir, 'sub', 'fileC.ts'), "import { hello } from '../fileA';\nhello();\n");
  await fs.writeFile(path.join(tempDir, 'sub', 'deep', 'fileD.json'), '{"key": "value"}\n');
  await fs.mkdir(path.join(tempDir, 'node_modules', 'pkg'), { recursive: true });
  await fs.writeFile(path.join(tempDir, 'node_modules', 'pkg', 'index.js'), 'module.exports = {};\n');
});

afterAll(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// grep_search tests
// ---------------------------------------------------------------------------

describe('grep_search', () => {
  it('should find matches for a simple pattern', async () => {
    const result = await grepSearchTool.execute({ pattern: 'hello', dir_path: tempDir });
    expect(result).toContain('Found');
    expect(result).toContain('hello');
    expect(result).toContain('fileA.ts');
  });

  it('should find matches across multiple files', async () => {
    const result = await grepSearchTool.execute({ pattern: 'hello', dir_path: tempDir });
    expect(result).toContain('fileA.ts');
    expect(result).toContain('fileC.ts');
    expect(result).toContain('readme.md');
  });

  it('should be case-insensitive by default', async () => {
    const result = await grepSearchTool.execute({ pattern: 'HELLO', dir_path: tempDir });
    expect(result).toContain('fileA.ts');
  });

  it('should support case-sensitive mode', async () => {
    const result = await grepSearchTool.execute({ pattern: 'HELLO', dir_path: tempDir, case_sensitive: true });
    expect(result).toContain('No matches found');
  });

  it('should filter by file extension with include pattern', async () => {
    const result = await grepSearchTool.execute({ pattern: 'function', dir_path: tempDir, include: '*.ts' });
    expect(result).toContain('fileA.ts');
    expect(result).not.toContain('fileB.js');
  });

  it('should return "No matches found" for non-existent pattern', async () => {
    const result = await grepSearchTool.execute({ pattern: 'zzz_nonexistent_zzz', dir_path: tempDir });
    expect(result).toContain('No matches found');
  });

  it('should support regex patterns', async () => {
    const result = await grepSearchTool.execute({ pattern: 'function\\s+\\w+', dir_path: tempDir });
    expect(result).toContain('function hello');
    expect(result).toContain('function baz');
  });

  it('should return error for invalid regex', async () => {
    const result = await grepSearchTool.execute({ pattern: '[[invalid', dir_path: tempDir });
    expect(result).toContain('Error: Invalid regular expression');
  });

  it('should skip node_modules directory', async () => {
    const result = await grepSearchTool.execute({ pattern: 'module.exports', dir_path: tempDir });
    expect(result).toContain('No matches found');
  });

  it('should require absolute path', async () => {
    const result = await grepSearchTool.execute({ pattern: 'hello', dir_path: 'relative/path' });
    expect(result).toContain('Error: dir_path must be an absolute path');
  });

  it('should show line numbers in results', async () => {
    const result = await grepSearchTool.execute({ pattern: 'PI', dir_path: tempDir });
    expect(result).toMatch(/L2:/);
  });

  it('should group results by file', async () => {
    const result = await grepSearchTool.execute({ pattern: 'function|const', dir_path: tempDir, include: '*.js' });
    expect(result).toContain('File: fileB.js');
    // Both lines in fileB.js should be under the same File: header
    expect(result).toContain('L1:');
    expect(result).toContain('L2:');
  });
});

// ---------------------------------------------------------------------------
// search_files tests
// ---------------------------------------------------------------------------

describe('search_files', () => {
  it('should find files matching a simple extension pattern (root level only)', async () => {
    const result = await searchFilesTool.execute({ pattern: '*.ts', dir_path: tempDir });
    expect(result).toContain('Found 1 file(s)');
    expect(result).toContain('fileA.ts');
    // *.ts does not recurse into subdirectories -- use **/*.ts for that
    expect(result).not.toContain('fileC.ts');
  });

  it('should find files with glob star pattern', async () => {
    const result = await searchFilesTool.execute({ pattern: '**/*.ts', dir_path: tempDir });
    expect(result).toContain('fileA.ts');
    expect(result).toContain('fileC.ts');
  });

  it('should find files in subdirectories with deep pattern', async () => {
    const result = await searchFilesTool.execute({ pattern: '**/*.json', dir_path: tempDir });
    expect(result).toContain('fileD.json');
  });

  it('should be case-insensitive by default', async () => {
    const result = await searchFilesTool.execute({ pattern: '*.TS', dir_path: tempDir });
    expect(result).toContain('fileA.ts');
  });

  it('should support case-sensitive matching', async () => {
    const result = await searchFilesTool.execute({ pattern: '*.TS', dir_path: tempDir, case_sensitive: true });
    expect(result).toContain('No files found');
  });

  it('should return "No files found" for non-matching pattern', async () => {
    const result = await searchFilesTool.execute({ pattern: '*.xyz', dir_path: tempDir });
    expect(result).toContain('No files found');
  });

  it('should skip node_modules directory', async () => {
    const result = await searchFilesTool.execute({ pattern: '**/*.js', dir_path: tempDir });
    // Should find fileB.js but NOT node_modules/pkg/index.js
    expect(result).toContain('fileB.js');
    expect(result).not.toContain('node_modules');
  });

  it('should support {a,b} alternation pattern', async () => {
    const result = await searchFilesTool.execute({ pattern: '*.{ts,js}', dir_path: tempDir });
    expect(result).toContain('fileA.ts');
    expect(result).toContain('fileB.js');
    expect(result).not.toContain('readme.md');
  });

  it('should require absolute path', async () => {
    const result = await searchFilesTool.execute({ pattern: '*.ts', dir_path: 'relative' });
    expect(result).toContain('Error: dir_path must be an absolute path');
  });

  it('should return absolute paths in results', async () => {
    const result = await searchFilesTool.execute({ pattern: '*.md', dir_path: tempDir });
    expect(result).toContain(path.join(tempDir, 'readme.md'));
  });
});
