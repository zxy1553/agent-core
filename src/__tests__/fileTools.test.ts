/**
 * Tests for File Tools (read_file, write_file, edit_file, delete_file, list_dir, file_exists)
 */
import {
  readFileTool,
  writeFileTool,
  editFileTool,
  deleteFileTool,
  listDirTool,
  fileExistsTool,
} from '../tools/fileTools';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';

let tempDir: string;

beforeAll(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'file-tools-test-'));
});

afterAll(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// read_file
// ---------------------------------------------------------------------------

describe('read_file', () => {
  const testFile = () => path.join(tempDir, 'read_test.txt');

  beforeAll(async () => {
    await fs.writeFile(testFile(), 'line1\nline2\nline3\nline4\nline5\n');
  });

  it('should read an entire file with line numbers', async () => {
    const result = await readFileTool.execute({ file_path: testFile() });
    expect(result).toContain('L1: line1');
    expect(result).toContain('L5: line5');
  });

  it('should read with offset', async () => {
    const result = await readFileTool.execute({ file_path: testFile(), offset: 3 });
    expect(result).toContain('L3: line3');
    expect(result).not.toContain('L1:');
    expect(result).not.toContain('L2:');
  });

  it('should read with limit', async () => {
    const result = await readFileTool.execute({ file_path: testFile(), offset: 1, limit: 2 });
    expect(result).toContain('L1: line1');
    expect(result).toContain('L2: line2');
    expect(result).toContain('more lines');
    expect(result).not.toContain('L3:');
  });

  it('should return error for non-existent file', async () => {
    const result = await readFileTool.execute({ file_path: path.join(tempDir, 'nope.txt') });
    expect(result).toContain('Error: File not found');
  });

  it('should return error for relative path', async () => {
    const result = await readFileTool.execute({ file_path: 'relative.txt' });
    expect(result).toContain('Error: file_path must be an absolute path');
  });

  it('should return error when offset exceeds file length', async () => {
    const result = await readFileTool.execute({ file_path: testFile(), offset: 999 });
    expect(result).toContain('only');
  });
});

// ---------------------------------------------------------------------------
// write_file
// ---------------------------------------------------------------------------

describe('write_file', () => {
  it('should create a new file', async () => {
    const filePath = path.join(tempDir, 'write_new.txt');
    const result = await writeFileTool.execute({ file_path: filePath, content: 'hello world' });
    expect(result).toContain('Successfully created file');
    const content = await fs.readFile(filePath, 'utf-8');
    expect(content).toBe('hello world');
  });

  it('should overwrite an existing file', async () => {
    const filePath = path.join(tempDir, 'write_overwrite.txt');
    await fs.writeFile(filePath, 'old content');
    const result = await writeFileTool.execute({ file_path: filePath, content: 'new content' });
    expect(result).toContain('Successfully updated file');
    const content = await fs.readFile(filePath, 'utf-8');
    expect(content).toBe('new content');
  });

  it('should create parent directories automatically', async () => {
    const filePath = path.join(tempDir, 'deep', 'nested', 'dir', 'file.txt');
    const result = await writeFileTool.execute({ file_path: filePath, content: 'nested' });
    expect(result).toContain('Successfully created file');
    const content = await fs.readFile(filePath, 'utf-8');
    expect(content).toBe('nested');
  });

  it('should return error for relative path', async () => {
    const result = await writeFileTool.execute({ file_path: 'relative.txt', content: 'test' });
    expect(result).toContain('Error: file_path must be an absolute path');
  });

  it('should report line count and byte size', async () => {
    const filePath = path.join(tempDir, 'write_stats.txt');
    const result = await writeFileTool.execute({ file_path: filePath, content: 'a\nb\nc' });
    expect(result).toContain('3 lines');
  });
});

// ---------------------------------------------------------------------------
// edit_file
// ---------------------------------------------------------------------------

describe('edit_file', () => {
  const editFile = () => path.join(tempDir, 'edit_test.txt');

  beforeEach(async () => {
    await fs.writeFile(editFile(), 'foo bar baz\nfoo hello world\nend');
  });

  it('should replace the first occurrence by default', async () => {
    const result = await editFileTool.execute({
      file_path: editFile(),
      old_string: 'foo',
      new_string: 'FOO',
    });
    expect(result).toContain('1 occurrence');
    const content = await fs.readFile(editFile(), 'utf-8');
    expect(content).toBe('FOO bar baz\nfoo hello world\nend');
  });

  it('should replace all occurrences with replace_all=true', async () => {
    const result = await editFileTool.execute({
      file_path: editFile(),
      old_string: 'foo',
      new_string: 'FOO',
      replace_all: true,
    });
    expect(result).toContain('2 occurrences');
    const content = await fs.readFile(editFile(), 'utf-8');
    expect(content).toBe('FOO bar baz\nFOO hello world\nend');
  });

  it('should return error when old_string is not found', async () => {
    const result = await editFileTool.execute({
      file_path: editFile(),
      old_string: 'nonexistent',
      new_string: 'replacement',
    });
    expect(result).toContain('Error: String not found');
  });

  it('should return error for non-existent file', async () => {
    const result = await editFileTool.execute({
      file_path: path.join(tempDir, 'nope.txt'),
      old_string: 'a',
      new_string: 'b',
    });
    expect(result).toContain('Error: File not found');
  });

  it('should return error for relative path', async () => {
    const result = await editFileTool.execute({
      file_path: 'relative.txt',
      old_string: 'a',
      new_string: 'b',
    });
    expect(result).toContain('Error: file_path must be an absolute path');
  });
});

// ---------------------------------------------------------------------------
// delete_file
// ---------------------------------------------------------------------------

describe('delete_file', () => {
  it('should delete a file', async () => {
    const filePath = path.join(tempDir, 'to_delete.txt');
    await fs.writeFile(filePath, 'delete me');
    const result = await deleteFileTool.execute({ file_path: filePath });
    expect(result).toContain('Successfully deleted file');
    await expect(fs.access(filePath)).rejects.toThrow();
  });

  it('should delete an empty directory', async () => {
    const dirPath = path.join(tempDir, 'empty_dir');
    await fs.mkdir(dirPath, { recursive: true });
    const result = await deleteFileTool.execute({ file_path: dirPath });
    expect(result).toContain('Successfully deleted directory');
  });

  it('should refuse to delete non-empty directory without recursive', async () => {
    const dirPath = path.join(tempDir, 'nonempty_dir');
    await fs.mkdir(dirPath, { recursive: true });
    await fs.writeFile(path.join(dirPath, 'child.txt'), 'x');
    const result = await deleteFileTool.execute({ file_path: dirPath });
    expect(result).toContain('not empty');
  });

  it('should delete non-empty directory with recursive=true', async () => {
    const dirPath = path.join(tempDir, 'nonempty_dir2');
    await fs.mkdir(dirPath, { recursive: true });
    await fs.writeFile(path.join(dirPath, 'child.txt'), 'x');
    const result = await deleteFileTool.execute({ file_path: dirPath, recursive: true });
    expect(result).toContain('Successfully deleted directory');
  });

  it('should return error for non-existent path', async () => {
    const result = await deleteFileTool.execute({ file_path: path.join(tempDir, 'nope') });
    expect(result).toContain('Error: File or directory not found');
  });

  it('should return error for relative path', async () => {
    const result = await deleteFileTool.execute({ file_path: 'relative' });
    expect(result).toContain('Error: file_path must be an absolute path');
  });
});

// ---------------------------------------------------------------------------
// list_dir
// ---------------------------------------------------------------------------

describe('list_dir', () => {
  let listTempDir: string;

  beforeAll(async () => {
    listTempDir = path.join(tempDir, 'list_test');
    await fs.mkdir(listTempDir, { recursive: true });
    await fs.writeFile(path.join(listTempDir, 'alpha.txt'), 'a');
    await fs.writeFile(path.join(listTempDir, 'beta.txt'), 'b');
    await fs.mkdir(path.join(listTempDir, 'subdir'), { recursive: true });
    await fs.writeFile(path.join(listTempDir, 'subdir', 'gamma.txt'), 'c');
  });

  it('should list directory contents at depth 1', async () => {
    const result = await listDirTool.execute({ dir_path: listTempDir });
    expect(result).toContain('alpha.txt');
    expect(result).toContain('beta.txt');
    expect(result).toContain('subdir/');
    // depth=1 should NOT show contents of subdir
    expect(result).not.toContain('gamma.txt');
  });

  it('should list recursively with depth > 1', async () => {
    const result = await listDirTool.execute({ dir_path: listTempDir, depth: 2 });
    expect(result).toContain('gamma.txt');
  });

  it('should include absolute path header', async () => {
    const result = await listDirTool.execute({ dir_path: listTempDir });
    expect(result).toContain(`Absolute path: ${listTempDir}`);
  });

  it('should return error for non-existent directory', async () => {
    const result = await listDirTool.execute({ dir_path: path.join(tempDir, 'nonexistent') });
    expect(result).toContain('Error: Directory not found');
  });

  it('should return error for a file path', async () => {
    const filePath = path.join(listTempDir, 'alpha.txt');
    const result = await listDirTool.execute({ dir_path: filePath });
    expect(result).toContain('Error: Path is not a directory');
  });

  it('should return error for relative path', async () => {
    const result = await listDirTool.execute({ dir_path: 'relative' });
    expect(result).toContain('Error: dir_path must be an absolute path');
  });
});

// ---------------------------------------------------------------------------
// file_exists
// ---------------------------------------------------------------------------

describe('file_exists', () => {
  it('should return exists=true for an existing file', async () => {
    const filePath = path.join(tempDir, 'exists_test.txt');
    await fs.writeFile(filePath, 'test');
    const result = await fileExistsTool.execute({ file_path: filePath });
    const parsed = JSON.parse(result);
    expect(parsed.exists).toBe(true);
    expect(parsed.type).toBe('file');
    expect(parsed.size).toBeGreaterThan(0);
    expect(parsed.modified).toBeDefined();
  });

  it('should return exists=true for an existing directory', async () => {
    const result = await fileExistsTool.execute({ file_path: tempDir });
    const parsed = JSON.parse(result);
    expect(parsed.exists).toBe(true);
    expect(parsed.type).toBe('directory');
  });

  it('should return exists=false for non-existent path', async () => {
    const result = await fileExistsTool.execute({ file_path: path.join(tempDir, 'nope') });
    const parsed = JSON.parse(result);
    expect(parsed.exists).toBe(false);
  });

  it('should return error for relative path', async () => {
    const result = await fileExistsTool.execute({ file_path: 'relative' });
    expect(result).toContain('Error: file_path must be an absolute path');
  });
});
