/**
 * Tests for Multi-Edit Tool (multi_edit_file)
 */
import { multiEditFileTool } from '../tools/multiEditTool';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';

let tempDir: string;

beforeAll(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'multi-edit-test-'));
});

afterAll(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Basic functionality
// ---------------------------------------------------------------------------

describe('multi_edit_file -- basic', () => {
  it('should apply a single edit (AC-1)', async () => {
    const filePath = path.join(tempDir, 'single_edit.txt');
    await fs.writeFile(filePath, 'hello world\nfoo bar\n');

    const result = await multiEditFileTool.execute({
      file_path: filePath,
      edits: [{ old_string: 'hello', new_string: 'HELLO' }],
    });

    expect(result).toContain('Successfully');
    expect(result).toContain('1 edit');
    const content = await fs.readFile(filePath, 'utf-8');
    expect(content).toBe('HELLO world\nfoo bar\n');
  });

  it('should apply multiple edits in order (AC-2)', async () => {
    const filePath = path.join(tempDir, 'multi_edit.txt');
    await fs.writeFile(filePath, 'aaa\nbbb\nccc\n');

    const result = await multiEditFileTool.execute({
      file_path: filePath,
      edits: [
        { old_string: 'aaa', new_string: 'AAA' },
        { old_string: 'bbb', new_string: 'BBB' },
        { old_string: 'ccc', new_string: 'CCC' },
      ],
    });

    expect(result).toContain('3 edits');
    const content = await fs.readFile(filePath, 'utf-8');
    expect(content).toBe('AAA\nBBB\nCCC\n');
  });

  it('should chain edits -- each operates on result of previous (AC-2)', async () => {
    const filePath = path.join(tempDir, 'chain_edit.txt');
    await fs.writeFile(filePath, 'step1\n');

    const result = await multiEditFileTool.execute({
      file_path: filePath,
      edits: [
        { old_string: 'step1', new_string: 'step2' },
        { old_string: 'step2', new_string: 'step3' },
      ],
    });

    expect(result).toContain('2 edits');
    const content = await fs.readFile(filePath, 'utf-8');
    expect(content).toBe('step3\n');
  });
});

// ---------------------------------------------------------------------------
// Atomicity / rollback
// ---------------------------------------------------------------------------

describe('multi_edit_file -- atomicity', () => {
  it('should rollback all edits if any edit fails (AC-3)', async () => {
    const filePath = path.join(tempDir, 'atomic_rollback.txt');
    const original = 'alpha\nbeta\ngamma\n';
    await fs.writeFile(filePath, original);

    const result = await multiEditFileTool.execute({
      file_path: filePath,
      edits: [
        { old_string: 'alpha', new_string: 'ALPHA' },
        { old_string: 'NONEXISTENT', new_string: 'OOPS' },
      ],
    });

    expect(result).toContain('Error');
    expect(result).toContain('edit #2');
    // File must be unchanged
    const content = await fs.readFile(filePath, 'utf-8');
    expect(content).toBe(original);
  });

  it('should fail if old_string equals new_string (AC-4)', async () => {
    const filePath = path.join(tempDir, 'same_string.txt');
    await fs.writeFile(filePath, 'unchanged\n');

    const result = await multiEditFileTool.execute({
      file_path: filePath,
      edits: [{ old_string: 'unchanged', new_string: 'unchanged' }],
    });

    expect(result).toContain('Error');
    expect(result).toContain('same');
    // File must be unchanged
    const content = await fs.readFile(filePath, 'utf-8');
    expect(content).toBe('unchanged\n');
  });
});

// ---------------------------------------------------------------------------
// replace_all
// ---------------------------------------------------------------------------

describe('multi_edit_file -- replace_all', () => {
  it('should replace all occurrences when replace_all is true (AC-5)', async () => {
    const filePath = path.join(tempDir, 'replace_all.txt');
    await fs.writeFile(filePath, 'foo bar foo baz foo\n');

    const result = await multiEditFileTool.execute({
      file_path: filePath,
      edits: [{ old_string: 'foo', new_string: 'FOO', replace_all: true }],
    });

    expect(result).toContain('Successfully');
    const content = await fs.readFile(filePath, 'utf-8');
    expect(content).toBe('FOO bar FOO baz FOO\n');
  });

  it('should replace only first occurrence when replace_all is false', async () => {
    const filePath = path.join(tempDir, 'replace_first.txt');
    await fs.writeFile(filePath, 'foo bar foo baz foo\n');

    const result = await multiEditFileTool.execute({
      file_path: filePath,
      edits: [{ old_string: 'foo', new_string: 'FOO' }],
    });

    expect(result).toContain('Successfully');
    const content = await fs.readFile(filePath, 'utf-8');
    expect(content).toBe('FOO bar foo baz foo\n');
  });

  it('should handle mixed replace_all and single replacement edits', async () => {
    const filePath = path.join(tempDir, 'mixed_replace.txt');
    await fs.writeFile(filePath, 'aaa bbb aaa ccc\n');

    const result = await multiEditFileTool.execute({
      file_path: filePath,
      edits: [
        { old_string: 'aaa', new_string: 'AAA', replace_all: true },
        { old_string: 'bbb', new_string: 'BBB' },
      ],
    });

    expect(result).toContain('2 edits');
    const content = await fs.readFile(filePath, 'utf-8');
    expect(content).toBe('AAA BBB AAA ccc\n');
  });
});

// ---------------------------------------------------------------------------
// File creation
// ---------------------------------------------------------------------------

describe('multi_edit_file -- file creation', () => {
  it('should create a new file when old_string is empty on first edit (AC-6)', async () => {
    const filePath = path.join(tempDir, 'created_file.txt');

    const result = await multiEditFileTool.execute({
      file_path: filePath,
      edits: [{ old_string: '', new_string: 'brand new content\n' }],
    });

    expect(result).toContain('Successfully');
    const content = await fs.readFile(filePath, 'utf-8');
    expect(content).toBe('brand new content\n');
  });

  it('should create file then apply further edits', async () => {
    const filePath = path.join(tempDir, 'create_then_edit.txt');

    const result = await multiEditFileTool.execute({
      file_path: filePath,
      edits: [
        { old_string: '', new_string: 'initial line\nsecond line\n' },
        { old_string: 'initial', new_string: 'FIRST' },
      ],
    });

    expect(result).toContain('2 edits');
    const content = await fs.readFile(filePath, 'utf-8');
    expect(content).toBe('FIRST line\nsecond line\n');
  });

  it('should create parent directories when creating a file', async () => {
    const filePath = path.join(tempDir, 'deep', 'nested', 'created.txt');

    const result = await multiEditFileTool.execute({
      file_path: filePath,
      edits: [{ old_string: '', new_string: 'deep content\n' }],
    });

    expect(result).toContain('Successfully');
    const content = await fs.readFile(filePath, 'utf-8');
    expect(content).toBe('deep content\n');
  });
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

describe('multi_edit_file -- errors', () => {
  it('should reject relative paths (AC-7)', async () => {
    const result = await multiEditFileTool.execute({
      file_path: 'relative/path.txt',
      edits: [{ old_string: 'a', new_string: 'b' }],
    });
    expect(result).toContain('Error');
    expect(result).toContain('absolute');
  });

  it('should return ENOENT when file does not exist and first edit has non-empty old_string (AC-9)', async () => {
    const result = await multiEditFileTool.execute({
      file_path: path.join(tempDir, 'nonexistent.txt'),
      edits: [{ old_string: 'something', new_string: 'else' }],
    });
    expect(result).toContain('Error');
    expect(result).toContain('not found');
  });

  it('should return error for empty edits array', async () => {
    const filePath = path.join(tempDir, 'empty_edits.txt');
    await fs.writeFile(filePath, 'content\n');

    const result = await multiEditFileTool.execute({
      file_path: filePath,
      edits: [],
    });
    expect(result).toContain('Error');
    expect(result).toContain('at least one');
  });
});

// ---------------------------------------------------------------------------
// Output format
// ---------------------------------------------------------------------------

describe('multi_edit_file -- output', () => {
  it('should report edit count, line count, and byte size (AC-8)', async () => {
    const filePath = path.join(tempDir, 'output_format.txt');
    await fs.writeFile(filePath, 'line1\nline2\nline3\n');

    const result = await multiEditFileTool.execute({
      file_path: filePath,
      edits: [
        { old_string: 'line1', new_string: 'LINE1' },
        { old_string: 'line3', new_string: 'LINE3' },
      ],
    });

    expect(result).toContain('2 edits');
    expect(result).toMatch(/\d+ lines/);
    expect(result).toMatch(/\d+ bytes/);
  });

  it('should indicate singular edit in message', async () => {
    const filePath = path.join(tempDir, 'singular.txt');
    await fs.writeFile(filePath, 'test\n');

    const result = await multiEditFileTool.execute({
      file_path: filePath,
      edits: [{ old_string: 'test', new_string: 'TEST' }],
    });

    expect(result).toContain('1 edit');
    expect(result).not.toContain('1 edits');
  });
});

// ---------------------------------------------------------------------------
// Tool metadata
// ---------------------------------------------------------------------------

describe('multi_edit_file -- metadata', () => {
  it('should have correct tool name', () => {
    expect(multiEditFileTool.name).toBe('multi_edit_file');
  });

  it('should have supportsParallel set to false', () => {
    expect(multiEditFileTool.supportsParallel).toBe(false);
  });

  it('should have a description', () => {
    expect(multiEditFileTool.description).toBeTruthy();
    expect(multiEditFileTool.description.length).toBeGreaterThan(10);
  });

  it('should have a Zod parameters schema', () => {
    expect(multiEditFileTool.parameters).toBeDefined();
  });
});
