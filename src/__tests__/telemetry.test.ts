import { TelemetryManager, TelemetryConfig, createTelemetryHooks } from '../telemetry';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace-node';

describe('TelemetryManager', () => {
  describe('session span', () => {
    let telemetry: TelemetryManager;
    let spanExporter: InMemorySpanExporter;

    beforeEach(async () => {
      spanExporter = new InMemorySpanExporter();
      
      const config: TelemetryConfig = {
        enabled: true,
        serviceName: 'agent-core-test',
        otlpProtocol: 'http',
      };
      
      telemetry = new TelemetryManager();
      await telemetry.initializeForTest(config, spanExporter);
    });

    afterEach(async () => {
      await telemetry.shutdown();
    });

    it('should create a session span with correct attributes', () => {
      const sessionSpan = telemetry.startSessionSpan('session-123', {
        model: 'gpt-4o',
        provider: 'openai',
      });

      expect(sessionSpan).toBeDefined();
      
      let spans = spanExporter.getFinishedSpans();
      expect(spans.length).toBe(0); // Not ended yet
      
      sessionSpan.end();
      
      spans = spanExporter.getFinishedSpans();
      expect(spans.length).toBe(1);
      expect(spans[0].name).toBe('session');
      expect(spans[0].attributes['session.id']).toBe('session-123');
      expect(spans[0].attributes['gen_ai.request.model']).toBe('gpt-4o');
    });
  });

  describe('turn span', () => {
    let telemetry: TelemetryManager;
    let spanExporter: InMemorySpanExporter;

    beforeEach(async () => {
      spanExporter = new InMemorySpanExporter();
      
      const config: TelemetryConfig = {
        enabled: true,
        serviceName: 'agent-core-test',
        otlpProtocol: 'http',
      };
      
      telemetry = new TelemetryManager();
      await telemetry.initializeForTest(config, spanExporter);
    });

    afterEach(async () => {
      await telemetry.shutdown();
    });

    it('should create a turn span as child of session span', () => {
      // Create session span
      const sessionSpan = telemetry.startSessionSpan('session-123', {
        model: 'gpt-4o',
        provider: 'openai',
      });
      
      // Create turn span with explicit parent
      const turnSpan = telemetry.startTurnSpan(sessionSpan, 1);
      
      // Set token usage attributes
      turnSpan.setAttribute('gen_ai.usage.input_tokens', 100);
      turnSpan.setAttribute('gen_ai.usage.output_tokens', 50);
      turnSpan.end();
      
      sessionSpan.end();

      const spans = spanExporter.getFinishedSpans();
      expect(spans.length).toBe(2);
      
      const turnSpanResult = spans.find(s => s.name === 'turn');
      expect(turnSpanResult).toBeDefined();
      expect(turnSpanResult?.attributes['turn.number']).toBe(1);
      expect(turnSpanResult?.attributes['gen_ai.usage.input_tokens']).toBe(100);
      expect(turnSpanResult?.attributes['gen_ai.usage.output_tokens']).toBe(50);
      
      // Verify parent-child relationship via parentSpanContext
      const sessionSpanResult = spans.find(s => s.name === 'session');
      expect(turnSpanResult?.parentSpanContext?.spanId).toBe(sessionSpanResult?.spanContext().spanId);
    });
  });

  describe('llm span', () => {
    let telemetry: TelemetryManager;
    let spanExporter: InMemorySpanExporter;

    beforeEach(async () => {
      spanExporter = new InMemorySpanExporter();
      
      const config: TelemetryConfig = {
        enabled: true,
        serviceName: 'agent-core-test',
        otlpProtocol: 'http',
      };
      
      telemetry = new TelemetryManager();
      await telemetry.initializeForTest(config, spanExporter);
    });

    afterEach(async () => {
      await telemetry.shutdown();
    });

    it('should create an LLM span with GenAI semantic conventions', () => {
      const sessionSpan = telemetry.startSessionSpan('session-123', {
        model: 'gpt-4o',
        provider: 'openai',
      });
      
      const turnSpan = telemetry.startTurnSpan(sessionSpan, 1);
      
      const llmSpan = telemetry.startLLMSpan(turnSpan, 'gpt-4o', 'openai');
      llmSpan.setAttribute('gen_ai.usage.input_tokens', 150);
      llmSpan.setAttribute('gen_ai.usage.output_tokens', 80);
      llmSpan.setAttribute('gen_ai.response.model', 'gpt-4o-2024-05-13');
      llmSpan.end();
      
      turnSpan.end();
      sessionSpan.end();

      const spans = spanExporter.getFinishedSpans();
      expect(spans.length).toBe(3);
      
      const llmSpanResult = spans.find(s => s.name === 'llm_request');
      expect(llmSpanResult).toBeDefined();
      expect(llmSpanResult?.attributes['gen_ai.system']).toBe('openai');
      expect(llmSpanResult?.attributes['gen_ai.operation.name']).toBe('chat');
      expect(llmSpanResult?.attributes['gen_ai.request.model']).toBe('gpt-4o');
      
      // Verify parent chain: llm -> turn -> session
      const turnSpanResult = spans.find(s => s.name === 'turn');
      expect(llmSpanResult?.parentSpanContext?.spanId).toBe(turnSpanResult?.spanContext().spanId);
      expect(turnSpanResult?.parentSpanContext?.spanId).toBe(sessionSpan.spanContext().spanId);
    });
  });

  describe('tool span', () => {
    let telemetry: TelemetryManager;
    let spanExporter: InMemorySpanExporter;

    beforeEach(async () => {
      spanExporter = new InMemorySpanExporter();
      
      const config: TelemetryConfig = {
        enabled: true,
        serviceName: 'agent-core-test',
        otlpProtocol: 'http',
      };
      
      telemetry = new TelemetryManager();
      await telemetry.initializeForTest(config, spanExporter);
    });

    afterEach(async () => {
      await telemetry.shutdown();
    });

    it('should create a tool span with execution details', () => {
      const sessionSpan = telemetry.startSessionSpan('session-123', {
        model: 'gpt-4o',
        provider: 'openai',
      });
      
      const turnSpan = telemetry.startTurnSpan(sessionSpan, 1);
      
      const toolSpan = telemetry.startToolSpan(turnSpan, 'read_file');
      toolSpan.setAttribute('tool.success', true);
      toolSpan.setAttribute('tool.duration_ms', 45);
      toolSpan.end();
      
      turnSpan.end();
      sessionSpan.end();

      const spans = spanExporter.getFinishedSpans();
      expect(spans.length).toBe(3);
      
      const toolSpanResult = spans.find(s => s.name === 'tool_call');
      expect(toolSpanResult).toBeDefined();
      expect(toolSpanResult?.attributes['tool.name']).toBe('read_file');
      expect(toolSpanResult?.attributes['tool.success']).toBe(true);
      
      // Verify parent: tool -> turn
      const turnSpanResult = spans.find(s => s.name === 'turn');
      expect(toolSpanResult?.parentSpanContext?.spanId).toBe(turnSpanResult?.spanContext().spanId);
    });
  });

  describe('metrics', () => {
    let telemetry: TelemetryManager;
    let spanExporter: InMemorySpanExporter;

    beforeEach(async () => {
      spanExporter = new InMemorySpanExporter();
      
      const config: TelemetryConfig = {
        enabled: true,
        serviceName: 'agent-core-test',
        otlpProtocol: 'http',
      };
      
      telemetry = new TelemetryManager();
      await telemetry.initializeForTest(config, spanExporter);
    });

    afterEach(async () => {
      await telemetry.shutdown();
    });

    it('should record token usage metrics', () => {
      telemetry.recordTokenUsage(150, 80);
      telemetry.recordTokenUsage(200, 100);
      
      const metrics = telemetry.getMetrics();
      
      expect(metrics['agent.llm.tokens.input']).toBe(350);
      expect(metrics['agent.llm.tokens.output']).toBe(180);
    });

    it('should record tool call metrics', () => {
      telemetry.recordToolCall('read_file', true, 45);
      telemetry.recordToolCall('edit_file', true, 120);
      telemetry.recordToolCall('read_file', false, 30);
      
      const metrics = telemetry.getMetrics();
      
      expect(metrics['agent.tool.calls']).toBe(3);
      expect(metrics['agent.tool.errors']).toBe(1);
    });
  });

  describe('disabled telemetry', () => {
    let telemetry: TelemetryManager;
    let spanExporter: InMemorySpanExporter;

    beforeEach(async () => {
      spanExporter = new InMemorySpanExporter();
    });

    afterEach(async () => {
      await telemetry.shutdown();
    });

    it('should not create spans when disabled', async () => {
      const config: TelemetryConfig = {
        enabled: false,
        serviceName: 'agent-core-test',
      };
      
      telemetry = new TelemetryManager();
      await telemetry.initializeForTest(config, spanExporter);
      
      const sessionSpan = telemetry.startSessionSpan('session-123', {
        model: 'gpt-4o',
        provider: 'openai',
      });
      
      // Should return a no-op span
      sessionSpan.end();
      
      const spans = spanExporter.getFinishedSpans();
      expect(spans.length).toBe(0);
    });

    it('should honor AGENT_CORE_DISABLE_TRACING even when telemetry is enabled', async () => {
      const previous = process.env.AGENT_CORE_DISABLE_TRACING;
      process.env.AGENT_CORE_DISABLE_TRACING = 'true';

      try {
        const config: TelemetryConfig = {
          enabled: true,
          serviceName: 'agent-core-test',
          otlpProtocol: 'http',
        };

        telemetry = new TelemetryManager();
        await telemetry.initializeForTest(config, spanExporter);

        const sessionSpan = telemetry.startSessionSpan('session-123', {
          model: 'gpt-4o',
          provider: 'openai',
        });
        sessionSpan.end();

        expect(spanExporter.getFinishedSpans()).toHaveLength(0);
      } finally {
        if (previous === undefined) {
          delete process.env.AGENT_CORE_DISABLE_TRACING;
        } else {
          process.env.AGENT_CORE_DISABLE_TRACING = previous;
        }
      }
    });
  });

  describe('telemetry hooks integration', () => {
    let telemetry: TelemetryManager;
    let spanExporter: InMemorySpanExporter;

    beforeEach(async () => {
      spanExporter = new InMemorySpanExporter();

      const config: TelemetryConfig = {
        enabled: true,
        serviceName: 'agent-core-test',
        otlpProtocol: 'http',
      };

      telemetry = new TelemetryManager();
      await telemetry.initializeForTest(config, spanExporter);
    });

    afterEach(async () => {
      await telemetry.shutdown();
    });

    it('should create session and turn spans via hooks lifecycle', async () => {
      const { hooks, getSessionSpan, getTurnSpan } = createTelemetryHooks(telemetry, {
        sessionId: 'hook-session-1',
        model: 'gpt-4o',
        provider: 'openai',
      });

      // Session span should be created immediately
      const sessionSpan = getSessionSpan();
      expect(sessionSpan).not.toBeNull();

      // Simulate turn lifecycle
      const turnCtx = {
        turnIndex: 0,
        agentName: 'test-agent',
        model: 'gpt-4o',
        toolCallCount: 0,
        sessionId: 'hook-session-1',
      };

      await hooks.onBeforeTurn?.(turnCtx);
      expect(getTurnSpan()).not.toBeNull();

      const turnResult = {
        content: 'Hello!',
        toolCallNames: [],
        finishReason: 'stop',
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
      };

      await hooks.onAfterTurn?.(turnCtx, turnResult);
      expect(getTurnSpan()).toBeNull(); // Turn span ended

      // Complete the run
      await hooks.onRunComplete?.({
        success: true,
        output: 'Hello!',
        toolCalls: [],
        sessionId: 'hook-session-1',
      });

      const spans = spanExporter.getFinishedSpans();
      expect(spans.length).toBe(2); // session + turn

      const sessionSpanResult = spans.find(s => s.name === 'session');
      const turnSpanResult = spans.find(s => s.name === 'turn');

      expect(sessionSpanResult).toBeDefined();
      expect(sessionSpanResult?.attributes['session.id']).toBe('hook-session-1');
      expect(sessionSpanResult?.attributes['session.success']).toBe(true);

      expect(turnSpanResult).toBeDefined();
      expect(turnSpanResult?.attributes['turn.number']).toBe(0);
      expect(turnSpanResult?.attributes['gen_ai.usage.input_tokens']).toBe(100);
      expect(turnSpanResult?.attributes['gen_ai.usage.output_tokens']).toBe(50);

      // Verify parent-child relationship
      expect(turnSpanResult?.parentSpanContext?.spanId).toBe(
        sessionSpanResult?.spanContext().spanId,
      );
    });

    it('should track tool spans via hooks', async () => {
      const { hooks, getTurnSpan } = createTelemetryHooks(telemetry, {
        sessionId: 'hook-session-2',
        model: 'gpt-4o',
        provider: 'openai',
      });

      const turnCtx = {
        turnIndex: 0,
        agentName: 'test-agent',
        model: 'gpt-4o',
        toolCallCount: 0,
        sessionId: 'hook-session-2',
      };

      // Start a turn
      await hooks.onBeforeTurn?.(turnCtx);

      // Execute a tool via hooks
      const shouldProceed = await hooks.onBeforeToolExec?.('read_file', { path: '/foo.ts' }, turnCtx);
      expect(shouldProceed).toBe(true);

      await hooks.onAfterToolExec?.('read_file', { path: '/foo.ts' }, 'file content here', turnCtx);

      // End the turn
      await hooks.onAfterTurn?.(turnCtx, {
        content: '',
        toolCallNames: ['read_file'],
        finishReason: 'tool_calls',
        usage: { inputTokens: 200, outputTokens: 100, totalTokens: 300 },
      });

      // Complete the run
      await hooks.onRunComplete?.({
        success: true,
        output: '',
        toolCalls: [{ toolName: 'read_file', args: { path: '/foo.ts' }, result: 'file content here', timestamp: Date.now() }],
        sessionId: 'hook-session-2',
      });

      const spans = spanExporter.getFinishedSpans();
      expect(spans.length).toBe(3); // session + turn + tool_call

      const toolSpan = spans.find(s => s.name === 'tool_call');
      expect(toolSpan).toBeDefined();
      expect(toolSpan?.attributes['tool.name']).toBe('read_file');
      expect(toolSpan?.attributes['tool.success']).toBe(true);

      // Tool span should be child of turn span
      const turnSpan = spans.find(s => s.name === 'turn');
      expect(toolSpan?.parentSpanContext?.spanId).toBe(turnSpan?.spanContext().spanId);
    });

    it('should record metrics via hooks', async () => {
      const { hooks } = createTelemetryHooks(telemetry, {
        sessionId: 'hook-session-3',
        model: 'gpt-4o',
        provider: 'openai',
      });

      const turnCtx = {
        turnIndex: 0,
        agentName: 'test-agent',
        model: 'gpt-4o',
        toolCallCount: 0,
        sessionId: 'hook-session-3',
      };

      // Simulate a turn with tool call
      await hooks.onBeforeTurn?.(turnCtx);
      await hooks.onBeforeToolExec?.('edit_file', { path: '/foo.ts' }, turnCtx);
      await hooks.onAfterToolExec?.('edit_file', { path: '/foo.ts' }, 'File edited', turnCtx);
      await hooks.onAfterTurn?.(turnCtx, {
        content: 'Done',
        toolCallNames: ['edit_file'],
        finishReason: 'stop',
        usage: { inputTokens: 300, outputTokens: 150, totalTokens: 450 },
      });

      await hooks.onRunComplete?.({
        success: true,
        output: 'Done',
        toolCalls: [{ toolName: 'edit_file', args: {}, result: 'File edited', timestamp: Date.now() }],
        sessionId: 'hook-session-3',
      });

      const metrics = telemetry.getMetrics();
      expect(metrics['agent.llm.tokens.input']).toBe(300);
      expect(metrics['agent.llm.tokens.output']).toBe(150);
      expect(metrics['agent.tool.calls']).toBe(1);
      expect(metrics['agent.turn.count']).toBe(1);
      expect(metrics['agent.session.count']).toBe(1);
    });

    it('should mark tool span as error when tool fails', async () => {
      const { hooks } = createTelemetryHooks(telemetry, {
        sessionId: 'hook-session-4',
        model: 'gpt-4o',
        provider: 'openai',
      });

      const turnCtx = {
        turnIndex: 0,
        agentName: 'test-agent',
        model: 'gpt-4o',
        toolCallCount: 0,
        sessionId: 'hook-session-4',
      };

      await hooks.onBeforeTurn?.(turnCtx);
      await hooks.onBeforeToolExec?.('write_file', { path: '/foo.ts' }, turnCtx);
      // Simulate a tool error
      await hooks.onAfterToolExec?.('write_file', { path: '/foo.ts' }, 'Error: permission denied', turnCtx);
      await hooks.onAfterTurn?.(turnCtx, {
        content: '',
        toolCallNames: ['write_file'],
        finishReason: 'tool_calls',
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
      });

      await hooks.onRunComplete?.({
        success: false,
        output: '',
        toolCalls: [{ toolName: 'write_file', args: {}, result: 'Error: permission denied', timestamp: Date.now() }],
        error: new Error('Tool failed'),
        sessionId: 'hook-session-4',
      });

      const spans = spanExporter.getFinishedSpans();
      const toolSpan = spans.find(s => s.name === 'tool_call');
      expect(toolSpan).toBeDefined();
      expect(toolSpan?.attributes['tool.success']).toBe(false);
      expect(toolSpan?.status.code).toBe(2); // SpanStatusCode.ERROR = 2

      // Session span should also show error
      const sessionSpan = spans.find(s => s.name === 'session');
      expect(sessionSpan?.attributes['session.success']).toBe(false);
      expect(sessionSpan?.status.code).toBe(2);

      // Metrics should reflect the error
      const metrics = telemetry.getMetrics();
      expect(metrics['agent.tool.errors']).toBe(1);
    });

    it('should handle LLM span created by runner with turn span as parent', async () => {
      const { hooks, getTurnSpan, getSessionSpan } = createTelemetryHooks(telemetry, {
        sessionId: 'hook-session-5',
        model: 'gpt-4o',
        provider: 'openai',
      });

      const turnCtx = {
        turnIndex: 0,
        agentName: 'test-agent',
        model: 'gpt-4o',
        toolCallCount: 0,
        sessionId: 'hook-session-5',
      };

      await hooks.onBeforeTurn?.(turnCtx);

      // Simulate what the runner does: create LLM span using turn span accessor
      const turnSpan = getTurnSpan();
      expect(turnSpan).not.toBeNull();
      const llmSpan = telemetry.startLLMSpan(turnSpan!, 'gpt-4o', 'openai');
      llmSpan.setAttribute('gen_ai.usage.input_tokens', 200);
      llmSpan.setAttribute('gen_ai.usage.output_tokens', 100);
      llmSpan.end();

      await hooks.onAfterTurn?.(turnCtx, {
        content: 'Response',
        toolCallNames: [],
        finishReason: 'stop',
        usage: { inputTokens: 200, outputTokens: 100, totalTokens: 300 },
      });

      await hooks.onRunComplete?.({
        success: true,
        output: 'Response',
        toolCalls: [],
        sessionId: 'hook-session-5',
      });

      const spans = spanExporter.getFinishedSpans();
      expect(spans.length).toBe(3); // session + turn + llm_request

      const llmSpanResult = spans.find(s => s.name === 'llm_request');
      expect(llmSpanResult).toBeDefined();
      expect(llmSpanResult?.attributes['gen_ai.system']).toBe('openai');
      expect(llmSpanResult?.attributes['gen_ai.request.model']).toBe('gpt-4o');

      // LLM span should be child of turn span
      const turnSpanResult = spans.find(s => s.name === 'turn');
      expect(llmSpanResult?.parentSpanContext?.spanId).toBe(
        turnSpanResult?.spanContext().spanId,
      );
    });

    it('should include sanitized previews only when includeSensitiveData is enabled', async () => {
      await telemetry.shutdown();

      spanExporter = new InMemorySpanExporter();
      telemetry = new TelemetryManager();
      await telemetry.initializeForTest({
        enabled: true,
        serviceName: 'agent-core-test',
        otlpProtocol: 'http',
        includeSensitiveData: true,
      }, spanExporter);

      const { hooks } = createTelemetryHooks(telemetry, {
        sessionId: 'hook-session-6',
        model: 'gpt-4o',
        provider: 'openai',
        agentName: 'test-agent',
        mode: 'execute',
      });

      const turnCtx = {
        turnIndex: 0,
        agentName: 'test-agent',
        model: 'gpt-4o',
        toolCallCount: 0,
        sessionId: 'hook-session-6',
        userInput: 'summarize this secret prompt',
      };

      await hooks.onBeforeTurn?.(turnCtx);
      await hooks.onBeforeToolExec?.('read_file', { path: '/secret.txt', mode: 'full' }, turnCtx);
      await hooks.onAfterToolExec?.('read_file', { path: '/secret.txt', mode: 'full' }, 'top secret file contents', turnCtx);
      await hooks.onAfterTurn?.(turnCtx, {
        content: 'Done',
        toolCallNames: ['read_file'],
        finishReason: 'stop',
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      });
      await hooks.onRunComplete?.({
        success: true,
        output: 'Done',
        toolCalls: [],
        sessionId: 'hook-session-6',
      });

      const spans = spanExporter.getFinishedSpans();
      const turnSpan = spans.find(s => s.name === 'turn');
      const toolSpan = spans.find(s => s.name === 'tool_call');
      const sessionSpan = spans.find(s => s.name === 'session');

      expect(turnSpan?.attributes['turn.user_input_preview']).toBe('summarize this secret prompt');
      expect(toolSpan?.attributes['tool.args_preview']).toBe('{"path":"/secret.txt","mode":"full"}');
      expect(toolSpan?.attributes['tool.result_preview']).toBe('top secret file contents');
      expect(sessionSpan?.attributes['agent.name']).toBe('test-agent');
      expect(sessionSpan?.attributes['agent.mode']).toBe('execute');
    });
  });
});
