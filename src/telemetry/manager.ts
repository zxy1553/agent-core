import {
  trace,
  Span,
  Tracer,
  SpanStatusCode,
  context,
  TimeInput,
  Attributes,
} from '@opentelemetry/api';
import {
  NodeTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
  BatchSpanProcessor,
} from '@opentelemetry/sdk-trace-node';
import {
  MeterProvider,
} from '@opentelemetry/sdk-metrics';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { SEMRESATTRS_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { OTLPTraceExporter as OTLPHttpTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPTraceExporter as OTLPGrpcTraceExporter } from '@opentelemetry/exporter-trace-otlp-grpc';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { TelemetryConfig, SessionAttributes } from './config';
import { MetricsCollector } from './metrics';

/**
 * TelemetryManager - Central manager for OpenTelemetry traces and metrics
 */
export class TelemetryManager {
  private config: TelemetryConfig | null = null;
  private tracerProvider: NodeTracerProvider | null = null;
  private meterProvider: MeterProvider | null = null;
  private tracer: Tracer | null = null;
  private metrics: MetricsCollector | null = null;
  private enabled = false;
  private contextManager: AsyncLocalStorageContextManager | null = null;

  /**
   * Initialize telemetry with configuration
   */
  async initialize(config: TelemetryConfig): Promise<void> {
    await this.resetProviders();

    this.config = config;
    this.enabled = config.enabled && !isTracingDisabledByEnv();

    if (!this.enabled) {
      return;
    }

    // Create resource with service name
    const resource = resourceFromAttributes({
      [SEMRESATTRS_SERVICE_NAME]: config.serviceName,
      ...config.attributes,
    });

    // Build span processors
    const spanProcessors: Array<SimpleSpanProcessor | BatchSpanProcessor> = [];
    
    if (config.otlpEndpoint) {
      const exporter = config.otlpProtocol === 'grpc'
        ? new OTLPGrpcTraceExporter({ url: config.otlpEndpoint })
        : new OTLPHttpTraceExporter({ url: config.otlpEndpoint });
      spanProcessors.push(new BatchSpanProcessor(exporter, {
        scheduledDelayMillis: config.exportInterval,
      }));
    } else {
      // Use in-memory exporter for debugging
      spanProcessors.push(new SimpleSpanProcessor(new InMemorySpanExporter()));
    }

    // Initialize tracer provider with span processors
    this.tracerProvider = new NodeTracerProvider({
      resource,
      spanProcessors,
    });

    this.contextManager = new AsyncLocalStorageContextManager();
    this.contextManager.enable();
    this.tracerProvider.register({ contextManager: this.contextManager });
    this.tracer = trace.getTracer('agent-core');

    // Initialize meter provider
    this.meterProvider = new MeterProvider({ resource });
    this.metrics = new MetricsCollector(this.meterProvider);
  }

  /**
   * Initialize for testing with in-memory exporters
   */
  async initializeForTest(
    config: TelemetryConfig,
    spanExporter: InMemorySpanExporter,
  ): Promise<void> {
    await this.resetProviders();

    this.config = config;
    this.enabled = config.enabled && !isTracingDisabledByEnv();

    if (!this.enabled) {
      return;
    }

    const resource = resourceFromAttributes({
      [SEMRESATTRS_SERVICE_NAME]: config.serviceName,
    });

    // Clean up any previous global state
    trace.disable();

    // Use simple span processor for tests
    this.tracerProvider = new NodeTracerProvider({
      resource,
      spanProcessors: [new SimpleSpanProcessor(spanExporter)],
    });

    // Register globally so trace.setSpan works for parent-child relationships
    this.contextManager = new AsyncLocalStorageContextManager();
    this.contextManager.enable();
    this.tracerProvider.register({ contextManager: this.contextManager });

    this.tracer = trace.getTracer('agent-core');

    // Use in-memory meter provider for tests
    this.meterProvider = new MeterProvider({ resource });
    this.metrics = new MetricsCollector(this.meterProvider);
  }

  /**
   * Get the tracer instance
   */
  getTracer(): Tracer | null {
    return this.tracer;
  }

  shouldIncludeSensitiveData(): boolean {
    return Boolean(this.enabled && this.config?.includeSensitiveData);
  }

  /**
   * Start a session span (root span for a conversation)
   * Returns a span that should be ended manually
   */
  startSessionSpan(sessionId: string, attrs: SessionAttributes): Span {
    if (!this.enabled || !this.tracer) {
      return createNoOpSpan('session');
    }

    const span = this.tracer.startSpan('session', {
      attributes: compactAttributes({
        'session.id': sessionId,
        'gen_ai.request.model': attrs.model,
        'gen_ai.system': attrs.provider,
        'agent.name': attrs.agentName,
        'agent.mode': attrs.mode,
        ...attrs.extraAttributes,
      }),
    });

    this.metrics?.incrementCounter('agent.session.count');
    return span;
  }

  /**
   * Set a span as the active span in context and run a function
   * This is the recommended way to create child spans
   */
  withActiveSpan<T>(span: Span, fn: () => T): T {
    const ctx = trace.setSpan(context.active(), span);
    return context.with(ctx, fn);
  }

  /**
   * Start a span as a child of the current active span
   */
  startChildSpan(name: string, attributes?: Attributes): Span {
    if (!this.enabled || !this.tracer) {
      return createNoOpSpan(name);
    }
    
    // Get the current active context which may contain the parent span
    const activeCtx = context.active();
    return this.tracer.startSpan(name, { attributes }, activeCtx);
  }

  /**
   * Start a turn span as child of session span
   */
  startTurnSpan(parentSpan: Span, turnNumber: number): Span {
    return this.startTurnSpanWithAttributes(parentSpan, turnNumber);
  }

  startTurnSpanWithAttributes(
    parentSpan: Span,
    turnNumber: number,
    attributes?: Attributes,
  ): Span {
    if (!this.enabled || !this.tracer) {
      return createNoOpSpan('turn');
    }

    const ctx = trace.setSpan(context.active(), parentSpan);
    return this.tracer.startSpan('turn', {
      attributes: compactAttributes({
        'turn.number': turnNumber,
        ...attributes,
      }),
    }, ctx);
  }

  /**
   * Start an LLM request span
   */
  startLLMSpan(
    parentSpan: Span,
    model: string,
    provider: string,
    attributes?: Attributes,
  ): Span {
    if (!this.enabled || !this.tracer) {
      return createNoOpSpan('llm_request');
    }

    const ctx = trace.setSpan(context.active(), parentSpan);
    return this.tracer.startSpan('llm_request', {
      attributes: compactAttributes({
        'gen_ai.system': provider,
        'gen_ai.operation.name': 'chat',
        'gen_ai.request.model': model,
        ...attributes,
      }),
    }, ctx);
  }

  /**
   * Start a tool call span
   */
  startToolSpan(parentSpan: Span, toolName: string, attributes?: Attributes): Span {
    if (!this.enabled || !this.tracer) {
      return createNoOpSpan('tool_call');
    }

    const ctx = trace.setSpan(context.active(), parentSpan);
    return this.tracer.startSpan('tool_call', {
      attributes: compactAttributes({
        'tool.name': toolName,
        ...attributes,
      }),
    }, ctx);
  }

  /**
   * Record the start of a new turn (increments turn counter).
   */
  recordTurnStart(): void {
    this.metrics?.incrementCounter('agent.turn.count');
  }

  /**
   * Record session duration in milliseconds.
   */
  recordSessionDuration(durationMs: number): void {
    this.metrics?.recordHistogram('agent.session.duration', durationMs / 1000);
  }

  /**
   * Record LLM request latency in milliseconds.
   */
  recordLLMLatency(durationMs: number): void {
    this.metrics?.recordHistogram('agent.llm.latency', durationMs);
  }

  /**
   * Record token usage
   */
  recordTokenUsage(inputTokens: number, outputTokens: number): void {
    this.metrics?.recordTokenUsage(inputTokens, outputTokens);
  }

  /**
   * Record tool call
   */
  recordToolCall(toolName: string, success: boolean, durationMs: number): void {
    this.metrics?.recordToolCall(toolName, success, durationMs);
  }

  /**
   * Get current metrics snapshot
   */
  getMetrics(): Record<string, number> {
    return this.metrics?.getMetrics() || {};
  }

  async forceFlush(): Promise<void> {
    if (this.tracerProvider) {
      await this.tracerProvider.forceFlush();
    }
    await this.meterProvider?.forceFlush?.();
  }

  /**
   * Shutdown telemetry (flush and cleanup)
   */
  async shutdown(): Promise<void> {
    await this.resetProviders();
    // Clean up global state so next initialization can register fresh
    trace.disable();
    this.tracer = null;
    this.metrics = null;
    this.enabled = false;
  }

  /**
   * Check if telemetry is enabled
   */
  isEnabled(): boolean {
    return this.enabled;
  }

  private async resetProviders(): Promise<void> {
    if (this.tracerProvider) {
      await this.tracerProvider.shutdown();
      this.tracerProvider = null;
    }
    if (this.meterProvider) {
      await this.meterProvider.shutdown();
      this.meterProvider = null;
    }
    if (this.contextManager) {
      this.contextManager.disable();
      this.contextManager = null;
    }
    trace.disable();
  }
}

/**
 * Create a no-op span that does nothing when telemetry is disabled
 */
function createNoOpSpan(name: string): Span {
  return {
    name,
    spanContext: () => ({ traceId: '', spanId: '', traceFlags: 0 }),
    parentSpanId: undefined,
    kind: 0,
    startTime: [0, 0],
    endTime: [0, 0],
    status: { code: SpanStatusCode.UNSET },
    attributes: {},
    links: [],
    events: [],
    duration: [0, 0],
    resource: { attributes: {} },
    instrumentationLibrary: { name: '', version: '' },
    droppedAttributesCount: 0,
    droppedLinksCount: 0,
    droppedEventsCount: 0,
    
    setAttribute(_key: string, _value: unknown): Span { return this as Span; },
    setAttributes(_attrs: Record<string, unknown>): Span { return this as Span; },
    addEvent(_name: string, _attributes?: Attributes | TimeInput, _startTime?: TimeInput): Span { return this as Span; },
    addLink(_link: unknown): Span { return this as Span; },
    addLinks(_links: unknown[]): Span { return this as Span; },
    setStatus(_status: { code: SpanStatusCode; message?: string }): Span { return this as Span; },
    updateName(_name: string): Span { return this as Span; },
    end(_endTime?: TimeInput): void {},
    isRecording(): boolean { return false; },
    recordException(_exception: unknown, _time?: TimeInput): void {},
  } as Span;
}

function compactAttributes(attributes: Attributes): Attributes {
  return Object.fromEntries(
    Object.entries(attributes).filter(([, value]) => value !== undefined),
  );
}

function isTracingDisabledByEnv(): boolean {
  const raw = process.env.AGENT_CORE_DISABLE_TRACING?.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
}

// Singleton instance
let instance: TelemetryManager | null = null;

/**
 * Get the global TelemetryManager instance
 */
export function getTelemetry(): TelemetryManager {
  if (!instance) {
    instance = new TelemetryManager();
  }
  return instance;
}

/**
 * Initialize global telemetry
 */
export async function initTelemetry(config: TelemetryConfig): Promise<TelemetryManager> {
  const telemetry = getTelemetry();
  await telemetry.initialize(config);
  return telemetry;
}
