import {
  createAgent,
  defineTool,
  getAgent,
  hasAgent,
  unregisterAgent,
  clearAgents,
} from '../agent';
import type { AgentConfig, ToolDefinition } from '../types';

describe('agent', () => {
  beforeEach(() => {
    clearAgents();
  });

  describe('agent registry', () => {
    it('should register and retrieve agents', () => {
      const config: AgentConfig = {
        name: 'TestAgent',
        instructions: 'You are a test agent',
      };
      createAgent(config);
      expect(getAgent('TestAgent')).toBeDefined();
      expect(getAgent('TestAgent')!.name).toBe('TestAgent');
    });

    it('should check if agent exists', () => {
      expect(hasAgent('NonExistent')).toBe(false);
      createAgent({ name: 'TestAgent', instructions: 'test' });
      expect(hasAgent('TestAgent')).toBe(true);
    });

    it('should unregister agents', () => {
      createAgent({ name: 'TestAgent', instructions: 'test' });
      expect(hasAgent('TestAgent')).toBe(true);
      unregisterAgent('TestAgent');
      expect(hasAgent('TestAgent')).toBe(false);
    });

    it('should clear all agents', () => {
      createAgent({ name: 'Agent1', instructions: 'test1' });
      createAgent({ name: 'Agent2', instructions: 'test2' });
      clearAgents();
      expect(hasAgent('Agent1')).toBe(false);
      expect(hasAgent('Agent2')).toBe(false);
    });
  });

  describe('createAgent', () => {
    it('should create an agent with config and apply defaults', () => {
      const config: AgentConfig = {
        name: 'TestAgent',
        instructions: 'You are a test agent',
      };

      const agent = createAgent(config);

      expect(agent.name).toBe('TestAgent');
      expect(agent.instructions).toBe('You are a test agent');
expect(agent.model).toBe('gpt-5.4-pro'); // DEFAULT_MODEL
      expect(agent.tools).toEqual([]);
    });

    it('should return cached agent if already registered', () => {
      const config: AgentConfig = {
        name: 'TestAgent',
        instructions: 'You are a test agent',
      };

      const agent1 = createAgent(config);
      const agent2 = createAgent(config);
      expect(agent1).toBe(agent2);
    });

    it('should create agent with custom model', () => {
      const config: AgentConfig = {
        name: 'CustomModelAgent',
        instructions: 'You are a test agent',
        model: 'gpt-4',
      };

      const agent = createAgent(config);
      expect(agent.model).toBe('gpt-4');
    });

    it('should create agent with tools', () => {
      const tool: ToolDefinition = {
        name: 'test_tool',
        description: 'A test tool',
        parameters: {
          type: 'object',
          properties: { input: { type: 'string' } },
          required: ['input'],
        },
        execute: jest.fn(),
      };

      const config: AgentConfig = {
        name: 'AgentWithTools',
        instructions: 'You have tools',
        tools: [tool],
      };

      const agent = createAgent(config);

      expect(agent.tools).toHaveLength(1);
      expect(agent.tools[0].name).toBe('test_tool');
    });

    it('should freeze the returned agent', () => {
      const agent = createAgent({ name: 'Frozen', instructions: 'test' });
      expect(Object.isFrozen(agent)).toBe(true);
    });
  });

  describe('defineTool', () => {
    it('should create a tool definition', () => {
      const schema = {
        type: 'object',
        properties: {
          value: { type: 'number' },
        },
        required: ['value'],
      };

      const executor = jest.fn();
      const tool = defineTool(
        'calculator',
        'Performs calculations',
        schema,
        executor,
      );

      expect(tool.name).toBe('calculator');
      expect(tool.description).toBe('Performs calculations');
      expect(tool.parameters).toBe(schema);
      expect(tool.execute).toBeDefined();
    });
  });
});
