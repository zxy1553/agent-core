import { metrics } from '@opentelemetry/api';
import { MeterProvider } from '@opentelemetry/sdk-metrics';

/**
 * Metrics collector for agent-core telemetry
 */
export class MetricsCollector {
  private meter: ReturnType<typeof metrics.getMeter>;
  private counters: Map<string, ReturnType<typeof this.meter.createCounter>> = new Map();
  private histograms: Map<string, ReturnType<typeof this.meter.createHistogram>> = new Map();
  
  // In-memory counters for getMetrics() API
  private counterValues: Map<string, number> = new Map();

  constructor(meterProvider: MeterProvider) {
    this.meter = meterProvider.getMeter('agent-core');
    this.initMetrics();
  }

  private initMetrics(): void {
    // Counters
    this.createCounter('agent.session.count', 'Total sessions started');
    this.createCounter('agent.turn.count', 'Total turns across all sessions');
    this.createCounter('agent.llm.tokens.input', 'Total input tokens');
    this.createCounter('agent.llm.tokens.output', 'Total output tokens');
    this.createCounter('agent.tool.calls', 'Total tool calls');
    this.createCounter('agent.tool.errors', 'Failed tool calls');

    // Histograms
    this.createHistogram('agent.session.duration', 'Session duration in seconds', 's');
    this.createHistogram('agent.llm.latency', 'LLM request latency in ms', 'ms');
    this.createHistogram('agent.tool.duration', 'Tool execution duration in ms', 'ms');
  }

  private createCounter(name: string, description: string): void {
    const counter = this.meter.createCounter(name, { description });
    this.counters.set(name, counter);
    this.counterValues.set(name, 0);
  }

  private createHistogram(name: string, description: string, unit: string): void {
    const histogram = this.meter.createHistogram(name, { description, unit });
    this.histograms.set(name, histogram);
  }

  /**
   * Increment a counter metric
   */
  incrementCounter(name: string, value: number = 1, attributes?: Record<string, string>): void {
    const counter = this.counters.get(name);
    if (counter) {
      counter.add(value, attributes);
      this.counterValues.set(name, (this.counterValues.get(name) || 0) + value);
    }
  }

  /**
   * Record a histogram value
   */
  recordHistogram(name: string, value: number, attributes?: Record<string, string>): void {
    const histogram = this.histograms.get(name);
    if (histogram) {
      histogram.record(value, attributes);
    }
  }

  /**
   * Record token usage
   */
  recordTokenUsage(inputTokens: number, outputTokens: number): void {
    this.incrementCounter('agent.llm.tokens.input', inputTokens);
    this.incrementCounter('agent.llm.tokens.output', outputTokens);
  }

  /**
   * Record tool call
   */
  recordToolCall(toolName: string, success: boolean, durationMs: number): void {
    this.incrementCounter('agent.tool.calls', 1, { tool_name: toolName });
    this.recordHistogram('agent.tool.duration', durationMs, { tool_name: toolName });
    
    if (!success) {
      this.incrementCounter('agent.tool.errors', 1, { tool_name: toolName });
    }
  }

  /**
   * Get current metric values (for testing/debugging)
   */
  getMetrics(): Record<string, number> {
    const result: Record<string, number> = {};
    this.counterValues.forEach((value, name) => {
      result[name] = value;
    });
    return result;
  }
}
