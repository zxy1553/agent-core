import { BaseAdapter, AdapterOptions, AdapterEvent } from './base';
import type { Agent } from '../agent';
import * as readline from 'readline';
import { getLogger } from '../logger';

function log() { return getLogger().child('CLIAdapter'); }

/**
 * CLI Adapter - Interactive command-line interface
 */
export class CLIAdapter extends BaseAdapter {
  readonly type = 'cli';
  
  private rl: readline.Interface | null = null;
  private prompt: string;

  constructor(
    agent: Agent, 
    options: CLIAdapterOptions = {}
  ) {
    super(agent, options);
    this.prompt = options.prompt || '> ';
  }

  async start(): Promise<void> {
    this.running = true;
    
    this.rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    this.log('CLI Adapter started. Type "exit" to quit.\n');

    await this.repl();
  }

  async stop(): Promise<void> {
    await super.stop();
    if (this.rl) {
      this.rl.close();
      this.rl = null;
    }
    this.log('CLI Adapter stopped.');
  }

  /**
   * Read-Eval-Print Loop
   */
  private async repl(): Promise<void> {
    if (!this.rl || !this.running) return;

    this.rl.question(this.prompt, async (input) => {
      const trimmed = input.trim();

      if (!trimmed) {
        return this.repl();
      }

      if (trimmed.toLowerCase() === 'exit' || trimmed.toLowerCase() === 'quit') {
        await this.stop();
        return;
      }

      try {
        this.emitEvent({ type: 'request', timestamp: new Date(), data: trimmed });
        
        const result = await this.runAgentRequest(trimmed);
        
        this.emitEvent({ type: 'response', timestamp: new Date(), data: result });
        
        process.stdout.write('\n' + result.output + '\n');
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.emitEvent({ type: 'error', timestamp: new Date(), error: err });
log().error('Request error', { error: err.message });
      }

      return this.repl();
    });
  }

  private log(message: string): void {
    if (this.options.enableLogging) {
log().info(message);
    }
  }

  private emitEvent(event: AdapterEvent): void {
    if (this.options.onEvent) {
      this.options.onEvent(event);
    }
  }
}

/**
 * CLI Adapter options
 */
export interface CLIAdapterOptions extends AdapterOptions {
  /**
   * Prompt string
   */
  prompt?: string;
}

/**
 * Create CLI adapter
 */
export function createCLIAdapter(
  agent: Agent, 
  options?: CLIAdapterOptions
): CLIAdapter {
  return new CLIAdapter(agent, options);
}
