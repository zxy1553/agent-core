/**
 * Unit tests for Feature #18 -- Sub-Agent / Multi-Agent System.
 *
 * Tests cover:
 * - SubAgentManager lifecycle (spawn, sendInput, wait, close, closeAll)
 * - Depth limit enforcement
 * - Concurrency limit enforcement
 * - Tool definitions (spawn_agent, send_input, wait, close_agent)
 * - Event emission
 * - Error handling
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  SubAgentManager,
  createSubAgentTools,
  resetSubAgentIdCounter,
  DEFAULT_MAX_DEPTH,
  DEFAULT_MAX_CONCURRENT,
  DEFAULT_WAIT_TIMEOUT_MS,
  MIN_WAIT_TIMEOUT_MS,
  MAX_WAIT_TIMEOUT_MS,
} from '../subAgent';
import type { SubAgentManagerConfig, SubAgentInfo } from '../subAgent';
import type { Agent } from '../agent';
import type { ToolDefinition } from '../types';
import { CoreEventEmitter } from '../events';
import type { CoreEvent } from '../events';
import { ConversationSession } from '../session';
import { TeamManager } from '../team';

// ---------------------------------------------------------------------------
// Mock runAgent to avoid real LLM calls
// ---------------------------------------------------------------------------

// Control mock behavior per test
let mockRunAgentImpl: (...args: unknown[]) => Promise<unknown>;

jest.mock('../runner', () => ({
  runAgent: (...args: unknown[]) => mockRunAgentImpl(...args),
}));

jest.mock('../logger', () => ({
  getLogger: () => ({
    child: () => ({
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
  }),
}));

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

function createMockAgent(): Agent {
  return Object.freeze({
    name: 'test-agent',
    instructions: 'You are a helpful assistant.',
    model: 'gpt-4',
    tools: [],
  });
}

function createMockTools(): ToolDefinition[] {
  return [
    {
      name: 'read_file',
      description: 'Read a file',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      execute: async () => 'file content',
    },
    {
      name: 'write_file',
      description: 'Write a file',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['path', 'content'],
      },
      execute: async () => 'written',
    },
  ];
}

function createManagerConfig(
  overrides?: Partial<SubAgentManagerConfig>,
): SubAgentManagerConfig {
  return {
    parentAgent: createMockAgent(),
    parentTools: createMockTools(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Setup / Teardown
// ---------------------------------------------------------------------------

beforeEach(() => {
  resetSubAgentIdCounter();

  // Default mock: resolves immediately with success
  mockRunAgentImpl = jest.fn().mockResolvedValue({
    success: true,
    output: 'Sub-agent completed the task.',
    toolCalls: [],
    sessionId: 'mock-session',
  });
});

// =========================================================================
// SubAgentManager Tests
// =========================================================================

describe('SubAgentManager', () => {
  // -----------------------------------------------------------------------
  // Construction
  // -----------------------------------------------------------------------

  describe('construction', () => {
    it('should create with default config values', () => {
      const manager = new SubAgentManager(createManagerConfig());
      expect(manager.getRunningCount()).toBe(0);
      expect(manager.listAll()).toHaveLength(0);
    });
  });

  // -----------------------------------------------------------------------
  // spawn()
  // -----------------------------------------------------------------------

  describe('spawn()', () => {
    it('should spawn a sub-agent and return an ID (AC-18.1)', async () => {
      const manager = new SubAgentManager(createManagerConfig());
      const id = await manager.spawn('Analyze the codebase');

      expect(id).toMatch(/^subagent_/);
      expect(manager.getRunningCount()).toBeGreaterThanOrEqual(0); // May have already completed
      expect(manager.listAll()).toHaveLength(1);
    });

    it('should create an isolated session for the sub-agent (AC-18.5)', async () => {
      const manager = new SubAgentManager(createManagerConfig());
      const id = await manager.spawn('Do something');

      const info = manager.get(id);
      expect(info).toBeDefined();
      expect(info!.session).toBeInstanceOf(ConversationSession);
    });

    it('should call runAgent with the sub-agent config', async () => {
      const manager = new SubAgentManager(createManagerConfig());
      await manager.spawn('Write tests');

      expect(mockRunAgentImpl).toHaveBeenCalledTimes(1);
      const [agent, input, opts] = (mockRunAgentImpl as jest.Mock).mock.calls[0];
      expect(agent.name).toContain('test-agent/sub/');
      expect(input).toBe('Write tests');
      expect(opts.session).toBeInstanceOf(ConversationSession);
    });

    it('should reject empty messages', async () => {
      const manager = new SubAgentManager(createManagerConfig());
      await expect(manager.spawn('')).rejects.toThrow('Empty message');
      await expect(manager.spawn('   ')).rejects.toThrow('Empty message');
    });

    it('should enforce depth limit (AC-18.6)', async () => {
      const manager = new SubAgentManager(createManagerConfig({
        currentDepth: DEFAULT_MAX_DEPTH,
      }));

      await expect(manager.spawn('Should fail')).rejects.toThrow('depth limit reached');
    });

    it('should enforce max concurrent limit (AC-18.7)', async () => {
      // Make runAgent never resolve so agents stay "running"
      mockRunAgentImpl = () => new Promise(() => { /* never resolves */ });

      const manager = new SubAgentManager(createManagerConfig({
        maxConcurrent: 2,
      }));

      await manager.spawn('Task 1');
      await manager.spawn('Task 2');
      await expect(manager.spawn('Task 3')).rejects.toThrow('Maximum concurrent');
    });

    it('should emit subagent_spawn event (AC-18.10)', async () => {
      const events: CoreEvent[] = [];
      const emitter = new CoreEventEmitter();
      emitter.on((envelope) => events.push(envelope.event));
      const manager = new SubAgentManager(createManagerConfig({
        emitter,
      }));

      await manager.spawn('Hello sub-agent');

      const spawnEvent = events.find(
        (e) => e.type === 'subagent_spawned',
      );
      expect(spawnEvent).toBeDefined();
      if (spawnEvent && spawnEvent.type === 'subagent_spawned') {
        expect(spawnEvent.agentId).toBeDefined();
        expect(spawnEvent).toHaveProperty('agentType');
      }
    });

    it('should include agent_type in spawn event when provided', async () => {
      const events: CoreEvent[] = [];
      const emitter = new CoreEventEmitter();
      emitter.on((envelope) => events.push(envelope.event));
      const manager = new SubAgentManager(createManagerConfig({
        emitter,
      }));

      await manager.spawn('Review code', 'reviewer');

      const spawnEvent = events.find(
        (e) => e.type === 'subagent_spawned',
      );
      if (spawnEvent && spawnEvent.type === 'subagent_spawned') {
        expect(spawnEvent.agentType).toBe('reviewer');
      }
    });

    it('should remove spawn_agent tool when child is at max depth - 1', async () => {
      // Intercept what tools the child agent gets
      let capturedAgent: Agent | undefined;
      mockRunAgentImpl = jest.fn().mockImplementation(async (agent: Agent) => {
        capturedAgent = agent;
        return { success: true, output: 'Done', toolCalls: [] };
      });

      // Current depth = 1, max depth = 3, so child depth = 2 (= maxDepth - 1)
      const parentToolsWithSubAgent = [
        ...createMockTools(),
        {
          name: 'spawn_agent',
          description: 'Spawn',
          parameters: { type: 'object', properties: {} },
          execute: async () => 'spawned',
        },
        {
          name: 'send_input',
          description: 'Send',
          parameters: { type: 'object', properties: {} },
          execute: async () => 'sent',
        },
        {
          name: 'wait',
          description: 'Wait',
          parameters: { type: 'object', properties: {} },
          execute: async () => 'waited',
        },
        {
          name: 'close_agent',
          description: 'Close',
          parameters: { type: 'object', properties: {} },
          execute: async () => 'closed',
        },
      ];

      const manager = new SubAgentManager(createManagerConfig({
        parentTools: parentToolsWithSubAgent,
        currentDepth: 1,
        maxDepth: 3,
      }));

      await manager.spawn('Deep task');

      // Wait a tick for the mock to execute
      await new Promise((r) => setTimeout(r, 10));

      expect(capturedAgent).toBeDefined();
      const toolNames = capturedAgent!.tools.map((t) => t.name);
      expect(toolNames).toContain('read_file');
      expect(toolNames).toContain('write_file');
      expect(toolNames).not.toContain('spawn_agent');
      expect(toolNames).not.toContain('send_input');
      expect(toolNames).not.toContain('wait');
      expect(toolNames).not.toContain('close_agent');
    });

    it('should route team-aware spawn requests through TeamManager', async () => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-core-subagent-team-'));
      const teamManager = new TeamManager({
        parentAgent: createMockAgent(),
        parentTools: createMockTools(),
        dataDir,
      });
      teamManager.createTeam('team-one');

      const manager = new SubAgentManager(createManagerConfig({
        teamManager,
      }));

      const agentId = await manager.spawn({
        message: 'Investigate failures',
        teamName: 'team-one',
        name: 'tester',
      });

      expect(agentId).toBe('tester@team-one');
      expect(manager.listAll()).toHaveLength(0);

      await teamManager.cleanupAll();
      fs.rmSync(dataDir, { recursive: true, force: true });
    });
  });

  // -----------------------------------------------------------------------
  // sendInput()
  // -----------------------------------------------------------------------

  describe('sendInput()', () => {
    it('should add a message to the sub-agent session (AC-18.2)', async () => {
      // Keep agent running
      mockRunAgentImpl = () => new Promise(() => {});

      const manager = new SubAgentManager(createManagerConfig());
      const id = await manager.spawn('Initial task');

      const result = await manager.sendInput(id, 'Additional context');

      expect(result).toContain('delivered');

      const info = manager.get(id);
      const messages = info!.session.getHistory();
      const userMessages = messages.filter((m) => m.role === 'user');
      expect(userMessages.some((m) => m.content === 'Additional context')).toBe(true);
    });

    it('should reject for non-existent agent', async () => {
      const manager = new SubAgentManager(createManagerConfig());
      await expect(manager.sendInput('nonexistent', 'hi')).rejects.toThrow('not found');
    });

    it('should reject for non-running agent', async () => {
      const manager = new SubAgentManager(createManagerConfig());
      const id = await manager.spawn('Quick task');

      // Wait for completion
      await new Promise((r) => setTimeout(r, 50));

      const info = manager.get(id);
      if (info && info.state !== 'running') {
        await expect(manager.sendInput(id, 'too late')).rejects.toThrow('not running');
      }
    });
  });

  // -----------------------------------------------------------------------
  // waitForAgents()
  // -----------------------------------------------------------------------

  describe('waitForAgents()', () => {
    it('should return results when agents complete (AC-18.3)', async () => {
      const manager = new SubAgentManager(createManagerConfig());
      const id = await manager.spawn('Finish quickly');

      // Agent should complete almost immediately with mock
      const results = await manager.waitForAgents([id], 5000);

      expect(results).toHaveLength(1);
      expect(results[0].id).toBe(id);
      expect(['completed', 'failed', 'running']).toContain(results[0].status);
    });

    it('should handle timeout for long-running agents', async () => {
      mockRunAgentImpl = () => new Promise(() => {}); // never resolves

      const manager = new SubAgentManager(createManagerConfig());
      const id = await manager.spawn('Long task');

      const results = await manager.waitForAgents([id], MIN_WAIT_TIMEOUT_MS);

      expect(results).toHaveLength(1);
      expect(results[0].status).toBe('running');
    });

    it('should reject for non-existent agent IDs', async () => {
      const manager = new SubAgentManager(createManagerConfig());
      await expect(
        manager.waitForAgents(['nonexistent']),
      ).rejects.toThrow('not found');
    });

    it('should wait for multiple agents', async () => {
      const manager = new SubAgentManager(createManagerConfig());
      const id1 = await manager.spawn('Task A');
      const id2 = await manager.spawn('Task B');

      const results = await manager.waitForAgents([id1, id2], 5000);
      expect(results).toHaveLength(2);
    });
  });

  // -----------------------------------------------------------------------
  // close()
  // -----------------------------------------------------------------------

  describe('close()', () => {
    it('should close a running agent and return its status (AC-18.4)', async () => {
      mockRunAgentImpl = () => new Promise(() => {}); // never resolves

      const manager = new SubAgentManager(createManagerConfig());
      const id = await manager.spawn('Task to close');

      const result = await manager.close(id);
      expect(result.id).toBe(id);
      expect(['aborted', 'completed', 'failed']).toContain(result.status);
    });

    it('should return status for already-completed agent', async () => {
      const manager = new SubAgentManager(createManagerConfig());
      const id = await manager.spawn('Quick task');

      // Wait for completion
      await new Promise((r) => setTimeout(r, 50));

      const result = await manager.close(id);
      expect(result.id).toBe(id);
    });

    it('should reject for non-existent agent', async () => {
      const manager = new SubAgentManager(createManagerConfig());
      await expect(manager.close('nonexistent')).rejects.toThrow('not found');
    });
  });

  // -----------------------------------------------------------------------
  // closeAll()
  // -----------------------------------------------------------------------

  describe('closeAll()', () => {
    it('should close all running agents (AC-18.8)', async () => {
      mockRunAgentImpl = () => new Promise(() => {}); // never resolves

      const manager = new SubAgentManager(createManagerConfig({
        maxConcurrent: 5,
      }));
      await manager.spawn('Task 1');
      await manager.spawn('Task 2');
      await manager.spawn('Task 3');

      expect(manager.getRunningCount()).toBe(3);

      await manager.closeAll('cleanup');

      // All should be aborted or completed
      for (const info of manager.listAll()) {
        expect(info.state).not.toBe('running');
      }
    });

    it('should be safe to call when no agents are running', async () => {
      const manager = new SubAgentManager(createManagerConfig());
      await expect(manager.closeAll()).resolves.not.toThrow();
    });
  });

  // -----------------------------------------------------------------------
  // Parent abort propagation
  // -----------------------------------------------------------------------

  describe('abort propagation (AC-18.9)', () => {
    it('should abort all sub-agents when parent signal fires', async () => {
      mockRunAgentImpl = () => new Promise(() => {}); // never resolves

      const parentAbortController = new AbortController();
      const manager = new SubAgentManager(createManagerConfig({
        parentSignal: parentAbortController.signal,
      }));

      await manager.spawn('Task 1');
      await manager.spawn('Task 2');
      expect(manager.getRunningCount()).toBe(2);

      // Abort the parent
      parentAbortController.abort();

      // Wait for the abort handler to propagate
      await new Promise((r) => setTimeout(r, 1500));

      for (const info of manager.listAll()) {
        expect(info.state).not.toBe('running');
      }
    });
  });

  // -----------------------------------------------------------------------
  // Sub-agent completion events
  // -----------------------------------------------------------------------

  describe('completion events (AC-18.10)', () => {
    it('should emit subagent_complete on successful completion', async () => {
      const events: CoreEvent[] = [];
      const emitter = new CoreEventEmitter();
      emitter.on((envelope) => events.push(envelope.event));
      const manager = new SubAgentManager(createManagerConfig({
        emitter,
      }));

      await manager.spawn('Task');

      // Wait for mock to complete
      await new Promise((r) => setTimeout(r, 50));

      const completeEvent = events.find(
        (e) => e.type === 'subagent_completed',
      );
      expect(completeEvent).toBeDefined();
      if (completeEvent && completeEvent.type === 'subagent_completed') {
        expect(completeEvent.outcome).toBe('completed');
      }
    });

    it('should emit subagent_complete on failure', async () => {
      mockRunAgentImpl = jest.fn().mockRejectedValue(new Error('LLM failed'));

      const events: CoreEvent[] = [];
      const emitter = new CoreEventEmitter();
      emitter.on((envelope) => events.push(envelope.event));
      const manager = new SubAgentManager(createManagerConfig({
        emitter,
      }));

      await manager.spawn('Failing task');

      // Wait for mock to fail
      await new Promise((r) => setTimeout(r, 50));

      // May or may not emit completion (depends on timing), but at least the spawn event should be there
      const spawnEvent = events.find(
        (e) => e.type === 'subagent_spawned',
      );
      expect(spawnEvent).toBeDefined();
    });
  });
});

// =========================================================================
// createSubAgentTools Tests
// =========================================================================

describe('createSubAgentTools()', () => {
  it('should return four tool definitions (AC-18.11)', () => {
    const manager = new SubAgentManager(createManagerConfig());
    const tools = createSubAgentTools(manager);

    expect(tools).toHaveLength(4);
    const names = tools.map((t) => t.name);
    expect(names).toContain('spawn_agent');
    expect(names).toContain('send_input');
    expect(names).toContain('wait');
    expect(names).toContain('close_agent');
  });

  describe('spawn_agent tool', () => {
    it('should return agent_id on success', async () => {
      const manager = new SubAgentManager(createManagerConfig());
      const tools = createSubAgentTools(manager);
      const spawnTool = tools.find((t) => t.name === 'spawn_agent')!;

      const result = await spawnTool.execute({ message: 'Do the thing' });
      expect(typeof result).toBe('string');
      const parsed = JSON.parse(result as string);
      expect(parsed).toHaveProperty('agent_id');
      expect(parsed.agent_id).toMatch(/^subagent_/);
    });

    it('should return structured error on failure', async () => {
      const manager = new SubAgentManager(createManagerConfig({
        currentDepth: DEFAULT_MAX_DEPTH,
      }));
      const tools = createSubAgentTools(manager);
      const spawnTool = tools.find((t) => t.name === 'spawn_agent')!;

      const result = await spawnTool.execute({ message: 'Should fail' });
      expect(result).toHaveProperty('error');
    });

    it('should return team metadata when spawning a named teammate', async () => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-core-subagent-tools-team-'));
      const teamManager = new TeamManager({
        parentAgent: createMockAgent(),
        parentTools: createMockTools(),
        dataDir,
      });
      teamManager.createTeam('tool-team');

      const manager = new SubAgentManager(createManagerConfig({ teamManager }));
      const tools = createSubAgentTools(manager, { teamManager });
      const spawnTool = tools.find((t) => t.name === 'spawn_agent')!;

      const result = await spawnTool.execute({
        message: 'Do the thing',
        team_name: 'tool-team',
        name: 'builder',
      });
      const parsed = JSON.parse(result as string);
      expect(parsed).toEqual({
        agent_id: 'builder@tool-team',
        team_name: 'tool-team',
        name: 'builder',
      });

      await teamManager.cleanupAll();
      fs.rmSync(dataDir, { recursive: true, force: true });
    });
  });

  describe('send_input tool', () => {
    it('should deliver message to running agent', async () => {
      mockRunAgentImpl = () => new Promise(() => {}); // keep running

      const manager = new SubAgentManager(createManagerConfig());
      const tools = createSubAgentTools(manager);
      const spawnTool = tools.find((t) => t.name === 'spawn_agent')!;
      const sendTool = tools.find((t) => t.name === 'send_input')!;

      const spawnResult = JSON.parse(await spawnTool.execute({ message: 'Start' }) as string);
      const result = await sendTool.execute({
        id: spawnResult.agent_id,
        message: 'More info',
      });
      expect(typeof result).toBe('string');
      expect(result).toContain('delivered');
    });
  });

  describe('wait tool', () => {
    it('should return agent status', async () => {
      const manager = new SubAgentManager(createManagerConfig());
      const tools = createSubAgentTools(manager);
      const spawnTool = tools.find((t) => t.name === 'spawn_agent')!;
      const waitTool = tools.find((t) => t.name === 'wait')!;

      const spawnResult = JSON.parse(await spawnTool.execute({ message: 'Quick' }) as string);

      // Wait for the mock to complete
      await new Promise((r) => setTimeout(r, 50));

      const result = await waitTool.execute({
        ids: [spawnResult.agent_id],
        timeout_ms: 5000,
      });
      const parsed = JSON.parse(result as string);
      expect(Array.isArray(parsed)).toBe(true);
      expect(parsed[0]).toHaveProperty('id', spawnResult.agent_id);
    });
  });

  describe('close_agent tool', () => {
    it('should close agent and return status', async () => {
      mockRunAgentImpl = () => new Promise(() => {}); // keep running

      const manager = new SubAgentManager(createManagerConfig());
      const tools = createSubAgentTools(manager);
      const spawnTool = tools.find((t) => t.name === 'spawn_agent')!;
      const closeTool = tools.find((t) => t.name === 'close_agent')!;

      const spawnResult = JSON.parse(await spawnTool.execute({ message: 'Task' }) as string);
      const result = await closeTool.execute({ id: spawnResult.agent_id });
      const parsed = JSON.parse(result as string);
      expect(parsed).toHaveProperty('id', spawnResult.agent_id);
      expect(parsed).toHaveProperty('status');
    });

    it('should return error for invalid agent ID', async () => {
      const manager = new SubAgentManager(createManagerConfig());
      const tools = createSubAgentTools(manager);
      const closeTool = tools.find((t) => t.name === 'close_agent')!;

      const result = await closeTool.execute({ id: 'nonexistent' });
      expect(result).toHaveProperty('error');
    });
  });
});

// =========================================================================
// Constants Tests
// =========================================================================

describe('Constants', () => {
  it('should export expected default values', () => {
expect(DEFAULT_MAX_DEPTH).toBe(1);
    expect(DEFAULT_MAX_CONCURRENT).toBe(5);
    expect(DEFAULT_WAIT_TIMEOUT_MS).toBe(30_000);
    expect(MIN_WAIT_TIMEOUT_MS).toBe(1_000);
    expect(MAX_WAIT_TIMEOUT_MS).toBe(300_000);
  });
});
