import { AgentAdapter, BaseAdapter } from './base';
import { Agent } from '../agent';

/**
 * Adapter Manager - Manages multiple adapters
 */
export class AdapterManager {
  private agent: Agent;
  private adapters: Map<string, AgentAdapter> = new Map();

  constructor(agent: Agent) {
    this.agent = agent;
  }

  /**
   * Register an adapter
   */
  register(adapter: AgentAdapter): void {
    if (this.adapters.has(adapter.type)) {
      throw new Error(`Adapter type "${adapter.type}" already registered`);
    }
    this.adapters.set(adapter.type, adapter);
  }

  /**
   * Unregister an adapter
   */
  async unregister(type: string): Promise<void> {
    const adapter = this.adapters.get(type);
    if (adapter) {
      await adapter.destroy();
      this.adapters.delete(type);
    }
  }

  /**
   * Get adapter by type
   */
  get(type: string): AgentAdapter | undefined {
    return this.adapters.get(type);
  }

  /**
   * Get all registered adapters
   */
  getAll(): AgentAdapter[] {
    return Array.from(this.adapters.values());
  }

  /**
   * Initialize all adapters
   */
  async initializeAll(): Promise<void> {
    for (const adapter of this.adapters.values()) {
      await adapter.initialize();
    }
  }

  /**
   * Start all adapters
   */
  async startAll(): Promise<void> {
    for (const adapter of this.adapters.values()) {
      await adapter.start();
    }
  }

  /**
   * Stop all adapters
   */
  async stopAll(): Promise<void> {
    for (const adapter of this.adapters.values()) {
      await adapter.stop();
    }
  }

  /**
   * Destroy all adapters
   */
  async destroyAll(): Promise<void> {
    for (const adapter of this.adapters.values()) {
      await adapter.destroy();
    }
    this.adapters.clear();
  }

  /**
   * Check if any adapter is running
   */
  hasRunningAdapter(): boolean {
    for (const adapter of this.adapters.values()) {
      if (adapter.isRunning()) {
        return true;
      }
    }
    return false;
  }

  /**
   * Get running adapters
   */
  getRunningAdapters(): AgentAdapter[] {
    return this.getAll().filter(a => a.isRunning());
  }
}

/**
 * Create adapter manager
 */
export function createAdapterManager(agent: Agent): AdapterManager {
  return new AdapterManager(agent);
}
