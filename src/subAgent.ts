/**
 * Sub-Agent System (Feature #18)
 *
 * Provides multi-agent support where a parent agent can spawn specialized
 * sub-agents with isolated conversation contexts and scoped tool access.
 *
 * Key components:
 * - SubAgentManager: lifecycle coordinator for sub-agents
 * - createSubAgentTools(): factory producing spawn_agent, send_input, wait, close_agent
 *
 * Design references:
 * - Codex: spawn_agent / send_input / wait / close_agent with depth limiting
 * - Gemini CLI: LocalAgentExecutor with isolated tool registries
 * - OpenCode: TaskTool with child sessions and permission isolation
 */

import type { Agent } from './agent';
import type { ToolDefinition, AgentRunResult, RunOptions, AgentStreamEvent } from './types';
import { AgentStreamEventType, ToolErrorType } from './types';
import { ConversationSession } from './session';
import { runAgent } from './runner';
import { getLogger } from './logger';
import type { TeamManager } from './team';

export interface SpawnSubAgentOptions {
  message: string;
  agentType?: string;
  teamName?: string;
  name?: string;
  model?: string;
}

export interface CreateSubAgentToolsOptions {
  teamManager?: TeamManager;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Default maximum spawn depth to prevent infinite recursion. */
export const DEFAULT_MAX_DEPTH = 1;

/** Default maximum number of concurrent sub-agents. */
export const DEFAULT_MAX_CONCURRENT = 5;

/** Default wait timeout in milliseconds. */
export const DEFAULT_WAIT_TIMEOUT_MS = 30_000;

/** Minimum wait timeout to prevent tight polling loops. */
export const MIN_WAIT_TIMEOUT_MS = 1_000;

/** Maximum wait timeout. */
export const MAX_WAIT_TIMEOUT_MS = 300_000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Sub-agent lifecycle states. */
export type SubAgentState = 'running' | 'completed' | 'failed' | 'aborted';

/** Configuration for the SubAgentManager. */
export interface SubAgentManagerConfig {
  /** Maximum nesting depth for sub-agent spawning. Default: 3. */
  maxDepth?: number;
  /** Maximum number of concurrent sub-agents. Default: 5. */
  maxConcurrent?: number;
  /** Current spawn depth (tracked internally for nesting). Default: 0. */
  currentDepth?: number;
  /** Parent agent used as the template for sub-agent config. */
  parentAgent: Agent;
  /** Tools available to the parent (sub-agents inherit a subset). */
  parentTools: ToolDefinition[];
  /** Emit a stream event upward to the parent's event handler. */
  emitEvent?: (event: AgentStreamEvent) => void;
  /** AbortSignal from the parent -- propagated to all sub-agents. */
  parentSignal?: AbortSignal;
  /** Model override for sub-agents. */
  model?: string;
  /** RunOptions overrides applied to each sub-agent run. */
  runOptions?: Partial<RunOptions>;
  /** Optional team manager used for team-aware teammate spawning. */
  teamManager?: TeamManager;
}

/** Runtime info for a single sub-agent. */
export interface SubAgentInfo {
  /** Unique identifier for this sub-agent. */
  id: string;
  /** Current lifecycle state. */
  state: SubAgentState;
  /** The conversation session (isolated). */
  session: ConversationSession;
  /** AbortController for this sub-agent. */
  abortController: AbortController;
  /** Promise that resolves when the sub-agent finishes. */
  done: Promise<void>;
  /** The agent run result (populated on completion). */
  result?: AgentRunResult;
  /** Spawn depth of this sub-agent. */
  depth: number;
  /** Creation timestamp. */
  createdAt: number;
}

/** Result returned by the wait() operation for a single agent. */
export interface SubAgentWaitResult {
  id: string;
  status: SubAgentState;
  result?: string;
}

// ---------------------------------------------------------------------------
// Logger
// ---------------------------------------------------------------------------

function log() { return getLogger().child('SubAgent'); }

// ---------------------------------------------------------------------------
// ID generator
// ---------------------------------------------------------------------------

let subAgentIdCounter = 0;

function generateSubAgentId(): string {
  return `subagent_${Date.now()}_${++subAgentIdCounter}`;
}

/** Reset the ID counter (for testing). */
export function resetSubAgentIdCounter(): void {
  subAgentIdCounter = 0;
}

// ---------------------------------------------------------------------------
// SubAgentManager
// ---------------------------------------------------------------------------

/**
 * SubAgentManager -- coordinates the lifecycle of spawned sub-agents.
 *
 * Responsibilities:
 * - Enforce depth and concurrency limits
 * - Spawn sub-agents with isolated sessions
 * - Manage abort propagation from parent
 * - Provide wait/close semantics for the parent agent
 */
export class SubAgentManager {
  private agents: Map<string, SubAgentInfo> = new Map();
  private config: Required<Pick<SubAgentManagerConfig, 'maxDepth' | 'maxConcurrent'>> & SubAgentManagerConfig;

  constructor(config: SubAgentManagerConfig) {
    this.config = {
      ...config,
      maxDepth: config.maxDepth ?? DEFAULT_MAX_DEPTH,
      maxConcurrent: config.maxConcurrent ?? DEFAULT_MAX_CONCURRENT,
      currentDepth: config.currentDepth ?? 0,
    };

    // Listen for parent abort to propagate to all sub-agents
    if (this.config.parentSignal) {
      this.config.parentSignal.addEventListener('abort', () => {
        this.closeAll('parent_aborted').catch((err) => {
          log().warn('Error closing sub-agents on parent abort', {
            error: err instanceof Error ? err.message : String(err),
          });
        });
      });
    }
  }

  // -----------------------------------------------------------------------
  // Public API
  // -----------------------------------------------------------------------

  /**
   * Spawn a new sub-agent with an initial task message.
   *
   * Accepts either the legacy `(message, agentType)` signature or a structured
   * options object for team-aware spawning.
   */
  async spawn(messageOrOptions: string | SpawnSubAgentOptions, agentType?: string): Promise<string> {
    const spawnOptions: SpawnSubAgentOptions = typeof messageOrOptions === 'string'
      ? { message: messageOrOptions, agentType }
      : messageOrOptions;

    const message = spawnOptions.message;

    // Validate message
    if (!message || message.trim().length === 0) {
      throw new Error('Empty message cannot be sent to a sub-agent.');
    }

    if (spawnOptions.teamName && spawnOptions.name) {
      if (!this.config.teamManager) {
        throw new Error('Team manager is not configured for team-based spawning.');
      }
      return await this.config.teamManager.spawnTeammate({
        teamName: spawnOptions.teamName,
        name: spawnOptions.name,
        prompt: message,
        agentType: spawnOptions.agentType,
        model: spawnOptions.model,
      });
    }

    // Check depth limit
    const currentDepth = this.config.currentDepth ?? 0;
    if (currentDepth >= this.config.maxDepth) {
      throw new Error(
        `Sub-agent depth limit reached (max: ${this.config.maxDepth}). ` +
        'Solve the task yourself without spawning further sub-agents.',
      );
    }

    // Check concurrency limit
    const runningCount = this.getRunningCount();
    if (runningCount >= this.config.maxConcurrent) {
      throw new Error(
        `Maximum concurrent sub-agents reached (${this.config.maxConcurrent}). ` +
        'Close an existing sub-agent before spawning a new one.',
      );
    }

    const id = generateSubAgentId();
    const childDepth = currentDepth + 1;

    // Create isolated session
    const session = new ConversationSession({
      model: spawnOptions.model || this.config.model || this.config.parentAgent.model,
      instructions: this.config.parentAgent.instructions,
    });

    // Create abort controller for this sub-agent
    const abortController = new AbortController();

    // Build the sub-agent's tool set -- filter out spawn_agent if at max depth
    const childTools = this.buildChildTools(childDepth);

    // Create the child agent config
    const childAgent = createChildAgent(
      this.config.parentAgent,
      childTools,
      id,
      spawnOptions.agentType,
    );

    // Prepare done promise tracking
    let resolveDone: () => void;
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    // Register the sub-agent
    const info: SubAgentInfo = {
      id,
      state: 'running',
      session,
      abortController,
      done: donePromise,
      depth: childDepth,
      createdAt: Date.now(),
    };
    this.agents.set(id, info);

    // Emit spawn event
    this.emitEvent({
      type: AgentStreamEventType.subagent_spawn,
      message: `Sub-agent spawned: ${id}`,
      data: {
        agentId: id,
        depth: childDepth,
        agentType: spawnOptions.agentType || 'default',
        task: message.substring(0, 200),
      },
    });

    log().info('Sub-agent spawned', {
      agentId: id,
      depth: childDepth,
      agentType: spawnOptions.agentType || 'default',
      parentModel: this.config.parentAgent.model,
    });

    // Execute the sub-agent in the background (non-blocking)
    this.executeSubAgent(id, childAgent, message, session, abortController, resolveDone!);

    return id;
  }

  /**
   * Send a follow-up message to a running sub-agent.
   *
   * Adds a user message to the sub-agent's session. The sub-agent
   * will process it on its next turn.
   */
  async sendInput(id: string, message: string): Promise<string> {
    const info = this.agents.get(id);
    if (!info) {
      throw new Error(`Sub-agent "${id}" not found.`);
    }
    if (info.state !== 'running') {
      throw new Error(
        `Sub-agent "${id}" is not running (state: ${info.state}). Cannot send input.`,
      );
    }

    // Add the message to the sub-agent's session
    info.session.addMessage({ role: 'user', content: message });

    log().info('Input sent to sub-agent', {
      agentId: id,
      messageLength: message.length,
    });

    return `Message delivered to sub-agent ${id}.`;
  }

  /**
   * Wait for one or more sub-agents to reach a terminal state.
   *
   * Returns when all specified agents are done or the timeout elapses.
   */
  async waitForAgents(
    ids: string[],
    timeoutMs?: number,
  ): Promise<SubAgentWaitResult[]> {
    const effectiveTimeout = this.clampTimeout(timeoutMs);

    // Validate all IDs exist
    for (const id of ids) {
      if (!this.agents.has(id)) {
        throw new Error(`Sub-agent "${id}" not found.`);
      }
    }

    const results: SubAgentWaitResult[] = [];

    // Wait with timeout
    const waitPromises = ids.map(async (id) => {
      const info = this.agents.get(id)!;
      if (info.state !== 'running') {
        // Already done
        return {
          id,
          status: info.state,
          result: info.result?.output,
        };
      }

      // Race between done promise and timeout
      const timedOut = Symbol('timedOut');
      const result = await Promise.race([
        info.done.then(() => {
          return {
            id,
            status: info.state,
            result: info.result?.output,
          };
        }),
        new Promise<typeof timedOut>((resolve) =>
          setTimeout(() => resolve(timedOut), effectiveTimeout),
        ),
      ]);

      if (result === timedOut) {
        return {
          id,
          status: info.state,
          result: undefined,
        };
      }

      return result;
    });

    const waitResults = await Promise.all(waitPromises);
    for (const wr of waitResults) {
      results.push(wr as SubAgentWaitResult);
    }

    return results;
  }

  /**
   * Close a specific sub-agent.
   * If running, aborts it first. Returns the final state and output.
   */
  async close(id: string): Promise<SubAgentWaitResult> {
    const info = this.agents.get(id);
    if (!info) {
      throw new Error(`Sub-agent "${id}" not found.`);
    }

    if (info.state === 'running') {
      // Abort the sub-agent
      info.abortController.abort();

      // Brief grace period
      await Promise.race([
        info.done,
        new Promise<void>((resolve) => setTimeout(resolve, 500)),
      ]);

      // If still running after grace period, mark as aborted
      if (info.state === 'running') {
        info.state = 'aborted';
      }
    }

    log().info('Sub-agent closed', {
      agentId: id,
      state: info.state,
    });

    return {
      id,
      status: info.state,
      result: info.result?.output,
    };
  }

  /**
   * Close all sub-agents. Called during parent cleanup.
   */
  async closeAll(reason?: string): Promise<void> {
    const ids = Array.from(this.agents.keys());
    const running = ids.filter((id) => this.agents.get(id)?.state === 'running');

    if (running.length === 0) return;

    log().info('Closing all sub-agents', {
      count: running.length,
      reason: reason || 'cleanup',
    });

    // Abort all running agents
    for (const id of running) {
      const info = this.agents.get(id);
      if (info && info.state === 'running') {
        info.abortController.abort();
      }
    }

    // Wait briefly for all to settle
    await Promise.race([
      Promise.all(running.map((id) => this.agents.get(id)?.done)),
      new Promise<void>((resolve) => setTimeout(resolve, 1000)),
    ]);

    // Mark any still-running as aborted
    for (const id of running) {
      const info = this.agents.get(id);
      if (info && info.state === 'running') {
        info.state = 'aborted';
      }
    }
  }

  /**
   * Get info for a specific sub-agent.
   */
  get(id: string): SubAgentInfo | undefined {
    return this.agents.get(id);
  }

  /**
   * List all sub-agents.
   */
  listAll(): SubAgentInfo[] {
    return Array.from(this.agents.values());
  }

  /**
   * Get the number of currently running sub-agents.
   */
  getRunningCount(): number {
    let count = 0;
    for (const info of this.agents.values()) {
      if (info.state === 'running') count++;
    }
    return count;
  }

  // -----------------------------------------------------------------------
  // Internal
  // -----------------------------------------------------------------------

  /**
   * Execute a sub-agent's LLM loop in the background.
   */
  private executeSubAgent(
    id: string,
    childAgent: Agent,
    message: string,
    session: ConversationSession,
    abortController: AbortController,
    resolveDone: () => void,
  ): void {
    const runOpts: RunOptions = {
      ...this.config.runOptions,
      session,
      signal: abortController.signal,
      maxTurns: this.config.runOptions?.maxTurns ?? 10,
      stream: false,
    };

    runAgent(childAgent, message, runOpts).then(
      (result) => {
        const info = this.agents.get(id);
        if (!info || info.state !== 'running') {
          resolveDone();
          return;
        }

        info.state = result.success ? 'completed' : 'failed';
        info.result = result;

        this.emitEvent({
          type: AgentStreamEventType.subagent_complete,
          message: `Sub-agent ${id} ${info.state}`,
          data: {
            agentId: id,
            state: info.state,
            outputLength: result.output?.length ?? 0,
            toolCallCount: result.toolCalls?.length ?? 0,
          },
        });

        log().info('Sub-agent completed', {
          agentId: id,
          state: info.state,
          success: result.success,
          outputLength: result.output?.length ?? 0,
        });

        resolveDone();
      },
      (error: unknown) => {
        const info = this.agents.get(id);
        if (!info || info.state !== 'running') {
          resolveDone();
          return;
        }

        const err = error instanceof Error ? error : new Error(String(error));

        // Check if this was an abort
        if (err.name === 'AbortError' || abortController.signal.aborted) {
          info.state = 'aborted';
        } else {
          info.state = 'failed';
        }
        info.result = {
          success: false,
          output: err.message,
          toolCalls: [],
          error: err,
        };

        log().info('Sub-agent ended with error', {
          agentId: id,
          state: info.state,
          error: err.message,
        });

        resolveDone();
      },
    );
  }

  /**
   * Build the tool set for a child sub-agent.
   * Removes spawn_agent if the child would be at max depth.
   */
  private buildChildTools(childDepth: number): ToolDefinition[] {
    const atMaxDepth = childDepth >= this.config.maxDepth - 1;
    if (atMaxDepth) {
      // Remove all sub-agent tools to prevent further nesting
      return this.config.parentTools.filter(
        (t) => !['spawn_agent', 'send_input', 'wait', 'close_agent'].includes(t.name),
      );
    }
    return [...this.config.parentTools];
  }

  /**
   * Clamp timeout to valid range.
   */
  private clampTimeout(timeoutMs?: number): number {
    if (timeoutMs === undefined) return DEFAULT_WAIT_TIMEOUT_MS;
    return Math.max(MIN_WAIT_TIMEOUT_MS, Math.min(MAX_WAIT_TIMEOUT_MS, timeoutMs));
  }

  /**
   * Emit an event through the parent's event handler.
   */
  private emitEvent(event: AgentStreamEvent): void {
    if (this.config.emitEvent) {
      try {
        this.config.emitEvent(event);
      } catch (err) {
        log().warn('Error in sub-agent event emitter', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Helper: create a child agent from parent config
// ---------------------------------------------------------------------------

function createChildAgent(
  parentAgent: Agent,
  tools: ToolDefinition[],
  childId: string,
  agentType?: string,
): Agent {
  const name = agentType
    ? `${parentAgent.name}/${agentType}/${childId}`
    : `${parentAgent.name}/sub/${childId}`;

  // Use Object.freeze directly instead of createAgent to avoid caching
  // side effects (sub-agents are ephemeral and should not pollute the registry)
  return Object.freeze({
    name,
    instructions: parentAgent.instructions,
    model: parentAgent.model,
    tools,
  });
}

// ---------------------------------------------------------------------------
// Tool Definitions Factory
// ---------------------------------------------------------------------------

/**
 * Create the four sub-agent tools: spawn_agent, send_input, wait, close_agent.
 *
 * These tools are designed to be injected into the parent agent's tool set.
 * They share a SubAgentManager instance that coordinates all sub-agent
 * lifecycles.
 *
 * @param manager - The SubAgentManager to bind the tools to.
 * @returns Array of four ToolDefinition objects.
 */
export function createSubAgentTools(
  manager: SubAgentManager,
  options?: CreateSubAgentToolsOptions,
): ToolDefinition[] {
  const spawnAgentTool: ToolDefinition = {
    name: 'spawn_agent',
    description:
      'Spawn a sub-agent for a well-scoped task. Returns the agent ID for ' +
      'subsequent communication via send_input, wait, and close_agent. ' +
      'Use this to delegate complex subtasks, run tests in isolation, or ' +
      'get a second opinion from a fresh context. When team_name and name are set, ' +
      'the agent is registered as a named teammate with mailbox and shared task access.',
    parameters: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'Initial task for the new agent. Include scope, constraints, and expected output.' },
        agent_type: { type: 'string', description: 'Optional agent type. Use an explicit type when delegating to a specialized agent.' },
        team_name: { type: 'string', description: 'Optional team to register the spawned agent in.' },
        name: { type: 'string', description: 'Human-readable name for the teammate. Required when team_name is set.' },
        model: { type: 'string', description: 'Optional model override for the spawned teammate.' },
      },
      required: ['message'],
    },
    requiresApproval: 'auto',
    supportsParallel: false,
    execute: async (args: Record<string, unknown>) => {
      const message = args.message as string;
      const agentType = args.agent_type as string | undefined;
      const teamName = args.team_name as string | undefined;
      const teammateName = args.name as string | undefined;
      const model = args.model as string | undefined;

      try {
        if (teamName && teammateName) {
          if (!options?.teamManager) {
            throw new Error('Team manager is not available for team spawning.');
          }
          const agentId = await manager.spawn({
            message,
            agentType,
            teamName,
            name: teammateName,
            model,
          });
          return JSON.stringify({ agent_id: agentId, team_name: teamName, name: teammateName });
        }

        const agentId = await manager.spawn({ message, agentType, model });
        return JSON.stringify({ agent_id: agentId });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        return {
          llmContent: `Failed to spawn sub-agent: ${errMsg}`,
          error: {
            message: errMsg,
            type: ToolErrorType.EXECUTION_FAILED,
          },
        };
      }
    },
  };

  const sendInputTool: ToolDefinition = {
    name: 'send_input',
    description:
      'Send a message to an existing sub-agent. The message is added to the ' +
      'sub-agent\'s conversation as a user message.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Agent ID returned by spawn_agent.' },
        message: { type: 'string', description: 'Message to send to the agent.' },
      },
      required: ['id', 'message'],
    },
    requiresApproval: 'never',
    supportsParallel: false,
    execute: async (args: Record<string, unknown>) => {
      const id = args.id as string;
      const message = args.message as string;

      try {
        const result = await manager.sendInput(id, message);
        return result;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        return {
          llmContent: `Failed to send input: ${errMsg}`,
          error: {
            message: errMsg,
            type: ToolErrorType.EXECUTION_FAILED,
          },
        };
      }
    },
  };

  const waitTool: ToolDefinition = {
    name: 'wait',
    description:
      'Wait for sub-agents to reach a terminal state (completed, failed, or ' +
      'aborted). Returns the status and result for each agent. Use timeout_ms ' +
      'to control how long to wait (default: 30s). Prefer longer timeouts to ' +
      'avoid busy polling.',
    parameters: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'Agent IDs to wait on. Pass multiple to wait for all of them.',
        },
        timeout_ms: {
          type: 'number',
          description:
            `Optional timeout in ms. Default: ${DEFAULT_WAIT_TIMEOUT_MS}, ` +
            `min: ${MIN_WAIT_TIMEOUT_MS}, max: ${MAX_WAIT_TIMEOUT_MS}.`,
        },
      },
      required: ['ids'],
    },
    requiresApproval: 'never',
    supportsParallel: false,
    execute: async (args: Record<string, unknown>) => {
      const ids = args.ids as string[];
      const timeoutMs = args.timeout_ms as number | undefined;

      try {
        const results = await manager.waitForAgents(ids, timeoutMs);
        return JSON.stringify(results, null, 2);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        return {
          llmContent: `Failed to wait for agents: ${errMsg}`,
          error: {
            message: errMsg,
            type: ToolErrorType.EXECUTION_FAILED,
          },
        };
      }
    },
  };

  const closeAgentTool: ToolDefinition = {
    name: 'close_agent',
    description:
      'Close a sub-agent when it is no longer needed. If the agent is still ' +
      'running, it will be aborted. Returns the agent\'s last known status ' +
      'and output.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Agent ID to close (from spawn_agent).' },
      },
      required: ['id'],
    },
    requiresApproval: 'never',
    supportsParallel: false,
    execute: async (args: Record<string, unknown>) => {
      const id = args.id as string;

      try {
        const result = await manager.close(id);
        return JSON.stringify(result, null, 2);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        return {
          llmContent: `Failed to close agent: ${errMsg}`,
          error: {
            message: errMsg,
            type: ToolErrorType.EXECUTION_FAILED,
          },
        };
      }
    },
  };

  return [spawnAgentTool, sendInputTool, waitTool, closeAgentTool];
}
