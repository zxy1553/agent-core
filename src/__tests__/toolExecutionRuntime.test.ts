import { CoreEventEmitter } from '../events';
import { ConversationSession } from '../session';
import { executeToolBatch } from '../toolExecutionRuntime';
import type { LLMToolCall } from '../llm';
import type { ToolDefinition, TurnContext } from '../types';

function makeTurnCtx(overrides?: Partial<TurnContext>): TurnContext {
  return {
    turnIndex: 0,
    agentName: 'test-agent',
    model: 'test-model',
    toolCallCount: 0,
    ...overrides,
  };
}

function makeToolCall(id: string, name: string, args: Record<string, unknown>): LLMToolCall {
  return {
    id,
    type: 'function',
    function: {
      name,
      arguments: JSON.stringify(args),
    },
  };
}

describe('executeToolBatch', () => {
  test('writes fallback tool results for pending calls when parallel execution aborts', async () => {
    const tools: ToolDefinition[] = [
      {
        name: 'tool_a',
        description: 'Tool A',
        parameters: { type: 'object', properties: {} },
        execute: jest.fn().mockResolvedValue('result-a'),
      },
      {
        name: 'tool_b',
        description: 'Tool B',
        parameters: { type: 'object', properties: {} },
        execute: jest.fn().mockResolvedValue('result-b'),
      },
    ];

    const calls = [
      makeToolCall('call_a', 'tool_a', { value: 'a' }),
      makeToolCall('call_b', 'tool_b', { value: 'b' }),
    ];

    const session = new ConversationSession();
    session.addMessage({
      role: 'assistant',
      content: '',
      toolCalls: calls,
    });

    await expect(executeToolBatch({
      calls,
      hooks: {
        onBeforeToolExec: async (toolName) => {
          if (toolName === 'tool_b') {
            throw new Error('before hook exploded');
          }
          return true;
        },
      },
      turnCtx: makeTurnCtx(),
      truncation: undefined,
      modeId: 'execute',
      state: {
        effectiveTools: tools,
        llmTools: { current: [] },
      },
      session,
      stream: false,
      emitter: new CoreEventEmitter(),
      toolFailureTracker: {
        recordFailure: () => undefined,
        recordSuccess: () => undefined,
        getFailureCount: () => 0,
      },
      workflowUpdate: () => undefined,
    })).rejects.toThrow('before hook exploded');

    const toolMessages = session.getMessages().filter((msg) => msg.role === 'tool');
    expect(toolMessages).toHaveLength(2);
    expect(toolMessages.map((msg) => msg.toolCallId)).toEqual(['call_a', 'call_b']);
    expect(toolMessages.every((msg) => typeof msg.content === 'string')).toBe(true);
  });
});
