/**
 * Session Export Tests (Feature #52)
 */

import {
  exportSessionJSON,
  exportSessionMarkdown,
  writeExportFile,
  generateExportFilename,
} from '../export';
import { ConversationSession } from '../session';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

function createTestSession(): ConversationSession {
  const session = new ConversationSession({ model: 'test-model' });

  // Add some messages
  session.addMessage({
    role: 'user',
    content: 'Hello, can you help me with something?',
  });

  session.addMessage({
    role: 'assistant',
    content: 'Of course! How can I assist you today?',
    toolCalls: [
      {
        id: 'call_1',
        type: 'function',
        function: {
          name: 'read_file',
          arguments: '{"path": "src/main.ts"}',
        },
      },
    ],
  });

  session.addMessage({
    role: 'tool',
    content: 'import { main } from "./app";',
    toolCallId: 'call_1',
  });

  session.addMessage({
    role: 'user',
    content: 'Now add a comment to that file.',
  });

  session.addMessage({
    role: 'assistant',
    content: 'Done! I have added a comment.',
    toolCalls: [
      {
        id: 'call_2',
        type: 'function',
        function: {
          name: 'write_file',
          arguments: '{"path": "src/main.ts", "content": "// Main entry point\\nimport { main } from \\"./app\\";"}',
        },
      },
      {
        id: 'call_3',
        type: 'function',
        function: {
          name: 'read_file',
          arguments: '{"path": "src/main.ts"}',
        },
      },
    ],
  });

  return session;
}

// ---------------------------------------------------------------------------
// JSON Export Tests
// ---------------------------------------------------------------------------

describe('exportSessionJSON', () => {
  it('should produce valid JSON string', () => {
    const session = createTestSession();
    const json = exportSessionJSON(session);

    expect(typeof json).toBe('string');
    expect(() => JSON.parse(json)).not.toThrow();
  });

  it('should include session metadata', () => {
    const session = createTestSession();
    const json = exportSessionJSON(session);
    const data = JSON.parse(json);

    expect(data.version).toBe(1);
    expect(data.session).toBeDefined();
    expect(data.session.id).toBe(session.id);
    expect(data.session.model).toBe('test-model');
    expect(data.session.turnCount).toBeDefined();
  });

  it('should include token usage', () => {
    const session = createTestSession();
    const json = exportSessionJSON(session);
    const data = JSON.parse(json);

    expect(data.usage).toBeDefined();
    expect(data.usage.inputTokens).toBeDefined();
    expect(data.usage.outputTokens).toBeDefined();
    expect(data.usage.totalTokens).toBeDefined();
  });

  it('should include messages', () => {
    const session = createTestSession();
    const json = exportSessionJSON(session);
    const data = JSON.parse(json);

    expect(Array.isArray(data.messages)).toBe(true);
    expect(data.messages.length).toBe(5);
    expect(data.messages[0].role).toBe('user');
    expect(data.messages[1].role).toBe('assistant');
  });

  it('should include tool call summary', () => {
    const session = createTestSession();
    const json = exportSessionJSON(session);
    const data = JSON.parse(json);

    expect(Array.isArray(data.toolCalls)).toBe(true);
    // read_file called twice, write_file called once
    const readFile = data.toolCalls.find((t: ToolCallSummary) => t.tool === 'read_file');
    const writeFile = data.toolCalls.find((t: ToolCallSummary) => t.tool === 'write_file');

    expect(readFile).toBeDefined();
    expect(readFile.count).toBe(2);
    expect(writeFile).toBeDefined();
    expect(writeFile.count).toBe(1);
  });

  it('should include export timestamp', () => {
    const session = createTestSession();
    const json = exportSessionJSON(session);
    const data = JSON.parse(json);

    expect(data.exportedAt).toBeDefined();
    expect(typeof data.exportedAt).toBe('number');
  });

  it('should handle empty session', () => {
    const session = new ConversationSession();
    const json = exportSessionJSON(session);
    const data = JSON.parse(json);

    expect(data.messages.length).toBe(0);
    expect(data.toolCalls.length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Markdown Export Tests
// ---------------------------------------------------------------------------

describe('exportSessionMarkdown', () => {
  it('should produce markdown with session header', () => {
    const session = createTestSession();
    const md = exportSessionMarkdown(session);

    expect(md).toContain('# Session:');
    expect(md).toContain('**Created:**');
    expect(md).toContain('**Model:** test-model');
  });

  it('should include token usage in header by default', () => {
    const session = createTestSession();
    const md = exportSessionMarkdown(session);

    expect(md).toContain('**Tokens:**');
  });

  it('should exclude token usage when disabled', () => {
    const session = createTestSession();
    const md = exportSessionMarkdown(session, { includeUsage: false });

    expect(md).not.toContain('**Tokens:**');
  });

  it('should format user and assistant messages', () => {
    const session = createTestSession();
    const md = exportSessionMarkdown(session);

    expect(md).toContain('## User');
    expect(md).toContain('## Assistant');
    expect(md).toContain('Hello, can you help me');
  });

  it('should format tool calls when includeToolDetails is true', () => {
    const session = createTestSession();
    const md = exportSessionMarkdown(session, { includeToolDetails: true });

    expect(md).toContain('**Tool: read_file**');
    expect(md).toContain('**Tool: write_file**');
  });

  it('should exclude tool call details when includeToolDetails is false', () => {
    const session = createTestSession();
    const md = exportSessionMarkdown(session, { includeToolDetails: false });

    expect(md).not.toContain('**Tool: read_file**');
  });

  it('should include tool calls summary section', () => {
    const session = createTestSession();
    const md = exportSessionMarkdown(session);

    expect(md).toContain('## Tool Calls Summary');
    expect(md).toContain('**read_file**: 2 call(s)');
    expect(md).toContain('**write_file**: 1 call(s)');
  });

  it('should use message separators', () => {
    const session = createTestSession();
    const md = exportSessionMarkdown(session);

    expect(md).toContain('---');
  });
});

// ---------------------------------------------------------------------------
// File Writing Tests
// ---------------------------------------------------------------------------

describe('writeExportFile', () => {
  const tempDir = path.join(os.tmpdir(), 'agent-core-export-test');

  beforeEach(() => {
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }
  });

  afterEach(() => {
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('should write JSON file with correct extension', async () => {
    const content = '{"test": true}';
    const filePath = await writeExportFile(content, 'test-export', 'json', tempDir);

    expect(filePath).toBe(path.join(tempDir, 'test-export.json'));
    expect(fs.existsSync(filePath)).toBe(true);
    expect(fs.readFileSync(filePath, 'utf8')).toBe(content);
  });

  it('should write Markdown file with correct extension', async () => {
    const content = '# Test';
    const filePath = await writeExportFile(content, 'test-export', 'md', tempDir);

    expect(filePath).toBe(path.join(tempDir, 'test-export.md'));
    expect(fs.existsSync(filePath)).toBe(true);
    expect(fs.readFileSync(filePath, 'utf8')).toBe(content);
  });

  it('should use current working directory if not specified', async () => {
    const originalCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const content = '{"test": true}';
      const filePath = await writeExportFile(content, 'cwd-test', 'json');

      expect(filePath).toBe(path.join(tempDir, 'cwd-test.json'));
      expect(fs.existsSync(filePath)).toBe(true);
    } finally {
      process.chdir(originalCwd);
    }
  });
});

// ---------------------------------------------------------------------------
// Helper Function Tests
// ---------------------------------------------------------------------------

describe('generateExportFilename', () => {
  it('should generate filename from session id', () => {
    const session = new ConversationSession({ model: 'test' });
    const filename = generateExportFilename(session);

    expect(filename).toMatch(/^session-/);
    expect(filename.length).toBeGreaterThan('session-'.length);
  });

  it('should truncate long session ids', () => {
    const session = new ConversationSession({ model: 'test' });
    // Session id is like session_timestamp_counter
    const filename = generateExportFilename(session);

    // The prefix after 'session-' should be at most 12 chars
    const prefix = filename.replace('session-', '');
    expect(prefix.length).toBeLessThanOrEqual(12);
  });
});
