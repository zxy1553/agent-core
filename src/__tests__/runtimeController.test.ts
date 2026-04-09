import { RuntimeController } from '../runtimeController';
import type { RuntimeControllerOptions } from '../runtimeController';
import { CoreEventEmitter } from '../events';
import type { CoreEventEnvelope } from '../events';
import { ConversationSession } from '../session';
import { ApprovalController } from '../approvalController';
import { ContextRuntime } from '../contextRuntime';
import type { ContextRuntimeConfig } from '../contextRuntime';
import type { AgentRunResult, RunOptions } from '../types';

// Also verify the legacy re-export still works
import { SharedRuntimeController } from '../runtimeController';

function createTestSession(): ConversationSession {
  return new ConversationSession({ model: 'test-model' });
}

function createTestContextRuntime(): ContextRuntime {
  const config: ContextRuntimeConfig = {
    contextWindow: 128000,
    reservedOutputTokens: 4096,
    warningRatio: 0.7,
    compactRatio: 0.85,
    compactionTargetRatio: 0.5,
    blockingRatio: 0.95,
    pruneKeepTokens: 40000,
    keepRecentCount: 4,
    circuitBreakerThreshold: 3,
  };
  return new ContextRuntime(config);
}

function createTestOptions(
  overrides?: Partial<RuntimeControllerOptions>,
): RuntimeControllerOptions {
  const emitter = new CoreEventEmitter();
  return {
    session: createTestSession(),
    emitter,
    contextRuntime: createTestContextRuntime(),
    approvalController: new ApprovalController({ emitter }),
    runAgent: jest.fn<Promise<AgentRunResult>, [string, Partial<RunOptions>?]>()
      .mockResolvedValue({ success: true, output: 'done', toolCalls: [] }),
    requestIdFactory: () => 'req_fixed',
    ...overrides,
  };
}

describe('RuntimeController', () => {
  it('accepts user_message when idle and starts a run', async () => {
    const opts = createTestOptions();
    const controller = new RuntimeController(opts);

    const result = await controller.submit({
      type: 'user_message',
      content: 'hello',
    });

    expect(result.accepted).toBe(true);
    expect(result.requestId).toBe('req_fixed');
    expect(result.sessionId).toBe(controller.session.id);

    // Wait for run to complete
    await new Promise((r) => setTimeout(r, 50));

    expect(opts.runAgent).toHaveBeenCalledWith(
      'hello',
      expect.objectContaining({
        session: controller.session,
        stream: true,
      }),
    );

    expect(controller.isRunning()).toBe(false);
    await controller.destroy();
  });

  it('rejects user_message when a run is active', async () => {
    // runAgent that never resolves until aborted
    const runAgent = jest.fn(
      (_input: string, options?: Partial<RunOptions>) =>
        new Promise<AgentRunResult>((resolve) => {
          options?.signal?.addEventListener('abort', () => {
            resolve({ success: false, output: '', toolCalls: [], error: new Error('aborted') });
          }, { once: true });
        }),
    );

    const opts = createTestOptions({ runAgent });
    const controller = new RuntimeController(opts);

    await controller.submit({ type: 'user_message', content: 'first' });
    // Give time for startRun to be called
    await new Promise((r) => setTimeout(r, 10));

    expect(controller.isRunning()).toBe(true);

    const second = await controller.submit({
      type: 'user_message',
      content: 'second',
    });

    expect(second.accepted).toBe(false);
    expect(second.note).toBe('A run is already active');

    await controller.destroy();
  });

  it('handles interrupt submission', async () => {
    const runAgent = jest.fn(
      (_input: string, options?: Partial<RunOptions>) =>
        new Promise<AgentRunResult>((resolve) => {
          options?.signal?.addEventListener('abort', () => {
            resolve({ success: false, output: '', toolCalls: [], error: new Error('aborted') });
          }, { once: true });
        }),
    );

    const opts = createTestOptions({ runAgent });
    const controller = new RuntimeController(opts);

    await controller.submit({ type: 'user_message', content: 'long task' });
    await new Promise((r) => setTimeout(r, 10));

    expect(controller.isRunning()).toBe(true);

    const interrupt = await controller.submit({ type: 'interrupt' });
    expect(interrupt.accepted).toBe(true);

    expect(controller.isRunning()).toBe(false);

    // Event buffer should contain the interrupt status message
    const events = controller.getEventsSince(-1);
    expect(events.some((e) => e.event.type === 'status' && (e.event as { message: string }).message === 'Run interrupted by user')).toBe(true);

    await controller.destroy();
  });

  it('returns false for interrupt when no run is active', async () => {
    const opts = createTestOptions();
    const controller = new RuntimeController(opts);

    const result = await controller.submit({ type: 'interrupt' });
    expect(result.accepted).toBe(false);
    expect(result.note).toBe('No active run');

    await controller.destroy();
  });

  it('subscribes to events and receives them', async () => {
    const opts = createTestOptions();
    const controller = new RuntimeController(opts);
    const received: CoreEventEnvelope[] = [];

    const unsub = controller.subscribe((event) => {
      received.push(event);
    });

    await controller.submit({ type: 'user_message', content: 'test' });
    await new Promise((r) => setTimeout(r, 50));

    expect(received.length).toBeGreaterThanOrEqual(1);
    expect(received.some((e) => e.event.type === 'run_start')).toBe(true);

    unsub();
    await controller.destroy();
  });

  it('isRunning() returns accurate state', async () => {
    const opts = createTestOptions();
    const controller = new RuntimeController(opts);

    expect(controller.isRunning()).toBe(false);

    // Use a slow runAgent to test isRunning during execution
    let resolveRun: ((result: AgentRunResult) => void) | undefined;
    (opts.runAgent as jest.Mock).mockImplementation(
      () => new Promise<AgentRunResult>((resolve) => { resolveRun = resolve; }),
    );

    await controller.submit({ type: 'user_message', content: 'test' });
    await new Promise((r) => setTimeout(r, 10));

    expect(controller.isRunning()).toBe(true);

    resolveRun!({ success: true, output: 'ok', toolCalls: [] });
    await new Promise((r) => setTimeout(r, 10));

    expect(controller.isRunning()).toBe(false);

    await controller.destroy();
  });

  it('getContextState() delegates to ContextRuntime', () => {
    const opts = createTestOptions();
    const controller = new RuntimeController(opts);

    const state = controller.getContextState();
    expect(state.contextWindow).toBe(128000);
    expect(state.stage).toBe('healthy');
    expect(state.estimatedTokens).toBe(0);

    controller.destroy();
  });

  it('event buffer replays events via getEventsSince()', async () => {
    const opts = createTestOptions();
    const controller = new RuntimeController(opts);

    await controller.submit({ type: 'user_message', content: 'test' });
    await new Promise((r) => setTimeout(r, 50));

    const allEvents = controller.getEventsSince(-1);
    expect(allEvents.length).toBeGreaterThanOrEqual(2); // run_start + run_complete at minimum

    // Get only events after the first one
    const firstSeq = allEvents[0].seq;
    const afterFirst = controller.getEventsSince(firstSeq);
    expect(afterFirst.length).toBe(allEvents.length - 1);

    await controller.destroy();
  });

  it('delegates approval_response to ApprovalController', async () => {
    const emitter = new CoreEventEmitter();
    const approvalController = new ApprovalController({
      emitter,
      approvalIdFactory: () => 'appr_1',
    });

    let resolveApproval: ((v: { approved: boolean; reason?: string }) => void) | undefined;

    const runAgent = jest.fn(async (_input: string, options?: Partial<RunOptions>) => {
      const result = await options?.hooks?.onToolApproval?.({
        toolName: 'run_cmd',
        args: { cmd: 'echo hi' },
        rawArgs: '{"cmd":"echo hi"}',
        tool: {
          name: 'run_cmd',
          description: 'Run a command',
          parameters: {},
          execute: async () => 'ok',
        },
      });
      expect(result).toEqual({ approved: true, reason: 'ok by test' });
      return { success: true, output: 'approved', toolCalls: [] };
    });

    const controller = new RuntimeController({
      session: createTestSession(),
      emitter,
      contextRuntime: createTestContextRuntime(),
      approvalController,
      runAgent,
      requestIdFactory: () => 'req_appr',
    });

    await controller.submit({ type: 'user_message', content: 'needs approval' });
    await new Promise((r) => setTimeout(r, 10));

    // Respond to approval
    const approvalResult = await controller.submit({
      type: 'approval_response',
      requestId: 'appr_1',
      approved: true,
      reason: 'ok by test',
    });

    expect(approvalResult.accepted).toBe(true);

    await new Promise((r) => setTimeout(r, 50));
    await controller.destroy();
  });

  it('getSessionInfo() returns correct structure', async () => {
    const opts = createTestOptions();
    const controller = new RuntimeController(opts);

    const info = controller.getSessionInfo();
    expect(info.sessionId).toBe(controller.session.id);
    expect(info.isRunning).toBe(false);
    expect(info.pendingApprovalCount).toBe(0);
    expect(info.eventBufferSize).toBe(0);
    expect(typeof info.messageCount).toBe('number');
    expect(typeof info.turnCount).toBe('number');

    await controller.destroy();
  });

  it('session_configure submission is accepted as no-op', async () => {
    const opts = createTestOptions();
    const controller = new RuntimeController(opts);

    const result = await controller.submit({
      type: 'session_configure',
      config: { model: 'gpt-4o' },
    });

    expect(result.accepted).toBe(true);
    expect(result.note).toContain('no-op');

    await controller.destroy();
  });

  it('legacy SharedRuntimeController is still importable', () => {
    // This test verifies the re-export works at the type level
    expect(SharedRuntimeController).toBeDefined();
    expect(typeof SharedRuntimeController).toBe('function');
  });
});
