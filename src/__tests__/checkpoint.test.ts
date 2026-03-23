/**
 * Tests for CheckpointManager (Feature #37) -- Shadow Git Implementation
 *
 * These tests verify that checkpoints use a shadow Git repository for
 * efficient incremental file snapshots, instead of storing full file content.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFileSync } from 'child_process';
import { CheckpointManager, ShadowGitService } from '../checkpoint';
import type { Checkpoint } from '../checkpoint';
import { ConversationSession } from '../session';

// Use a temp directory for all tests
let testDir: string;
let checkpointDir: string;
let workDir: string;

/**
 * Check if git is available. If not, skip all tests.
 */
let gitAvailable = false;
try {
  execFileSync('git', ['--version']);
  gitAvailable = true;
} catch {
  // git not available
}

const describeIfGit = gitAvailable ? describe : describe.skip;

beforeEach(() => {
  testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'checkpoint-shadow-git-'));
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

// Helper: write a test file in the workDir
function writeTestFile(name: string, content: string): string {
  const filePath = path.join(workDir, name);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf-8');
  return filePath;
}

// ============================================================================
// ShadowGitService unit tests
// ============================================================================
describeIfGit('ShadowGitService', () => {
  it('should verify git availability', async () => {
    const available = await ShadowGitService.verifyGitAvailability();
    expect(available).toBe(true);
  });

  it('should initialize a shadow git repository', async () => {
    const shadowDir = path.join(testDir, 'shadow');
    const service = new ShadowGitService(workDir, shadowDir);
    await service.initialize();

    expect(service.isInitialized()).toBe(true);
    // .git directory should exist inside the shadow dir
    expect(fs.existsSync(path.join(shadowDir, '.git'))).toBe(true);
  });

  it('should create a snapshot and return a commit hash', async () => {
    const shadowDir = path.join(testDir, 'shadow');
    const service = new ShadowGitService(workDir, shadowDir);
    await service.initialize();

    writeTestFile('hello.txt', 'hello world');

    const hash = await service.createSnapshot('test snapshot');
    expect(hash).toBeDefined();
    expect(hash).toHaveLength(40); // Full SHA-1 hash
  });

  it('should return the same hash when no changes occurred', async () => {
    const shadowDir = path.join(testDir, 'shadow');
    const service = new ShadowGitService(workDir, shadowDir);
    await service.initialize();

    writeTestFile('stable.txt', 'no changes');

    const hash1 = await service.createSnapshot('first');
    const hash2 = await service.createSnapshot('second');

    expect(hash1).toBe(hash2);
  });

  it('should create different hashes for different file states', async () => {
    const shadowDir = path.join(testDir, 'shadow');
    const service = new ShadowGitService(workDir, shadowDir);
    await service.initialize();

    writeTestFile('changing.txt', 'version 1');
    const hash1 = await service.createSnapshot('v1');

    writeTestFile('changing.txt', 'version 2');
    const hash2 = await service.createSnapshot('v2');

    expect(hash1).not.toBe(hash2);
  });

  it('should restore files from a snapshot', async () => {
    const shadowDir = path.join(testDir, 'shadow');
    const service = new ShadowGitService(workDir, shadowDir);
    await service.initialize();

    // Create initial state and snapshot
    const filePath = writeTestFile('restore-me.txt', 'original content');
    const hash = await service.createSnapshot('before change');

    // Modify the file
    fs.writeFileSync(filePath, 'modified content', 'utf-8');
    expect(fs.readFileSync(filePath, 'utf-8')).toBe('modified content');

    // Restore from snapshot
    await service.restoreFromSnapshot(hash);

    expect(fs.readFileSync(filePath, 'utf-8')).toBe('original content');
  });

  it('should remove files added after a snapshot on restore', async () => {
    const shadowDir = path.join(testDir, 'shadow');
    const service = new ShadowGitService(workDir, shadowDir);
    await service.initialize();

    writeTestFile('existing.txt', 'I exist');
    const hash = await service.createSnapshot('before new file');

    // Add a new file after the snapshot
    const newFile = writeTestFile('new-file.txt', 'I am new');
    expect(fs.existsSync(newFile)).toBe(true);

    // Restore -- new file should be removed
    await service.restoreFromSnapshot(hash);
    expect(fs.existsSync(newFile)).toBe(false);
  });

  it('should recreate files deleted after a snapshot on restore', async () => {
    const shadowDir = path.join(testDir, 'shadow');
    const service = new ShadowGitService(workDir, shadowDir);
    await service.initialize();

    const filePath = writeTestFile('will-be-deleted.txt', 'important data');
    const hash = await service.createSnapshot('before delete');

    // Delete the file
    fs.unlinkSync(filePath);
    expect(fs.existsSync(filePath)).toBe(false);

    // Restore -- file should be recreated
    await service.restoreFromSnapshot(hash);
    expect(fs.existsSync(filePath)).toBe(true);
    expect(fs.readFileSync(filePath, 'utf-8')).toBe('important data');
  });

  it('should restore binary files correctly', async () => {
    const shadowDir = path.join(testDir, 'shadow');
    const service = new ShadowGitService(workDir, shadowDir);
    await service.initialize();

    const filePath = path.join(workDir, 'binary.bin');
    const binaryContent = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0xfd]);
    fs.writeFileSync(filePath, binaryContent);

    const hash = await service.createSnapshot('binary snapshot');

    // Overwrite with different binary
    fs.writeFileSync(filePath, Buffer.from([0xaa, 0xbb]));

    await service.restoreFromSnapshot(hash);

    const restored = fs.readFileSync(filePath);
    expect(restored).toEqual(binaryContent);
  });

  it('should handle multiple files in one snapshot', async () => {
    const shadowDir = path.join(testDir, 'shadow');
    const service = new ShadowGitService(workDir, shadowDir);
    await service.initialize();

    writeTestFile('a.txt', 'file A');
    writeTestFile('b.txt', 'file B');
    writeTestFile('sub/c.txt', 'file C');

    const hash = await service.createSnapshot('multi-file snapshot');

    // Modify all
    writeTestFile('a.txt', 'modified A');
    writeTestFile('b.txt', 'modified B');
    writeTestFile('sub/c.txt', 'modified C');

    await service.restoreFromSnapshot(hash);

    expect(fs.readFileSync(path.join(workDir, 'a.txt'), 'utf-8')).toBe('file A');
    expect(fs.readFileSync(path.join(workDir, 'b.txt'), 'utf-8')).toBe('file B');
    expect(fs.readFileSync(path.join(workDir, 'sub/c.txt'), 'utf-8')).toBe('file C');
  });

  it('should report changed files between a commit and the working tree', async () => {
    const shadowDir = path.join(testDir, 'shadow');
    const service = new ShadowGitService(workDir, shadowDir);
    await service.initialize();

    writeTestFile('file1.txt', 'original');
    writeTestFile('file2.txt', 'original');
    const hash = await service.createSnapshot('baseline');

    // Modify one file
    writeTestFile('file1.txt', 'changed');

    const changed = await service.getChangedFiles(hash);
    expect(changed.length).toBeGreaterThanOrEqual(1);
    expect(changed.some(f => f.includes('file1.txt'))).toBe(true);
  });
});

// ============================================================================
// CheckpointManager tests (using shadow Git)
// ============================================================================
describeIfGit('CheckpointManager', () => {
  describe('create()', () => {
    it('should create a checkpoint with a git commit hash', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir, {
        projectRoot: workDir,
      });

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
      expect(checkpoint.commitHash).toBeDefined();
      expect(checkpoint.commitHash).toHaveLength(40);
      expect(checkpoint.trackedPaths).toEqual([filePath]);
      expect(checkpoint.session).toBeDefined();
      expect(checkpoint.session.id).toBe(session.id);
    });

    it('should generate a human-readable label', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir, {
        projectRoot: workDir,
      });

      const filePath = writeTestFile('src/app.ts', 'code');

      const checkpoint = await manager.create({
        toolName: 'edit_file',
        toolArgs: { file_path: filePath },
        filePaths: [filePath],
        session: session.serialize(),
      });

      expect(checkpoint.label).toContain('edit_file');
    });

    it('should persist checkpoint metadata to disk as JSON', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir, {
        projectRoot: workDir,
      });

      const filePath = writeTestFile('hello.txt', 'hello');

      const checkpoint = await manager.create({
        toolName: 'write_file',
        toolArgs: { file_path: filePath },
        filePaths: [filePath],
        session: session.serialize(),
      });

      const cpFile = path.join(checkpointDir, session.id, `${checkpoint.id}.json`);
      expect(fs.existsSync(cpFile)).toBe(true);

      const raw = fs.readFileSync(cpFile, 'utf-8');
      const parsed = JSON.parse(raw) as Checkpoint;
      expect(parsed.id).toBe(checkpoint.id);
      expect(parsed.commitHash).toHaveLength(40);
      // JSON should NOT contain file content (shadow Git stores that)
      expect((parsed as unknown as Record<string, unknown>)['files']).toBeUndefined();
    });

    it('should reuse commit hash when files have not changed', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir, {
        projectRoot: workDir,
      });

      const filePath = writeTestFile('stable.txt', 'no changes');

      const cp1 = await manager.create({
        toolName: 'write_file',
        toolArgs: {},
        filePaths: [filePath],
        session: session.serialize(),
      });

      const cp2 = await manager.create({
        toolName: 'write_file',
        toolArgs: {},
        filePaths: [filePath],
        session: session.serialize(),
      });

      // Same commit hash (no file changes between checkpoints)
      expect(cp1.commitHash).toBe(cp2.commitHash);
      // But different checkpoint IDs
      expect(cp1.id).not.toBe(cp2.id);
    });
  });

  describe('list()', () => {
    it('should return checkpoints sorted most-recent-first', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir, {
        projectRoot: workDir,
      });

      const filePath = writeTestFile('file.txt', 'v1');

      const cp1 = await manager.create({
        toolName: 'write_file',
        toolArgs: {},
        filePaths: [filePath],
        session: session.serialize(),
      });

      await new Promise(r => setTimeout(r, 10));

      fs.writeFileSync(filePath, 'v2', 'utf-8');
      const cp2 = await manager.create({
        toolName: 'write_file',
        toolArgs: {},
        filePaths: [filePath],
        session: session.serialize(),
      });

      const list = await manager.list();

      expect(list).toHaveLength(2);
      expect(list[0].id).toBe(cp2.id);
      expect(list[1].id).toBe(cp1.id);
    });

    it('should return empty array when no checkpoints exist', async () => {
      const manager = new CheckpointManager('no-session', checkpointDir, {
        projectRoot: workDir,
      });
      const list = await manager.list();
      expect(list).toEqual([]);
    });
  });

  describe('restore()', () => {
    it('should restore file content exactly as it was at checkpoint time', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir, {
        projectRoot: workDir,
      });

      const filePath = writeTestFile('restore-me.txt', 'original content');

      const checkpoint = await manager.create({
        toolName: 'edit_file',
        toolArgs: { file_path: filePath },
        filePaths: [filePath],
        session: session.serialize(),
      });

      // Simulate tool modifying the file
      fs.writeFileSync(filePath, 'modified content', 'utf-8');
      // Also create a snapshot of the modified state so git tracks it
      await manager.create({
        toolName: 'edit_file',
        toolArgs: {},
        filePaths: [filePath],
        session: session.serialize(),
      });

      expect(fs.readFileSync(filePath, 'utf-8')).toBe('modified content');

      // Restore
      const result = await manager.restore(checkpoint.id);

      expect(result).toBeDefined();
      expect(result.session).toBeDefined();
      expect(result.session.id).toBe(session.id);
      expect(fs.readFileSync(filePath, 'utf-8')).toBe('original content');
    });

    it('should restore multiple files', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir, {
        projectRoot: workDir,
      });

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

    it('should delete files that did not exist at checkpoint time (AC-37.5)', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir, {
        projectRoot: workDir,
      });

      // Checkpoint with only existing.txt
      writeTestFile('existing.txt', 'I was here');
      const checkpoint = await manager.create({
        toolName: 'write_file',
        toolArgs: {},
        filePaths: [path.join(workDir, 'existing.txt')],
        session: session.serialize(),
      });

      // Tool creates a new file
      const newFile = writeTestFile('new-file.txt', 'new content');
      expect(fs.existsSync(newFile)).toBe(true);

      // Restore -- new file should be removed by git clean
      await manager.restore(checkpoint.id);

      expect(fs.existsSync(newFile)).toBe(false);
    });

    it('should recreate files that were deleted after checkpoint (AC-37.6)', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir, {
        projectRoot: workDir,
      });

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
      const manager = new CheckpointManager('test-session', checkpointDir, {
        projectRoot: workDir,
      });

      await expect(manager.restore('cp_nonexistent_001')).rejects.toThrow(
        /not found/i,
      );
    });

    it('should return the saved session snapshot', async () => {
      const session = createTestSession();
      session.addMessage({ role: 'user', content: 'third message' });
      const manager = new CheckpointManager(session.id, checkpointDir, {
        projectRoot: workDir,
      });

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

  describe('delete()', () => {
    it('should remove the checkpoint metadata file from disk', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir, {
        projectRoot: workDir,
      });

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
      const manager = new CheckpointManager('test-session', checkpointDir, {
        projectRoot: workDir,
      });
      await expect(manager.delete('cp_nonexistent_001')).resolves.not.toThrow();
    });
  });

  describe('clear()', () => {
    it('should remove all checkpoints for the session', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir, {
        projectRoot: workDir,
      });

      const filePath = writeTestFile('file.txt', 'data');
      await manager.create({
        toolName: 'write_file',
        toolArgs: {},
        filePaths: [filePath],
        session: session.serialize(),
      });
      await manager.create({
        toolName: 'edit_file',
        toolArgs: {},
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

  describe('persistence across restarts', () => {
    it('should load checkpoint metadata from disk when creating a new manager instance', async () => {
      const session = createTestSession();
      const manager1 = new CheckpointManager(session.id, checkpointDir, {
        projectRoot: workDir,
      });

      const filePath = writeTestFile('persist.txt', 'persisted');
      const cp = await manager1.create({
        toolName: 'write_file',
        toolArgs: {},
        filePaths: [filePath],
        session: session.serialize(),
      });

      // Create a new manager instance (simulating restart)
      const manager2 = new CheckpointManager(session.id, checkpointDir, {
        projectRoot: workDir,
      });
      const list = await manager2.list();

      expect(list).toHaveLength(1);
      expect(list[0].commitHash).toBe(cp.commitHash);
      expect(list[0].session.id).toBe(session.id);
    });
  });

  describe('maxCheckpoints pruning', () => {
    it('should prune oldest checkpoints when maxCheckpoints is exceeded', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir, {
        maxCheckpoints: 3,
        projectRoot: workDir,
      });

      const filePath = writeTestFile('prune.txt', 'v0');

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

      const ids = list.map(c => c.id);
      expect(ids).not.toContain(cp1.id);
      expect(ids).toContain(cp4.id);
    });
  });

  describe('error handling', () => {
    it('should throw descriptive error when checkpoint metadata is corrupted', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir, {
        projectRoot: workDir,
      });

      // Manually write a corrupted checkpoint
      const cpDir = path.join(checkpointDir, session.id);
      fs.mkdirSync(cpDir, { recursive: true });
      fs.writeFileSync(path.join(cpDir, 'cp_corrupt_001.json'), 'not valid json');

      await expect(manager.restore('cp_corrupt_001')).rejects.toThrow(
        /corrupted|invalid|parse/i,
      );
    });
  });

  describe('getDefaultDir()', () => {
    it('should return the default checkpoint directory path', () => {
      const dir = CheckpointManager.getDefaultDir();
      expect(dir).toContain('.agent-core');
      expect(dir).toContain('checkpoints');
    });
  });

  describe('shadow git efficiency', () => {
    it('should store checkpoint metadata without file content', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir, {
        projectRoot: workDir,
      });

      // Write a large file
      const largeContent = 'x'.repeat(100000);
      const filePath = writeTestFile('large.txt', largeContent);

      const checkpoint = await manager.create({
        toolName: 'write_file',
        toolArgs: {},
        filePaths: [filePath],
        session: session.serialize(),
      });

      // Read the metadata JSON
      const cpFile = path.join(checkpointDir, session.id, `${checkpoint.id}.json`);
      const raw = fs.readFileSync(cpFile, 'utf-8');
      const parsed = JSON.parse(raw);

      // Metadata should be small (no file content)
      expect(raw.length).toBeLessThan(2000);
      expect(parsed.commitHash).toHaveLength(40);
      // Should NOT have files array with content
      expect(parsed.files).toBeUndefined();
    });

    it('should have a _shadow directory with .git inside', async () => {
      const session = createTestSession();
      const manager = new CheckpointManager(session.id, checkpointDir, {
        projectRoot: workDir,
      });

      const filePath = writeTestFile('check.txt', 'data');
      await manager.create({
        toolName: 'write_file',
        toolArgs: {},
        filePaths: [filePath],
        session: session.serialize(),
      });

      const shadowDir = path.join(checkpointDir, session.id, '_shadow');
      expect(fs.existsSync(shadowDir)).toBe(true);
      expect(fs.existsSync(path.join(shadowDir, '.git'))).toBe(true);
    });
  });
});
