import { z } from 'zod';

// Mock dependencies
jest.mock('@openai/agents', () => ({
  run: jest.fn(),
  Runner: jest.fn().mockImplementation(() => ({
    run: jest.fn(),
  })),
  RunToolCallItem: class RunToolCallItem {
    rawItem: any;
    constructor(rawItem: any) { this.rawItem = rawItem; }
  },
  RunToolCallOutputItem: class RunToolCallOutputItem {
    rawItem: any;
    output: any;
    constructor(rawItem: any, output: any) { this.rawItem = rawItem; this.output = output; }
  },
  RunRawModelStreamEvent: class RunRawModelStreamEvent {
    data: any;
    constructor(data: any) { this.data = data; }
  },
  RunItemStreamEvent: class RunItemStreamEvent {
    name: string;
    item: any;
    constructor(name: string, item: any) { this.name = name; this.item = item; }
  },
}));

jest.mock('../client', () => ({
  getClient: jest.fn(() => ({})),
  ensureClientInitialized: jest.fn(),
}));

import { run } from '@openai/agents';
import { runAgent, runAgentStream, createRunOptions, createStreamEvent } from '../runner';
import { AgentStreamEventType } from '../types';

describe('runner', () => {
  const mockAgent = {
    name: 'TestAgent',
    instructions: 'Test instructions',
  } as any;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('createRunOptions', () => {
    it('should create default run options', () => {
      const options = createRunOptions();
      expect(options.maxTurns).toBe(10);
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

  describe('runAgent', () => {
    it('should run agent and return result', async () => {
      const mockRunResult = {
        finalOutput: 'Test output',
        newItems: [],
        lastResponseId: 'resp_123',
      };

      (run as jest.Mock).mockResolvedValue(mockRunResult);

      const result = await runAgent(mockAgent, 'Hello');

      expect(result.success).toBe(true);
      expect(result.output).toBe('Test output');
      expect(result.toolCalls).toHaveLength(0);
    });

    it('should handle empty result', async () => {
      (run as jest.Mock).mockResolvedValue({
        finalOutput: undefined,
        newItems: [],
      });

      const result = await runAgent(mockAgent, 'Hello');

      expect(result.output).toBe('');
      expect(result.toolCalls).toHaveLength(0);
    });

    it('should propagate non-retryable errors', async () => {
      const error = new Error('Model "bad-model" not found or no access.');
      (run as jest.Mock).mockRejectedValue(new Error('model not found'));

      const result = await runAgent(mockAgent, 'Hello');

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it('should return failure result for model not found', async () => {
      (run as jest.Mock).mockRejectedValue(new Error('model not found'));

      const result = await runAgent(mockAgent, 'Hello');

      expect(result.success).toBe(false);
      expect(result.error?.message).toContain('not found');
    });

    it('should handle aborted signal', async () => {
      const controller = new AbortController();
      controller.abort();

      const result = await runAgent(mockAgent, 'Hello', {
        signal: controller.signal,
      });

      expect(result.success).toBe(false);
      expect(result.error?.message).toContain('aborted');
    });
  });

  describe('runAgentStream', () => {
    it('should not throw when onEvent is not provided', async () => {
      // runAgentStream now treats onEvent as optional
      // It should not throw, but it may fail due to mock setup
      // The key assertion is that it doesn't throw "onEvent callback is required"
      const { Runner } = require('@openai/agents');
      const mockStreamResult = {
        [Symbol.asyncIterator]: async function* () {},
        completed: Promise.resolve(),
        finalOutput: 'Done',
        lastResponseId: 'resp_456',
      };
      Runner.mockImplementation(() => ({
        run: jest.fn().mockResolvedValue(mockStreamResult),
      }));

      const result = await runAgentStream(mockAgent, 'Hello', {});
      // Should complete without throwing
      expect(result).toBeDefined();
    });

    it('should emit events during streaming', async () => {
      const { Runner, RunRawModelStreamEvent } = require('@openai/agents');

      const textDeltaEvent = new RunRawModelStreamEvent({
        type: 'response.output_text.delta',
        delta: 'Hello ',
      });

      const mockStreamResult = {
        [Symbol.asyncIterator]: async function* () {
          yield textDeltaEvent;
        },
        completed: Promise.resolve(),
        finalOutput: 'Hello world',
        lastResponseId: 'resp_789',
      };
      Runner.mockImplementation(() => ({
        run: jest.fn().mockResolvedValue(mockStreamResult),
      }));

      const events: any[] = [];
      const result = await runAgentStream(mockAgent, 'Hello', {
        onEvent: (event: any) => events.push(event),
      });

      // Should have received at least a done event
      expect(events.some(e => e.type === AgentStreamEventType.done)).toBe(true);
    });

    it('should emit error event on failure', async () => {
      const { Runner } = require('@openai/agents');
      Runner.mockImplementation(() => ({
        run: jest.fn().mockRejectedValue(new Error('Stream error')),
      }));

      const events: any[] = [];
      const result = await runAgentStream(mockAgent, 'Hello', {
        onEvent: (event: any) => events.push(event),
      });

      const errorEvent = events.find(e => e.type === AgentStreamEventType.error);
      expect(errorEvent).toBeDefined();
      expect(result.success).toBe(false);
    });
  });
});
