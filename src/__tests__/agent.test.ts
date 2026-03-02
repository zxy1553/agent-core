import { z } from 'zod';

// Mock the @openai/agents module
jest.mock('@openai/agents', () => ({
  Agent: jest.fn().mockImplementation((config) => ({
    name: config.name,
    instructions: config.instructions,
    model: config.model,
    tools: config.tools,
  })),
  tool: jest.fn((config) => ({
    name: config.name,
    description: config.description,
    parameters: config.parameters,
    execute: config.execute,
  })),
}));

import { Agent } from '@openai/agents';
import {
  createAgent,
  defineTool,
  AgentStateManager,
  getAgentStateManager,
} from '../agent';
import type { AgentConfig, ToolDefinition } from '../types';

describe('agent', () => {
  let manager: AgentStateManager;

  beforeEach(() => {
    manager = getAgentStateManager();
    manager.clear();
    jest.clearAllMocks();
  });

  describe('AgentStateManager', () => {
    it('should be a singleton', () => {
      const manager1 = AgentStateManager.getInstance();
      const manager2 = AgentStateManager.getInstance();
      expect(manager1).toBe(manager2);
    });

    it('should register and retrieve agents', () => {
      const mockAgent = { name: 'TestAgent' } as unknown as Agent;
      manager.registerAgent('TestAgent', mockAgent);
      expect(manager.getAgent('TestAgent')).toBe(mockAgent);
    });

    it('should check if agent exists', () => {
      expect(manager.hasAgent('NonExistent')).toBe(false);
      const mockAgent = { name: 'TestAgent' } as unknown as Agent;
      manager.registerAgent('TestAgent', mockAgent);
      expect(manager.hasAgent('TestAgent')).toBe(true);
    });

    it('should unregister agents', () => {
      const mockAgent = { name: 'TestAgent' } as unknown as Agent;
      manager.registerAgent('TestAgent', mockAgent);
      expect(manager.hasAgent('TestAgent')).toBe(true);
      manager.unregisterAgent('TestAgent');
      expect(manager.hasAgent('TestAgent')).toBe(false);
    });

    it('should clear all agents', () => {
      const mockAgent1 = { name: 'Agent1' } as unknown as Agent;
      const mockAgent2 = { name: 'Agent2' } as unknown as Agent;
      manager.registerAgent('Agent1', mockAgent1);
      manager.registerAgent('Agent2', mockAgent2);
      manager.clear();
      expect(manager.hasAgent('Agent1')).toBe(false);
      expect(manager.hasAgent('Agent2')).toBe(false);
    });
  });

  describe('createAgent', () => {
    it('should create an agent with config', () => {
      const config: AgentConfig = {
        name: 'TestAgent',
        instructions: 'You are a test agent',
      };

      const agent = createAgent(config);

      expect(Agent).toHaveBeenCalledWith({
        name: 'TestAgent',
        instructions: 'You are a test agent',
        model: 'gpt-5.2-codex',
        tools: [],
      });
      expect(agent.name).toBe('TestAgent');
    });

    it('should return existing agent if already registered', () => {
      const config: AgentConfig = {
        name: 'TestAgent',
        instructions: 'You are a test agent',
      };

      createAgent(config);
      jest.clearAllMocks();

      createAgent(config);
      expect(Agent).not.toHaveBeenCalled();
    });

    it('should create agent with custom model', () => {
      const config: AgentConfig = {
        name: 'CustomModelAgent',
        instructions: 'You are a test agent',
        model: 'gpt-4',
      };

      createAgent(config);

      expect(Agent).toHaveBeenCalledWith({
        name: 'CustomModelAgent',
        instructions: 'You are a test agent',
        model: 'gpt-4',
        tools: [],
      });
    });

    it('should create agent with tools', () => {
      const tool: ToolDefinition = {
        name: 'test_tool',
        description: 'A test tool',
        parameters: z.object({ input: z.string() }),
        execute: jest.fn(),
      };

      const config: AgentConfig = {
        name: 'AgentWithTools',
        instructions: 'You have tools',
        tools: [tool],
      };

      createAgent(config);

      expect(Agent).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'AgentWithTools',
          tools: expect.arrayContaining([
            expect.objectContaining({
              name: 'test_tool',
            }),
          ]),
        })
      );
    });
  });

  describe('defineTool', () => {
    it('should create a tool definition', () => {
      const schema = z.object({
        value: z.number(),
      });

      const executor = jest.fn();
      const tool = defineTool(
        'calculator',
        'Performs calculations',
        schema,
        executor
      );

      expect(tool.name).toBe('calculator');
      expect(tool.description).toBe('Performs calculations');
      expect(tool.parameters).toBe(schema);
      expect(tool.execute).toBe(executor);
    });
  });
});
