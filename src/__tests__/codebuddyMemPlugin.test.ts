import codebuddyMemPlugin from '../plugins/codebuddy-mem';
import type { PluginContext } from '../plugins/types';
import type { TurnContext, TurnResult } from '../types';

function createJsonResponse(data: unknown, ok = true): Response {
  return {
    ok,
    json: jest.fn().mockResolvedValue(data),
    text: jest.fn().mockResolvedValue(JSON.stringify(data)),
  } as unknown as Response;
}

describe('codebuddy-mem plugin', () => {
  const originalFetch = global.fetch;

  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as any;

  const pluginContext: PluginContext = {
    cwd: 'E:/UGit/agent-core',
    pluginPath: 'E:/UGit/agent-core/src/plugins/codebuddy-mem',
    settings: {},
    logger,
    version: '1.0.0-test',
  };

  const turnCtx: TurnContext = {
    turnIndex: 0,
    agentName: 'Code',
    model: 'claude-sonnet-4-6',
    toolCallCount: 0,
    userInput: 'test prompt',
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('should queue tool observations without awaiting the worker response', async () => {
    const pendingObservation = new Promise<Response>(() => {
      // Intentionally unresolved to verify fire-and-forget behavior.
    });

    const fetchMock = jest.fn()
      .mockResolvedValueOnce(createJsonResponse({ ok: true }))
      .mockResolvedValueOnce(createJsonResponse({ sessionDbId: 1, memorySessionId: 'mem-1' }))
      .mockResolvedValueOnce(createJsonResponse({ context: '' }))
      .mockReturnValueOnce(pendingObservation);

    global.fetch = fetchMock as typeof fetch;

    const hooks = (await codebuddyMemPlugin(pluginContext)).runHooks;
    expect(hooks).toBeDefined();

    await hooks?.onBeforeTurn?.(turnCtx);

    await expect(
      hooks?.onAfterToolExec?.('execute_command', { command: 'dir' }, 'ok', turnCtx)
    ).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(4);
    const observationCall = fetchMock.mock.calls[3];
    expect(String(observationCall[0])).toContain('/api/observation');

    const body = JSON.parse(String((observationCall[1] as RequestInit).body));
    expect(body.toolName).toBe('execute_command');
    expect(body.observationType).toBe('shell');
    expect(body.toolOutput).toBe('ok');
  });

  it('should skip read-only, internal, and self-memory tools', async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(createJsonResponse({ ok: true }))
      .mockResolvedValueOnce(createJsonResponse({ sessionDbId: 1, memorySessionId: 'mem-1' }))
      .mockResolvedValueOnce(createJsonResponse({ context: '' }));

    global.fetch = fetchMock as typeof fetch;

    const hooks = (await codebuddyMemPlugin(pluginContext)).runHooks;
    await hooks?.onBeforeTurn?.(turnCtx);

    await hooks?.onAfterToolExec?.('read_file', { filePath: 'a.ts' }, 'content', turnCtx);
    await hooks?.onAfterToolExec?.('update_plan', { steps: [] }, 'updated', turnCtx);
    await hooks?.onAfterToolExec?.('codebuddy-mem__search', { query: 'foo' }, '{"success":true}', turnCtx);

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('should record agent responses using the response field expected by the worker', async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(createJsonResponse({ ok: true }))
      .mockResolvedValueOnce(createJsonResponse({ sessionDbId: 1, memorySessionId: 'mem-1' }))
      .mockResolvedValueOnce(createJsonResponse({ context: '' }))
      .mockResolvedValueOnce(createJsonResponse({ success: true }));

    global.fetch = fetchMock as typeof fetch;

    const hooks = (await codebuddyMemPlugin(pluginContext)).runHooks;
    await hooks?.onBeforeTurn?.(turnCtx);

    const turnResult: TurnResult = {
      content: 'final answer',
      toolCallNames: ['read_file'],
      finishReason: 'stop',
      usage: {
        inputTokens: 1,
        outputTokens: 2,
        totalTokens: 3,
      },
    };

    await hooks?.onAfterTurn?.(turnCtx, turnResult);

    expect(fetchMock).toHaveBeenCalledTimes(4);
    const observationCall = fetchMock.mock.calls[3];
    const body = JSON.parse(String((observationCall[1] as RequestInit).body));

    expect(body.toolName).toBe('agent_response');
    expect(body.toolOutput.response).toBe('final answer');
    expect(body.toolOutput.content).toBeUndefined();
  });
});
