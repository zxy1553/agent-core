/**
 * Tests for Feature 35: Structured Tool Results
 *
 * Covers:
 * - isToolResult type guard
 * - normalizeToolResult normalization
 * - toolResult / toolError factory functions
 * - ToolErrorType enum values
 * - Runner integration (executeToolCall produces structuredResult)
 */

import {
  isToolResult,
  normalizeToolResult,
  toolResult,
  toolError,
} from '../tools/toolResult';
import { ToolErrorType } from '../types';
import type { ToolResult as ToolResultType, ToolDefinition } from '../types';
import { runAgent, createRunOptions } from '../runner';
import { AgentStreamEventType } from '../types';
import type { Agent } from '../agent';
import { cleanupClient, initializeClient } from '../client';
import type { LLMProvider, LLMResponse, LLMStreamEvent } from '../llm';
import { registerProvider } from '../llm';

// ============================================================================
// Unit Tests -- toolResult helpers
// ============================================================================

describe('Feature 35: Structured Tool Results', () => {
  describe('isToolResult', () => {
    it('returns true for objects with llmContent field', () => {
      expect(isToolResult({ llmContent: 'hello' })).toBe(true);
    });

    it('returns true for full ToolResult objects', () => {
      const result: ToolResultType = {
        llmContent: 'content for LLM',
        displayContent: 'content for UI',
        error: { message: 'oops', type: ToolErrorType.NOT_FOUND },
        metadata: { path: '/foo' },
      };
      expect(isToolResult(result)).toBe(true);
    });

    it('returns false for plain strings', () => {
      expect(isToolResult('hello world')).toBe(false);
    });

    it('returns false for empty string', () => {
      expect(isToolResult('')).toBe(false);
    });
  });

  describe('normalizeToolResult', () => {
    it('wraps a plain string into ToolResult with llmContent', () => {
      const result = normalizeToolResult('file content here');
      expect(result).toEqual({ llmContent: 'file content here' });
    });

    it('wraps an empty string into ToolResult', () => {
      const result = normalizeToolResult('');
      expect(result).toEqual({ llmContent: '' });
    });

    it('passes through an existing ToolResult unchanged', () => {
      const input: ToolResultType = {
        llmContent: 'for LLM',
        displayContent: 'for display',
        metadata: { size: 42 },
      };
      const result = normalizeToolResult(input);
      expect(result).toBe(input); // same reference
    });

    it('passes through a ToolResult with error unchanged', () => {
      const input: ToolResultType = {
        llmContent: 'Error: not found',
        error: { message: 'not found', type: ToolErrorType.NOT_FOUND },
      };
      const result = normalizeToolResult(input);
      expect(result).toBe(input);
      expect(result.error?.type).toBe(ToolErrorType.NOT_FOUND);
    });
  });

  describe('toolResult factory', () => {
    it('creates a minimal ToolResult with just llmContent', () => {
      const result = toolResult('hello');
      expect(result).toEqual({ llmContent: 'hello' });
      expect(result.displayContent).toBeUndefined();
      expect(result.error).toBeUndefined();
      expect(result.metadata).toBeUndefined();
    });

    it('creates a ToolResult with displayContent', () => {
      const result = toolResult('LLM sees this', 'User sees this');
      expect(result.llmContent).toBe('LLM sees this');
      expect(result.displayContent).toBe('User sees this');
    });

    it('creates a ToolResult with metadata', () => {
      const result = toolResult('content', undefined, { path: '/foo', size: 100 });
      expect(result.llmContent).toBe('content');
      expect(result.displayContent).toBeUndefined();
      expect(result.metadata).toEqual({ path: '/foo', size: 100 });
    });

    it('creates a ToolResult with all fields', () => {
      const result = toolResult('llm', 'display', { key: 'val' });
      expect(result).toEqual({
        llmContent: 'llm',
        displayContent: 'display',
        metadata: { key: 'val' },
      });
    });
  });

  describe('toolError factory', () => {
    it('creates an error ToolResult with correct fields', () => {
      const result = toolError('File not found: /foo.ts', ToolErrorType.NOT_FOUND);
      expect(result.llmContent).toBe('File not found: /foo.ts');
      expect(result.error).toEqual({
        message: 'File not found: /foo.ts',
        type: ToolErrorType.NOT_FOUND,
      });
      expect(result.displayContent).toBeUndefined();
    });

    it('creates an error ToolResult with custom displayContent', () => {
      const result = toolError(
        'Permission denied',
        ToolErrorType.PERMISSION_DENIED,
        '[ERROR] Access denied to /etc/shadow',
      );
      expect(result.llmContent).toBe('Permission denied');
      expect(result.displayContent).toBe('[ERROR] Access denied to /etc/shadow');
      expect(result.error?.type).toBe(ToolErrorType.PERMISSION_DENIED);
    });

    it('covers all error types', () => {
      const types = [
        ToolErrorType.INVALID_ARGS,
        ToolErrorType.NOT_FOUND,
        ToolErrorType.PERMISSION_DENIED,
        ToolErrorType.TIMEOUT,
        ToolErrorType.EXECUTION_FAILED,
        ToolErrorType.VALIDATION_ERROR,
      ];
      for (const type of types) {
        const result = toolError(`error: ${type}`, type);
        expect(result.error?.type).toBe(type);
      }
    });
  });

  describe('ToolErrorType enum', () => {
    it('has all expected values', () => {
      expect(ToolErrorType.INVALID_ARGS).toBe('INVALID_ARGS');
      expect(ToolErrorType.NOT_FOUND).toBe('NOT_FOUND');
      expect(ToolErrorType.PERMISSION_DENIED).toBe('PERMISSION_DENIED');
      expect(ToolErrorType.TIMEOUT).toBe('TIMEOUT');
      expect(ToolErrorType.EXECUTION_FAILED).toBe('EXECUTION_FAILED');
      expect(ToolErrorType.VALIDATION_ERROR).toBe('VALIDATION_ERROR');
    });

    it('has exactly 6 values', () => {
      const values = Object.values(ToolErrorType);
      expect(values).toHaveLength(6);
    });
  });
});

// ============================================================================
// Integration Tests -- Runner with ToolResult
// ============================================================================

describe('Feature 35: Runner integration', () => {
  function createMockProvider(): LLMProvider {
    return {
      name: 'mock-35',
      complete: jest.fn().mockResolvedValue({
        id: 'resp_default',
        model: 'test-model',
        content: 'Done',
        toolCalls: [],
        finishReason: 'stop',
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        message: { role: 'assistant', content: 'Done' },
      }),
      stream: jest.fn().mockImplementation(async function* () {
        yield { type: 'content_delta' as const, contentDelta: 'Done' };
        yield {
          type: 'done' as const,
          responseId: 'resp_stream',
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        };
      }),
    };
  }

  let mockProv: LLMProvider;

  function setup() {
    cleanupClient();
    mockProv = createMockProvider();
    registerProvider('mock-35', () => mockProv);
    initializeClient(
      { apiKey: 'test-key', baseURL: 'https://test.example.com' },
      'mock-35',
    );
  }

  beforeEach(() => {
    setup();
  });

  afterEach(() => {
    cleanupClient();
  });

  it('normalizes plain string tool result into structuredResult', async () => {
    const stringTool: ToolDefinition = {
      name: 'string_tool',
      description: 'Returns a plain string',
      parameters: { type: 'object', properties: {} },
      execute: () => 'plain string result',
    };

    (mockProv.complete as jest.Mock)
      .mockResolvedValueOnce({
        id: 'resp_1',
        model: 'test-model',
        content: '',
        toolCalls: [{
          id: 'tc_1',
          type: 'function',
          function: { name: 'string_tool', arguments: '{}' },
        }],
        finishReason: 'tool_calls',
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        message: { role: 'assistant', content: '' },
      })
      .mockResolvedValueOnce({
        id: 'resp_2',
        model: 'test-model',
        content: 'Final answer',
        toolCalls: [],
        finishReason: 'stop',
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        message: { role: 'assistant', content: 'Final answer' },
      });

    const agent: Agent = Object.freeze({
      name: 'test-agent-35a',
      instructions: 'Test',
      model: 'test-model',
      tools: [stringTool],
    });

    const result = await runAgent(agent, 'test', createRunOptions());

    expect(result.success).toBe(true);
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0].result).toBe('plain string result');
    expect(result.toolCalls[0].structuredResult).toBeDefined();
    expect(result.toolCalls[0].structuredResult?.llmContent).toBe('plain string result');
    expect(result.toolCalls[0].structuredResult?.error).toBeUndefined();
  });

  it('preserves structured ToolResult from tool execute', async () => {
    const structuredTool: ToolDefinition = {
      name: 'structured_tool',
      description: 'Returns a ToolResult',
      parameters: { type: 'object', properties: {} },
      execute: () => toolResult(
        'Content for the LLM to see',
        'Pretty content for the user',
        { fileSize: 1234 },
      ),
    };

    (mockProv.complete as jest.Mock)
      .mockResolvedValueOnce({
        id: 'resp_1',
        model: 'test-model',
        content: '',
        toolCalls: [{
          id: 'tc_1',
          type: 'function',
          function: { name: 'structured_tool', arguments: '{}' },
        }],
        finishReason: 'tool_calls',
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        message: { role: 'assistant', content: '' },
      })
      .mockResolvedValueOnce({
        id: 'resp_2',
        model: 'test-model',
        content: 'Done',
        toolCalls: [],
        finishReason: 'stop',
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        message: { role: 'assistant', content: 'Done' },
      });

    const agent: Agent = Object.freeze({
      name: 'test-agent-35b',
      instructions: 'Test',
      model: 'test-model',
      tools: [structuredTool],
    });

    const result = await runAgent(agent, 'test', createRunOptions());

    expect(result.success).toBe(true);
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0].result).toBe('Content for the LLM to see');
    const sr = result.toolCalls[0].structuredResult;
    expect(sr).toBeDefined();
    expect(sr?.llmContent).toBe('Content for the LLM to see');
    expect(sr?.displayContent).toBe('Pretty content for the user');
    expect(sr?.metadata).toEqual({ fileSize: 1234 });
    expect(sr?.error).toBeUndefined();
  });

  it('classifies tool execution errors with EXECUTION_FAILED', async () => {
    const throwingTool: ToolDefinition = {
      name: 'throwing_tool',
      description: 'Throws an error',
      parameters: { type: 'object', properties: {} },
      execute: () => { throw new Error('kaboom'); },
    };

    (mockProv.complete as jest.Mock)
      .mockResolvedValueOnce({
        id: 'resp_1',
        model: 'test-model',
        content: '',
        toolCalls: [{
          id: 'tc_1',
          type: 'function',
          function: { name: 'throwing_tool', arguments: '{}' },
        }],
        finishReason: 'tool_calls',
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        message: { role: 'assistant', content: '' },
      })
      .mockResolvedValueOnce({
        id: 'resp_2',
        model: 'test-model',
        content: 'I see the error',
        toolCalls: [],
        finishReason: 'stop',
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        message: { role: 'assistant', content: 'I see the error' },
      });

    const agent: Agent = Object.freeze({
      name: 'test-agent-35c',
      instructions: 'Test',
      model: 'test-model',
      tools: [throwingTool],
    });

    const result = await runAgent(agent, 'test', createRunOptions());

    expect(result.success).toBe(true);
    expect(result.toolCalls).toHaveLength(1);
    const sr = result.toolCalls[0].structuredResult;
    expect(sr).toBeDefined();
    expect(sr?.error).toBeDefined();
    expect(sr?.error?.type).toBe(ToolErrorType.EXECUTION_FAILED);
    expect(sr?.error?.message).toContain('throwing_tool');
  });

  it('tool returning toolError has error in structuredResult', async () => {
    const errorTool: ToolDefinition = {
      name: 'error_tool',
      description: 'Returns an error result',
      parameters: { type: 'object', properties: {} },
      execute: () => toolError('File not found: /missing.ts', ToolErrorType.NOT_FOUND),
    };

    (mockProv.complete as jest.Mock)
      .mockResolvedValueOnce({
        id: 'resp_1',
        model: 'test-model',
        content: '',
        toolCalls: [{
          id: 'tc_1',
          type: 'function',
          function: { name: 'error_tool', arguments: '{}' },
        }],
        finishReason: 'tool_calls',
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        message: { role: 'assistant', content: '' },
      })
      .mockResolvedValueOnce({
        id: 'resp_2',
        model: 'test-model',
        content: 'OK',
        toolCalls: [],
        finishReason: 'stop',
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        message: { role: 'assistant', content: 'OK' },
      });

    const agent: Agent = Object.freeze({
      name: 'test-agent-35d',
      instructions: 'Test',
      model: 'test-model',
      tools: [errorTool],
    });

    const result = await runAgent(agent, 'test', createRunOptions());

    expect(result.success).toBe(true);
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0].result).toBe('File not found: /missing.ts');
    const sr = result.toolCalls[0].structuredResult;
    expect(sr).toBeDefined();
    expect(sr?.error?.type).toBe(ToolErrorType.NOT_FOUND);
    expect(sr?.error?.message).toBe('File not found: /missing.ts');
  });

  it('stream events include displayContent when available', async () => {
    const displayTool: ToolDefinition = {
      name: 'display_tool',
      description: 'Returns separate LLM and display content',
      parameters: { type: 'object', properties: {} },
      execute: () => toolResult('LLM content', 'Display content'),
    };

    const events: Array<{ type: string; data?: unknown }> = [];

    let streamCallCount = 0;
    const streamMockProvider: LLMProvider = {
      name: 'mock-35-stream',
      complete: jest.fn(),
      stream: jest.fn().mockImplementation(async function* () {
        streamCallCount++;
        if (streamCallCount === 1) {
          yield { type: 'tool_call_done' as const, toolCall: {
            id: 'tc_1', type: 'function' as const,
            function: { name: 'display_tool', arguments: '{}' },
          }};
          yield { type: 'done' as const, responseId: 'resp_s1', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } };
        } else {
          yield { type: 'content_delta' as const, contentDelta: 'Final' };
          yield { type: 'content_done' as const };
          yield { type: 'done' as const, responseId: 'resp_s2', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } };
        }
      }),
    };

    cleanupClient();
    registerProvider('mock-35-stream', () => streamMockProvider);
    initializeClient(
      { apiKey: 'test-key', baseURL: 'https://test.example.com' },
      'mock-35-stream',
    );

    const agent: Agent = Object.freeze({
      name: 'test-agent-35e',
      instructions: 'Test',
      model: 'test-model',
      tools: [displayTool],
    });

    await runAgent(agent, 'test', createRunOptions({
      stream: true,
      onEvent: (evt) => {
        events.push(evt);
      },
    }));

    // Find tool_result events
    const toolResultEvents = events.filter(
      (e) => e.type === AgentStreamEventType.tool_result,
    );
    expect(toolResultEvents.length).toBeGreaterThanOrEqual(1);
    const data = toolResultEvents[0].data as {
      toolName: string;
      result: string;
      displayContent?: string;
    };
    expect(data.toolName).toBe('display_tool');
    expect(data.result).toBe('LLM content');
    expect(data.displayContent).toBe('Display content');
  });
});
