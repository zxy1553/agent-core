import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  runAgent,
  createRunOptions,
  createStreamEvent,
  DEFAULT_RUN_OPTIONS,
} from '../runner';
import { AgentStreamEventType } from '../types';
import type { Agent } from '../agent';
import { cleanupClient, initializeClient } from '../client';
import type { LLMProvider, LLMResponse, LLMStreamEvent, LLMRequest } from '../llm';
import { registerProvider } from '../llm';
import { createTeamTools } from '../tools/teamTools';
import { TeamManager } from '../team';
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
model: 'gpt-5.4-pro',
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
model: 'gpt-5.4-pro',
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
model: 'gpt-5.4-pro',
        tools: [{
          name: 'test_tool',
          description: 'A test tool',
          parameters: { type: 'object', properties: { input: { type: 'string' } }, required: ['input'] },
          execute: toolExecutor,
        }],
      });

      // First call returns tool_calls, second returns text
      const mockProvider = createMockProvider();
      (mockProvider.complete as jest.Mock)
        .mockResolvedValueOnce({
          id: 'resp_1',
model: 'gpt-5.4-pro',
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
model: 'gpt-5.4-pro',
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

    it('should send consolidated authoritative instructions to the provider', async () => {
      const provider = createMockProvider();

      cleanupClient();
      registerProvider('mock-instructions-bundle', () => provider);
      initializeClient(
        { apiKey: 'test-key', baseURL: 'https://test.example.com' },
        'mock-instructions-bundle',
      );

      await runAgent(mockAgent, 'Hello');

      const firstRequest = (provider.complete as jest.Mock).mock.calls[0][0] as LLMRequest;
      expect(firstRequest.instructions).toContain('Test instructions');
      expect(firstRequest.instructions).toContain('Proactive Problem-Solving');
      expect(firstRequest.instructions).toContain('Do what is asked');
      expect(firstRequest.instructions).toContain('nothing more, nothing less.');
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

    it('should eventually reject premature completion for repository-grounded inspect tasks without observation', async () => {
      const provider = createMockProvider({
        completeResult: {
          content: 'I inspected the implementation. It is fine.',
          toolCalls: [],
          finishReason: 'stop',
          message: { role: 'assistant', content: 'I inspected the implementation. It is fine.' },
        },
      });

      cleanupClient();
      registerProvider('mock-feature64-observe', () => provider);
      initializeClient(
        { apiKey: 'test-key', baseURL: 'https://test.example.com' },
        'mock-feature64-observe',
      );

      const result = await runAgent(mockAgent, 'Look at how prompt.ts is implemented and tell me why it is passive.');

      // TDD expectation for Feature 64:
      // this should not be accepted as immediate success without any read/search action.
      expect(result.success).toBe(false);
    });

    it('should eventually require a plan for structured multi-step tasks when update_plan is available', async () => {
      const agentWithPlan: Agent = Object.freeze({
        name: 'PlanAgent',
        instructions: 'Use plans for structured work',
        model: 'gpt-5.4-pro',
        tools: [
          {
            name: 'update_plan',
            description: 'Update a plan',
            parameters: { type: 'object', properties: { plan: { type: 'array' } }, required: ['plan'] },
            execute: jest.fn().mockReturnValue('Plan updated successfully.'),
          },
        ],
      });

      const provider = createMockProvider({
        completeResult: {
          content: 'Done. I changed the implementation, added tests, and verified everything.',
          toolCalls: [],
          finishReason: 'stop',
          message: { role: 'assistant', content: 'Done. I changed the implementation, added tests, and verified everything.' },
        },
      });

      cleanupClient();
      registerProvider('mock-feature64-plan', () => provider);
      initializeClient(
        { apiKey: 'test-key', baseURL: 'https://test.example.com' },
        'mock-feature64-plan',
      );

      const result = await runAgent(
        agentWithPlan,
        'Implement the improvement, add tests, and explain the workflow changes.',
      );

      // TDD expectation for Feature 64:
      // structured tasks should not complete successfully before planning.
      expect(result.success).toBe(false);
    });
  });

  describe('runAgent (stream mode)', () => {
    it('should not throw when onEvent is not provided', async () => {
      const result = await runAgent(mockAgent, 'Hello', { stream: true });
      expect(result).toBeDefined();
      expect(result.success).toBe(true);
    });

    it('should emit events during streaming', async () => {
      const events: any[] = [];
      const result = await runAgent(mockAgent, 'Hello', {
        stream: true,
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
      const result = await runAgent(mockAgent, 'Hello', {
        stream: true,
        onEvent: (event: any) => events.push(event),
      });

      expect(result.success).toBe(false);
    });

    it('should include the final error when streaming fails after tool calls', async () => {
      const testTool = {
        name: 'test_tool',
        description: 'A test tool',
        parameters: {
          type: 'object',
          properties: { input: { type: 'string' } },
          required: ['input'],
        },
        execute: jest.fn().mockResolvedValue('tool result'),
      };

      const agentWithTool: Agent = Object.freeze({
        name: 'PartialFailureAgent',
        instructions: 'Use the tool when needed',
        model: 'gpt-5.4-pro',
        tools: [testTool],
      });

      let streamCallCount = 0;
      const partialFailureProvider: LLMProvider = {
        name: 'mock-partial-failure',
        complete: jest.fn(),
        stream: jest.fn().mockImplementation(async function* () {
          streamCallCount++;
          if (streamCallCount === 1) {
            yield {
              type: 'tool_call_done' as const,
              toolCall: {
                id: 'call_1',
                type: 'function' as const,
                function: { name: 'test_tool', arguments: '{"input":"hello"}' },
              },
            };
            yield {
              type: 'done' as const,
              responseId: 'resp_turn1',
              usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
            };
            return;
          }

          throw new Error('HTTP 400: Bad Request -- invalid tool result payload');
        }),
      };

      cleanupClient();
      registerProvider('mock-partial-failure', () => partialFailureProvider);
      initializeClient(
        { apiKey: 'test-key', baseURL: 'https://test.example.com' },
        'mock-partial-failure',
      );

      const events: any[] = [];
      const result = await runAgent(agentWithTool, 'Hello', {
        stream: true,
        onEvent: (event: any) => events.push(event),
      });

      expect(result.success).toBe(true);
      expect(result.error).toBeUndefined();
      expect(result.toolCalls).toHaveLength(1);
      expect(result.toolCalls[0].toolName).toBe('test_tool');
      expect(result.output).toContain('Agent completed 1 tool call(s), but failed before generating a final response');
      expect(result.output).toContain('HTTP 400: Bad Request -- invalid tool result payload');
      expect(result.output).toContain('(code: UNKNOWN)');
      expect(events.some((e: any) => e.type === AgentStreamEventType.done)).toBe(true);
      expect(testTool.execute).toHaveBeenCalledWith({ input: 'hello' });
    });

    it('should synthesize missing tool call ids before the follow-up turn', async () => {
      const testTool = {
        name: 'test_tool',
        description: 'A test tool',
        parameters: {
          type: 'object',
          properties: { input: { type: 'string' } },
          required: ['input'],
        },
        execute: jest.fn().mockResolvedValue('tool result'),
      };

      const agentWithTool: Agent = Object.freeze({
        name: 'MissingIdAgent',
        instructions: 'Use the tool when needed',
        model: 'gpt-5.4-pro',
        tools: [testTool],
      });

      const seenRequests: LLMRequest[] = [];
      let streamCallCount = 0;
      const missingIdProvider: LLMProvider = {
        name: 'mock-missing-id',
        complete: jest.fn(),
        stream: jest.fn().mockImplementation(async function* (request: LLMRequest) {
          seenRequests.push(request);
          streamCallCount++;
          if (streamCallCount === 1) {
            yield {
              type: 'tool_call_done' as const,
              toolCall: {
                id: '',
                type: 'function' as const,
                function: { name: 'test_tool', arguments: '{"input":"hello"}' },
              },
            };
            yield {
              type: 'done' as const,
              responseId: 'resp_missing_id',
              usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
            };
            return;
          }

          yield { type: 'content_delta' as const, contentDelta: 'Recovered answer' };
          yield { type: 'content_done' as const };
          yield {
            type: 'done' as const,
            responseId: 'resp_turn2',
            usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 },
          };
        }),
      };

      cleanupClient();
      registerProvider('mock-missing-id', () => missingIdProvider);
      initializeClient(
        { apiKey: 'test-key', baseURL: 'https://test.example.com' },
        'mock-missing-id',
      );

      const result = await runAgent(agentWithTool, 'Hello', { stream: true });

      expect(result.success).toBe(true);
      expect(result.output).toBe('Recovered answer');
      expect(result.toolCalls).toHaveLength(1);
      expect(result.toolCalls[0].toolName).toBe('test_tool');
      expect((missingIdProvider.stream as jest.Mock).mock.calls).toHaveLength(2);

      const followUpRequest = seenRequests[1];
      const assistantMsg = followUpRequest.messages.find((msg) => msg.role === 'assistant');
      const toolMsg = followUpRequest.messages.find((msg) => msg.role === 'tool');

      expect(assistantMsg?.toolCalls).toHaveLength(1);
      expect(assistantMsg?.toolCalls?.[0].id).toBeTruthy();
      expect(assistantMsg?.toolCalls?.[0].id).toMatch(/^call_/);
      expect(toolMsg?.toolCallId).toBe(assistantMsg?.toolCalls?.[0].id);
      expect(testTool.execute).toHaveBeenCalledWith({ input: 'hello' });

    });

    it('should de-duplicate repeated tool call ids before the follow-up turn', async () => {
      const testTool = {
        name: 'web_fetch',
        description: 'Fetch a URL',
        parameters: {
          type: 'object',
          properties: { url: { type: 'string' } },
          required: ['url'],
        },
        execute: jest.fn()
          .mockResolvedValueOnce('first result')
          .mockResolvedValueOnce('second result'),
      };

      const agentWithTool: Agent = Object.freeze({
        name: 'DuplicateIdAgent',
        instructions: 'Use the tool when needed',
        model: 'gpt-5.4-pro',
        tools: [testTool],
      });

      const seenRequests: LLMRequest[] = [];
      let streamCallCount = 0;
      const duplicateIdProvider: LLMProvider = {
        name: 'mock-duplicate-id',
        complete: jest.fn(),
        stream: jest.fn().mockImplementation(async function* (request: LLMRequest) {
          seenRequests.push(request);
          streamCallCount++;
          if (streamCallCount === 1) {
            yield {
              type: 'tool_call_done' as const,
              toolCall: {
                id: 'dup_call',
                type: 'function' as const,
                function: { name: 'web_fetch', arguments: '{"url":"https://example.com/a"}' },
              },
            };
            yield {
              type: 'tool_call_done' as const,
              toolCall: {
                id: 'dup_call',
                type: 'function' as const,
                function: { name: 'web_fetch', arguments: '{"url":"https://example.com/b"}' },
              },
            };
            yield {
              type: 'done' as const,
              responseId: 'resp_duplicate',
              usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 },
            };
            return;
          }

          yield { type: 'content_delta' as const, contentDelta: 'Recovered duplicate-id answer' };
          yield { type: 'content_done' as const };
          yield {
            type: 'done' as const,
            responseId: 'resp_turn2',
            usage: { inputTokens: 30, outputTokens: 15, totalTokens: 45 },
          };
        }),
      };

      cleanupClient();
      registerProvider('mock-duplicate-id', () => duplicateIdProvider);
      initializeClient(
        { apiKey: 'test-key', baseURL: 'https://test.example.com' },
        'mock-duplicate-id',
      );

      const result = await runAgent(agentWithTool, 'Fetch these two URLs for me please', { stream: true });

      expect(result.success).toBe(true);
      expect(result.output).toBe('Recovered duplicate-id answer');
      expect(result.toolCalls).toHaveLength(2);
      expect(result.toolCalls[0].toolName).toBe('web_fetch');
      expect(result.toolCalls[1].toolName).toBe('web_fetch');
      expect(result.toolCalls[0].args).toEqual({ url: 'https://example.com/a' });
      expect(result.toolCalls[1].args).toEqual({ url: 'https://example.com/b' });

      const followUpRequest = seenRequests[1];
      const assistantMsg = followUpRequest.messages.find((msg) => msg.role === 'assistant');
      const toolMessages = followUpRequest.messages.filter((msg) => msg.role === 'tool');
      const toolCallIds = assistantMsg?.toolCalls?.map((toolCall) => toolCall.id) ?? [];

      expect(toolCallIds).toHaveLength(2);
      expect(new Set(toolCallIds).size).toBe(2);
      expect(toolMessages.map((msg) => msg.toolCallId)).toEqual(toolCallIds);
      expect(testTool.execute).toHaveBeenNthCalledWith(1, { url: 'https://example.com/a' });
      expect(testTool.execute).toHaveBeenNthCalledWith(2, { url: 'https://example.com/b' });
    });

    it('should emit text_delta events after multi-turn tool calls (HTML file read scenario)', async () => {



      // This test simulates the exact scenario:
      // User: "Read my HTML report and tell me how it looks"
      // Turn 1: LLM returns tool calls (file_exists + read_file)
      // Turn 2: LLM returns text analysis of the file
      const fileExistsTool = {
        name: 'file_exists',
        description: 'Check if a file exists',
        parameters: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] },
        execute: jest.fn().mockResolvedValue(JSON.stringify({ exists: true, type: 'file', size: 19908 })),
      };

      const readFileTool = {
        name: 'read_file',
        description: 'Read file content',
        parameters: {
          type: 'object',
          properties: {
            file_path: { type: 'string' },
            offset: { type: 'number' },
            limit: { type: 'number' },
          },
          required: ['file_path'],
        },
        execute: jest.fn().mockResolvedValue('L1: <!DOCTYPE html>\nL2: <html>\nL3: <body>Report content</body></html>'),
      };

      const agentWithFileTools: Agent = Object.freeze({
        name: 'FileAgent',
        instructions: 'Read files when asked',
        model: 'gpt-5.4-pro',
        tools: [fileExistsTool, readFileTool],
      });

      // Create a provider that:
      // Turn 1: streams tool calls (file_exists + read_file)
      // Turn 2: streams text content
      let streamCallCount = 0;
      const mockProvider: LLMProvider = {
        name: 'mock-multistream',
        complete: jest.fn(),
        stream: jest.fn().mockImplementation(async function* () {
          streamCallCount++;
          if (streamCallCount === 1) {
            // Turn 1: tool calls
            yield { type: 'tool_call_done' as const, toolCall: {
              id: 'call_exists', type: 'function' as const,
              function: { name: 'file_exists', arguments: '{"file_path":"report.html"}' },
            }};
            yield { type: 'tool_call_done' as const, toolCall: {
              id: 'call_read', type: 'function' as const,
              function: { name: 'read_file', arguments: '{"file_path":"report.html","offset":1,"limit":400}' },
            }};
            yield { type: 'done' as const, responseId: 'resp_turn1', usage: { inputTokens: 50, outputTokens: 20, totalTokens: 70 } };
          } else {
            // Turn 2: text content (the analysis)
            yield { type: 'content_delta' as const, contentDelta: 'Your HTML report ' };
            yield { type: 'content_delta' as const, contentDelta: 'looks great! ' };
            yield { type: 'content_delta' as const, contentDelta: 'The structure is clean.' };
            yield { type: 'content_done' as const };
            yield { type: 'done' as const, responseId: 'resp_turn2', usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 } };
          }
        }),
      };

      cleanupClient();
      registerProvider('mock-multistream', () => mockProvider);
      initializeClient(
        { apiKey: 'test-key', baseURL: 'https://test.example.com' },
        'mock-multistream',
      );

      const events: any[] = [];
      const result = await runAgent(agentWithFileTools, 'Read my HTML report', {
        stream: true,
        onEvent: (event: any) => events.push(event),
      });

      // Verify success
      expect(result.success).toBe(true);

      // Verify text_delta events were emitted (from Turn 2)
      const textDeltas = events.filter((e: any) => e.type === AgentStreamEventType.text_delta);
      expect(textDeltas.length).toBe(3);
      expect(textDeltas[0].content).toBe('Your HTML report ');
      expect(textDeltas[1].content).toBe('looks great! ');
      expect(textDeltas[2].content).toBe('The structure is clean.');

      // Verify tool_call events were emitted (from Turn 1)
      const toolCallEvents = events.filter((e: any) => e.type === AgentStreamEventType.tool_call);
      expect(toolCallEvents.length).toBe(2);
      expect(toolCallEvents[0].data.toolName).toBe('file_exists');
      expect(toolCallEvents[1].data.toolName).toBe('read_file');

      // Verify tool_result events were emitted
      const toolResultEvents = events.filter((e: any) => e.type === AgentStreamEventType.tool_result);
      expect(toolResultEvents.length).toBe(2);

      // Verify final output contains the full text
      expect(result.output).toBe('Your HTML report looks great! The structure is clean.');

      // Verify tool execution happened
      expect(fileExistsTool.execute).toHaveBeenCalledWith({ file_path: 'report.html' });
      expect(readFileTool.execute).toHaveBeenCalledWith({
        file_path: 'report.html', offset: 1, limit: 400,
      });

      // Verify done event
      const doneEvents = events.filter((e: any) => e.type === AgentStreamEventType.done);
      expect(doneEvents.length).toBe(1);

    // Verify lastResponseId is from the final turn
      expect(result.lastResponseId).toBe('resp_turn2');

      // Verify tool call records
      expect(result.toolCalls).toHaveLength(2);
      expect(result.toolCalls[0].toolName).toBe('file_exists');
      expect(result.toolCalls[1].toolName).toBe('read_file');
    });
  });

  // =========================================================================
  // Parallel Tool Execution (Feature #15)
  // =========================================================================

  describe('Feature 23 team integration', () => {
    it('should expose create_team when sub-agents are enabled', async () => {
      const provider = createMockProvider();
      cleanupClient();
      registerProvider('mock-team-tools', () => provider);
      initializeClient(
        { apiKey: 'test-key', baseURL: 'https://test.example.com' },
        'mock-team-tools',
      );

      await runAgent(mockAgent, 'Create a team', {
        enableSubAgents: true,
      });

      const request = (provider.complete as jest.Mock).mock.calls[0][0] as LLMRequest;
      const toolNames = (request.tools ?? []).map((tool) => tool.function.name);
      expect(toolNames).toContain('create_team');
      expect(toolNames).toContain('spawn_agent');
    });

    it('should inject unread team mailbox messages before the LLM request', async () => {
      const uniqueTeamName = `mailbox-team-${Date.now()}`;
      const teamManager = new TeamManager({
        parentAgent: mockAgent,
        parentTools: [],
      });
      teamManager.createTeam(uniqueTeamName);
      await teamManager.sendMessage(uniqueTeamName, 'teammate', 'team-lead', 'Please review the patch');

      const provider = createMockProvider();
      cleanupClient();
      registerProvider('mock-team-mailbox', () => provider);
      initializeClient(
        { apiKey: 'test-key', baseURL: 'https://test.example.com' },
        'mock-team-mailbox',
      );

      await runAgent(mockAgent, 'Continue working', {
        teamName: uniqueTeamName,
        teamAgentName: 'team-lead',
        enableSubAgents: true,
      });

      const request = (provider.complete as jest.Mock).mock.calls[0][0] as LLMRequest;
      const contents = request.messages.map((message) => {
        if (typeof message.content === 'string') {
          return message.content;
        }
        if (Array.isArray(message.content)) {
          return message.content
            .map((part) => (part.type === 'text' ? part.text : ''))
            .join(' ');
        }
        return '';
      });

      expect(contents.some((content) => content.includes('[Team message from teammate] Please review the patch'))).toBe(true);

      await teamManager.deleteTeam(uniqueTeamName);
    });
  });

  describe('parallel tool execution', () => {
    it('should execute parallel-safe tools concurrently (faster than serial)', async () => {
      // Two tools that each take ~100ms, parallel should finish in ~100ms, serial ~200ms
      const DELAY = 100;
      const slowToolA = {
        name: 'slow_read_a',
        description: 'Slow read A',
        parameters: { type: 'object', properties: { input: { type: 'string' } }, required: ['input'] },
        // supportsParallel defaults to true
        execute: jest.fn().mockImplementation(async () => {
          await new Promise(r => setTimeout(r, DELAY));
          return 'result_a';
        }),
      };
      const slowToolB = {
        name: 'slow_read_b',
        description: 'Slow read B',
        parameters: { type: 'object', properties: { input: { type: 'string' } }, required: ['input'] },
        // supportsParallel defaults to true
        execute: jest.fn().mockImplementation(async () => {
          await new Promise(r => setTimeout(r, DELAY));
          return 'result_b';
        }),
      };

      const agentWithParallelTools: Agent = Object.freeze({
        name: 'ParallelAgent',
        instructions: 'Use tools',
        model: 'gpt-5.4-pro',
        tools: [slowToolA, slowToolB],
      });

      const mockProvider = createMockProvider();
      (mockProvider.complete as jest.Mock)
        .mockResolvedValueOnce({
          id: 'resp_1',
          model: 'gpt-5.4-pro',
          content: '',
          toolCalls: [
            { id: 'call_a', type: 'function', function: { name: 'slow_read_a', arguments: '{"input":"a"}' } },
            { id: 'call_b', type: 'function', function: { name: 'slow_read_b', arguments: '{"input":"b"}' } },
          ],
          finishReason: 'tool_calls',
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          message: { role: 'assistant', content: '' },
        })
        .mockResolvedValueOnce({
          id: 'resp_2',
          model: 'gpt-5.4-pro',
          content: 'Done with parallel tools',
          toolCalls: [],
          finishReason: 'stop',
          usage: { inputTokens: 15, outputTokens: 10, totalTokens: 25 },
          message: { role: 'assistant', content: 'Done with parallel tools' },
        });

      cleanupClient();
      registerProvider('mock-parallel', () => mockProvider);
      initializeClient(
        { apiKey: 'test-key', baseURL: 'https://test.example.com' },
        'mock-parallel',
      );

      let activeCalls = 0;
      let observedParallel = false;
      slowToolA.execute = jest.fn().mockImplementation(async () => {
        activeCalls += 1;
        if (activeCalls > 1) observedParallel = true;
        await new Promise(r => setTimeout(r, DELAY));
        activeCalls -= 1;
        return 'result_a';
      });
      slowToolB.execute = jest.fn().mockImplementation(async () => {
        activeCalls += 1;
        if (activeCalls > 1) observedParallel = true;
        await new Promise(r => setTimeout(r, DELAY));
        activeCalls -= 1;
        return 'result_b';
      });

      const result = await runAgent(agentWithParallelTools, 'Run both');

      expect(result.success).toBe(true);
      expect(result.output).toBe('Done with parallel tools');
      expect(result.toolCalls).toHaveLength(2);
      expect(result.toolCalls[0].toolName).toBe('slow_read_a');
      expect(result.toolCalls[1].toolName).toBe('slow_read_b');

      expect(slowToolA.execute).toHaveBeenCalledWith({ input: 'a' });
      expect(slowToolB.execute).toHaveBeenCalledWith({ input: 'b' });
      expect(observedParallel).toBe(true);
    });

    it('should fall back to serial when any tool has supportsParallel=false', async () => {
      const callOrder: string[] = [];

      const readTool = {
        name: 'safe_read',
        description: 'Safe read',
        parameters: { type: 'object', properties: { input: { type: 'string' } }, required: ['input'] },
        // supportsParallel defaults to true
        execute: jest.fn().mockImplementation(async () => {
          callOrder.push('safe_read');
          return 'read_result';
        }),
      };

      const writeTool = {
        name: 'unsafe_write',
        description: 'Unsafe write',
        parameters: { type: 'object', properties: { input: { type: 'string' } }, required: ['input'] },
        supportsParallel: false,
        execute: jest.fn().mockImplementation(async () => {
          callOrder.push('unsafe_write');
          return 'write_result';
        }),
      };

      const agentWithMixedTools: Agent = Object.freeze({
        name: 'MixedAgent',
        instructions: 'Use tools',
        model: 'gpt-5.4-pro',
        tools: [readTool, writeTool],
      });

      const mockProvider = createMockProvider();
      (mockProvider.complete as jest.Mock)
        .mockResolvedValueOnce({
          id: 'resp_1',
          model: 'gpt-5.4-pro',
          content: '',
          toolCalls: [
            { id: 'call_1', type: 'function', function: { name: 'safe_read', arguments: '{"input":"a"}' } },
            { id: 'call_2', type: 'function', function: { name: 'unsafe_write', arguments: '{"input":"b"}' } },
          ],
          finishReason: 'tool_calls',
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          message: { role: 'assistant', content: '' },
        })
        .mockResolvedValueOnce({
          id: 'resp_2',
          model: 'gpt-5.4-pro',
          content: 'Serial done',
          toolCalls: [],
          finishReason: 'stop',
          usage: { inputTokens: 15, outputTokens: 10, totalTokens: 25 },
          message: { role: 'assistant', content: 'Serial done' },
        });

      cleanupClient();
      registerProvider('mock-serial', () => mockProvider);
      initializeClient(
        { apiKey: 'test-key', baseURL: 'https://test.example.com' },
        'mock-serial',
      );

      const result = await runAgent(agentWithMixedTools, 'Run both');

      expect(result.success).toBe(true);
      expect(result.toolCalls).toHaveLength(2);
      // Verify serial order: safe_read called first, then unsafe_write
      expect(callOrder).toEqual(['safe_read', 'unsafe_write']);
    });

    it('should preserve tool result order in session when executing in parallel', async () => {
      // Tool B finishes faster than Tool A, but results should be in original order
      const toolA = {
        name: 'tool_a',
        description: 'Tool A (slower)',
        parameters: { type: 'object', properties: { input: { type: 'string' } }, required: ['input'] },
        execute: jest.fn().mockImplementation(async () => {
          await new Promise(r => setTimeout(r, 80));
          return 'result_from_a';
        }),
      };
      const toolB = {
        name: 'tool_b',
        description: 'Tool B (faster)',
        parameters: { type: 'object', properties: { input: { type: 'string' } }, required: ['input'] },
        execute: jest.fn().mockImplementation(async () => {
          await new Promise(r => setTimeout(r, 10));
          return 'result_from_b';
        }),
      };

      const agent2: Agent = Object.freeze({
        name: 'OrderAgent',
        instructions: 'Use tools',
        model: 'gpt-5.4-pro',
        tools: [toolA, toolB],
      });

      let streamCallCount = 0;
      const mockProvider: LLMProvider = {
        name: 'mock-order',
        complete: jest.fn(),
        stream: jest.fn().mockImplementation(async function* () {
          streamCallCount++;
          if (streamCallCount === 1) {
            yield { type: 'tool_call_done' as const, toolCall: {
              id: 'call_a', type: 'function' as const,
              function: { name: 'tool_a', arguments: '{"input":"x"}' },
            }};
            yield { type: 'tool_call_done' as const, toolCall: {
              id: 'call_b', type: 'function' as const,
              function: { name: 'tool_b', arguments: '{"input":"y"}' },
            }};
            yield { type: 'done' as const, responseId: 'resp_1', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } };
          } else {
            yield { type: 'content_delta' as const, contentDelta: 'Final output' };
            yield { type: 'content_done' as const };
            yield { type: 'done' as const, responseId: 'resp_2', usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 } };
          }
        }),
      };

      cleanupClient();
      registerProvider('mock-order', () => mockProvider);
      initializeClient(
        { apiKey: 'test-key', baseURL: 'https://test.example.com' },
        'mock-order',
      );

      const events: any[] = [];
      const result = await runAgent(agent2, 'Run tools', {
        stream: true,
        onEvent: (event: any) => events.push(event),
      });

      expect(result.success).toBe(true);
      expect(result.toolCalls).toHaveLength(2);

      // Results must be in original call order (A before B) even though B finishes first
      expect(result.toolCalls[0].toolName).toBe('tool_a');
      expect(result.toolCalls[0].result).toBe('result_from_a');
      expect(result.toolCalls[1].toolName).toBe('tool_b');
      expect(result.toolCalls[1].result).toBe('result_from_b');

      // tool_result events should also be in order
      const toolResultEvents = events.filter((e: any) => e.type === AgentStreamEventType.tool_result);
      expect(toolResultEvents).toHaveLength(2);
      expect(toolResultEvents[0].data.toolName).toBe('tool_a');
      expect(toolResultEvents[1].data.toolName).toBe('tool_b');
    });

    it('should use serial execution for a single tool call (no parallel needed)', async () => {
      const singleTool = {
        name: 'single_tool',
        description: 'Single tool',
        parameters: { type: 'object', properties: { input: { type: 'string' } }, required: ['input'] },
        execute: jest.fn().mockResolvedValue('single_result'),
      };

      const agentSingle: Agent = Object.freeze({
        name: 'SingleAgent',
        instructions: 'Use tools',
        model: 'gpt-5.4-pro',
        tools: [singleTool],
      });

      const mockProvider = createMockProvider();
      (mockProvider.complete as jest.Mock)
        .mockResolvedValueOnce({
          id: 'resp_1',
          model: 'gpt-5.4-pro',
          content: '',
          toolCalls: [
            { id: 'call_1', type: 'function', function: { name: 'single_tool', arguments: '{"input":"x"}' } },
          ],
          finishReason: 'tool_calls',
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          message: { role: 'assistant', content: '' },
        })
        .mockResolvedValueOnce({
          id: 'resp_2',
          model: 'gpt-5.4-pro',
          content: 'Single done',
          toolCalls: [],
          finishReason: 'stop',
          usage: { inputTokens: 15, outputTokens: 10, totalTokens: 25 },
          message: { role: 'assistant', content: 'Single done' },
        });

      cleanupClient();
      registerProvider('mock-single', () => mockProvider);
      initializeClient(
        { apiKey: 'test-key', baseURL: 'https://test.example.com' },
        'mock-single',
      );

      const result = await runAgent(agentSingle, 'Do one thing');

      expect(result.success).toBe(true);
      expect(result.toolCalls).toHaveLength(1);
      expect(result.toolCalls[0].toolName).toBe('single_tool');
      expect(singleTool.execute).toHaveBeenCalledTimes(1);
    });

    it('should default supportsParallel to true for tools without the field', async () => {
      // Both tools omit supportsParallel -- should be treated as parallel-safe
      const toolNoField1 = {
        name: 'no_field_1',
        description: 'No field 1',
        parameters: { type: 'object', properties: { input: { type: 'string' } }, required: ['input'] },
        execute: jest.fn().mockImplementation(async () => {
          await new Promise(r => setTimeout(r, 50));
          return 'nf1';
        }),
      };
      const toolNoField2 = {
        name: 'no_field_2',
        description: 'No field 2',
        parameters: { type: 'object', properties: { input: { type: 'string' } }, required: ['input'] },
        execute: jest.fn().mockImplementation(async () => {
          await new Promise(r => setTimeout(r, 50));
          return 'nf2';
        }),
      };

      const agentDefault: Agent = Object.freeze({
        name: 'DefaultAgent',
        instructions: 'Use tools',
        model: 'gpt-5.4-pro',
        tools: [toolNoField1, toolNoField2],
      });

      const mockProvider = createMockProvider();
      (mockProvider.complete as jest.Mock)
        .mockResolvedValueOnce({
          id: 'resp_1',
          model: 'gpt-5.4-pro',
          content: '',
          toolCalls: [
            { id: 'call_1', type: 'function', function: { name: 'no_field_1', arguments: '{"input":"a"}' } },
            { id: 'call_2', type: 'function', function: { name: 'no_field_2', arguments: '{"input":"b"}' } },
          ],
          finishReason: 'tool_calls',
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          message: { role: 'assistant', content: '' },
        })
        .mockResolvedValueOnce({
          id: 'resp_2',
          model: 'gpt-5.4-pro',
          content: 'Default done',
          toolCalls: [],
          finishReason: 'stop',
          usage: { inputTokens: 15, outputTokens: 10, totalTokens: 25 },
          message: { role: 'assistant', content: 'Default done' },
        });

      cleanupClient();
      registerProvider('mock-default', () => mockProvider);
      initializeClient(
        { apiKey: 'test-key', baseURL: 'https://test.example.com' },
        'mock-default',
      );

      let activeCalls = 0;
      let observedParallel = false;
      toolNoField1.execute = jest.fn().mockImplementation(async () => {
        activeCalls += 1;
        if (activeCalls > 1) observedParallel = true;
        await new Promise(r => setTimeout(r, 50));
        activeCalls -= 1;
        return 'nf1';
      });
      toolNoField2.execute = jest.fn().mockImplementation(async () => {
        activeCalls += 1;
        if (activeCalls > 1) observedParallel = true;
        await new Promise(r => setTimeout(r, 50));
        activeCalls -= 1;
        return 'nf2';
      });

      const result = await runAgent(agentDefault, 'Run defaults');

      expect(result.success).toBe(true);
      expect(result.toolCalls).toHaveLength(2);
      expect(observedParallel).toBe(true);
    });
  });

  // =========================================================================
  // Feature 81: runId / turnIndex scope correlation
  // =========================================================================

  describe('Feature 81 scope correlation', () => {
    it('should set runId on emitter scope and clear it after run completes', async () => {
      const { CoreEventEmitter } = await import('../events');
      const emitter = new CoreEventEmitter();
      const envelopes: import('../events').CoreEventEnvelope[] = [];

      emitter.on((envelope) => {
        envelopes.push(envelope);
      });

      const result = await runAgent(mockAgent, 'Hello', {
        stream: true,
        onEvent: () => {},
        emitter,
      });

      expect(result.success).toBe(true);

      // Scope should be cleared after run
      const scopeAfter = emitter.getScope();
      expect(scopeAfter.runId).toBeUndefined();
      expect(scopeAfter.turnIndex).toBeUndefined();
    });
  });
});
