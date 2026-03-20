/**
 * Verify which models are available on Timi and Venus APIs.
 * Usage: node verify-models.js
 */
require('dotenv').config();

const TIMI_API_KEY = process.env.TIMI_API_KEY;
const TIMI_BASE_URL = process.env.TIMI_BASE_URL;
const VENUS_API_KEY = process.env.VENUS_API_KEY;
const VENUS_BASE_URL = process.env.VENUS_BASE_URL;

const TIMI_MODELS = [
  'gpt-5.4-pro',
  'gpt-5.4',
  'gemini-3.1-pro-preview',
  'gemini-3.1-pro-preview-bft',
  'gemini-2.5-pro',
];

const VENUS_MODELS = [
  'claude-opus-4-6',
  'gpt-5.4',
  'claude-opus-4-5-20251101',
  'claude-sonnet-4-6',
  'gemini-3.1-pro',
  'Kimi-K2.5',
  'kimi-k2.5',
  'GLM-5-FP8',
  'glm-5-fp8',
];

// Timi uses Responses API: POST /responses with { model, input: [...] }
async function testTimiModel(model) {
  try {
    const res = await fetch(`${TIMI_BASE_URL}/responses`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${TIMI_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: model,
        input: [{ role: 'user', content: 'Say hi in one word.' }],
        stream: false,
      }),
    });
    const text = await res.text();
    let detail = '';
    try {
      const json = JSON.parse(text);
      if (json.error) {
        detail = ` | error: ${json.error.message || JSON.stringify(json.error).substring(0, 100)}`;
      } else if (json.output) {
        // Responses API returns output array
        const first = Array.isArray(json.output) ? json.output[0] : json.output;
        const content = first?.content?.[0]?.text || JSON.stringify(first).substring(0, 60);
        detail = ` | reply: "${content.substring(0, 50)}"`;
      } else if (json.id) {
        detail = ` | id: ${json.id}`;
      }
    } catch {
      detail = ` | body: ${text.substring(0, 100)}`;
    }
    const ok = res.status === 200 ? 'OK' : 'FAIL';
    console.log(`  [${ok}] Timi / ${model} -- HTTP ${res.status}${detail}`);
    return res.status === 200;
  } catch (err) {
    console.log(`  [FAIL] Timi / ${model} -- Error: ${err.message}`);
    return false;
  }
}

// Venus uses Chat Completions API: POST /chat/completions with { model, messages: [...] }
async function testVenusModel(model) {
  try {
    const res = await fetch(`${VENUS_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${VENUS_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: model,
        messages: [{ role: 'user', content: 'Say hi in one word.' }],
        stream: false,
      }),
    });
    const text = await res.text();
    let detail = '';
    try {
      const json = JSON.parse(text);
      if (json.error) {
        detail = ` | error: ${json.error.message || JSON.stringify(json.error).substring(0, 100)}`;
      } else if (json.choices && json.choices[0]) {
        const content = json.choices[0].message?.content || '';
        detail = ` | reply: "${content.substring(0, 50)}"`;
      }
    } catch {
      detail = ` | body: ${text.substring(0, 100)}`;
    }
    const ok = res.status === 200 ? 'OK' : 'FAIL';
    console.log(`  [${ok}] Venus / ${model} -- HTTP ${res.status}${detail}`);
    return res.status === 200;
  } catch (err) {
    console.log(`  [FAIL] Venus / ${model} -- Error: ${err.message}`);
    return false;
  }
}

async function main() {
  console.log('=== Model Availability Verification ===\n');

  console.log(`--- Timi API (${TIMI_BASE_URL}/responses) ---`);
  for (const model of TIMI_MODELS) {
    await testTimiModel(model);
  }

  console.log('');
  console.log(`--- Venus API (${VENUS_BASE_URL}/chat/completions) ---`);
  for (const model of VENUS_MODELS) {
    await testVenusModel(model);
  }

  console.log('\nDone.');
}

main().catch(console.error);
