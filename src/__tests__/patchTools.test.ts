/**
 * Tests for Apply Patch Tool
 */
import { applyPatchTool, parsePatch, applyHunk, findHunkLocation } from '../tools/patchTools';
import type { Hunk } from '../tools/patchTools';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';

let tempDir: string;

beforeEach(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'patch-tools-test-'));
});

afterEach(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Parser tests
// ---------------------------------------------------------------------------

describe('parsePatch', () => {
  it('should parse an Add File operation', () => {
    const patch = `*** Begin Patch
*** Add File: hello.txt
+Hello, world!
+Second line
*** End Patch`;
    const ops = parsePatch(patch);
    expect(ops).toHaveLength(1);
    expect(ops[0].type).toBe('add');
    if (ops[0].type === 'add') {
      expect(ops[0].path).toBe('hello.txt');
      expect(ops[0].content).toBe('Hello, world!\nSecond line');
    }
  });

  it('should parse a Delete File operation', () => {
    const patch = `*** Begin Patch
*** Delete File: obsolete.txt
*** End Patch`;
    const ops = parsePatch(patch);
    expect(ops).toHaveLength(1);
    expect(ops[0].type).toBe('delete');
    expect(ops[0].path).toBe('obsolete.txt');
  });

  it('should parse an Update File operation with hunks', () => {
    const patch = `*** Begin Patch
*** Update File: src/app.ts
@@
 const x = 1;
-const y = 2;
+const y = 42;
 const z = 3;
*** End Patch`;
    const ops = parsePatch(patch);
    expect(ops).toHaveLength(1);
    expect(ops[0].type).toBe('update');
    if (ops[0].type === 'update') {
      expect(ops[0].hunks).toHaveLength(1);
      expect(ops[0].hunks[0].lines).toHaveLength(4);
    }
  });

  it('should parse Update File with Move To', () => {
    const patch = `*** Begin Patch
*** Update File: old/path.ts
*** Move to: new/path.ts
@@ class Foo
 line1
-line2
+line2_updated
*** End Patch`;
    const ops = parsePatch(patch);
    expect(ops).toHaveLength(1);
    if (ops[0].type === 'update') {
      expect(ops[0].moveTo).toBe('new/path.ts');
      expect(ops[0].hunks[0].header).toBe('class Foo');
    }
  });

  it('should parse multiple operations in one patch', () => {
    const patch = `*** Begin Patch
*** Add File: new.txt
+new content
*** Update File: existing.txt
@@
 context
-old
+new
*** Delete File: remove.txt
*** End Patch`;
    const ops = parsePatch(patch);
    expect(ops).toHaveLength(3);
    expect(ops[0].type).toBe('add');
    expect(ops[1].type).toBe('update');
    expect(ops[2].type).toBe('delete');
  });

  it('should throw on missing Begin Patch', () => {
    expect(() => parsePatch('*** Add File: foo.txt\n+content\n*** End Patch'))
      .toThrow('Patch must start with "*** Begin Patch"');
  });

  it('should parse multiple hunks in one update', () => {
    const patch = `*** Begin Patch
*** Update File: multi.txt
@@
-line2
+changed2
@@
-line4
+changed4
*** End Patch`;
    const ops = parsePatch(patch);
    if (ops[0].type === 'update') {
      expect(ops[0].hunks).toHaveLength(2);
    }
  });
});

// ---------------------------------------------------------------------------
// Hunk application tests
// ---------------------------------------------------------------------------

describe('findHunkLocation', () => {
  it('should find exact match location', () => {
    const fileLines = ['line1', 'line2', 'line3', 'line4'];
    const hunk: Hunk = {
      lines: [
        { kind: 'context', text: 'line2' },
        { kind: 'remove', text: 'line3' },
        { kind: 'add', text: 'line3_new' },
        { kind: 'context', text: 'line4' },
      ],
    };
    expect(findHunkLocation(fileLines, hunk)).toBe(1);
  });

  it('should return -1 when context not found', () => {
    const fileLines = ['aaa', 'bbb'];
    const hunk: Hunk = {
      lines: [
        { kind: 'context', text: 'xxx' },
        { kind: 'remove', text: 'yyy' },
      ],
    };
    expect(findHunkLocation(fileLines, hunk)).toBe(-1);
  });

  it('should handle trailing whitespace differences', () => {
    const fileLines = ['line1  ', 'line2\t'];
    const hunk: Hunk = {
      lines: [
        { kind: 'context', text: 'line1' },
        { kind: 'remove', text: 'line2' },
        { kind: 'add', text: 'line2_new' },
      ],
    };
    // Should match with trimEnd comparison
    expect(findHunkLocation(fileLines, hunk)).toBe(0);
  });
});

describe('applyHunk', () => {
  it('should replace lines correctly', () => {
    const fileLines = ['line1', 'line2', 'line3', 'line4'];
    const hunk: Hunk = {
      lines: [
        { kind: 'context', text: 'line1' },
        { kind: 'remove', text: 'line2' },
        { kind: 'add', text: 'CHANGED' },
        { kind: 'context', text: 'line3' },
      ],
    };
    const result = applyHunk(fileLines, hunk);
    expect(result).toEqual(['line1', 'CHANGED', 'line3', 'line4']);
  });

  it('should add lines without removing', () => {
    const fileLines = ['line1', 'line2'];
    const hunk: Hunk = {
      lines: [
        { kind: 'context', text: 'line1' },
        { kind: 'add', text: 'inserted' },
        { kind: 'context', text: 'line2' },
      ],
    };
    const result = applyHunk(fileLines, hunk);
    expect(result).toEqual(['line1', 'inserted', 'line2']);
  });

  it('should remove lines without adding', () => {
    const fileLines = ['line1', 'line2', 'line3'];
    const hunk: Hunk = {
      lines: [
        { kind: 'context', text: 'line1' },
        { kind: 'remove', text: 'line2' },
        { kind: 'context', text: 'line3' },
      ],
    };
    const result = applyHunk(fileLines, hunk);
    expect(result).toEqual(['line1', 'line3']);
  });

  it('should throw when context not found', () => {
    const fileLines = ['aaa'];
    const hunk: Hunk = {
      lines: [
        { kind: 'context', text: 'zzz' },
        { kind: 'remove', text: 'xxx' },
      ],
    };
    expect(() => applyHunk(fileLines, hunk)).toThrow('Could not find matching location');
  });
});

// ---------------------------------------------------------------------------
// End-to-end tool tests
// ---------------------------------------------------------------------------

describe('apply_patch tool', () => {
  it('should create a new file', async () => {
    const patch = `*** Begin Patch
*** Add File: hello.txt
+Hello, world!
+Second line
*** End Patch`;
    const result = await applyPatchTool.execute({ patch, cwd: tempDir });
    expect(result).toContain('Success');
    expect(result).toContain('A hello.txt');

    const content = await fs.readFile(path.join(tempDir, 'hello.txt'), 'utf-8');
    expect(content).toBe('Hello, world!\nSecond line\n');
  });

  it('should create file in nested directory', async () => {
    const patch = `*** Begin Patch
*** Add File: src/utils/helper.ts
+export function helper() {}
*** End Patch`;
    const result = await applyPatchTool.execute({ patch, cwd: tempDir });
    expect(result).toContain('Success');
    expect(result).toContain('A src/utils/helper.ts');

    const content = await fs.readFile(path.join(tempDir, 'src', 'utils', 'helper.ts'), 'utf-8');
    expect(content).toContain('export function helper()');
  });

  it('should delete an existing file', async () => {
    await fs.writeFile(path.join(tempDir, 'to_delete.txt'), 'content');

    const patch = `*** Begin Patch
*** Delete File: to_delete.txt
*** End Patch`;
    const result = await applyPatchTool.execute({ patch, cwd: tempDir });
    expect(result).toContain('Success');
    expect(result).toContain('D to_delete.txt');

    await expect(fs.access(path.join(tempDir, 'to_delete.txt'))).rejects.toThrow();
  });

  it('should handle deleting non-existent file gracefully', async () => {
    const patch = `*** Begin Patch
*** Delete File: nonexistent.txt
*** End Patch`;
    const result = await applyPatchTool.execute({ patch, cwd: tempDir });
    expect(result).toContain('Success');
    expect(result).toContain('already absent');
  });

  it('should update an existing file', async () => {
    await fs.writeFile(path.join(tempDir, 'app.ts'), 'const x = 1;\nconst y = 2;\nconst z = 3;\n');

    const patch = `*** Begin Patch
*** Update File: app.ts
@@
 const x = 1;
-const y = 2;
+const y = 42;
 const z = 3;
*** End Patch`;
    const result = await applyPatchTool.execute({ patch, cwd: tempDir });
    expect(result).toContain('Success');
    expect(result).toContain('M app.ts');

    const content = await fs.readFile(path.join(tempDir, 'app.ts'), 'utf-8');
    expect(content).toContain('const y = 42;');
    expect(content).not.toContain('const y = 2;');
  });

  it('should apply multiple hunks to one file', async () => {
    await fs.writeFile(path.join(tempDir, 'multi.txt'), 'line1\nline2\nline3\nline4\n');

    const patch = `*** Begin Patch
*** Update File: multi.txt
@@
-line2
+changed2
@@
-line4
+changed4
*** End Patch`;
    const result = await applyPatchTool.execute({ patch, cwd: tempDir });
    expect(result).toContain('Success');

    const content = await fs.readFile(path.join(tempDir, 'multi.txt'), 'utf-8');
    expect(content).toContain('changed2');
    expect(content).toContain('changed4');
    expect(content).not.toContain('line2');
    expect(content).not.toContain('line4');
  });

  it('should handle update with move (rename)', async () => {
    await fs.writeFile(path.join(tempDir, 'old.ts'), 'const name = "old";\n');

    const patch = `*** Begin Patch
*** Update File: old.ts
*** Move to: renamed.ts
@@
-const name = "old";
+const name = "new";
*** End Patch`;
    const result = await applyPatchTool.execute({ patch, cwd: tempDir });
    expect(result).toContain('Success');
    expect(result).toContain('M old.ts -> renamed.ts');

    await expect(fs.access(path.join(tempDir, 'old.ts'))).rejects.toThrow();
    const content = await fs.readFile(path.join(tempDir, 'renamed.ts'), 'utf-8');
    expect(content).toContain('const name = "new"');
  });

  it('should handle multiple file operations in one patch', async () => {
    await fs.writeFile(path.join(tempDir, 'existing.txt'), 'keep this\nchange this\n');
    await fs.writeFile(path.join(tempDir, 'remove.txt'), 'goodbye');

    const patch = `*** Begin Patch
*** Add File: new.txt
+brand new file
*** Update File: existing.txt
@@
 keep this
-change this
+changed line
*** Delete File: remove.txt
*** End Patch`;
    const result = await applyPatchTool.execute({ patch, cwd: tempDir });
    expect(result).toContain('Success');
    expect(result).toContain('A new.txt');
    expect(result).toContain('M existing.txt');
    expect(result).toContain('D remove.txt');
  });

  it('should return error for non-existent update target', async () => {
    const patch = `*** Begin Patch
*** Update File: nonexistent.txt
@@
-old
+new
*** End Patch`;
    const result = await applyPatchTool.execute({ patch, cwd: tempDir });
    expect(result).toContain('Error: File not found for update');
  });

  it('should return error when hunk context does not match', async () => {
    await fs.writeFile(path.join(tempDir, 'mismatch.txt'), 'actual content\n');

    const patch = `*** Begin Patch
*** Update File: mismatch.txt
@@
 wrong context
-nonexistent line
+replacement
*** End Patch`;
    const result = await applyPatchTool.execute({ patch, cwd: tempDir });
    expect(result).toContain('Error applying hunk');
  });

  it('should return error for empty patch', async () => {
    const patch = `*** Begin Patch
*** End Patch`;
    const result = await applyPatchTool.execute({ patch, cwd: tempDir });
    expect(result).toContain('Error: No file operations found');
  });
});
