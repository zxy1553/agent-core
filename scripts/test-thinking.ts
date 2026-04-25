/**
 * Test script: check if Venus API returns thinking/reasoning fields
 * Usage: npx ts-node scripts/test-thinking.ts
 */
import 'dotenv/config';

const VENUS_API_KEY = process.env.VENUS_API_KEY!;
const VENUS_BASE_URL = process.env.VENUS_BASE_URL!;
const VENUS_MODEL = process.env.VENUS_MODEL || 'gpt-5.4';

async function testStreaming() {
  console.log('=== Streaming Test ===');
  console.log(`URL: ${VENUS_BASE_URL}/chat/completions`);
  console.log(`Model: ${VENUS_MODEL}`);
  console.log('');

  const body = {
    model: VENUS_MODEL,
    stream: true,
    stream_options: { include_usage: true },
    messages: [
      { role: 'user', content: 'What is 15 * 37? Think step by step.' },
    ],
    max_completion_tokens: 2048,
  };

  const resp = await fetch(`${VENUS_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${VENUS_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    console.error(`HTTP ${resp.status}: ${await resp.text()}`);
    return;
  }

  const reader = resp.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let chunkCount = 0;
  const seenDeltaKeys = new Set<string>();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const payload = line.slice(6).trim();
      if (payload === '[DONE]') {
        console.log('\n--- [DONE] ---');
        continue;
      }

      try {
        const json = JSON.parse(payload);
        chunkCount++;

        // Log first 3 chunks fully to see structure
        if (chunkCount <= 3) {
          console.log(`\nChunk #${chunkCount} (full):`);
          console.log(JSON.stringify(json, null, 2));
        }

        // Check delta keys
        const choices = json.choices as Array<Record<string, unknown>> | undefined;
        if (choices && choices.length > 0) {
          const delta = choices[0].delta as Record<string, unknown> | undefined;
          if (delta) {
            for (const key of Object.keys(delta)) {
              if (!seenDeltaKeys.has(key)) {
                seenDeltaKeys.add(key);
                console.log(`\n>>> New delta key found: "${key}" (chunk #${chunkCount})`);
                console.log(`    Value: ${JSON.stringify(delta[key]).slice(0, 200)}`);
              }
            }
          }

          // Check top-level choice keys beyond delta
          for (const key of Object.keys(choices[0])) {
            const choiceKey = `choice.${key}`;
            if (!seenDeltaKeys.has(choiceKey)) {
              seenDeltaKeys.add(choiceKey);
              if (!['index', 'delta', 'finish_reason', 'logprobs'].includes(key)) {
                console.log(`\n>>> New choice-level key: "${key}" (chunk #${chunkCount})`);
                console.log(`    Value: ${JSON.stringify(choices[0][key]).slice(0, 200)}`);
              }
            }
          }
        }

        // Check top-level keys
        for (const key of Object.keys(json)) {
          const topKey = `top.${key}`;
          if (!seenDeltaKeys.has(topKey)) {
            seenDeltaKeys.add(topKey);
            if (!['id', 'object', 'created', 'model', 'choices', 'usage', 'system_fingerprint'].includes(key)) {
              console.log(`\n>>> New top-level key: "${key}" (chunk #${chunkCount})`);
              console.log(`    Value: ${JSON.stringify(json[key]).slice(0, 200)}`);
            }
          }
        }

        // Log usage chunk
        if (json.usage) {
          console.log(`\nUsage chunk:`);
          console.log(JSON.stringify(json.usage, null, 2));
        }
      } catch {
        // ignore parse errors
      }
    }
  }

  console.log(`\n=== Summary ===`);
  console.log(`Total chunks: ${chunkCount}`);
  console.log(`All delta keys seen: ${[...seenDeltaKeys].filter(k => !k.includes('.')).join(', ')}`);
  console.log(`All choice keys: ${[...seenDeltaKeys].filter(k => k.startsWith('choice.')).map(k => k.slice(7)).join(', ')}`);
  console.log(`All top-level keys: ${[...seenDeltaKeys].filter(k => k.startsWith('top.')).map(k => k.slice(4)).join(', ')}`);
}

async function testToolCall() {
  console.log('\n\n=== Tool Call Streaming Test ===\n');

  const body = {
    model: VENUS_MODEL,
    stream: true,
    stream_options: { include_usage: true },
    messages: [
      { role: 'user', content: 'What is the weather in Beijing today?' },
    ],
    tools: [
      {
        type: 'function',
        function: {
          name: 'get_weather',
          description: 'Get the current weather for a given city',
          parameters: {
            type: 'object',
            properties: {
              city: { type: 'string', description: 'City name' },
            },
            required: ['city'],
          },
        },
      },
    ],
    max_completion_tokens: 1024,
  };

  const resp = await fetch(`${VENUS_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${VENUS_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    console.error(`HTTP ${resp.status}: ${await resp.text()}`);
    return;
  }

  const reader = resp.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let chunkCount = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const payload = line.slice(6).trim();
      if (payload === '[DONE]') {
        console.log('\n--- [DONE] ---');
        continue;
      }

      try {
        const json = JSON.parse(payload);
        chunkCount++;
        // Print every chunk for tool calls (usually fewer chunks)
        console.log(`\nChunk #${chunkCount}:`);
        console.log(JSON.stringify(json, null, 2));
      } catch { /* ignore */ }
    }
  }
  console.log(`\nTotal chunks: ${chunkCount}`);
}

async function testNonStreaming() {
  console.log('\n\n=== Non-Streaming Test ===\n');

  const body = {
    model: VENUS_MODEL,
    stream: false,
    messages: [
      { role: 'user', content: 'What is 2+2?' },
    ],
    max_completion_tokens: 256,
  };

  const resp = await fetch(`${VENUS_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${VENUS_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    console.error(`HTTP ${resp.status}: ${await resp.text()}`);
    return;
  }

  const json = await resp.json() as Record<string, any>;

  // Print full response to see all fields
  console.log('Full response (keys at each level):');
  console.log('Top-level keys:', Object.keys(json));

  if (json.choices && json.choices[0]) {
    console.log('Choice keys:', Object.keys(json.choices[0]));
    console.log('Message keys:', Object.keys(json.choices[0].message || {}));
    console.log('\nFull choice[0]:');
    console.log(JSON.stringify(json.choices[0], null, 2).slice(0, 2000));
  }

  // Look for any thinking-related fields anywhere
  const thinkingKeys = ['thinking', 'reasoning', 'thought', 'reasoning_content', 'think'];
  for (const key of thinkingKeys) {
    if (json[key] !== undefined) {
      console.log(`\n>>> Found top-level "${key}":`, JSON.stringify(json[key]).slice(0, 500));
    }
    if (json.choices?.[0]?.message?.[key] !== undefined) {
      console.log(`\n>>> Found message.${key}:`, JSON.stringify(json.choices[0].message[key]).slice(0, 500));
    }
  }
}

(async () => {
  try {
    await testStreaming();
    await testToolCall();
    await testNonStreaming();
  } catch (err) {
    console.error('Error:', err);
  }
})();
