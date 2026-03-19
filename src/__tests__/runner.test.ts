import { z } from 'zod';
import {
  runAgent,
  runAgentStream,
  createRunOptions,
  createStreamEvent,
  DEFAULT_RUN_OPTIONS,
} from '../runner';
import { AgentStreamEventType } from '../types';
import type { Agent } from '../agent';
import { cleanupClient, initializeClient } from '../client';
import type { LLMProvider, LLMResponse, LLMStreamEvent, LLMRequest } from '../llm';
import { registerProvider } from '../llm';

// ---------------------------------------------------------------------------
// Mock LLM provider for testing
// ---------------------------------------------------------------------------

function createMockProvider(overrides?: {
  completeResult?: Partial<LLMResponse>;
  streamEvents?: LLMStreamEvent[];
  completeError?: Error;
}): LLMProvider {
  const defaultResponse: LLMResponse = {
    id: 'resp_test_123',
    model: 'gpt-5.2-codex',
    content: 'Test output',
    toolCalls: [],
    finishReason: 'stop',
    usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
    message: { role: 'assistant', content: 'Test output' },
  };

  return {
    name: 'mock-test',
    complete: overrides?.completeError
      ? jest.fn().mockRejectedValue(overrides.completeError)
      : jest.fn().mockResolvedValue({ ...defaultResponse, ...overrides?.completeResult }),
    stream: jest.fn().mockImplementation(async function* () {
      const events = overrides?.streamEvents ?? [
        { type: 'content_delta' as const, contentDelta: 'Test output' },
        {
          type: 'done' as const,
          responseId: 'resp_stream_123',
          usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
        },
      ];
      for (const event of events) {
        yield event;
      }
    }),
  };
}

// Register the mock provider before any test
let currentMockProvider: LLMProvider;

function setupProvider(overrides?: Parameters<typeof createMockProvider>[0]) {
  cleanupClient();
  currentMockProvider = createMockProvider(overrides);
  registerProvider('mock-test', () => currentMockProvider);
  initializeClient(
    { apiKey: 'test-key', baseURL: 'https://test.example.com' },
    'mock-test',
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('runner', () => {
  const mockAgent: Agent = Object.freeze({
    name: 'TestAgent',
    instructions: 'Test instructions',
    model: 'gpt-5.2-codex',
    tools: [],
  });

  beforeEach(() => {
    setupProvider();
  });

  afterEach(() => {
    cleanupClient();
  });

  describe('createRunOptions', () => {
    it('should create default run options', () => {
      const options = createRunOptions();
      expect(options.maxTurns).toBe(DEFAULT_RUN_OPTIONS.maxTurns);
    });

    it('should merge overrides', () => {
      const onEvent = jest.fn();
      const options = createRunOptions({
        maxTurns: 5,
        onEvent,
        context: { userId: '123' },
      });

      expect(options.maxTurns).toBe(5);
      expect(options.onEvent).toBe(onEvent);
      expect(options.context).toEqual({ userId: '123' });
    });
  });

  describe('createStreamEvent', () => {
    it('should create a stream event with type only', () => {
      const event = createStreamEvent(AgentStreamEventType.thinking);
      expect(event.type).toBe(AgentStreamEventType.thinking);
    });

    it('should create a stream event with additional data', () => {
      const event = createStreamEvent(AgentStreamEventType.text_delta, {
        content: 'Hello world',
      });

      expect(event.type).toBe(AgentStreamEventType.text_delta);
      expect(event.content).toBe('Hello world');
    });
  });

  describe('runAgent (non-streaming)', () => {
    it('should run agent and return result', async () => {
      const result = await runAgent(mockAgent, 'Hello');

      expect(result.success).toBe(true);
      expect(result.output).toBe('Test output');
      expect(result.toolCalls).toHaveLength(0);
    });

    it('should handle tool calls in the loop', async () => {
      const toolExecutor = jest.fn().mockReturnValue('tool result');
      const agentWithTools: Agent = Object.freeze({
        name: 'ToolAgent',
        instructions: 'Use tools',
        model: 'gpt-5.2-codex',
        tools: [{
          name: 'test_tool',
          description: 'A test tool',
          parameters: z.object({ input: z.string() }),
          execute: toolExecutor,
        }],
      });

      // First call returns tool_calls, second returns text
      const mockProvider = createMockProvider();
      (mockProvider.complete as jest.Mock)
        .mockResolvedValueOnce({
          id: 'resp_1',
          model: 'gpt-5.2-codex',
          content: '',
          toolCalls: [{
            id: 'call_1',
            type: 'function',
            function: { name: 'test_tool', arguments: '{"input":"hello"}' },
          }],
          finishReason: 'tool_calls',
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          message: { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', type: 'function', function: { name: 'test_tool', arguments: '{"input":"hello"}' } }] },
        })
        .mockResolvedValueOnce({
          id: 'resp_2',
          model: 'gpt-5.2-codex',
          content: 'Final answer',
          toolCalls: [],
          finishReason: 'stop',
          usage: { inputTokens: 15, outputTokens: 10, totalTokens: 25 },
          message: { role: 'assistant', content: 'Final answer' },
        });

      cleanupClient();
      registerProvider('mock-tools', () => mockProvider);
      initializeClient(
        { apiKey: 'test-key', baseURL: 'https://test.example.com' },
        'mock-tools',
      );

      const result = await runAgent(agentWithTools, 'Hello');

      expect(result.success).toBe(true);
      expect(result.output).toBe('Final answer');
      expect(result.toolCalls).toHaveLength(1);
      expect(result.toolCalls[0].toolName).toBe('test_tool');
      expect(toolExecutor).toHaveBeenCalledWith({ input: 'hello' });
    });

    it('should return failure on provider error', async () => {
      setupProvider({ completeError: new Error('model not found') });

      const result = await runAgent(mockAgent, 'Hello');

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it('should handle aborted signal', async () => {
      const controller = new AbortController();
      controller.abort();

      const result = await runAgent(mockAgent, 'Hello', {
        signal: controller.signal,
      });

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });
  });

  describe('runAgentStream', () => {
    it('should not throw when onEvent is not provided', async () => {
      const result = await runAgentStream(mockAgent, 'Hello', {});
      expect(result).toBeDefined();
      expect(result.success).toBe(true);
    });

    it('should emit events during streaming', async () => {
      const events: any[] = [];
      const result = await runAgentStream(mockAgent, 'Hello', {
        onEvent: (event: any) => events.push(event),
      });

      expect(result.success).toBe(true);
      expect(events.some(e => e.type === AgentStreamEventType.text_delta)).toBe(true);
      expect(events.some(e => e.type === AgentStreamEventType.done)).toBe(true);
    });

    it('should emit error event on failure', async () => {
      cleanupClient();
      const failingProvider = createMockProvider();
      (failingProvider.stream as jest.Mock).mockImplementation(async function* () {
        throw new Error('Stream error');
      });
      registerProvider('mock-fail', () => failingProvider);
      initializeClient(
        { apiKey: 'test-key', baseURL: 'https://test.example.com' },
        'mock-fail',
      );

      const events: any[] = [];
      const result = await runAgentStream(mockAgent, 'Hello', {
        onEvent: (event: any) => events.push(event),
      });

      expect(result.success).toBe(false);
    });
  });
});
