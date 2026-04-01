/**
 * Tests for src/prompt.ts -- System Prompt Builder (Feature 5)
 *
 * TDD Red phase: these tests define the expected behavior before implementation.
 */

import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import {
  buildEnvironmentContext,
  buildToolDescriptions,
  discoverProjectInstructions,
  assemblePromptMessages,
  BEHAVIORAL_GUIDELINES,
  type PromptContext,
} from '../prompt';
import type { ToolDefinition } from '../types';

// ============================================================================
// Helpers
// ============================================================================

function makeMockTool(name: string, description: string): ToolDefinition {
  return {
    name,
    description,
    parameters: {
      type: 'object',
      properties: { input: { type: 'string', description: 'test input' } },
      required: ['input'],
    },
    execute: async () => 'mock result',
  };
}

function makePromptContext(overrides?: Partial<PromptContext>): PromptContext {
  return {
    cwd: process.cwd(),
    os: process.platform,
    osVersion: `${os.type()} ${os.release()}`,
    hostname: os.hostname(),
    arch: os.arch(),
    shell: process.env.SHELL || process.env.COMSPEC || 'unknown',
    nodeVersion: process.version,
    tools: [],
    ...overrides,
  };
}

// ============================================================================
// AC-1.1: assemblePromptMessages returns messages with all sections
// ============================================================================

describe('assemblePromptMessages', () => {
  it('should return messages containing base instructions as system message', () => {
    const ctx = makePromptContext();
    const messages = assemblePromptMessages('You are a helpful assistant.', ctx);

    // First message should be the system instructions
    const systemMsg = messages.find((m) => m.role === 'system');
    expect(systemMsg).toBeDefined();
    expect(systemMsg!.content).toContain('You are a helpful assistant.');
  });

  it('should include environment context with XML tags', () => {
    const ctx = makePromptContext();
    const messages = assemblePromptMessages('base instructions', ctx);
    const allContent = messages.map((m) => m.content).join('\n');

    expect(allContent).toContain('<environment_context>');
    expect(allContent).toContain('</environment_context>');
  });

  it('should include tool descriptions when tools are provided', () => {
    const tools = [
      makeMockTool('read_file', 'Read a file from disk'),
      makeMockTool('write_file', 'Write content to a file'),
    ];
    const ctx = makePromptContext({ tools });
    const messages = assemblePromptMessages('base', ctx);
    const allContent = messages.map((m) => m.content).join('\n');

    expect(allContent).toContain('<available_tools>');
    expect(allContent).toContain('</available_tools>');
    expect(allContent).toContain('read_file');
    expect(allContent).toContain('write_file');
  });

  it('should include user instructions when provided', () => {
    const ctx = makePromptContext({ customInstructions: 'Always respond in JSON.' });
    const messages = assemblePromptMessages('base', ctx);
    const allContent = messages.map((m) => m.content).join('\n');

    expect(allContent).toContain('<user_instructions>');
    expect(allContent).toContain('Always respond in JSON.');
    expect(allContent).toContain('</user_instructions>');
  });

  it('should include project instructions when provided', () => {
    const ctx = makePromptContext({
      projectInstructions: 'This project uses TypeScript strict mode.',
    });
    const messages = assemblePromptMessages('base', ctx);
    const allContent = messages.map((m) => m.content).join('\n');

    expect(allContent).toContain('<project_instructions>');
    expect(allContent).toContain('This project uses TypeScript strict mode.');
    expect(allContent).toContain('</project_instructions>');
  });

  it('should return LLMMessage[] with correct role types', () => {
    const ctx = makePromptContext();
    const messages = assemblePromptMessages('base', ctx);

    for (const msg of messages) {
      expect(['system', 'user']).toContain(msg.role);
      expect(typeof msg.content).toBe('string');
    }
  });

  it('should include behavioral guidelines section', () => {
    const ctx = makePromptContext();
    const messages = assemblePromptMessages('base', ctx);
    const allContent = messages.map((m) => m.content).join('\n');

    expect(allContent).toContain('<behavioral_guidelines>');
    expect(allContent).toContain('</behavioral_guidelines>');
    expect(allContent).toContain('Proactive Problem-Solving');
  });

  it('should include behavioral guidelines even without tools or custom instructions', () => {
    const ctx = makePromptContext({ tools: [], customInstructions: undefined });
    const messages = assemblePromptMessages('base', ctx);
    const allContent = messages.map((m) => m.content).join('\n');

    expect(allContent).toContain('<behavioral_guidelines>');
    expect(allContent).toContain('Observe → Propose → Confirm');
  });

  it('should place behavioral guidelines inside the authoritative system instruction', () => {
    const tools = [makeMockTool('test_tool', 'A tool')];
    const ctx = makePromptContext({ tools });
    const messages = assemblePromptMessages('base', ctx);
    const systemMsg = messages.find((m) => m.role === 'system');

    expect(systemMsg).toBeDefined();
    expect(systemMsg!.content).toContain('<behavioral_guidelines>');
    expect(systemMsg!.content).toContain('Proactive Problem-Solving');
  });
});

// ============================================================================
// Feature 64: Workflow enforcement / prompt authority (TDD skeleton)
// ============================================================================

describe('Feature 64: workflow prompt authority', () => {
  it('should eventually move workflow-critical rules into the authoritative system instruction', () => {
    const ctx = makePromptContext({
      tools: [makeMockTool('read_file', 'Read a file')],
      customInstructions: 'User says be careful.',
    });

    const messages = assemblePromptMessages('base instructions', ctx);
    const systemMsg = messages.find((m) => m.role === 'system');

    expect(systemMsg).toBeDefined();
    // TDD expectation for Feature 64:
    // workflow-critical content should be promoted into the real authoritative instructions.
    expect(systemMsg!.content).toContain('Proactive Problem-Solving');
    expect(systemMsg!.content).toContain('Do what is asked — nothing more, nothing less.');
  });

  it('should eventually keep environment/tool inventory as auxiliary context instead of the sole workflow carrier', () => {
    const ctx = makePromptContext({
      tools: [makeMockTool('read_file', 'Read a file')],
    });

    const messages = assemblePromptMessages('base instructions', ctx);
    const allContent = messages.map((m) => m.content).join('\n');

    expect(allContent).toContain('<environment_context>');
    expect(allContent).toContain('<available_tools>');
  });
});

// ============================================================================
// AC-1.2: Environment context is dynamically detected
// ============================================================================

describe('buildEnvironmentContext', () => {
  it('should include OS platform', () => {
    const ctx = makePromptContext();
    const result = buildEnvironmentContext(ctx);

    expect(result).toContain(process.platform);
  });

  it('should include CWD', () => {
    const ctx = makePromptContext({ cwd: '/test/workspace' });
    const result = buildEnvironmentContext(ctx);

    expect(result).toContain('/test/workspace');
  });

  it('should include shell info', () => {
    const ctx = makePromptContext({ shell: '/bin/zsh' });
    const result = buildEnvironmentContext(ctx);

    expect(result).toContain('/bin/zsh');
  });

  it('should include Node.js version', () => {
    const ctx = makePromptContext();
    const result = buildEnvironmentContext(ctx);

    expect(result).toContain(process.version);
  });

  it('should detect values dynamically, not hardcode them', () => {
    const ctx = makePromptContext({
      cwd: '/custom/path',
      os: 'linux',
      shell: '/bin/fish',
      nodeVersion: 'v20.0.0',
    });
    const result = buildEnvironmentContext(ctx);

    expect(result).toContain('/custom/path');
    expect(result).toContain('linux');
    expect(result).toContain('/bin/fish');
    expect(result).toContain('v20.0.0');
  });
});

// ============================================================================
// AC-1.3: Tool descriptions are auto-generated from the tool registry
// ============================================================================

describe('buildToolDescriptions', () => {
  it('should generate descriptions for all registered tools', () => {
    const tools = [
      makeMockTool('read_file', 'Read a file from disk'),
      makeMockTool('write_file', 'Write content to a file'),
      makeMockTool('execute_command', 'Execute a shell command'),
    ];

    const result = buildToolDescriptions(tools);

    expect(result).toContain('read_file');
    expect(result).toContain('Read a file from disk');
    expect(result).toContain('write_file');
    expect(result).toContain('Write content to a file');
    expect(result).toContain('execute_command');
    expect(result).toContain('Execute a shell command');
  });

  it('should return empty string for empty tool list', () => {
    const result = buildToolDescriptions([]);
    expect(result).toBe('');
  });

  it('should include parameter information from tool schemas', () => {
    const tool = makeMockTool('test_tool', 'A test tool');
    const result = buildToolDescriptions([tool]);

    // Should mention the parameter name
    expect(result).toContain('input');
  });
});

// ============================================================================
// AC-1.4: discoverProjectInstructions walks from CWD to filesystem root
// ============================================================================

describe('discoverProjectInstructions', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-core-prompt-test-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('should find AGENTS.md in the current directory', async () => {
    fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), 'Project rules here');

    const result = await discoverProjectInstructions(tempDir);

    expect(result).not.toBeNull();
    expect(result).toContain('Project rules here');
  });

  it('should find AGENTS.md in a parent directory', async () => {
    const nested = path.join(tempDir, 'src', 'lib');
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), 'Root instructions');

    const result = await discoverProjectInstructions(nested);

    expect(result).not.toBeNull();
    expect(result).toContain('Root instructions');
  });

  it('should concatenate AGENTS.md from multiple levels (root to CWD)', async () => {
    // Simulate git repo root
    fs.writeFileSync(path.join(tempDir, '.git'), 'gitdir: /fake');
    fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), 'Root level');

    const nested = path.join(tempDir, 'packages', 'core');
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(nested, 'AGENTS.md'), 'Package level');

    const result = await discoverProjectInstructions(nested);

    expect(result).not.toBeNull();
    expect(result).toContain('Root level');
    expect(result).toContain('Package level');
    // Root should appear before nested
    const rootIdx = result!.indexOf('Root level');
    const nestedIdx = result!.indexOf('Package level');
    expect(rootIdx).toBeLessThan(nestedIdx);
  });

  it('should stop walking at git root', async () => {
    // Create a parent outside the "repo"
    const outsideDir = path.join(tempDir, 'outside');
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'AGENTS.md'), 'Should NOT be found');

    // Create the "repo" inside
    const repoDir = path.join(outsideDir, 'repo');
    fs.mkdirSync(repoDir, { recursive: true });
    fs.writeFileSync(path.join(repoDir, '.git'), 'gitdir: /fake');
    fs.writeFileSync(path.join(repoDir, 'AGENTS.md'), 'Repo root');

    const result = await discoverProjectInstructions(repoDir);

    expect(result).not.toBeNull();
    expect(result).toContain('Repo root');
    expect(result).not.toContain('Should NOT be found');
  });
});

// ============================================================================
// AC-1.5: If no AGENTS.md exists, prompt assembles correctly
// ============================================================================

describe('assemblePromptMessages without project instructions', () => {
  it('should assemble correctly without project instructions', () => {
    const ctx = makePromptContext({ projectInstructions: undefined });
    const messages = assemblePromptMessages('base instructions', ctx);

    // Should not contain project_instructions XML tags
    const allContent = messages.map((m) => m.content).join('\n');
    expect(allContent).not.toContain('<project_instructions>');

    // Should still have other sections
    expect(allContent).toContain('base instructions');
    expect(allContent).toContain('<environment_context>');
  });

  it('should not throw when projectInstructions is undefined', () => {
    const ctx = makePromptContext();
    expect(() => assemblePromptMessages('base', ctx)).not.toThrow();
  });

  it('should not include empty XML tags', () => {
    const ctx = makePromptContext({ projectInstructions: undefined });
    const messages = assemblePromptMessages('base', ctx);
    const allContent = messages.map((m) => m.content).join('\n');

    // Should not have empty project instructions block
    expect(allContent).not.toMatch(/<project_instructions>\s*<\/project_instructions>/);
  });
});

// ============================================================================
// AC-1.6: Messages have correct structure for LLM provider
// ============================================================================

describe('prompt message structure', () => {
  it('should return messages compatible with LLMMessage interface', () => {
    const tools = [makeMockTool('test', 'A tool')];
    const ctx = makePromptContext({
      tools,
      customInstructions: 'custom',
      projectInstructions: 'project',
    });
    const messages = assemblePromptMessages('base', ctx);

    expect(messages.length).toBeGreaterThan(0);

    for (const msg of messages) {
      expect(msg).toHaveProperty('role');
      expect(msg).toHaveProperty('content');
      expect(typeof msg.content).toBe('string');
      expect((msg.content as string).length).toBeGreaterThan(0);
    }
  });

  it('should place system message first', () => {
    const ctx = makePromptContext();
    const messages = assemblePromptMessages('base', ctx);

    expect(messages[0].role).toBe('system');
  });

  it('should use user role for context injection messages', () => {
    const ctx = makePromptContext({
      tools: [makeMockTool('t', 'desc')],
      customInstructions: 'custom',
    });
    const messages = assemblePromptMessages('base', ctx);

    // Context messages (not the system one) should be 'user' role
    const nonSystemMessages = messages.filter((m) => m.role !== 'system');
    for (const msg of nonSystemMessages) {
      expect(msg.role).toBe('user');
    }
  });
});

// ============================================================================
// AC-14: discoverProjectInstructions max bytes budget
// ============================================================================

describe('discoverProjectInstructions maxBytes budget', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-core-budget-test-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  // AC-14.1: maxBytes=0 disables loading entirely
  it('should return null when maxBytes is 0', async () => {
    fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), 'some content');
    const result = await discoverProjectInstructions(tempDir, 0);
    expect(result).toBeNull();
  });

  // AC-14.2: file smaller than budget is returned verbatim
  it('should return file verbatim when smaller than budget', async () => {
    const content = 'small project instructions';
    fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), content);
    const result = await discoverProjectInstructions(tempDir, 4096);
    expect(result).toBe(content);
  });

  // AC-14.3: single file larger than budget is truncated
  it('should truncate a single file that exceeds the budget', async () => {
    const budget = 100;
    const bigContent = 'A'.repeat(budget * 3);
    fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), bigContent);
    const result = await discoverProjectInstructions(tempDir, budget);
    expect(result).not.toBeNull();
    expect(Buffer.byteLength(result!, 'utf-8')).toBeLessThanOrEqual(budget);
  });

  // AC-14.4: multiple files share the budget; excess files are skipped
  it('should share budget across multiple files and skip when exhausted', async () => {
    // Simulate a git repo with root + nested AGENTS.md
    fs.writeFileSync(path.join(tempDir, '.git'), 'gitdir: /fake');
    fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), 'R'.repeat(60));

    const nested = path.join(tempDir, 'src');
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(nested, 'AGENTS.md'), 'N'.repeat(60));

    // Budget of 80: root file (60 bytes) fits, nested file (60 bytes) should be truncated
    const result = await discoverProjectInstructions(nested, 80);
    expect(result).not.toBeNull();

    // Total byte length should not exceed 80 + separator overhead
    // The separator is '\n\n' (2 bytes) -- but the raw parts total should respect budget
    const rootPart = 'R'.repeat(60);
    expect(result!).toContain(rootPart);
    // The nested part should be truncated (budget 80 - 60 used = 20 remaining)
    const nestedInResult = result!.slice(result!.indexOf(rootPart) + rootPart.length);
    // Nested content bytes (excluding separator) should be <= 20
    const nestedContent = nestedInResult.replace(/^\n\n/, '');
    expect(Buffer.byteLength(nestedContent, 'utf-8')).toBeLessThanOrEqual(20);
  });

  // AC-14.5: default budget is used when maxBytes is not provided
  it('should use default budget (32768) when maxBytes is not provided', async () => {
    // File well under 32KB -- should be returned without truncation
    const content = 'Default budget test content';
    fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), content);
    const result = await discoverProjectInstructions(tempDir);
    expect(result).toBe(content);
  });

  // Budget completely consumed by first file -- second file skipped entirely
  it('should skip remaining files when budget is fully consumed', async () => {
    fs.writeFileSync(path.join(tempDir, '.git'), 'gitdir: /fake');
    fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), 'X'.repeat(100));

    const nested = path.join(tempDir, 'sub');
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(nested, 'AGENTS.md'), 'SHOULD NOT APPEAR');

    // Budget of 100: exactly consumed by root file
    const result = await discoverProjectInstructions(nested, 100);
    expect(result).not.toBeNull();
    expect(result).not.toContain('SHOULD NOT APPEAR');
  });
});
