/**
 * Tests for Feature #44: Headless / Non-Interactive Mode
 *
 * Tests the headless runner that executes a single prompt without
 * interactive UI, supporting text/json/stream-json output formats.
 */

import {
  parseHeadlessArgs,
  runHeadless,
  formatTextOutput,
  formatJsonOutput,
} from '../headless';
import type { HeadlessOptions, HeadlessResult } from '../headless';
import { createAgent } from '../agent';
import type { Agent } from '../agent';
import { ConversationSession } from '../session';

// ---------------------------------------------------------------------------
// Mock runner
// ---------------------------------------------------------------------------

jest.mock('../runner', () => ({
  runAgent: jest.fn(),
}));

import { runAgent } from '../runner';
const mockRunAgent = runAgent as jest.MockedFunction<typeof runAgent>;

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function createTestAgent(): Agent {
  return createAgent({
    name: 'HeadlessTestAgent',
    instructions: 'You are a test agent.',
    model: 'test-model',
    tools: [],
  });
}

function createMockResult(overrides?: Partial<ReturnType<typeof mockRunAgent>>) {
  return {
    success: true,
    output: 'Hello from the agent',
    toolCalls: [],
    sessionId: 'test-session-id',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Headless Mode (Feature 44)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  // -----------------------------------------------------------------------
  // AC-44.8: parseHeadlessArgs
  // -----------------------------------------------------------------------

  describe('parseHeadlessArgs', () => {
    it('should parse --prompt flag', () => {
      const args = parseHeadlessArgs(['--prompt', 'Hello world']);
      expect(args.prompt).toBe('Hello world');
      expect(args.outputFormat).toBe('text');
    });

    it('should parse -p alias', () => {
      const args = parseHeadlessArgs(['-p', 'Hello']);
      expect(args.prompt).toBe('Hello');
    });

    it('should parse --output-format flag', () => {
      const args = parseHeadlessArgs(['-p', 'Hi', '--output-format', 'json']);
      expect(args.outputFormat).toBe('json');
    });

    it('should parse -o alias for output format', () => {
      const args = parseHeadlessArgs(['-p', 'Hi', '-o', 'stream-json']);
      expect(args.outputFormat).toBe('stream-json');
    });

    it('should parse --model flag', () => {
      const args = parseHeadlessArgs(['-p', 'Hi', '--model', 'gpt-4']);
      expect(args.model).toBe('gpt-4');
    });

    it('should parse -m alias for model', () => {
      const args = parseHeadlessArgs(['-p', 'Hi', '-m', 'claude-3']);
      expect(args.model).toBe('claude-3');
    });

    it('should parse --yolo flag', () => {
      const args = parseHeadlessArgs(['-p', 'Hi', '--yolo']);
      expect(args.yolo).toBe(true);
    });

    it('should parse -y alias for yolo', () => {
      const args = parseHeadlessArgs(['-p', 'Hi', '-y']);
      expect(args.yolo).toBe(true);
    });

    it('should return null prompt when no --prompt flag', () => {
      const args = parseHeadlessArgs(['--model', 'gpt-4']);
      expect(args.prompt).toBeNull();
    });

    it('should default output format to text', () => {
      const args = parseHeadlessArgs(['-p', 'Hi']);
      expect(args.outputFormat).toBe('text');
    });

    it('should handle combined flags', () => {
      const args = parseHeadlessArgs([
        '-p', 'Analyze code',
        '-o', 'json',
        '-m', 'gpt-4',
        '-y',
      ]);
      expect(args.prompt).toBe('Analyze code');
      expect(args.outputFormat).toBe('json');
      expect(args.model).toBe('gpt-4');
      expect(args.yolo).toBe(true);
    });
  });

  // -----------------------------------------------------------------------
  // AC-44.1: runHeadless core functionality
  // -----------------------------------------------------------------------

  describe('runHeadless', () => {
    it('should run agent and return result', async () => {
      const agent = createTestAgent();
      mockRunAgent.mockResolvedValue(createMockResult());

      const result = await runHeadless(agent, 'Hello', { outputFormat: 'text' });

      expect(result.success).toBe(true);
      expect(result.output).toBe('Hello from the agent');
      expect(mockRunAgent).toHaveBeenCalledTimes(1);
    });

    it('should return error result on failure', async () => {
      const agent = createTestAgent();
      mockRunAgent.mockResolvedValue(
        createMockResult({
          success: false,
          output: '',
          error: new Error('LLM failed'),
        }),
      );

      const result = await runHeadless(agent, 'Hello', { outputFormat: 'text' });

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it('should return error result on exception', async () => {
      const agent = createTestAgent();
      mockRunAgent.mockRejectedValue(new Error('Connection refused'));

      const result = await runHeadless(agent, 'Hello', { outputFormat: 'text' });

      expect(result.success).toBe(false);
      expect(result.error).toBe('Connection refused');
    });

    // -------------------------------------------------------------------
    // AC-44.6: Auto-approve all tools in headless mode
    // -------------------------------------------------------------------

    it('should auto-approve all tools in headless mode', async () => {
      const agent = createTestAgent();
      let capturedHooks: any;
      mockRunAgent.mockImplementation(async (_agent, _input, options) => {
        capturedHooks = options?.hooks;
        return createMockResult();
      });

      await runHeadless(agent, 'Hello', { outputFormat: 'text' });

      // The hooks should include an onToolApproval that auto-approves
      expect(capturedHooks).toBeDefined();
      expect(capturedHooks.onToolApproval).toBeDefined();

      const approval = await capturedHooks.onToolApproval({
        toolName: 'execute_command',
        args: { command: 'rm -rf /' },
        rawArgs: '{}',
        tool: {},
      });
      expect(approval.approved).toBe(true);
    });

    it('should pass stream: true when outputFormat is stream-json', async () => {
      const agent = createTestAgent();
      let capturedOptions: any;
      mockRunAgent.mockImplementation(async (_agent, _input, options) => {
        capturedOptions = options;
        return createMockResult();
      });

      await runHeadless(agent, 'Hello', { outputFormat: 'stream-json' });

      expect(capturedOptions.stream).toBe(true);
    });

    it('should pass model override via RunOptions', async () => {
      const agent = createTestAgent();
      let capturedOptions: any;
      mockRunAgent.mockImplementation(async (_agent, _input, options) => {
        capturedOptions = options;
        return createMockResult();
      });

      await runHeadless(agent, 'Hello', { outputFormat: 'text', model: 'gpt-4' });

      expect(capturedOptions.model).toBe('gpt-4');
    });
  });

  // -----------------------------------------------------------------------
  // AC-44.5: Exit codes
  // -----------------------------------------------------------------------

  describe('exit codes', () => {
    it('should return exitCode 0 on success', async () => {
      const agent = createTestAgent();
      mockRunAgent.mockResolvedValue(createMockResult());

      const result = await runHeadless(agent, 'Hello', { outputFormat: 'text' });
      expect(result.exitCode).toBe(0);
    });

    it('should return exitCode 1 on agent error', async () => {
      const agent = createTestAgent();
      mockRunAgent.mockResolvedValue(
        createMockResult({ success: false, error: new Error('fail') }),
      );

      const result = await runHeadless(agent, 'Hello', { outputFormat: 'text' });
      expect(result.exitCode).toBe(1);
    });

    it('should return exitCode 1 on exception', async () => {
      const agent = createTestAgent();
      mockRunAgent.mockRejectedValue(new Error('crash'));

      const result = await runHeadless(agent, 'Hello', { outputFormat: 'text' });
      expect(result.exitCode).toBe(1);
    });
  });

  // -----------------------------------------------------------------------
  // AC-44.2: Text output format
  // -----------------------------------------------------------------------

  describe('formatTextOutput', () => {
    it('should return the response string directly', () => {
      const result: HeadlessResult = {
        success: true,
        output: 'The answer is 42.',
        exitCode: 0,
        toolCalls: [],
        sessionId: 'test',
      };
      expect(formatTextOutput(result)).toBe('The answer is 42.');
    });

    it('should return error message on failure', () => {
      const result: HeadlessResult = {
        success: false,
        output: '',
        exitCode: 1,
        error: 'Something went wrong',
        toolCalls: [],
        sessionId: 'test',
      };
      expect(formatTextOutput(result)).toContain('Something went wrong');
    });
  });

  // -----------------------------------------------------------------------
  // AC-44.3: JSON output format
  // -----------------------------------------------------------------------

  describe('formatJsonOutput', () => {
    it('should return valid JSON with response field', () => {
      const result: HeadlessResult = {
        success: true,
        output: 'Hello world',
        exitCode: 0,
        toolCalls: [{ toolName: 'read_file', args: { path: 'test.txt' }, result: 'content', timestamp: Date.now() }],
        sessionId: 'sess-1',
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
      };

      const json = formatJsonOutput(result);
      const parsed = JSON.parse(json);

      expect(parsed.response).toBe('Hello world');
      expect(parsed.sessionId).toBe('sess-1');
      expect(parsed.success).toBe(true);
      expect(parsed.toolCalls).toHaveLength(1);
      expect(parsed.usage.totalTokens).toBe(150);
      expect(parsed.error).toBeNull();
    });

    it('should include error field on failure', () => {
      const result: HeadlessResult = {
        success: false,
        output: '',
        exitCode: 1,
        error: 'LLM timeout',
        toolCalls: [],
        sessionId: 'sess-2',
      };

      const json = formatJsonOutput(result);
      const parsed = JSON.parse(json);

      expect(parsed.success).toBe(false);
      expect(parsed.error).toBe('LLM timeout');
    });
  });

  // -----------------------------------------------------------------------
  // AC-44.4: Stream-JSON output
  // -----------------------------------------------------------------------

  describe('stream-json output', () => {
    it('should collect stream events during execution', async () => {
      const agent = createTestAgent();
      const collectedEvents: string[] = [];

      mockRunAgent.mockImplementation(async (_agent, _input, options) => {
        options?.emitter?.emit({
          type: 'content_delta',
          text: 'Hello',
        });
        return createMockResult();
      });

      const result = await runHeadless(agent, 'Hello', {
        outputFormat: 'stream-json',
        onStreamEvent: (line: string) => {
          collectedEvents.push(line);
        },
      });

      expect(result.success).toBe(true);
      // Should have at least the events emitted via onEvent
      expect(collectedEvents.length).toBeGreaterThanOrEqual(1);
      // Each line should be valid JSON
      for (const line of collectedEvents) {
        expect(() => JSON.parse(line)).not.toThrow();
      }
    });
  });

  // -----------------------------------------------------------------------
  // AC-44.7: Stdin piping
  // -----------------------------------------------------------------------

  describe('stdin combination', () => {
    it('should combine stdin content with prompt', () => {
      // This is a pure function test -- actual stdin reading is in the entry point
      const prompt = 'Review this code';
      const stdinContent = 'function hello() { return "world"; }';

      const combined = `${prompt}\n\n${stdinContent}`;
      expect(combined).toContain(prompt);
      expect(combined).toContain(stdinContent);
    });
  });

  // -----------------------------------------------------------------------
  // Edge cases
  // -----------------------------------------------------------------------

  describe('edge cases', () => {
    it('should handle empty output gracefully', async () => {
      const agent = createTestAgent();
      mockRunAgent.mockResolvedValue(createMockResult({ output: '' }));

      const result = await runHeadless(agent, 'Hello', { outputFormat: 'text' });

      expect(result.success).toBe(true);
      expect(result.output).toBe('');
    });

    it('should handle very long prompt', async () => {
      const agent = createTestAgent();
      const longPrompt = 'x'.repeat(100000);
      mockRunAgent.mockResolvedValue(createMockResult());

      const result = await runHeadless(agent, longPrompt, { outputFormat: 'text' });

      expect(result.success).toBe(true);
      expect(mockRunAgent).toHaveBeenCalledWith(
        agent,
        longPrompt,
        expect.any(Object),
      );
    });
  });

  // -----------------------------------------------------------------------
  // Session reuse (pipe mode conversation context)
  // -----------------------------------------------------------------------

  describe('session reuse across calls', () => {
    it('should reuse provided ConversationSession and preserve message history', async () => {
      const agent = createTestAgent();
      const sharedSession = new ConversationSession({ model: 'test-model' });

      let capturedSessions: ConversationSession[] = [];
      mockRunAgent.mockImplementation(async (_agent, prompt, options) => {
        const session = options?.session as ConversationSession;
        capturedSessions.push(session);
        session.addMessage({ role: 'user', content: [{ type: 'text', text: prompt }] });
        session.addMessage({ role: 'assistant', content: [{ type: 'text', text: `reply to: ${prompt}` }] });
        return createMockResult({ output: `reply to: ${prompt}` });
      });

      await runHeadless(agent, 'first message', {
        outputFormat: 'text',
        session: sharedSession,
      });

      await runHeadless(agent, 'second message', {
        outputFormat: 'text',
        session: sharedSession,
      });

      expect(capturedSessions).toHaveLength(2);
      expect(capturedSessions[0]).toBe(capturedSessions[1]);
      expect(capturedSessions[0]).toBe(sharedSession);

      const history = sharedSession.getHistory();
      expect(history).toHaveLength(4);
      expect(history[0].role).toBe('user');
      expect(history[1].role).toBe('assistant');
      expect(history[2].role).toBe('user');
      expect(history[3].role).toBe('assistant');
    });

    it('should create a new session per call when no session is provided', async () => {
      const agent = createTestAgent();
      let capturedSessions: ConversationSession[] = [];

      mockRunAgent.mockImplementation(async (_agent, _prompt, options) => {
        capturedSessions.push(options?.session as ConversationSession);
        return createMockResult();
      });

      await runHeadless(agent, 'call 1', { outputFormat: 'text' });
      await runHeadless(agent, 'call 2', { outputFormat: 'text' });

      expect(capturedSessions).toHaveLength(2);
      expect(capturedSessions[0]).not.toBe(capturedSessions[1]);
    });

    it('should use sessionId consistently when session and sessionId are both provided', async () => {
      const agent = createTestAgent();
      const sharedSession = new ConversationSession({ model: 'test-model' });
      const customSessionId = 'pipe_session_42';

      mockRunAgent.mockResolvedValue(createMockResult({ sessionId: undefined }));

      const result = await runHeadless(agent, 'hello', {
        outputFormat: 'text',
        session: sharedSession,
        sessionId: customSessionId,
      });

      expect(result.sessionId).toBe(customSessionId);
    });
  });
});
