/**
 * Quick probe script: test if TIMI_API_KEY has access to specific models.
 *
 * Usage:  npx tsx scripts/test-timi-models.ts
 */

const TIMI_BASE_URL = 'http://api.timiai.woa.com/ai_api_manage/llmproxy';
const API_KEY = process.env.TIMI_API_KEY;

if (!API_KEY) {
  console.error('[ERROR] TIMI_API_KEY environment variable is not set.');
  process.exit(1);
}

const MODELS_TO_TEST = [
  // Original names
  'claude-opus-4-5',
  'claude-sonnet-4-6',
  'claude-opus-4-6',
  // With dots
  'claude-opus-4.5',
  'claude-sonnet-4.6',
  'claude-opus-4.6',
  // Anthropic official naming
  'claude-opus-4-20250514',
  'claude-sonnet-4-20250514',
  // Short names
  'claude-4-opus',
  'claude-4-sonnet',
  // With provider prefix
  'anthropic/claude-opus-4-5',
  'anthropic/claude-sonnet-4-6',
];

interface TestResult {
  model: string;
  status: 'OK' | 'FAIL';
  detail: string;
  latencyMs: number;
}

async function testModel(model: string): Promise<TestResult> {
  const url = `${TIMI_BASE_URL}/chat/completions`;
  const start = Date.now();

  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `${API_KEY}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'Say "hello" and nothing else.' }],
        max_tokens: 128,
        temperature: 0,
        stream: false,
      }),
      signal: AbortSignal.timeout(30_000),
    });

    const latencyMs = Date.now() - start;
    const body = await resp.text();

    if (resp.ok) {
      // Print full response body for debugging
      console.log(`[DEBUG] ${model} full response body:`);
      console.log(body.slice(0, 1000));
      console.log('');
      // Try to extract the assistant reply
      let reply = '';
      try {
        const json = JSON.parse(body);
        reply = json.choices?.[0]?.message?.content ?? '(no content)';
      } catch {
        reply = body.slice(0, 200);
      }
      return { model, status: 'OK', detail: reply.trim(), latencyMs };
    } else {
      // Non-2xx response
      let errMsg = `HTTP ${resp.status}`;
      try {
        const json = JSON.parse(body);
        errMsg += `: ${json.error?.message || json.message || body.slice(0, 200)}`;
      } catch {
        errMsg += `: ${body.slice(0, 200)}`;
      }
      return { model, status: 'FAIL', detail: errMsg, latencyMs };
    }
  } catch (err: unknown) {
    const latencyMs = Date.now() - start;
    const msg = err instanceof Error ? err.message : String(err);
    return { model, status: 'FAIL', detail: msg, latencyMs };
  }
}

async function main() {
  console.log(`Testing ${MODELS_TO_TEST.length} models on Timi API...`);
  console.log(`Base URL: ${TIMI_BASE_URL}`);
  console.log('---');

  const results = await Promise.all(MODELS_TO_TEST.map(testModel));

  // Print results table
  const maxModelLen = Math.max(...results.map(r => r.model.length));
  for (const r of results) {
    const tag = r.status === 'OK' ? '[OK]  ' : '[FAIL]';
    const modelPad = r.model.padEnd(maxModelLen);
    const latency = `${r.latencyMs}ms`.padStart(7);
    console.log(`${tag} ${modelPad}  ${latency}  ${r.detail}`);
  }

  console.log('---');
  const okCount = results.filter(r => r.status === 'OK').length;
  console.log(`Result: ${okCount}/${results.length} models accessible.`);

  // Exit with non-zero if any failed
  if (okCount < results.length) {
    process.exit(1);
  }
}

main();
