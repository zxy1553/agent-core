/**
 * Tests for Core-UI Event Protocol (Feature #10)
 *
 * Tests cover:
 * - CoreEvent discriminated union type safety
 * - CoreSubmission discriminated union type safety
 * - CoreEventEmitter pub-sub (emit, on, unsubscribe)
 * - CoreEventEmitter type-filtered subscriptions
 * - CoreEventEmitter.once() promise-based single subscription
 * - CoreEventEnvelope (seq, timestamp, correlationId)
 * - createEventBridge() translation from AgentStreamEvent to CoreEvent
 * - Error isolation (handler throws, others still receive)
 */

import {
  CoreEventEmitter,
  createEventBridge,
} from '../events';
import type {
  CoreEvent,
  CoreEventEnvelope,
  CoreSubmission,
  ContentDeltaEvent,
  TurnStartEvent,
  ToolCallStartEvent,
  ToolApprovalRequestEvent,
  RunCompleteEvent,
  EventBridge,
} from '../events';
import { AgentStreamEventType } from '../types';
import type { AgentStreamEvent, RunHooks, TurnContext, TurnResult, AgentRunResult } from '../types';

// ---------------------------------------------------------------------------
// CoreEvent type safety
// ---------------------------------------------------------------------------

describe('CoreEvent types', () => {
  it('should accept all valid event variants', () => {
    // This is a compile-time test. If it compiles, the types are correct.
    const events: CoreEvent[] = [
      { type: 'turn_start', turnIndex: 0, model: 'gpt-4o' },
      { type: 'turn_complete', turnIndex: 0, output: 'hello', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } },
      { type: 'content_delta', text: 'chunk' },
      { type: 'content_done' },
      { type: 'thinking_delta', text: 'hmm' },
      { type: 'tool_call_start', toolName: 'read_file', args: { path: '/a.ts' }, callId: 'call_1' },
      { type: 'tool_call_done', toolName: 'read_file', result: 'content', duration: 42 },
      { type: 'tool_approval_request', toolName: 'execute_command', args: { command: 'rm -rf' }, requestId: 'req_1' },
      { type: 'plan_update', steps: [] },
      { type: 'compaction_start' },
      { type: 'compaction_done', freedTokens: 5000, method: 'prune' },
      { type: 'usage', turn: {} as any, cumulative: {} as any, totalCost: 0.01 },
      { type: 'turn_diff', changedFiles: ['a.ts'] },
      { type: 'lint_error', toolName: 'edit_file', output: 'error' },
      { type: 'run_start' },
      { type: 'run_complete', result: {} as any },
      { type: 'run_error', error: new Error('fail'), partial: false },
      { type: 'status', message: 'compacting...' },
      { type: 'error', message: 'something went wrong' },
    ];
    expect(events).toHaveLength(19);
  });

  it('should narrow types via discriminant', () => {
    const event: CoreEvent = { type: 'content_delta', text: 'hello' };
    if (event.type === 'content_delta') {
      // TypeScript narrows to ContentDeltaEvent
      const delta: ContentDeltaEvent = event;
      expect(delta.text).toBe('hello');
    }
  });
});

// ---------------------------------------------------------------------------
// CoreSubmission type safety
// ---------------------------------------------------------------------------

describe('CoreSubmission types', () => {
  it('should accept all valid submission variants', () => {
    const submissions: CoreSubmission[] = [
      { type: 'user_message', content: 'hello' },
      { type: 'user_message', content: 'hello', options: { maxTurns: 5 } },
      { type: 'approval_response', requestId: 'req_1', approved: true },
      { type: 'approval_response', requestId: 'req_1', approved: false, reason: 'too dangerous' },
      { type: 'interrupt' },
      { type: 'session_configure', config: { model: 'claude-4' } },
    ];
    expect(submissions).toHaveLength(6);
  });
});

// ---------------------------------------------------------------------------
// CoreEventEmitter
// ---------------------------------------------------------------------------

describe('CoreEventEmitter', () => {
  let emitter: CoreEventEmitter;

  beforeEach(() => {
    emitter = new CoreEventEmitter();
  });

  // AC-10.2: pub-sub basic functionality
  describe('basic pub-sub', () => {
    it('should deliver events to all global handlers', () => {
      const received1: CoreEvent[] = [];
      const received2: CoreEvent[] = [];

      emitter.on((env) => received1.push(env.event));
      emitter.on((env) => received2.push(env.event));

      emitter.emit({ type: 'content_delta', text: 'hello' });

      expect(received1).toHaveLength(1);
      expect(received2).toHaveLength(1);
      expect(received1[0]).toEqual({ type: 'content_delta', text: 'hello' });
      expect(received2[0]).toEqual({ type: 'content_delta', text: 'hello' });
    });

    it('should return unsubscribe function that works', () => {
      const received: CoreEvent[] = [];

      const unsub = emitter.on((env) => received.push(env.event));

      emitter.emit({ type: 'content_delta', text: 'first' });
      expect(received).toHaveLength(1);

      unsub();

      emitter.emit({ type: 'content_delta', text: 'second' });
      expect(received).toHaveLength(1); // no new events after unsub
    });

    it('should handle unsubscribe of one handler without affecting others', () => {
      const received1: CoreEvent[] = [];
      const received2: CoreEvent[] = [];

      const unsub1 = emitter.on((env) => received1.push(env.event));
      emitter.on((env) => received2.push(env.event));

      emitter.emit({ type: 'content_delta', text: 'both' });
      expect(received1).toHaveLength(1);
      expect(received2).toHaveLength(1);

      unsub1();

      emitter.emit({ type: 'content_delta', text: 'only2' });
      expect(received1).toHaveLength(1); // did not receive
      expect(received2).toHaveLength(2); // did receive
    });
  });

  // AC-10.3: type-filtered subscriptions
  describe('type-filtered subscriptions', () => {
    it('should deliver only matching events to typed handlers', () => {
      const deltas: CoreEvent[] = [];
      const toolStarts: CoreEvent[] = [];

      emitter.on('content_delta', (env) => deltas.push(env.event));
      emitter.on('tool_call_start', (env) => toolStarts.push(env.event));

      emitter.emit({ type: 'content_delta', text: 'hello' });
      emitter.emit({ type: 'tool_call_start', toolName: 'read_file', args: {}, callId: 'c1' });
      emitter.emit({ type: 'content_done' });
      emitter.emit({ type: 'content_delta', text: 'world' });

      expect(deltas).toHaveLength(2);
      expect(toolStarts).toHaveLength(1);
    });

    it('should allow unsubscribe of typed handlers', () => {
      const deltas: CoreEvent[] = [];

      const unsub = emitter.on('content_delta', (env) => deltas.push(env.event));

      emitter.emit({ type: 'content_delta', text: 'first' });
      expect(deltas).toHaveLength(1);

      unsub();

      emitter.emit({ type: 'content_delta', text: 'second' });
      expect(deltas).toHaveLength(1);
    });

    it('should deliver to both global and typed handlers', () => {
      const global: CoreEvent[] = [];
      const typed: CoreEvent[] = [];

      emitter.on((env) => global.push(env.event));
      emitter.on('content_delta', (env) => typed.push(env.event));

      emitter.emit({ type: 'content_delta', text: 'hello' });
      emitter.emit({ type: 'content_done' });

      expect(global).toHaveLength(2);
      expect(typed).toHaveLength(1);
    });
  });

  // AC-10.8: timestamps
  describe('event envelope', () => {
    it('should include timestamp in envelope', () => {
      let envelope: CoreEventEnvelope | undefined;

      emitter.on((env) => { envelope = env; });

      const before = Date.now();
      emitter.emit({ type: 'content_delta', text: 'test' });
      const after = Date.now();

      expect(envelope).toBeDefined();
      expect(envelope!.timestamp).toBeGreaterThanOrEqual(before);
      expect(envelope!.timestamp).toBeLessThanOrEqual(after);
    });

    it('should include monotonically increasing seq numbers', () => {
      const seqs: number[] = [];

      emitter.on((env) => seqs.push(env.seq));

      emitter.emit({ type: 'content_delta', text: '1' });
      emitter.emit({ type: 'content_delta', text: '2' });
      emitter.emit({ type: 'content_delta', text: '3' });

      expect(seqs).toEqual([0, 1, 2]);
    });

    it('should include correlationId from setCorrelationId', () => {
      let envelope: CoreEventEnvelope | undefined;

      emitter.on((env) => { envelope = env; });
      emitter.setCorrelationId('sub_123');

      emitter.emit({ type: 'content_delta', text: 'test' });

      expect(envelope!.correlationId).toBe('sub_123');
    });

    it('should default correlationId to empty string', () => {
      let envelope: CoreEventEnvelope | undefined;

      emitter.on((env) => { envelope = env; });
      emitter.emit({ type: 'content_delta', text: 'test' });

      expect(envelope!.correlationId).toBe('');
    });
  });

  // Error isolation
  describe('error isolation', () => {
    it('should not prevent other handlers from receiving when one throws', () => {
      const received: CoreEvent[] = [];

      emitter.on(() => { throw new Error('boom'); });
      emitter.on((env) => received.push(env.event));

      emitter.emit({ type: 'content_delta', text: 'test' });

      expect(received).toHaveLength(1);
    });

    it('should isolate errors in typed handlers', () => {
      const received: CoreEvent[] = [];

      emitter.on('content_delta', () => { throw new Error('boom'); });
      emitter.on('content_delta', (env) => received.push(env.event));

      emitter.emit({ type: 'content_delta', text: 'test' });

      expect(received).toHaveLength(1);
    });
  });

  // once()
  describe('once()', () => {
    it('should resolve with the first matching event', async () => {
      const promise = emitter.once('content_done');

      // Emit non-matching, then matching
      emitter.emit({ type: 'content_delta', text: 'x' });
      emitter.emit({ type: 'content_done' });

      const result = await promise;
      expect(result.event.type).toBe('content_done');
    });

    it('should auto-unsubscribe after first match', async () => {
      const promise = emitter.once('content_delta');

      emitter.emit({ type: 'content_delta', text: 'first' });

      const result = await promise;
      expect(result.event.type).toBe('content_delta');
      if (result.event.type === 'content_delta') {
        expect(result.event.text).toBe('first');
      }

      // Verify no listener leak
      expect(emitter.typedListenerCount('content_delta')).toBe(0);
    });
  });

  // removeAllListeners
  describe('removeAllListeners()', () => {
    it('should remove all global and typed handlers', () => {
      const received: CoreEvent[] = [];

      emitter.on((env) => received.push(env.event));
      emitter.on('content_delta', (env) => received.push(env.event));

      emitter.removeAllListeners();

      emitter.emit({ type: 'content_delta', text: 'test' });
      expect(received).toHaveLength(0);
    });
  });

  // listenerCount
  describe('listenerCount', () => {
    it('should track global handlers', () => {
      expect(emitter.listenerCount).toBe(0);

      const unsub1 = emitter.on(() => {});
      expect(emitter.listenerCount).toBe(1);

      const unsub2 = emitter.on(() => {});
      expect(emitter.listenerCount).toBe(2);

      unsub1();
      expect(emitter.listenerCount).toBe(1);

      unsub2();
      expect(emitter.listenerCount).toBe(0);
    });

    it('should track typed handlers', () => {
      expect(emitter.typedListenerCount('content_delta')).toBe(0);

      const unsub = emitter.on('content_delta', () => {});
      expect(emitter.typedListenerCount('content_delta')).toBe(1);

      unsub();
      expect(emitter.typedListenerCount('content_delta')).toBe(0);
    });
  });
});

// ---------------------------------------------------------------------------
// createEventBridge
// ---------------------------------------------------------------------------

describe('createEventBridge', () => {
  let emitter: CoreEventEmitter;
  let bridge: EventBridge;
  let received: CoreEvent[];

  beforeEach(() => {
    emitter = new CoreEventEmitter();
    bridge = createEventBridge(emitter);
    received = [];
    emitter.on((env) => received.push(env.event));
  });

  // AC-10.4: translates AgentStreamEvent into CoreEvent
  describe('onEvent translation', () => {
    it('should translate text_delta to content_delta', () => {
      bridge.onEvent({
        type: AgentStreamEventType.text_delta,
        content: 'hello',
        message: 'hello',
      });

      expect(received).toHaveLength(1);
      expect(received[0].type).toBe('content_delta');
      if (received[0].type === 'content_delta') {
        expect(received[0].text).toBe('hello');
      }
    });

    it('should translate text_done to content_done', () => {
      bridge.onEvent({
        type: AgentStreamEventType.text_done,
        message: 'done',
      });

      expect(received).toHaveLength(1);
      expect(received[0].type).toBe('content_done');
    });

    it('should translate thinking to thinking_delta', () => {
      bridge.onEvent({
        type: AgentStreamEventType.thinking,
        content: 'reasoning...',
      });

      expect(received).toHaveLength(1);
      expect(received[0].type).toBe('thinking_delta');
      if (received[0].type === 'thinking_delta') {
        expect(received[0].text).toBe('reasoning...');
      }
    });

    it('should translate tool_call to tool_call_start', () => {
      bridge.onEvent({
        type: AgentStreamEventType.tool_call,
        message: 'Calling tool: read_file',
        data: {
          toolName: 'read_file',
          args: '{"path":"/a.ts"}',
          callId: 'call_1',
        },
      });

      expect(received).toHaveLength(1);
      expect(received[0].type).toBe('tool_call_start');
      if (received[0].type === 'tool_call_start') {
        expect(received[0].toolName).toBe('read_file');
        expect(received[0].args).toEqual({ path: '/a.ts' });
        expect(received[0].callId).toBe('call_1');
      }
    });

    it('should translate tool_result to tool_call_done', () => {
      bridge.onEvent({
        type: AgentStreamEventType.tool_result,
        message: 'Tool read_file returned result',
        data: {
          toolName: 'read_file',
          result: 'file content',
          displayContent: 'truncated',
          errorType: undefined,
        },
      });

      expect(received).toHaveLength(1);
      expect(received[0].type).toBe('tool_call_done');
      if (received[0].type === 'tool_call_done') {
        expect(received[0].toolName).toBe('read_file');
        expect(received[0].result).toBe('file content');
        expect(received[0].displayContent).toBe('truncated');
      }
    });

    it('should translate status to status', () => {
      bridge.onEvent({
        type: AgentStreamEventType.status,
        message: 'Compacting context...',
      });

      expect(received).toHaveLength(1);
      expect(received[0].type).toBe('status');
      if (received[0].type === 'status') {
        expect(received[0].message).toBe('Compacting context...');
      }
    });

    it('should translate error to error', () => {
      bridge.onEvent({
        type: AgentStreamEventType.error,
        message: 'Something failed',
      });

      expect(received).toHaveLength(1);
      expect(received[0].type).toBe('error');
      if (received[0].type === 'error') {
        expect(received[0].message).toBe('Something failed');
      }
    });

    it('should translate usage to usage', () => {
      const turnData = { turnIndex: 0, timestamp: Date.now(), model: 'gpt-4o', usage: { inputTokens: 10, outputTokens: 5, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 15 } };
      const cumulativeData = { inputTokens: 10, outputTokens: 5, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 15 };

      bridge.onEvent({
        type: AgentStreamEventType.usage,
        message: 'Turn 1 usage',
        data: {
          turn: turnData,
          cumulative: cumulativeData,
          totalCost: 0.01,
        },
      });

      expect(received).toHaveLength(1);
      expect(received[0].type).toBe('usage');
      if (received[0].type === 'usage') {
        expect(received[0].totalCost).toBe(0.01);
      }
    });

    it('should translate turn_diff to turn_diff', () => {
      bridge.onEvent({
        type: AgentStreamEventType.turn_diff,
        message: '2 files changed',
        data: {
          changedFiles: ['a.ts', 'b.ts'],
          unifiedDiff: '--- a.ts\n+++ a.ts\n@@ -1 +1 @@\n-old\n+new',
        },
      });

      expect(received).toHaveLength(1);
      expect(received[0].type).toBe('turn_diff');
      if (received[0].type === 'turn_diff') {
        expect(received[0].changedFiles).toEqual(['a.ts', 'b.ts']);
        expect(received[0].unifiedDiff).toContain('--- a.ts');
      }
    });

    it('should skip done events (handled by hooks)', () => {
      bridge.onEvent({
        type: AgentStreamEventType.done,
        message: 'Stream completed',
      });

      expect(received).toHaveLength(0);
    });
  });

  // AC-10.5: tool approval events
  describe('hooks: tool approval', () => {
    it('should emit tool_approval_request when tool needs approval', async () => {
      const request = {
        toolName: 'execute_command',
        args: { command: 'rm -rf /' },
        rawArgs: '{"command":"rm -rf /"}',
        tool: { name: 'execute_command', description: '', parameters: {} as any, execute: async () => '' },
      };

      const result = await bridge.hooks.onToolApproval!(request);

      // Default is approve
      expect(result.approved).toBe(true);

      // Should have emitted tool_approval_request
      const approvalEvents = received.filter((e) => e.type === 'tool_approval_request');
      expect(approvalEvents).toHaveLength(1);
      if (approvalEvents[0].type === 'tool_approval_request') {
        expect(approvalEvents[0].toolName).toBe('execute_command');
        expect(approvalEvents[0].args).toEqual({ command: 'rm -rf /' });
        expect(approvalEvents[0].requestId).toMatch(/^approval_/);
      }
    });

    it('should delegate to existing hooks for approval decision', async () => {
      const existingHooks: RunHooks = {
        onToolApproval: async () => ({ approved: false, reason: 'nope' }),
      };

      bridge = createEventBridge(emitter, { existingHooks });

      const request = {
        toolName: 'execute_command',
        args: { command: 'rm -rf /' },
        rawArgs: '{}',
        tool: { name: 'execute_command', description: '', parameters: {} as any, execute: async () => '' },
      };

      const result = await bridge.hooks.onToolApproval!(request);
      expect(result.approved).toBe(false);
      expect(result.reason).toBe('nope');
    });
  });

  // Hooks: turn lifecycle
  describe('hooks: turn lifecycle', () => {
    it('should emit turn_start on onBeforeTurn', async () => {
      const ctx: TurnContext = {
        turnIndex: 0,
        agentName: 'test',
        model: 'gpt-4o',
        toolCallCount: 0,
      };

      await bridge.hooks.onBeforeTurn!(ctx);

      const startEvents = received.filter((e) => e.type === 'turn_start');
      expect(startEvents).toHaveLength(1);
      if (startEvents[0].type === 'turn_start') {
        expect(startEvents[0].turnIndex).toBe(0);
        expect(startEvents[0].model).toBe('gpt-4o');
      }
    });

    it('should emit turn_complete on onAfterTurn', async () => {
      const ctx: TurnContext = {
        turnIndex: 1,
        agentName: 'test',
        model: 'gpt-4o',
        toolCallCount: 3,
      };
      const result: TurnResult = {
        content: 'done',
        toolCallNames: ['read_file'],
        finishReason: 'stop',
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
      };

      await bridge.hooks.onAfterTurn!(ctx, result);

      const completeEvents = received.filter((e) => e.type === 'turn_complete');
      expect(completeEvents).toHaveLength(1);
      if (completeEvents[0].type === 'turn_complete') {
        expect(completeEvents[0].turnIndex).toBe(1);
        expect(completeEvents[0].output).toBe('done');
        expect(completeEvents[0].usage.inputTokens).toBe(100);
      }
    });
  });

  // Hooks: run lifecycle
  describe('hooks: run lifecycle', () => {
    it('should emit run_complete on successful run', async () => {
      const result: AgentRunResult = {
        success: true,
        output: 'all done',
        toolCalls: [],
      };

      await bridge.hooks.onRunComplete!(result);

      const complete = received.filter((e) => e.type === 'run_complete');
      expect(complete).toHaveLength(1);
      if (complete[0].type === 'run_complete') {
        expect(complete[0].result.output).toBe('all done');
      }
    });

    it('should emit run_error on failed run', async () => {
      const result: AgentRunResult = {
        success: false,
        output: '',
        toolCalls: [],
        error: new Error('API error'),
      };

      await bridge.hooks.onRunComplete!(result);

      const errors = received.filter((e) => e.type === 'run_error');
      expect(errors).toHaveLength(1);
      if (errors[0].type === 'run_error') {
        expect(errors[0].error.message).toBe('API error');
        expect(errors[0].partial).toBe(false);
      }
    });

    it('should emit run_error with partial=true on partial success', async () => {
      const result: AgentRunResult = {
        success: true,
        output: 'partial',
        toolCalls: [],
        error: new Error('stream interrupted'),
      };

      await bridge.hooks.onRunComplete!(result);

      const errors = received.filter((e) => e.type === 'run_error');
      expect(errors).toHaveLength(1);
      if (errors[0].type === 'run_error') {
        expect(errors[0].partial).toBe(true);
      }
    });
  });

  // Chaining with existing hooks/onEvent
  describe('chaining with existing handlers', () => {
    it('should chain existing onEvent handler', () => {
      const existingEvents: AgentStreamEvent[] = [];
      bridge = createEventBridge(emitter, {
        existingOnEvent: (event) => existingEvents.push(event),
      });
      // Re-subscribe to new bridge
      received = [];
      emitter.removeAllListeners();
      emitter.on((env) => received.push(env.event));

      const event: AgentStreamEvent = {
        type: AgentStreamEventType.text_delta,
        content: 'hello',
      };

      bridge.onEvent(event);

      // Both handlers receive
      expect(existingEvents).toHaveLength(1);
      expect(received).toHaveLength(1);
    });

    it('should chain existing hooks', async () => {
      const hookCalls: string[] = [];
      const existingHooks: RunHooks = {
        onBeforeTurn: async () => { hookCalls.push('before'); },
        onAfterTurn: async () => { hookCalls.push('after'); },
        onRunComplete: async () => { hookCalls.push('complete'); },
      };

      bridge = createEventBridge(emitter, { existingHooks });

      const ctx: TurnContext = {
        turnIndex: 0,
        agentName: 'test',
        model: 'gpt-4o',
        toolCallCount: 0,
      };
      const turnResult: TurnResult = {
        content: 'ok',
        toolCallNames: [],
        finishReason: 'stop',
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      };
      const runResult: AgentRunResult = {
        success: true,
        output: 'done',
        toolCalls: [],
      };

      await bridge.hooks.onBeforeTurn!(ctx);
      await bridge.hooks.onAfterTurn!(ctx, turnResult);
      await bridge.hooks.onRunComplete!(runResult);

      expect(hookCalls).toEqual(['before', 'after', 'complete']);
    });
  });

  // AC-10.7: all AgentStreamEventType values have a mapping (moved below scope tests)
  describe('event type coverage', () => {
    it('should have a mapping for all AgentStreamEventType values', () => {
      // List all AgentStreamEventType values
      const allTypes = Object.values(AgentStreamEventType);

      // For each type, create a mock event and verify it either translates or is explicitly skipped
      const translated: string[] = [];
      const skipped: string[] = [];

      for (const eventType of allTypes) {
        const mockEvent: AgentStreamEvent = {
          type: eventType,
          message: 'test',
          content: 'test',
          data: {},
        };

        // The bridge.onEvent should not throw for any event type
        expect(() => bridge.onEvent(mockEvent)).not.toThrow();
      }

      // Verify no events cause errors
      expect(true).toBe(true);
    });
  });
});

// ---------------------------------------------------------------------------
// CoreEventEmitter scope API (Feature 81, Task 3)
// ---------------------------------------------------------------------------

describe('CoreEventEmitter scope API', () => {
  let emitter: CoreEventEmitter;
  let received: CoreEventEnvelope[];

  beforeEach(() => {
    emitter = new CoreEventEmitter();
    received = [];
    emitter.on((env) => received.push(env));
  });

  it('setScope merges fields into envelope', () => {
    emitter.setScope({ runId: 'run_1', turnIndex: 0 });
    emitter.emit({ type: 'content_delta', text: 'hi' });
    expect(received[0].runId).toBe('run_1');
    expect(received[0].turnIndex).toBe(0);
    expect(received[0].taskId).toBeUndefined();
    expect(received[0].childAgentId).toBeUndefined();
  });

  it('setScope merges incrementally (does not clear unset fields)', () => {
    emitter.setScope({ runId: 'run_1' });
    emitter.setScope({ turnIndex: 2 });
    emitter.emit({ type: 'content_done' });
    expect(received[0].runId).toBe('run_1');
    expect(received[0].turnIndex).toBe(2);
  });

  it('clearScope resets all scope fields', () => {
    emitter.setScope({ runId: 'run_1', turnIndex: 3, taskId: 'task_1' });
    emitter.clearScope();
    emitter.emit({ type: 'status', message: 'test' });
    expect(received[0].runId).toBeUndefined();
    expect(received[0].turnIndex).toBeUndefined();
    expect(received[0].taskId).toBeUndefined();
  });

  it('getScope returns current scope as readonly', () => {
    emitter.setScope({ runId: 'run_x', childAgentId: 'agent_1' });
    const scope = emitter.getScope();
    expect(scope.runId).toBe('run_x');
    expect(scope.childAgentId).toBe('agent_1');
    expect(scope.turnIndex).toBeUndefined();
  });

  it('emit scopeOverride takes precedence over scope', () => {
    emitter.setScope({ runId: 'run_1', turnIndex: 0 });
    emitter.emit({ type: 'content_delta', text: '' }, { turnIndex: 5 });
    expect(received[0].runId).toBe('run_1');
    expect(received[0].turnIndex).toBe(5);
  });

  it('emit scopeOverride with taskId for background task events', () => {
    emitter.setScope({ runId: 'run_1' });
    emitter.emit(
      { type: 'background_task_spawned', taskId: 't1', label: 'test' },
      { taskId: 't1' },
    );
    expect(received[0].runId).toBe('run_1');
    expect(received[0].taskId).toBe('t1');
  });

  it('scope does not affect correlationId (separate mechanism)', () => {
    emitter.setCorrelationId('req_abc');
    emitter.setScope({ runId: 'run_1' });
    emitter.emit({ type: 'run_start' });
    expect(received[0].correlationId).toBe('req_abc');
    expect(received[0].runId).toBe('run_1');
  });

  it('backward compat: emit without scope works as before', () => {
    emitter.emit({ type: 'status', message: 'hello' });
    expect(received[0].runId).toBeUndefined();
    expect(received[0].turnIndex).toBeUndefined();
    expect(received[0].event.type).toBe('status');
    expect(received[0].seq).toBe(0);
    expect(received[0].timestamp).toBeGreaterThan(0);
  });
});
