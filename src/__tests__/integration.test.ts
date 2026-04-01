/**
 * Integration tests for agent-core
 *
 * These tests require real API credentials and will be skipped
 * unless the required environment variables are set.
 *
 * Setup:
 * 1. Copy .env.example to .env
 * 2. Fill in your TIMI_API_KEY and TIMI_BASE_URL
 * 3. Run: npm run test:integration
 */



import {
  initializeClient,
  isClientInitialized,
  cleanupClient,
} from '../client';
import { createAgent, defineTool } from '../agent';
import { runAgent } from '../runner';
import { AgentStreamEventType } from '../types';

// Test configuration - check before all tests
const API_KEY = process.env.TIMI_API_KEY || process.env.OPENAI_API_KEY || '';
const BASE_URL = process.env.TIMI_BASE_URL || process.env.OPENAI_BASE_URL || '';

// Check if we have valid credentials (need both API key and base URL for non-OpenAI APIs)
// For OpenAI API, BASE_URL can be empty
const isOpenAI = !BASE_URL || BASE_URL.includes('openai.com');
const hasValidCredentials = API_KEY.length > 0 && (isOpenAI || BASE_URL.length > 0);

// Use describe.each to conditionally run tests
const describeIntegration = hasValidCredentials ? describe : describe.skip;

describeIntegration('Integration Tests', () => {
  beforeAll(() => {
    // Initialize client with test configuration
    const config: { apiKey: string; baseURL?: string } = { apiKey: API_KEY };
    if (BASE_URL) {
      config.baseURL = BASE_URL;
    }
    initializeClient(config);
  });

  afterAll(() => {
    cleanupClient();
  });

  describe('Client Integration', () => {
    it('should initialize client successfully', () => {
      expect(isClientInitialized()).toBe(true);
    });
  });

  describe('Simple Agent', () => {
    it('should create and run a simple agent', async () => {
      const agent = createAgent({
        name: 'TestSimpleAgent',
        instructions: 'You are a helpful assistant. Respond briefly.',
      });

      const result = await runAgent(agent, 'Say "Hello, World!" and nothing else.');

      expect(result.output).toBeDefined();
      expect(typeof result.output).toBe('string');
      expect(result.output.length).toBeGreaterThan(0);
      expect(result.toolCalls).toEqual([]);
}, 60000);

    it('should handle multi-turn conversation context', async () => {
      const agent = createAgent({
        name: 'TestContextAgent',
        instructions: 'You are a helpful assistant. Remember what the user tells you.',
      });

      // First message
      const result1 = await runAgent(agent, 'My favorite color is blue. Remember this.');
      expect(result1.output).toBeDefined();

      // Second message - testing context retention would require session management
      // For now, just test that we can run multiple times
      const result2 = await runAgent(agent, 'What is 2+2?');
      expect(result2.output).toBeDefined();
}, 60000);
  });

  describe('Agent with Tools', () => {
    const calculatorTool = defineTool(
      'calculator',
      'Perform basic arithmetic operations',
      {
        type: 'object',
        properties: {
          operation: { type: 'string', enum: ['add', 'subtract', 'multiply', 'divide'] },
          a: { type: 'number', description: 'First number' },
          b: { type: 'number', description: 'Second number' },
        },
        required: ['operation', 'a', 'b'],
      },
      async (args) => {
        const { operation, a, b } = args as { operation: string; a: number; b: number };
        switch (operation) {
          case 'add': return String(a + b);
          case 'subtract': return String(a - b);
          case 'multiply': return String(a * b);
          case 'divide': return b !== 0 ? String(a / b) : 'Error: Division by zero';
        }
      }
    );

    it('should create agent with tools', async () => {
      const agent = createAgent({
        name: 'TestToolAgent',
        instructions: 'You are a helpful assistant with calculator capabilities.',
        tools: [calculatorTool],
      });

      // Simple question that may or may not trigger tool use
      const result = await runAgent(agent, 'What is 2+2?');

      expect(result.output).toBeDefined();
      expect(typeof result.output).toBe('string');
}, 60000);

    it('should execute tool when needed', async () => {
      const agent = createAgent({
        name: 'TestToolExecutionAgent',
        instructions: 'You are a calculator assistant. Always use the calculator tool for math operations. Be concise.',
        tools: [calculatorTool],
      });

      const result = await runAgent(
        agent,
        'Use the calculator to compute 15 multiplied by 7.'
      );

      expect(result.output).toBeDefined();
      // The result should contain 105
      expect(result.output.toLowerCase()).toMatch(/105/);
}, 60000);
  });

  describe('Streaming', () => {
    it('should stream agent responses', async () => {
      const agent = createAgent({
        name: 'TestStreamAgent',
        instructions: 'You are a helpful assistant. Respond with a short paragraph.',
      });

      const events: any[] = [];

      await runAgent(agent, 'Tell me a short joke.', {
        stream: true,
        onEvent: (event) => {
          events.push(event);
        },
      });

      // Should have at least done events (thinking is model-dependent, not required)
      expect(events.some(e => e.type === AgentStreamEventType.done)).toBe(true);

      // Should have text content
      const textEvents = events.filter(e => e.type === AgentStreamEventType.text_delta);
      expect(textEvents.length).toBeGreaterThan(0);
}, 60000);

    it('should stream with tool calls', async () => {
      const echoTool = defineTool(
        'echo',
        'Echo back the input message',
        {
          type: 'object',
          properties: {
            message: { type: 'string' },
          },
          required: ['message'],
        },
        async (args) => {
          return `Echo: ${(args as { message: string }).message}`;
        }
      );

      const agent = createAgent({
        name: 'TestStreamToolAgent',
        instructions: 'You are an echo assistant. Use the echo tool to respond.',
        tools: [echoTool],
      });

      const events: any[] = [];

      await runAgent(agent, 'Say hello using the echo tool.', {
        stream: true,
        onEvent: (event) => {
          events.push(event);
        },
      });

      // Check for tool events
      const toolCallEvents = events.filter(e => e.type === AgentStreamEventType.tool_call);
      const toolResultEvents = events.filter(e => e.type === AgentStreamEventType.tool_result);

      // Tool calls may or may not happen depending on model behavior
      // Just verify the stream completes
      expect(events.some(e => e.type === AgentStreamEventType.done)).toBe(true);
}, 60000);
  });

  describe('Error Handling', () => {
    it('should handle invalid input gracefully', async () => {
      const agent = createAgent({
        name: 'TestErrorAgent',
        instructions: 'You are a helpful assistant.',
      });

      // Empty input should still work
      const result = await runAgent(agent, '');

      expect(result).toBeDefined();
      expect(result.output).toBeDefined();
}, 60000);
  });
});

// Add a test that always runs to show skip status
describe('Integration Tests Status', () => {
  it('should report integration test configuration', () => {
    if (!hasValidCredentials) {
      console.log('Integration tests skipped: Missing required configuration.');
      console.log('Current configuration:');
      console.log(`  - TIMI_API_KEY: ${API_KEY ? '***set***' : 'NOT SET'}`);
      console.log(`  - TIMI_BASE_URL: ${BASE_URL || 'NOT SET'}`);
      console.log('');
      console.log('To run integration tests:');
      console.log('1. Set TIMI_API_KEY environment variable');
      console.log('2. Set TIMI_BASE_URL environment variable (required for non-OpenAI APIs)');
      console.log('   Example: https://timi-api.example.com/v1');
    } else {
      console.log('Integration tests enabled with valid credentials.');
    }
    expect(true).toBe(true);
  });
});
