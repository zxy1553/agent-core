/**
 * Tests for CheckpointManager (Feature #37)
 *
 * TDD Red -> Green: Tests written first against the spec in docs/specs/37.md
 */

import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { CheckpointManager } from '../checkpoint';
import type { Checkpoint, FileCheckpoint, CheckpointCreateOptions } from '../checkpoint';
import { ConversationSession } from '../session';

// Use a temp directory for all tests
let testDir: string;
let checkpointDir: string;
let workDir: string;

beforeEach(() => {
  testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'checkpoint-test-'));
  checkpointDir = path.join(testDir, 'checkpoints');
  workDir = path.join(testDir, 'work');
  fs.mkdirSync(workDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(testDir, { recursive: true, force: true });
});

// Helper: create a session with some messages
function createTestSession(): ConversationSession {
  const session = new ConversationSession({ model: 'test-model' });
  session.addMessage({ role: 'user', content: 'Hello' });
  session.addMessage({ role: 'assistant', content: 'Hi there' });
  return session;
}

// Helper: write a test file
function writeTestFile(name: string, content: string): string {
  const filePath = path.join(workDir, name);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf-8');
  return filePath;
}

describe('CheckpointManager', () => {
  // =========================================================================
  // AC-37.1: create() captures file content and session state
  // =========================================================================
  describe('create()', () => {
    it('should capture file content and session state for specified files', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir);

      const filePath = writeTestFile('app.ts', 'const x = 1;');

      const checkpoint = await manager.create({
        toolName: 'write_file',
        toolArgs: { file_path: filePath },
        filePaths: [filePath],
        session: session.serialize(),
      });

      expect(checkpoint).toBeDefined();
      expect(checkpoint.id).toMatch(/^cp_\d+_\d+$/);
      expect(checkpoint.sessionId).toBe(session.id);
      expect(checkpoint.toolName).toBe('write_file');
      expect(checkpoint.files).toHaveLength(1);
      expect(checkpoint.files[0].filePath).toBe(filePath);
      expect(checkpoint.files[0].content).toBe('const x = 1;');
      expect(checkpoint.files[0].exists).toBe(true);
      expect(checkpoint.session).toBeDefined();
      expect(checkpoint.session.id).toBe(session.id);
    });

    it('should capture non-existent files with null content and exists=false', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir);

      const filePath = path.join(workDir, 'does-not-exist.ts');

      const checkpoint = await manager.create({
        toolName: 'write_file',
        toolArgs: { file_path: filePath },
        filePaths: [filePath],
        session: session.serialize(),
      });

      expect(checkpoint.files).toHaveLength(1);
      expect(checkpoint.files[0].content).toBeNull();
      expect(checkpoint.files[0].exists).toBe(false);
    });

    it('should capture multiple files in a single checkpoint', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir);

      const file1 = writeTestFile('a.ts', 'file A');
      const file2 = writeTestFile('b.ts', 'file B');
      const file3 = path.join(workDir, 'c.ts'); // Does not exist

      const checkpoint = await manager.create({
        toolName: 'apply_patch',
        toolArgs: { patch: 'some patch' },
        filePaths: [file1, file2, file3],
        session: session.serialize(),
      });

      expect(checkpoint.files).toHaveLength(3);
      expect(checkpoint.files.find(f => f.filePath === file1)?.content).toBe('file A');
      expect(checkpoint.files.find(f => f.filePath === file2)?.content).toBe('file B');
      expect(checkpoint.files.find(f => f.filePath === file3)?.exists).toBe(false);
    });

    it('should generate a human-readable label', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir);

      const filePath = writeTestFile('src/app.ts', 'code');

      const checkpoint = await manager.create({
        toolName: 'edit_file',
        toolArgs: { file_path: filePath },
        filePaths: [filePath],
        session: session.serialize(),
      });

      expect(checkpoint.label).toContain('edit_file');
    });

    it('should persist checkpoint to disk as JSON', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir);

      const filePath = writeTestFile('hello.txt', 'hello');

      const checkpoint = await manager.create({
        toolName: 'write_file',
        toolArgs: { file_path: filePath },
        filePaths: [filePath],
        session: session.serialize(),
      });

      // Verify file exists on disk
      const cpDir = path.join(checkpointDir, session.id);
      const cpFile = path.join(cpDir, `${checkpoint.id}.json`);
      expect(fs.existsSync(cpFile)).toBe(true);

      // Verify JSON content
      const raw = fs.readFileSync(cpFile, 'utf-8');
      const parsed = JSON.parse(raw) as Checkpoint;
      expect(parsed.id).toBe(checkpoint.id);
      expect(parsed.files[0].content).toBe('hello');
    });
  });

  // =========================================================================
  // AC-37.2: list() returns checkpoints sorted by creation time
  // =========================================================================
  describe('list()', () => {
    it('should return checkpoints sorted most-recent-first', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir);

      const filePath = writeTestFile('file.txt', 'v1');

      const cp1 = await manager.create({
        toolName: 'write_file',
        toolArgs: { file_path: filePath },
        filePaths: [filePath],
        session: session.serialize(),
      });

      // Small delay to ensure different timestamp
      await new Promise(r => setTimeout(r, 10));

      fs.writeFileSync(filePath, 'v2', 'utf-8');
      const cp2 = await manager.create({
        toolName: 'write_file',
        toolArgs: { file_path: filePath },
        filePaths: [filePath],
        session: session.serialize(),
      });

      const list = await manager.list();

      expect(list).toHaveLength(2);
      expect(list[0].id).toBe(cp2.id); // Most recent first
      expect(list[1].id).toBe(cp1.id);
    });

    it('should return empty array when no checkpoints exist', async () => {
      const manager = new CheckpointManager('no-session', checkpointDir);
      const list = await manager.list();
      expect(list).toEqual([]);
    });
  });

  // =========================================================================
  // AC-37.3 + AC-37.4: restore() writes file content back exactly
  // =========================================================================
  describe('restore()', () => {
    it('should restore file content exactly as it was at checkpoint time', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir);

      const filePath = writeTestFile('restore-me.txt', 'original content');

      const checkpoint = await manager.create({
        toolName: 'edit_file',
        toolArgs: { file_path: filePath },
        filePaths: [filePath],
        session: session.serialize(),
      });

      // Simulate tool modifying the file
      fs.writeFileSync(filePath, 'modified content', 'utf-8');
      expect(fs.readFileSync(filePath, 'utf-8')).toBe('modified content');

      // Restore
      const result = await manager.restore(checkpoint.id);

      expect(result).toBeDefined();
      expect(result.session).toBeDefined();
      expect(result.session.id).toBe(session.id);
      expect(result.filesRestored).toBe(1);
      expect(fs.readFileSync(filePath, 'utf-8')).toBe('original content');
    });

    it('should restore multiple files', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir);

      const file1 = writeTestFile('a.txt', 'A original');
      const file2 = writeTestFile('b.txt', 'B original');

      const checkpoint = await manager.create({
        toolName: 'apply_patch',
        toolArgs: {},
        filePaths: [file1, file2],
        session: session.serialize(),
      });

      // Modify both
      fs.writeFileSync(file1, 'A modified', 'utf-8');
      fs.writeFileSync(file2, 'B modified', 'utf-8');

      await manager.restore(checkpoint.id);

      expect(fs.readFileSync(file1, 'utf-8')).toBe('A original');
      expect(fs.readFileSync(file2, 'utf-8')).toBe('B original');
    });

    // AC-37.5: File that did not exist at checkpoint time should be deleted
    it('should delete files that did not exist at checkpoint time (AC-37.5)', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir);

      const filePath = path.join(workDir, 'new-file.txt');

      // Checkpoint when file does not exist
      const checkpoint = await manager.create({
        toolName: 'write_file',
        toolArgs: { file_path: filePath },
        filePaths: [filePath],
        session: session.serialize(),
      });

      // Tool creates the file
      fs.writeFileSync(filePath, 'new content', 'utf-8');
      expect(fs.existsSync(filePath)).toBe(true);

      // Restore -- file should be removed
      await manager.restore(checkpoint.id);

      expect(fs.existsSync(filePath)).toBe(false);
    });

    // AC-37.6: File created after checkpoint is properly handled
    it('should handle files that exist at checkpoint but are deleted after (AC-37.6)', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir);

      const filePath = writeTestFile('will-be-deleted.txt', 'important data');

      const checkpoint = await manager.create({
        toolName: 'delete_file',
        toolArgs: { file_path: filePath },
        filePaths: [filePath],
        session: session.serialize(),
      });

      // Tool deletes the file
      fs.unlinkSync(filePath);
      expect(fs.existsSync(filePath)).toBe(false);

      // Restore -- file should be recreated
      await manager.restore(checkpoint.id);

      expect(fs.existsSync(filePath)).toBe(true);
      expect(fs.readFileSync(filePath, 'utf-8')).toBe('important data');
    });

    it('should throw when restoring a non-existent checkpoint', async () => {
      const manager = new CheckpointManager('test-session', checkpointDir);

      await expect(manager.restore('cp_nonexistent_001')).rejects.toThrow(
        /not found/i,
      );
    });

    it('should return the saved session snapshot', async () => {
      const session = createTestSession();
      session.addMessage({ role: 'user', content: 'third message' });
      const manager = new CheckpointManager(session.id, checkpointDir);

      const filePath = writeTestFile('test.txt', 'content');

      const checkpoint = await manager.create({
        toolName: 'write_file',
        toolArgs: { file_path: filePath },
        filePaths: [filePath],
        session: session.serialize(),
      });

      const result = await manager.restore(checkpoint.id);

      expect(result.session.messages).toHaveLength(3);
      expect(result.session.messages[2].content).toBe('third message');
    });
  });

  // =========================================================================
  // AC-37.7: delete() removes checkpoint file from disk
  // =========================================================================
  describe('delete()', () => {
    it('should remove the checkpoint file from disk', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir);

      const filePath = writeTestFile('del.txt', 'data');

      const checkpoint = await manager.create({
        toolName: 'write_file',
        toolArgs: { file_path: filePath },
        filePaths: [filePath],
        session: session.serialize(),
      });

      const cpFile = path.join(checkpointDir, session.id, `${checkpoint.id}.json`);
      expect(fs.existsSync(cpFile)).toBe(true);

      await manager.delete(checkpoint.id);

      expect(fs.existsSync(cpFile)).toBe(false);
    });

    it('should not throw when deleting a non-existent checkpoint', async () => {
      const manager = new CheckpointManager('test-session', checkpointDir);
      await expect(manager.delete('cp_nonexistent_001')).resolves.not.toThrow();
    });
  });

  // =========================================================================
  // AC-37.8: clear() removes all checkpoints for the session
  // =========================================================================
  describe('clear()', () => {
    it('should remove all checkpoints for the session', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir);

      const filePath = writeTestFile('file.txt', 'data');
      await manager.create({
        toolName: 'write_file',
        toolArgs: { file_path: filePath },
        filePaths: [filePath],
        session: session.serialize(),
      });
      await manager.create({
        toolName: 'edit_file',
        toolArgs: { file_path: filePath },
        filePaths: [filePath],
        session: session.serialize(),
      });

      const beforeClear = await manager.list();
      expect(beforeClear).toHaveLength(2);

      await manager.clear();

      const afterClear = await manager.list();
      expect(afterClear).toEqual([]);
    });
  });

  // =========================================================================
  // AC-37.9: Checkpoints persist across process restarts
  // =========================================================================
  describe('persistence across restarts', () => {
    it('should load checkpoints from disk when creating a new manager instance', async () => {
      const session = createTestSession();
      const manager1 = new CheckpointManager(session.id, checkpointDir);

      const filePath = writeTestFile('persist.txt', 'persisted');
      await manager1.create({
        toolName: 'write_file',
        toolArgs: { file_path: filePath },
        filePaths: [filePath],
        session: session.serialize(),
      });

      // Create a new manager instance (simulating restart)
      const manager2 = new CheckpointManager(session.id, checkpointDir);
      const list = await manager2.list();

      expect(list).toHaveLength(1);
      expect(list[0].files[0].content).toBe('persisted');
    });
  });

  // =========================================================================
  // AC-37.10: maxCheckpoints pruning
  // =========================================================================
  describe('maxCheckpoints pruning', () => {
    it('should prune oldest checkpoints when maxCheckpoints is exceeded', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir, { maxCheckpoints: 3 });

      const filePath = writeTestFile('prune.txt', 'v0');

      // Create 4 checkpoints (max is 3)
      const cp1 = await manager.create({
        toolName: 'write_file',
        toolArgs: {},
        filePaths: [filePath],
        session: session.serialize(),
      });
      await new Promise(r => setTimeout(r, 10));

      fs.writeFileSync(filePath, 'v1', 'utf-8');
      await manager.create({
        toolName: 'write_file',
        toolArgs: {},
        filePaths: [filePath],
        session: session.serialize(),
      });
      await new Promise(r => setTimeout(r, 10));

      fs.writeFileSync(filePath, 'v2', 'utf-8');
      await manager.create({
        toolName: 'write_file',
        toolArgs: {},
        filePaths: [filePath],
        session: session.serialize(),
      });
      await new Promise(r => setTimeout(r, 10));

      fs.writeFileSync(filePath, 'v3', 'utf-8');
      const cp4 = await manager.create({
        toolName: 'write_file',
        toolArgs: {},
        filePaths: [filePath],
        session: session.serialize(),
      });

      const list = await manager.list();
      expect(list).toHaveLength(3);

      // Oldest (cp1) should have been pruned
      const ids = list.map(c => c.id);
      expect(ids).not.toContain(cp1.id);
      expect(ids).toContain(cp4.id);
    });
  });

  // =========================================================================
  // AC-37.16: Binary files handled gracefully
  // =========================================================================
  describe('binary files', () => {
    it('should store binary file content as base64', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir);

      const filePath = path.join(workDir, 'image.bin');
      const binaryContent = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]);
      fs.writeFileSync(filePath, binaryContent);

      const checkpoint = await manager.create({
        toolName: 'write_file',
        toolArgs: { file_path: filePath },
        filePaths: [filePath],
        session: session.serialize(),
      });

      const fileEntry = checkpoint.files[0];
      expect(fileEntry.exists).toBe(true);
      expect(fileEntry.isBinary).toBe(true);
      // Binary content stored as base64
      expect(fileEntry.content).toBe(binaryContent.toString('base64'));
    });

    it('should restore binary files correctly from base64', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir);

      const filePath = path.join(workDir, 'data.bin');
      const binaryContent = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0xfd]);
      fs.writeFileSync(filePath, binaryContent);

      const checkpoint = await manager.create({
        toolName: 'write_file',
        toolArgs: { file_path: filePath },
        filePaths: [filePath],
        session: session.serialize(),
      });

      // Overwrite with different binary
      fs.writeFileSync(filePath, Buffer.from([0xaa, 0xbb]));

      await manager.restore(checkpoint.id);

      const restored = fs.readFileSync(filePath);
      expect(restored).toEqual(binaryContent);
    });
  });

  // =========================================================================
  // AC-37.17: Errors during create do not block tool execution
  // =========================================================================
  describe('error handling', () => {
    it('should not throw when file read fails during create (graceful degradation)', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir);

      // A path that cannot be read (directory as file)
      const dirPath = path.join(workDir, 'subdir');
      fs.mkdirSync(dirPath, { recursive: true });

      // Should not throw -- graceful degradation
      const checkpoint = await manager.create({
        toolName: 'write_file',
        toolArgs: { file_path: dirPath },
        filePaths: [dirPath],
        session: session.serialize(),
      });

      expect(checkpoint).toBeDefined();
      // The file entry should indicate a problem but not crash
      expect(checkpoint.files).toHaveLength(1);
    });

    // AC-37.18: Errors during restore are reported
    it('should throw descriptive error when checkpoint file is corrupted', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir);

      // Manually write a corrupted checkpoint
      const cpDir = path.join(checkpointDir, session.id);
      fs.mkdirSync(cpDir, { recursive: true });
      fs.writeFileSync(path.join(cpDir, 'cp_corrupt_001.json'), 'not valid json');

      await expect(manager.restore('cp_corrupt_001')).rejects.toThrow(
        /corrupted|invalid|parse/i,
      );
    });
  });

  // =========================================================================
  // CheckpointManager.getCheckpointDir -- utility
  // =========================================================================
  describe('getCheckpointDir()', () => {
    it('should return the default checkpoint directory path', () => {
      const dir = CheckpointManager.getDefaultDir();
      expect(dir).toContain('.agent-core');
      expect(dir).toContain('checkpoints');
    });
  });
});
