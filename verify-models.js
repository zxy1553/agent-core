/**
 * Verify which DeepSeek models are available.
 * Usage: node verify-models.js
 */
require('dotenv').config();

const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY;
const DEEPSEEK_BASE_URL = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';

const DEEPSEEK_MODELS = [
  'deepseek-v4-flash',
  'deepseek-v4-pro',
];

async function testDeepSeekModel(model) {
  try {
    const res = await fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${DEEPSEEK_API_KEY}`,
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
    console.log(`  [${ok}] DeepSeek / ${model} -- HTTP ${res.status}${detail}`);
    return res.status === 200;
  } catch (err) {
    console.log(`  [FAIL] DeepSeek / ${model} -- Error: ${err.message}`);
    return false;
  }
}

async function main() {
  console.log('=== Model Availability Verification ===\n');

  console.log(`--- DeepSeek API (${DEEPSEEK_BASE_URL}/chat/completions) ---`);
  for (const model of DEEPSEEK_MODELS) {
    await testDeepSeekModel(model);
  }

  console.log('\nDone.');
}

main().catch(console.error);
