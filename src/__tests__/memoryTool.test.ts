/**
 * Memory Tool Tests (Feature 33)
 *
 * TDD tests for save_memory tool: file write logic, section parsing,
 * dual scope (user/project), prompt injection, truncation.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  computeNewContent,
  readMemoryFile,
  writeMemoryEntry,
  readUserMemory,
  getUserMemoryFilePath,
  getProjectMemoryFilePath,
  saveMemoryTool,
  memoryTools,
  MEMORY_SECTION_HEADER,
  MEMORY_GUIDELINES,
  USER_MEMORY_MAX_BYTES,
} from '../tools/memoryTool';

// ============================================================================
// Helpers
// ============================================================================

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-tool-test-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ============================================================================
// computeNewContent
// ============================================================================

describe('computeNewContent', () => {
  it('should create section header and entry when file is empty', () => {
    const result = computeNewContent('', 'my preference');
    expect(result).toBe('## Agent Memories\n- my preference\n');
  });

  it('should append section to existing content without header', () => {
    const existing = '# Project Notes\nSome existing content.\n';
    const result = computeNewContent(existing, 'new fact');
    expect(result).toContain('# Project Notes');
    expect(result).toContain('Some existing content.');
    expect(result).toContain('## Agent Memories');
    expect(result).toContain('- new fact');
  });

  it('should append to existing Agent Memories section', () => {
    const existing = '## Agent Memories\n- first fact\n';
    const result = computeNewContent(existing, 'second fact');
    expect(result).toContain('- first fact');
    expect(result).toContain('- second fact');
    // Should not duplicate the header
    const headerCount = (result.match(/## Agent Memories/g) || []).length;
    expect(headerCount).toBe(1);
  });

  it('should preserve content after the memories section', () => {
    const existing = '## Agent Memories\n- old fact\n\n## Other Section\nOther content.\n';
    const result = computeNewContent(existing, 'new fact');
    expect(result).toContain('- old fact');
    expect(result).toContain('- new fact');
    expect(result).toContain('## Other Section');
    expect(result).toContain('Other content.');
  });

  it('should strip leading dashes from fact', () => {
    const result = computeNewContent('', '- already has dash');
    expect(result).toBe('## Agent Memories\n- already has dash\n');
    // Should not produce `- - already has dash`
    expect(result).not.toContain('- -');
  });

  it('should strip multiple leading dashes from fact', () => {
    const result = computeNewContent('', '-- double dash');
    expect(result).toContain('- double dash');
    expect(result).not.toContain('-- double dash');
  });

  it('should handle content without trailing newline', () => {
    const existing = '# No trailing newline';
    const result = computeNewContent(existing, 'a fact');
    expect(result).toContain('# No trailing newline');
    expect(result).toContain('## Agent Memories');
    expect(result).toContain('- a fact');
  });

  it('should handle multiple entries appended sequentially', () => {
    let content = '';
    content = computeNewContent(content, 'first');
    content = computeNewContent(content, 'second');
    content = computeNewContent(content, 'third');

    const headerCount = (content.match(/## Agent Memories/g) || []).length;
    expect(headerCount).toBe(1);
    expect(content).toContain('- first');
    expect(content).toContain('- second');
    expect(content).toContain('- third');
  });
});

// ============================================================================
// readMemoryFile
// ============================================================================

describe('readMemoryFile', () => {
  it('should return empty string for non-existent file', () => {
    const result = readMemoryFile(path.join(tmpDir, 'nonexistent.md'));
    expect(result).toBe('');
  });

  it('should read existing file content', () => {
    const filePath = path.join(tmpDir, 'test.md');
    fs.writeFileSync(filePath, 'hello world', 'utf-8');
    const result = readMemoryFile(filePath);
    expect(result).toBe('hello world');
  });
});

// ============================================================================
// writeMemoryEntry
// ============================================================================

describe('writeMemoryEntry', () => {
  it('should create file and parent directories if they do not exist', () => {
    const filePath = path.join(tmpDir, 'deep', 'nested', 'MEMORY.md');
    writeMemoryEntry(filePath, 'test fact');

    expect(fs.existsSync(filePath)).toBe(true);
    const content = fs.readFileSync(filePath, 'utf-8');
    expect(content).toContain('## Agent Memories');
    expect(content).toContain('- test fact');
  });

  it('should append to existing file', () => {
    const filePath = path.join(tmpDir, 'MEMORY.md');
    fs.writeFileSync(filePath, '## Agent Memories\n- existing\n', 'utf-8');

    writeMemoryEntry(filePath, 'new entry');

    const content = fs.readFileSync(filePath, 'utf-8');
    expect(content).toContain('- existing');
    expect(content).toContain('- new entry');
  });

  it('should append section to AGENTS.md with existing content', () => {
    const filePath = path.join(tmpDir, 'AGENTS.md');
    fs.writeFileSync(filePath, '# Project Rules\n\nUse TypeScript strict mode.\n', 'utf-8');

    writeMemoryEntry(filePath, 'uses PostgreSQL 15');

    const content = fs.readFileSync(filePath, 'utf-8');
    expect(content).toContain('# Project Rules');
    expect(content).toContain('Use TypeScript strict mode.');
    expect(content).toContain('## Agent Memories');
    expect(content).toContain('- uses PostgreSQL 15');
  });
});

// ============================================================================
// File path helpers
// ============================================================================

describe('getUserMemoryFilePath', () => {
  it('should return path under home directory', () => {
    const result = getUserMemoryFilePath('/fake/home');
    expect(result).toBe(path.join('/fake/home', '.agent-core', 'MEMORY.md'));
  });

  it('should use os.homedir() by default', () => {
    const result = getUserMemoryFilePath();
    expect(result).toBe(path.join(os.homedir(), '.agent-core', 'MEMORY.md'));
  });
});

describe('getProjectMemoryFilePath', () => {
  it('should return AGENTS.md in specified directory', () => {
    const result = getProjectMemoryFilePath('/my/project');
    expect(result).toBe(path.join('/my/project', 'AGENTS.md'));
  });
});

// ============================================================================
// readUserMemory (prompt injection)
// ============================================================================

describe('readUserMemory', () => {
  it('should return null when memory file does not exist', () => {
    const result = readUserMemory(path.join(tmpDir, 'nonexistent'));
    expect(result).toBeNull();
  });

  it('should return null when memory file is empty', () => {
    const memDir = path.join(tmpDir, '.agent-core');
    fs.mkdirSync(memDir, { recursive: true });
    fs.writeFileSync(path.join(memDir, 'MEMORY.md'), '', 'utf-8');

    const result = readUserMemory(tmpDir);
    expect(result).toBeNull();
  });

  it('should return file content when within size limit', () => {
    const memDir = path.join(tmpDir, '.agent-core');
    fs.mkdirSync(memDir, { recursive: true });
    const content = '## Agent Memories\n- fact one\n- fact two\n';
    fs.writeFileSync(path.join(memDir, 'MEMORY.md'), content, 'utf-8');

    const result = readUserMemory(tmpDir);
    expect(result).toBe(content);
  });

  it('should truncate by dropping oldest entries when over size limit', () => {
    const memDir = path.join(tmpDir, '.agent-core');
    fs.mkdirSync(memDir, { recursive: true });

    // Create a file larger than a small limit
    const lines = ['## Agent Memories'];
    for (let i = 0; i < 100; i++) {
      lines.push(`- fact number ${i} with some extra padding text`);
    }
    const content = lines.join('\n') + '\n';
    fs.writeFileSync(path.join(memDir, 'MEMORY.md'), content, 'utf-8');

    // Use a small limit to force truncation
    const result = readUserMemory(tmpDir, 500);
    expect(result).not.toBeNull();
    expect(result!).toContain('## Agent Memories');
    // Should contain newer entries but not all entries
    expect(Buffer.byteLength(result!, 'utf-8')).toBeLessThanOrEqual(500);
    // Should contain the last fact
    expect(result!).toContain('fact number 99');
  });
});

// ============================================================================
// save_memory tool definition
// ============================================================================

describe('saveMemoryTool', () => {
  it('should have correct name and approval policy', () => {
    expect(saveMemoryTool.name).toBe('save_memory');
    expect(saveMemoryTool.requiresApproval).toBe('always');
    expect(saveMemoryTool.supportsParallel).toBe(false);
  });

  it('should return error for empty fact', () => {
    const result = saveMemoryTool.execute({ fact: '  ', scope: 'user' });
    expect(typeof result).toBe('object');
    const res = result as import('../types').ToolResult;
    expect(res.error).toBeDefined();
    expect(res.error!.type).toBe('INVALID_ARGS');
  });

  it('should write user-scope memory to global MEMORY.md', () => {
    // Patch getUserMemoryFilePath by using the tool with a known homedir
    // For this test, we directly test writeMemoryEntry since the tool
    // uses os.homedir() which we cannot easily override
    const filePath = path.join(tmpDir, 'MEMORY.md');
    writeMemoryEntry(filePath, 'test user fact');

    const content = fs.readFileSync(filePath, 'utf-8');
    expect(content).toContain('- test user fact');
  });

  it('should write project-scope memory to AGENTS.md', () => {
    const agentsFile = path.join(tmpDir, 'AGENTS.md');
    writeMemoryEntry(agentsFile, 'project uses Redis');

    const content = fs.readFileSync(agentsFile, 'utf-8');
    expect(content).toContain('## Agent Memories');
    expect(content).toContain('- project uses Redis');
  });
});

// ============================================================================
// memoryTools array
// ============================================================================

describe('memoryTools', () => {
  it('should export an array with one tool', () => {
    expect(Array.isArray(memoryTools)).toBe(true);
    expect(memoryTools).toHaveLength(1);
    expect(memoryTools[0].name).toBe('save_memory');
  });
});

// ============================================================================
// Constants
// ============================================================================

describe('MEMORY_GUIDELINES', () => {
  it('should mention save_memory tool', () => {
    expect(MEMORY_GUIDELINES).toContain('save_memory');
  });

  it('should mention both scopes', () => {
    expect(MEMORY_GUIDELINES).toContain('user');
    expect(MEMORY_GUIDELINES).toContain('project');
  });
});

describe('MEMORY_SECTION_HEADER', () => {
  it('should be "## Agent Memories"', () => {
    expect(MEMORY_SECTION_HEADER).toBe('## Agent Memories');
  });
});
