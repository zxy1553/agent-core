/**
 * Quick end-to-end smoke test for TIMI API.
 * Tests: basic completion, tool calling, and streaming.
 *
 * Usage: node e2e-smoke.js
 */
require('dotenv').config();
const {
  initializeClient,
  createAgent,
  defineTool,
  runAgent,
} = require('./dist');

const { z } = require('zod');

const API_KEY = process.env.TIMI_API_KEY;
const BASE_URL = process.env.TIMI_BASE_URL;
const MODEL = process.env.TIMI_MODEL || 'gpt-5.4-pro';

async function main() {
  console.log('=== agent-core E2E Smoke Test ===');
  console.log(`API: ${BASE_URL}`);
  console.log(`Model: ${MODEL}`);
  console.log('');

  initializeClient({ apiKey: API_KEY, baseURL: BASE_URL, model: MODEL });

  // Test 1: Simple completion
  console.log('[Test 1] Simple completion...');
  const agent1 = createAgent({
    name: 'SimpleAgent',
    instructions: 'You are a helpful assistant. Respond concisely.',
    model: MODEL,
  });

  const result1 = await runAgent(agent1, 'Say "Hello from agent-core!" and nothing else.');
  console.log(`  Success: ${result1.success}`);
  console.log(`  Output: "${result1.output}"`);
  console.log(`  Tool calls: ${result1.toolCalls.length}`);
  console.log('');

  // Test 2: Tool calling
  console.log('[Test 2] Tool calling...');
  const calcTool = defineTool(
    'calculator',
    'Perform basic arithmetic',
    z.object({
      operation: z.enum(['add', 'subtract', 'multiply', 'divide']),
      a: z.number(),
      b: z.number(),
    }),
    async (args) => {
      const { operation, a, b } = args;
      switch (operation) {
        case 'add': return String(a + b);
        case 'subtract': return String(a - b);
        case 'multiply': return String(a * b);
        case 'divide': return b !== 0 ? String(a / b) : 'Error: division by zero';
      }
    }
  );

  const agent2 = createAgent({
    name: 'ToolAgent',
    instructions: 'You are a calculator assistant. Always use the calculator tool for math. Be concise.',
    model: MODEL,
    tools: [calcTool],
  });

  const result2 = await runAgent(agent2, 'Use the calculator to compute 42 * 13.');
  console.log(`  Success: ${result2.success}`);
  console.log(`  Output: "${result2.output}"`);
  console.log(`  Tool calls: ${result2.toolCalls.length}`);
  if (result2.toolCalls.length > 0) {
    for (const tc of result2.toolCalls) {
      console.log(`    -> ${tc.toolName}(${JSON.stringify(tc.args)}) = ${tc.result}`);
    }
  }
  console.log('');

  // Test 3: Streaming
  console.log('[Test 3] Streaming...');
  const events = [];
  const result3 = await runAgent(agent1, 'Count from 1 to 5, one number per line.', {
    stream: true,
    onEvent: (ev) => events.push(ev),
  });
  console.log(`  Success: ${result3.success}`);
  console.log(`  Output: "${result3.output}"`);
  console.log(`  Stream events: ${events.length}`);
  const textDeltas = events.filter(e => e.type === 'text_delta');
  console.log(`  Text delta events: ${textDeltas.length}`);
  console.log('');

  // Summary
  const allPassed = result1.success && result1.output.length > 0
    && result2.success && result2.output.length > 0 && result2.toolCalls.length > 0
    && result3.success && result3.output.length > 0;

  console.log('=== Summary ===');
  console.log(`Test 1 (Simple): ${result1.success && result1.output.length > 0 ? 'PASS' : 'FAIL'}`);
  console.log(`Test 2 (Tools):  ${result2.success && result2.toolCalls.length > 0 ? 'PASS' : 'FAIL'}`);
  console.log(`Test 3 (Stream): ${result3.success && result3.output.length > 0 ? 'PASS' : 'FAIL'}`);
  console.log(`Overall: ${allPassed ? 'ALL PASSED' : 'SOME FAILED'}`);

  process.exit(allPassed ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
