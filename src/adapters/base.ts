import type { Agent } from '../agent';
import type { AgentRunResult, RunOptions } from '../types';
import type { LLMContentPart } from '../llm/types';
import type { CoreEvent } from '../events';
import type { AgentCoreConfig } from '../config';
import { runAgent } from '../runner';

/**
 * Adapter interface for different integration scenarios
 */
export interface AgentAdapter {
  /**
   * Adapter name/type
   */
  readonly type: string;

  /**
   * Initialize the adapter
   */
  initialize(): Promise<void>;

  /**
   * Start the adapter (begin accepting requests)
   */
  start(): Promise<void>;

  /**
   * Stop the adapter (stop accepting requests)
   */
  stop(): Promise<void>;

  /**
   * Check if adapter is running
   */
  isRunning(): boolean;

  /**
   * Cleanup resources
   */
  destroy(): Promise<void>;
}

/**
 * Base adapter class with common functionality
 */
export abstract class BaseAdapter implements AgentAdapter {
  abstract readonly type: string;

  protected agent: Agent;
  protected config?: AgentCoreConfig;
  protected running: boolean = false;
  protected options: AdapterOptions;

  constructor(agent: Agent, options: AdapterOptions = {}) {
    this.agent = agent;
    this.config = options.config;
    this.options = options;
  }

  async initialize(): Promise<void> {
    // Override in subclass if needed
  }

  abstract start(): Promise<void>;

  async stop(): Promise<void> {
    this.running = false;
  }

  isRunning(): boolean {
    return this.running;
  }

  async destroy(): Promise<void> {
    await this.stop();
    // Override in subclass if needed
  }

  /**
   * Run agent with input
   */
  protected async runAgentRequest(
    input: string | LLMContentPart[],
    options?: Partial<RunOptions>,
  ): Promise<AgentRunResult> {
    return runAgent(this.agent, input, options);
  }
}

/**
 * Adapter configuration options
 */
export interface AdapterOptions {
  /**
   * Application config from bootstrap(). Used by adapters to access
   * config without calling getConfig() singleton.
   */
  config?: AgentCoreConfig;

  /**
   * Enable logging
   */
  enableLogging?: boolean;

  /**
   * Timeout in milliseconds
   */
  timeout?: number;

  /**
   * Custom error handler
   */
  onError?: (error: Error) => void;

  /**
   * Custom event handler.
   * Receives CoreEvent from the event protocol (Feature 10).
   */
  onEvent?: (event: CoreEvent) => void;
}

/**
 * @deprecated Use CoreEvent from '../events' instead.
 * Kept temporarily for backward compatibility during migration.
 */
export type AdapterEvent = CoreEvent;
