import { TelemetryManager, TelemetryConfig } from '../telemetry';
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
  });
});
