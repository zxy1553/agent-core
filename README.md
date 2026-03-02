# @timi/agent-core

Core agent infrastructure for TIMI API integration, based on OpenAI Agents SDK.

## Installation

```bash
npm install @timi/agent-core
```

## Quick Start

```typescript
import { initializeClient, createAgent, runAgent, defineTool } from '@timi/agent-core';
import { z } from 'zod';

// Initialize the client
initializeClient({
  apiKey: 'your-timi-api-key',
  baseURL: 'https://api.timi.example.com/v1',
});

// Define a tool
const calculatorTool = defineTool(
  'calculator',
  'Perform basic arithmetic operations',
  z.object({
    operation: z.enum(['add', 'subtract', 'multiply', 'divide']),
    a: z.number(),
    b: z.number(),
  }),
  async ({ operation, a, b }) => {
    switch (operation) {
      case 'add': return a + b;
      case 'subtract': return a - b;
      case 'multiply': return a * b;
      case 'divide': return a / b;
    }
  }
);

// Create an agent
const agent = createAgent({
  name: 'MathAgent',
  instructions: 'You are a helpful math assistant. Use the calculator tool when needed.',
  tools: [calculatorTool],
});

// Run the agent
const result = await runAgent(agent, 'What is 25 multiplied by 4?');
console.log(result.output);
```

## Streaming

```typescript
import { runAgentStream, AgentStreamEventType } from '@timi/agent-core';

await runAgentStream(agent, 'Calculate 100 divided by 25', {
  onEvent: (event) => {
    switch (event.type) {
      case AgentStreamEventType.text_delta:
        console.log('Text:', event.content);
        break;
      case AgentStreamEventType.tool_call:
        console.log('Tool called:', event.toolCall?.name);
        break;
      case AgentStreamEventType.done:
        console.log('Complete!');
        break;
    }
  },
});
```

## API Reference

### Client Configuration

- `initializeClient(config: ClientConfig)` - Initialize the OpenAI client
- `getClient()` - Get the initialized client
- `isClientInitialized()` - Check if client is initialized

### Agent Creation

- `createAgent(config: AgentConfig)` - Create a new agent
- `defineTool(name, description, parameters, execute)` - Define a tool
- `AgentStateManager` - Manage agent lifecycle

### Running Agents

- `runAgent(agent, input, options?)` - Run agent (non-streaming)
- `runAgentStream(agent, input, options)` - Run agent with streaming

## License

MIT
