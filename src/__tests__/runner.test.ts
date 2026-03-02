import { z } from 'zod';

// Mock dependencies
jest.mock('@openai/agents', () => ({
  run: jest.fn(),
}));

jest.mock('../client', () => ({
  getClient: jest.fn(() => ({})),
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
      expect(options.maxIterations).toBe(10);
    });

    it('should merge overrides', () => {
      const onEvent = jest.fn();
      const options = createRunOptions({
        maxIterations: 5,
        onEvent,
        context: { userId: '123' },
      });

      expect(options.maxIterations).toBe(5);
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
        rawItems: [
          {
            type: 'function_call',
            name: 'test_tool',
            arguments: { input: 'test' },
          },
        ],
      };

      (run as jest.Mock).mockResolvedValue(mockRunResult);

      const result = await runAgent(mockAgent, 'Hello');

      expect(result.output).toBe('Test output');
      expect(result.toolCalls).toHaveLength(1);
      expect(result.toolCalls[0].name).toBe('test_tool');
    });

    it('should handle empty result', async () => {
      (run as jest.Mock).mockResolvedValue({});

      const result = await runAgent(mockAgent, 'Hello');

      expect(result.output).toBe('');
      expect(result.toolCalls).toHaveLength(0);
    });

    it('should propagate errors', async () => {
      const error = new Error('API error');
      (run as jest.Mock).mockRejectedValue(error);

      await expect(runAgent(mockAgent, 'Hello')).rejects.toThrow('API error');
    });
  });

  describe('runAgentStream', () => {
    it('should throw error if onEvent not provided', async () => {
      await expect(
        runAgentStream(mockAgent, 'Hello', {})
      ).rejects.toThrow('onEvent callback is required');
    });

    it('should emit events during streaming', async () => {
      const mockRunResult = {
        finalOutput: 'Stream output',
        rawItems: [],
      };

      (run as jest.Mock).mockResolvedValue(mockRunResult);

      const events: any[] = [];
      await runAgentStream(mockAgent, 'Hello', {
        onEvent: (event) => events.push(event),
      });

      // Check that events were emitted
      expect(events.some(e => e.type === AgentStreamEventType.thinking)).toBe(true);
      expect(events.some(e => e.type === AgentStreamEventType.done)).toBe(true);
    });

    it('should emit tool call events', async () => {
      const mockRunResult = {
        finalOutput: 'Done',
        rawItems: [
          {
            type: 'function_call',
            name: 'calculator',
            arguments: { a: 1, b: 2 },
            output: '3',
          },
        ],
      };

      (run as jest.Mock).mockResolvedValue(mockRunResult);

      const events: any[] = [];
      await runAgentStream(mockAgent, 'Calculate 1+2', {
        onEvent: (event) => events.push(event),
      });

      const toolCallEvent = events.find(e => e.type === AgentStreamEventType.tool_call);
      expect(toolCallEvent).toBeDefined();
      expect(toolCallEvent?.toolCall?.name).toBe('calculator');

      const toolResultEvent = events.find(e => e.type === AgentStreamEventType.tool_result);
      expect(toolResultEvent).toBeDefined();
    });

    it('should emit error event on failure', async () => {
      (run as jest.Mock).mockRejectedValue(new Error('Stream error'));

      const events: any[] = [];
      await runAgentStream(mockAgent, 'Hello', {
        onEvent: (event) => events.push(event),
      });

      const errorEvent = events.find(e => e.type === AgentStreamEventType.error);
      expect(errorEvent).toBeDefined();
      expect(errorEvent?.error).toBe('Stream error');
    });
  });
});
