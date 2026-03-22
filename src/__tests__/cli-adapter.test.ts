/**
 * Tests for Feature #11: CLI Adapter Rewrite
 *
 * Tests the new CoreEvent-driven CLI REPL adapter.
 */
import { CLIAdapter, CLIAdapterOptions } from '../adapters/cli';
import { CoreEventEmitter, CoreEvent, CoreEventEnvelope } from '../events';
import type { Agent } from '../agent';
import type { AgentRunResult } from '../types';
import { ConversationSession } from '../session';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Captured output lines from the mock writer. */
interface MockWriter {
  chunks: string[];
  write(data: string): boolean;
  clear(): void;
  output(): string;
}

function createMockWriter(): MockWriter {
  const chunks: string[] = [];
  return {
    chunks,
    write(data: string): boolean {
      chunks.push(data);
      return true;
    },
    clear(): void {
      chunks.length = 0;
    },
    output(): string {
      return chunks.join('');
    },
  };
}

/** Create a minimal mock Agent. */
function createMockAgent(overrides?: Partial<Agent>): Agent {
  return Object.freeze({
    name: 'test-agent',
    instructions: 'You are a test agent.',
    model: 'test-model',
    tools: [],
    ...overrides,
  }) as Agent;
}

/** Create a mock run function that resolves with a given result. */
function createMockRunFn(result?: Partial<AgentRunResult>): jest.Mock {
  return jest.fn().mockResolvedValue({
    success: true,
    output: 'test output',
    toolCalls: [],
    ...result,
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('CLIAdapter (Feature #11)', () => {
  let agent: Agent;
  let stdout: MockWriter;
  let stderr: MockWriter;

  beforeEach(() => {
    agent = createMockAgent();
    stdout = createMockWriter();
    stderr = createMockWriter();
  });

  // =========================================================================
  // Construction and basic lifecycle
  // =========================================================================

  describe('construction', () => {
    it('should create with default options', () => {
      const adapter = new CLIAdapter(agent);
      expect(adapter.type).toBe('cli');
      expect(adapter.isRunning()).toBe(false);
    });

    it('should accept custom options', () => {
      const adapter = new CLIAdapter(agent, {
        prompt: '>> ',
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      expect(adapter.type).toBe('cli');
    });

    it('should own a CoreEventEmitter', () => {
      const adapter = new CLIAdapter(agent);
      expect(adapter.emitter).toBeInstanceOf(CoreEventEmitter);
    });
  });

  // =========================================================================
  // AC-11.1: CoreEvent rendering
  // =========================================================================

  describe('AC-11.1: event rendering', () => {
    it('should render status events to stdout', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      adapter.emitter.emit({ type: 'status', message: 'Initializing...' });
      expect(stdout.output()).toContain('Initializing...');
    });

    it('should render run_complete events', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      adapter.emitter.emit({
        type: 'run_complete',
        result: { success: true, output: 'done', toolCalls: [] },
      });
      // Should not crash; completion is handled
    });
  });

  // =========================================================================
  // AC-11.2: Streaming content_delta
  // =========================================================================

  describe('AC-11.2: streaming content', () => {
    it('should write content_delta text directly to stdout', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      adapter.emitter.emit({ type: 'content_delta', text: 'Hello' });
      adapter.emitter.emit({ type: 'content_delta', text: ' world' });
      expect(stdout.output()).toContain('Hello');
      expect(stdout.output()).toContain(' world');
    });

    it('should add newline on content_done', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      adapter.emitter.emit({ type: 'content_delta', text: 'Hello' });
      adapter.emitter.emit({ type: 'content_done' });
      expect(stdout.output()).toContain('\n');
    });
  });

  // =========================================================================
  // AC-11.3: Tool progress
  // =========================================================================

  describe('AC-11.3: tool progress', () => {
    it('should show tool start indicator', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      adapter.emitter.emit({
        type: 'tool_call_start',
        toolName: 'read_file',
        args: { path: '/tmp/test.txt' },
        callId: 'call_1',
      });
      expect(stdout.output()).toContain('read_file');
    });

    it('should show tool done with duration', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      adapter.emitter.emit({
        type: 'tool_call_done',
        toolName: 'read_file',
        result: 'file content...',
        duration: 1234,
      });
      const out = stdout.output();
      expect(out).toContain('read_file');
      expect(out).toContain('1.2');
    });
  });

  // =========================================================================
  // AC-11.4: Slash commands
  // =========================================================================

  describe('AC-11.4: slash commands', () => {
    it('should parse /help command', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      const result = adapter.handleSlashCommand('/help');
      expect(result).toBe(true);
      expect(stdout.output()).toContain('/help');
      expect(stdout.output()).toContain('/new');
    });

    it('should parse /new command and reset session', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      const result = adapter.handleSlashCommand('/new');
      expect(result).toBe(true);
      expect(stdout.output()).toContain('new session');
    });

    it('should parse /exit command', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      const result = adapter.handleSlashCommand('/exit');
      expect(result).toBe('exit');
    });

    it('should parse /sessions command', async () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      const result = adapter.handleSlashCommand('/sessions');
      expect(result).toBe(true);
    });

    it('should parse /model command', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      const result = adapter.handleSlashCommand('/model');
      expect(result).toBe(true);
      expect(stdout.output()).toContain('model');
    });

    it('should parse /compact command', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      const result = adapter.handleSlashCommand('/compact');
      expect(result).toBe(true);
    });

    it('should return false for non-slash input', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      const result = adapter.handleSlashCommand('hello world');
      expect(result).toBe(false);
    });

    it('should return false for unknown slash command', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      const result = adapter.handleSlashCommand('/unknown');
      expect(result).toBe(false);
      expect(stdout.output()).toContain('Unknown command');
    });
  });

  // =========================================================================
  // AC-11.5: Ctrl+C handling
  // =========================================================================

  describe('AC-11.5: Ctrl+C handling', () => {
    it('should track interrupt state', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      // Initially not interrupted
      expect(adapter.isInterrupted).toBe(false);
    });

    it('should set interrupted flag on handleInterrupt during active run', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      // Simulate active run
      (adapter as any)._isRunningTurn = true;
      adapter.handleInterrupt();
      expect(adapter.isInterrupted).toBe(true);
    });

    it('should return exit signal on double interrupt at idle', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      // First interrupt at idle
      const first = adapter.handleInterrupt();
      expect(first).toBe('warn');
      // Second immediately
      const second = adapter.handleInterrupt();
      expect(second).toBe('exit');
    });
  });

  // =========================================================================
  // AC-11.6: Tool approval
  // =========================================================================

  describe('AC-11.6: tool approval', () => {
    it('should render tool approval request event', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      adapter.emitter.emit({
        type: 'tool_approval_request',
        toolName: 'execute_command',
        args: { command: 'rm -rf /tmp/test' },
        requestId: 'req_1',
      });
      const out = stdout.output();
      expect(out).toContain('execute_command');
      expect(out).toContain('Approval required');
    });
  });

  // =========================================================================
  // AC-11.8: Thinking delta
  // =========================================================================

  describe('AC-11.8: thinking delta rendering', () => {
    it('should render thinking_delta with visual distinction', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      adapter.emitter.emit({ type: 'thinking_delta', text: 'Let me think...' });
      const out = stdout.output();
      // Should contain the thinking text with some visual prefix/styling
      expect(out).toContain('Let me think...');
    });
  });

  // =========================================================================
  // AC-11.9: Error events
  // =========================================================================

  describe('AC-11.9: error rendering', () => {
    it('should render error events to stderr', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      adapter.emitter.emit({ type: 'error', message: 'Something went wrong' });
      expect(stderr.output()).toContain('Something went wrong');
    });

    it('should render run_error events to stderr', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      adapter.emitter.emit({
        type: 'run_error',
        error: new Error('Run failed'),
        partial: false,
      });
      expect(stderr.output()).toContain('Run failed');
    });
  });

  // =========================================================================
  // AC-11.10: Usage events
  // =========================================================================

  describe('AC-11.10: usage rendering', () => {
    it('should render usage event with token counts', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      adapter.emitter.emit({
        type: 'usage',
        turn: {
          turnIndex: 0,
          model: 'test-model',
          timestamp: Date.now(),
          usage: {
            inputTokens: 100,
            outputTokens: 50,
            totalTokens: 150,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            reasoningTokens: 0,
          },
          cost: 0.01,
        },
        cumulative: {
          inputTokens: 100,
          outputTokens: 50,
          totalTokens: 150,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
        },
        totalCost: 0.01,
      });
      const out = stdout.output();
      expect(out).toContain('150');
    });

    it('should render compaction events', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      adapter.emitter.emit({ type: 'compaction_start' });
      expect(stdout.output()).toContain('compact');

      stdout.clear();
      adapter.emitter.emit({
        type: 'compaction_done',
        freedTokens: 5000,
        method: 'prune',
      });
      expect(stdout.output()).toContain('5000');
    });
  });

  // =========================================================================
  // Plan update events
  // =========================================================================

  describe('plan update rendering', () => {
    it('should render plan_update event', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      adapter.emitter.emit({
        type: 'plan_update',
        steps: [
          { id: '1', title: 'Read file', status: 'completed' },
          { id: '2', title: 'Edit file', status: 'in_progress' },
          { id: '3', title: 'Run tests', status: 'pending' },
        ],
      });
      const out = stdout.output();
      expect(out).toContain('Read file');
      expect(out).toContain('Edit file');
      expect(out).toContain('Run tests');
    });
  });

  // =========================================================================
  // Turn lifecycle events
  // =========================================================================

  describe('turn lifecycle rendering', () => {
    it('should render turn_start event', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      adapter.emitter.emit({
        type: 'turn_start',
        turnIndex: 0,
        model: 'test-model',
      });
      // turn_start may not produce visible output in minimal mode
      // but should not throw
    });

    it('should render turn_complete event with output', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      adapter.emitter.emit({
        type: 'turn_complete',
        turnIndex: 0,
        output: 'Turn result text',
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
      });
      // Should not crash
    });
  });

  // =========================================================================
  // Lint error events
  // =========================================================================

  describe('lint error rendering', () => {
    it('should render lint_error event', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      adapter.emitter.emit({
        type: 'lint_error',
        toolName: 'edit_file',
        output: 'error TS2345: Argument of type...',
      });
      const out = stderr.output();
      expect(out).toContain('lint');
    });
  });

  // =========================================================================
  // Turn diff events
  // =========================================================================

  describe('turn diff rendering', () => {
    it('should render turn_diff event with changed files', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      adapter.emitter.emit({
        type: 'turn_diff',
        changedFiles: ['src/foo.ts', 'src/bar.ts'],
      });
      const out = stdout.output();
      expect(out).toContain('src/foo.ts');
      expect(out).toContain('src/bar.ts');
    });
  });

  // =========================================================================
  // Prompt formatting
  // =========================================================================

  describe('prompt formatting', () => {
    it('should format prompt with model display', () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      const prompt = adapter.getPromptString();
      expect(prompt).toContain('You');
    });
  });

  // =========================================================================
  // Event subscription cleanup
  // =========================================================================

  describe('cleanup', () => {
    it('should remove all listeners on destroy', async () => {
      const adapter = new CLIAdapter(agent, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
      });
      await adapter.destroy();
      // After destroy, emitter should have no listeners
      expect(adapter.emitter.listenerCount).toBe(0);
    });
  });

  // =========================================================================
  // createCLIAdapter factory
  // =========================================================================

  describe('createCLIAdapter factory', () => {
    it('should be importable', async () => {
      const { createCLIAdapter } = await import('../adapters/cli');
      expect(typeof createCLIAdapter).toBe('function');
    });

    it('should create an adapter instance', async () => {
      const { createCLIAdapter } = await import('../adapters/cli');
      const adapter = createCLIAdapter(agent);
      expect(adapter).toBeInstanceOf(CLIAdapter);
    });
  });
});
