/**
 * Tests for TurnDiffTracker (Feature 29)
 *
 * TDD Red -> Green: Tests written first against the spec in docs/specs/29.md
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import {
  TurnDiffTracker,
  ZERO_HASH,
} from '../diffTracker';
import type { FileDiff, FileSnapshot } from '../diffTracker';

// Helper to create a temp directory
async function createTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'diff-tracker-test-'));
  return dir;
}

// Helper to clean up temp directory
async function cleanupTempDir(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true });
}

describe('TurnDiffTracker', () => {
  let tmpDir: string;
  let tracker: TurnDiffTracker;

  beforeEach(async () => {
    tmpDir = await createTempDir();
    tracker = new TurnDiffTracker();
  });

  afterEach(async () => {
    await cleanupTempDir(tmpDir);
  });

  // =========================================================================
  // AC-29.1: snapshotBefore reads and stores file content + SHA-256 hash
  // =========================================================================
  describe('snapshotBefore()', () => {
    it('should snapshot an existing file with content and SHA-256 hash', async () => {
      const filePath = path.join(tmpDir, 'hello.txt');
      await fs.writeFile(filePath, 'Hello, world!\n', 'utf-8');

      await tracker.snapshotBefore(filePath);

      // Internal state check via getDiff: file should exist in tracked files
      const changedFiles = tracker.getChangedFiles();
      // Before snapshotAfter, no changes yet
      expect(changedFiles).toEqual([]);
    });

    it('should store null content with ZERO_HASH for non-existent files (AC-29.1)', async () => {
      const filePath = path.join(tmpDir, 'does-not-exist.txt');

      await tracker.snapshotBefore(filePath);

      // Snapshot a "before" for a file that will be created
      // After snapshotAfter with new content, it should show as "created"
      await fs.writeFile(filePath, 'new content\n', 'utf-8');
      await tracker.snapshotAfter(filePath);

      const diffs = tracker.getDiff();
      expect(diffs).toHaveLength(1);
      expect(diffs[0].changeType).toBe('created');
      expect(diffs[0].beforeHash).toBe(ZERO_HASH);
      expect(diffs[0].afterHash).not.toBe(ZERO_HASH);
    });

    // AC-29.2: Idempotency
    it('should be idempotent -- second call preserves original baseline (AC-29.2)', async () => {
      const filePath = path.join(tmpDir, 'changing.txt');
      await fs.writeFile(filePath, 'version 1\n', 'utf-8');

      await tracker.snapshotBefore(filePath);

      // Modify the file between two snapshotBefore calls
      await fs.writeFile(filePath, 'version 2\n', 'utf-8');
      await tracker.snapshotBefore(filePath); // should be no-op

      // Now snapshot after with version 2
      await tracker.snapshotAfter(filePath);

      const diffs = tracker.getDiff();
      expect(diffs).toHaveLength(1);
      expect(diffs[0].changeType).toBe('modified');
      // The diff should be from version 1 -> version 2 (not version 2 -> version 2)
    });
  });

  // =========================================================================
  // AC-29.3: snapshotAfter detects creation, modification, deletion
  // =========================================================================
  describe('snapshotAfter()', () => {
    it('should detect file modification (AC-29.3)', async () => {
      const filePath = path.join(tmpDir, 'modify.txt');
      await fs.writeFile(filePath, 'original\n', 'utf-8');

      await tracker.snapshotBefore(filePath);
      await fs.writeFile(filePath, 'modified\n', 'utf-8');
      await tracker.snapshotAfter(filePath);

      const diffs = tracker.getDiff();
      expect(diffs).toHaveLength(1);
      expect(diffs[0].changeType).toBe('modified');
      expect(diffs[0].beforeHash).not.toBe(diffs[0].afterHash);
    });

    it('should detect file creation (AC-29.3)', async () => {
      const filePath = path.join(tmpDir, 'new-file.txt');

      await tracker.snapshotBefore(filePath); // file doesn't exist
      await fs.writeFile(filePath, 'hello\n', 'utf-8');
      await tracker.snapshotAfter(filePath);

      const diffs = tracker.getDiff();
      expect(diffs).toHaveLength(1);
      expect(diffs[0].changeType).toBe('created');
    });

    it('should detect file deletion (AC-29.3)', async () => {
      const filePath = path.join(tmpDir, 'to-delete.txt');
      await fs.writeFile(filePath, 'goodbye\n', 'utf-8');

      await tracker.snapshotBefore(filePath);
      await fs.unlink(filePath);
      await tracker.snapshotAfter(filePath);

      const diffs = tracker.getDiff();
      expect(diffs).toHaveLength(1);
      expect(diffs[0].changeType).toBe('deleted');
      expect(diffs[0].afterHash).toBe(ZERO_HASH);
    });

    it('should detect unchanged file', async () => {
      const filePath = path.join(tmpDir, 'unchanged.txt');
      await fs.writeFile(filePath, 'same\n', 'utf-8');

      await tracker.snapshotBefore(filePath);
      // Don't modify
      await tracker.snapshotAfter(filePath);

      const diffs = tracker.getDiff();
      // unchanged files should still appear in getDiff but with 'unchanged' type
      expect(diffs).toHaveLength(1);
      expect(diffs[0].changeType).toBe('unchanged');
    });
  });

  // =========================================================================
  // AC-29.4: getDiff returns FileDiff[] with correct change types and hashes
  // =========================================================================
  describe('getDiff()', () => {
    it('should return correct FileDiff array for multiple files (AC-29.4)', async () => {
      const fileA = path.join(tmpDir, 'a.txt');
      const fileB = path.join(tmpDir, 'b.txt');
      const fileC = path.join(tmpDir, 'c.txt');

      await fs.writeFile(fileA, 'original A\n', 'utf-8');
      await fs.writeFile(fileB, 'original B\n', 'utf-8');
      // fileC doesn't exist yet

      // Snapshot before
      await tracker.snapshotBefore(fileA);
      await tracker.snapshotBefore(fileB);
      await tracker.snapshotBefore(fileC);

      // Mutate
      await fs.writeFile(fileA, 'modified A\n', 'utf-8');
      await fs.unlink(fileB);
      await fs.writeFile(fileC, 'new C\n', 'utf-8');

      // Snapshot after
      await tracker.snapshotAfter(fileA);
      await tracker.snapshotAfter(fileB);
      await tracker.snapshotAfter(fileC);

      const diffs = tracker.getDiff();
      expect(diffs).toHaveLength(3);

      const diffMap = new Map(diffs.map((d) => [d.filePath, d]));
      expect(diffMap.get(fileA)!.changeType).toBe('modified');
      expect(diffMap.get(fileB)!.changeType).toBe('deleted');
      expect(diffMap.get(fileC)!.changeType).toBe('created');
    });

    it('should return empty array when no files tracked', () => {
      expect(tracker.getDiff()).toEqual([]);
    });
  });

  // =========================================================================
  // AC-29.5: getUnifiedDiff produces valid unified diff for modified files
  // =========================================================================
  describe('getUnifiedDiff()', () => {
    it('should produce unified diff text for modified files (AC-29.5)', async () => {
      const filePath = path.join(tmpDir, 'edit.txt');
      await fs.writeFile(filePath, 'line1\nline2\nline3\n', 'utf-8');

      await tracker.snapshotBefore(filePath);
      await fs.writeFile(filePath, 'line1\nline2 modified\nline3\n', 'utf-8');
      await tracker.snapshotAfter(filePath);

      const diff = tracker.getUnifiedDiff();
      expect(diff).not.toBeNull();
      expect(diff).toContain('---');
      expect(diff).toContain('+++');
      expect(diff).toContain('-line2');
      expect(diff).toContain('+line2 modified');
    });

    // AC-29.6: Proper add-file diff for newly created files
    it('should show add-file diff for created files (AC-29.6)', async () => {
      const filePath = path.join(tmpDir, 'brand-new.txt');

      await tracker.snapshotBefore(filePath);
      await fs.writeFile(filePath, 'new content\nline 2\n', 'utf-8');
      await tracker.snapshotAfter(filePath);

      const diff = tracker.getUnifiedDiff();
      expect(diff).not.toBeNull();
      expect(diff).toContain('+new content');
      expect(diff).toContain('+line 2');
    });

    // AC-29.7: Proper delete-file diff for deleted files
    it('should show delete-file diff for deleted files (AC-29.7)', async () => {
      const filePath = path.join(tmpDir, 'to-remove.txt');
      await fs.writeFile(filePath, 'old content\nold line 2\n', 'utf-8');

      await tracker.snapshotBefore(filePath);
      await fs.unlink(filePath);
      await tracker.snapshotAfter(filePath);

      const diff = tracker.getUnifiedDiff();
      expect(diff).not.toBeNull();
      expect(diff).toContain('-old content');
      expect(diff).toContain('-old line 2');
    });

    it('should return null when no changes exist', async () => {
      const filePath = path.join(tmpDir, 'no-change.txt');
      await fs.writeFile(filePath, 'same\n', 'utf-8');

      await tracker.snapshotBefore(filePath);
      await tracker.snapshotAfter(filePath);

      expect(tracker.getUnifiedDiff()).toBeNull();
    });

    it('should return null when no files tracked', () => {
      expect(tracker.getUnifiedDiff()).toBeNull();
    });
  });

  // =========================================================================
  // AC-29.8: getChangedFiles only includes actually changed files
  // =========================================================================
  describe('getChangedFiles()', () => {
    it('should only include files where content changed (AC-29.8)', async () => {
      const changed = path.join(tmpDir, 'changed.txt');
      const unchanged = path.join(tmpDir, 'same.txt');

      await fs.writeFile(changed, 'old\n', 'utf-8');
      await fs.writeFile(unchanged, 'stays\n', 'utf-8');

      await tracker.snapshotBefore(changed);
      await tracker.snapshotBefore(unchanged);

      await fs.writeFile(changed, 'new\n', 'utf-8');
      // unchanged stays the same

      await tracker.snapshotAfter(changed);
      await tracker.snapshotAfter(unchanged);

      const files = tracker.getChangedFiles();
      expect(files).toEqual([changed]);
    });

    it('should return empty array when no files tracked', () => {
      expect(tracker.getChangedFiles()).toEqual([]);
    });
  });

  // =========================================================================
  // AC-29.9: reset clears all state
  // =========================================================================
  describe('reset()', () => {
    it('should clear all state for a new turn (AC-29.9)', async () => {
      const filePath = path.join(tmpDir, 'reset-test.txt');
      await fs.writeFile(filePath, 'content\n', 'utf-8');

      await tracker.snapshotBefore(filePath);
      await fs.writeFile(filePath, 'changed\n', 'utf-8');
      await tracker.snapshotAfter(filePath);

      expect(tracker.hasChanges()).toBe(true);

      tracker.reset();

      expect(tracker.hasChanges()).toBe(false);
      expect(tracker.getDiff()).toEqual([]);
      expect(tracker.getChangedFiles()).toEqual([]);
      expect(tracker.getUnifiedDiff()).toBeNull();
    });
  });

  // =========================================================================
  // AC-29.10: hasChanges returns correct boolean
  // =========================================================================
  describe('hasChanges()', () => {
    it('should return false when no files tracked (AC-29.10)', () => {
      expect(tracker.hasChanges()).toBe(false);
    });

    it('should return false when files are unchanged (AC-29.10)', async () => {
      const filePath = path.join(tmpDir, 'no-diff.txt');
      await fs.writeFile(filePath, 'same\n', 'utf-8');

      await tracker.snapshotBefore(filePath);
      await tracker.snapshotAfter(filePath);

      expect(tracker.hasChanges()).toBe(false);
    });

    it('should return true when files are modified (AC-29.10)', async () => {
      const filePath = path.join(tmpDir, 'has-diff.txt');
      await fs.writeFile(filePath, 'old\n', 'utf-8');

      await tracker.snapshotBefore(filePath);
      await fs.writeFile(filePath, 'new\n', 'utf-8');
      await tracker.snapshotAfter(filePath);

      expect(tracker.hasChanges()).toBe(true);
    });

    it('should return true when file is created (AC-29.10)', async () => {
      const filePath = path.join(tmpDir, 'will-exist.txt');

      await tracker.snapshotBefore(filePath);
      await fs.writeFile(filePath, 'created\n', 'utf-8');
      await tracker.snapshotAfter(filePath);

      expect(tracker.hasChanges()).toBe(true);
    });

    it('should return true when file is deleted (AC-29.10)', async () => {
      const filePath = path.join(tmpDir, 'will-delete.txt');
      await fs.writeFile(filePath, 'content\n', 'utf-8');

      await tracker.snapshotBefore(filePath);
      await fs.unlink(filePath);
      await tracker.snapshotAfter(filePath);

      expect(tracker.hasChanges()).toBe(true);
    });
  });

  // =========================================================================
  // AC-29.14: Binary files handled gracefully
  // =========================================================================
  describe('binary file handling', () => {
    it('should track binary file changes with hashes (AC-29.14)', async () => {
      const filePath = path.join(tmpDir, 'binary.dat');
      const buf1 = Buffer.from([0xff, 0xfe, 0xfd, 0x00, 0x01]);
      await fs.writeFile(filePath, buf1);

      await tracker.snapshotBefore(filePath);
      const buf2 = Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05]);
      await fs.writeFile(filePath, buf2);
      await tracker.snapshotAfter(filePath);

      const diffs = tracker.getDiff();
      expect(diffs).toHaveLength(1);
      expect(diffs[0].changeType).toBe('modified');
      expect(diffs[0].beforeHash).not.toBe(diffs[0].afterHash);
    });

    it('should show "Binary files differ" in unified diff for binary content (AC-29.14)', async () => {
      const filePath = path.join(tmpDir, 'binary2.dat');
      const buf1 = Buffer.from([0xff, 0xfe, 0xfd, 0x00, 0x01]);
      await fs.writeFile(filePath, buf1);

      await tracker.snapshotBefore(filePath);
      const buf2 = Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05]);
      await fs.writeFile(filePath, buf2);
      await tracker.snapshotAfter(filePath);

      const diff = tracker.getUnifiedDiff();
      expect(diff).not.toBeNull();
      expect(diff).toContain('Binary files differ');
    });
  });

  // =========================================================================
  // Edge cases
  // =========================================================================
  describe('edge cases', () => {
    it('should handle snapshotAfter without snapshotBefore gracefully', async () => {
      const filePath = path.join(tmpDir, 'only-after.txt');
      await fs.writeFile(filePath, 'content\n', 'utf-8');

      // snapshotAfter without prior snapshotBefore should be a no-op
      await tracker.snapshotAfter(filePath);
      expect(tracker.getDiff()).toEqual([]);
    });

    it('should handle multiple files in one turn', async () => {
      const files = Array.from({ length: 5 }, (_, i) =>
        path.join(tmpDir, `file${i}.txt`)
      );

      // Create all files
      for (const f of files) {
        await fs.writeFile(f, `original ${f}\n`, 'utf-8');
      }

      // Snapshot all before
      for (const f of files) {
        await tracker.snapshotBefore(f);
      }

      // Modify odd-indexed files
      for (let i = 0; i < files.length; i++) {
        if (i % 2 === 1) {
          await fs.writeFile(files[i], `modified ${files[i]}\n`, 'utf-8');
        }
      }

      // Snapshot all after
      for (const f of files) {
        await tracker.snapshotAfter(f);
      }

      const changed = tracker.getChangedFiles();
      expect(changed).toHaveLength(2); // files[1] and files[3]
      expect(changed).toContain(files[1]);
      expect(changed).toContain(files[3]);
    });

    it('should handle empty files', async () => {
      const filePath = path.join(tmpDir, 'empty.txt');
      await fs.writeFile(filePath, '', 'utf-8');

      await tracker.snapshotBefore(filePath);
      await fs.writeFile(filePath, 'not empty\n', 'utf-8');
      await tracker.snapshotAfter(filePath);

      const diffs = tracker.getDiff();
      expect(diffs).toHaveLength(1);
      expect(diffs[0].changeType).toBe('modified');
    });

    it('should work across multiple turns with reset', async () => {
      const filePath = path.join(tmpDir, 'multi-turn.txt');
      await fs.writeFile(filePath, 'turn 0\n', 'utf-8');

      // Turn 1
      await tracker.snapshotBefore(filePath);
      await fs.writeFile(filePath, 'turn 1\n', 'utf-8');
      await tracker.snapshotAfter(filePath);
      expect(tracker.hasChanges()).toBe(true);
      const turn1Diff = tracker.getUnifiedDiff();
      expect(turn1Diff).toContain('-turn 0');
      expect(turn1Diff).toContain('+turn 1');

      // Reset for turn 2
      tracker.reset();
      expect(tracker.hasChanges()).toBe(false);

      // Turn 2
      await tracker.snapshotBefore(filePath);
      await fs.writeFile(filePath, 'turn 2\n', 'utf-8');
      await tracker.snapshotAfter(filePath);
      expect(tracker.hasChanges()).toBe(true);
      const turn2Diff = tracker.getUnifiedDiff();
      expect(turn2Diff).toContain('-turn 1');
      expect(turn2Diff).toContain('+turn 2');
    });
  });

  // =========================================================================
  // extractFilePaths helper
  // =========================================================================
  describe('extractFilePaths()', () => {
    it('should extract file_path from write_file args', () => {
      const paths = TurnDiffTracker.extractFilePaths('write_file', {
        file_path: '/tmp/test.txt',
        content: 'hello',
      });
      expect(paths).toEqual(['/tmp/test.txt']);
    });

    it('should extract file_path from edit_file args', () => {
      const paths = TurnDiffTracker.extractFilePaths('edit_file', {
        file_path: '/tmp/edit.txt',
        old_string: 'old',
        new_string: 'new',
      });
      expect(paths).toEqual(['/tmp/edit.txt']);
    });

    it('should extract file_path from delete_file args', () => {
      const paths = TurnDiffTracker.extractFilePaths('delete_file', {
        file_path: '/tmp/del.txt',
      });
      expect(paths).toEqual(['/tmp/del.txt']);
    });

    it('should return empty for non-file-mutating tools', () => {
      const paths = TurnDiffTracker.extractFilePaths('read_file', {
        file_path: '/tmp/read.txt',
      });
      expect(paths).toEqual([]);
    });

    it('should return empty for execute_command', () => {
      const paths = TurnDiffTracker.extractFilePaths('execute_command', {
        command: 'echo hello',
      });
      expect(paths).toEqual([]);
    });
  });
});
