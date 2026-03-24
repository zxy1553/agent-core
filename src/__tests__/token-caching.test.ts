/**
 * Tests for Token / Context Caching (Feature #49)
 *
 * TDD: Tests written to cover all acceptance criteria.
 * Covers:
 * - AC-49.1: LLMUsage cache token fields
 * - AC-49.2: normalizeUsage parses Anthropic-style cache fields
 * - AC-49.3: normalizeUsage parses OpenAI-style nested cache fields
 * - AC-49.4: Cache tokens flow through DetailedUsage to calculateCost
 * - AC-49.5: Backward compatibility when no cache tokens reported
 * - AC-49.6: LLMRequest cacheControl field
 * - AC-49.7: TIMI provider adds cache_control in auto mode
 * - AC-49.8: TIMI provider manual mode (future)
 * - AC-49.9: Venus provider ignores cacheControl
 * - AC-49.10: Config caching.enabled
 * - AC-49.11: Config caching.strategy
 * - AC-49.12: Streaming done events include cache tokens
 * - AC-49.13: Usage events include cache token breakdown
 */

import { normalizeUsage as normalizerNormalizeUsage } from '../llm/normalizer';
import { normalizeUsage as usageNormalizeUsage, calculateCost, createTurnUsageRecord } from '../usage';
import type { LLMUsage, LLMRequest } from '../llm/types';
import type { DetailedUsage, UsagePricing } from '../usage';
import { TIMIProvider } from '../llm/providers/timi';
import { VenusProvider } from '../llm/providers/venus';
import { HttpClient } from '../http/HttpClient';
import type { SSEEvent } from '../http/types';
import type { LLMStreamEvent } from '../llm/types';
import { loadConfig, resetConfig, ConfigSchema } from '../config';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

jest.mock('../http/HttpClient');
jest.mock('../http/transports/NodeFetchTransport');

/** Helper: create temp directory for config tests */
function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agent-core-caching-test-'));
}

function writeConfig(dir: string, filename: string, content: Record<string, unknown>): void {
  fs.writeFileSync(path.join(dir, filename), JSON.stringify(content, null, 2), 'utf-8');
}

function cleanDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Helper: mock TIMI postStream to yield SSE events */
function mockSSEStream(events: SSEEvent[]): void {
  const MockedHttpClient = HttpClient as jest.MockedClass<typeof HttpClient>;
  MockedHttpClient.prototype.postStream.mockResolvedValue(
    (async function* () {
      for (const event of events) {
        yield event;
      }
    })(),
  );
}

/** Helper: mock post for non-streaming */
function mockPostResponse(data: Record<string, unknown>): void {
  const MockedHttpClient = HttpClient as jest.MockedClass<typeof HttpClient>;
  MockedHttpClient.prototype.post.mockResolvedValue({
    data,
    status: 200,
    statusText: 'OK',
    headers: {},
  });
}

/** Collect all events from an async iterable */
async function collectEvents(iterable: AsyncIterable<LLMStreamEvent>): Promise<LLMStreamEvent[]> {
  const events: LLMStreamEvent[] = [];
  for await (const event of iterable) {
    events.push(event);
  }
  return events;
}

function makeRequest(overrides: Partial<LLMRequest> = {}): LLMRequest {
  return {
    model: 'test-model',
    messages: [{ role: 'user', content: 'hello' }],
    ...overrides,
  };
}

// ============================================================================
// AC-49.1: LLMUsage interface includes cache token fields
// ============================================================================

describe('AC-49.1: LLMUsage cache token fields', () => {
  test('LLMUsage can include optional cacheReadTokens and cacheWriteTokens', () => {
    const usage: LLMUsage = {
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
      cacheReadTokens: 80,
      cacheWriteTokens: 20,
    };

    expect(usage.cacheReadTokens).toBe(80);
    expect(usage.cacheWriteTokens).toBe(20);
  });

  test('LLMUsage without cache fields is still valid (backward compatible)', () => {
    const usage: LLMUsage = {
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
    };

    expect(usage.cacheReadTokens).toBeUndefined();
    expect(usage.cacheWriteTokens).toBeUndefined();
  });
});

// ============================================================================
// AC-49.2: normalizeUsage parses Anthropic-style cache fields
// ============================================================================

describe('AC-49.2: normalizeUsage Anthropic-style cache fields', () => {
  test('parses cache_read_input_tokens and cache_creation_input_tokens', () => {
    const raw = {
      input_tokens: 200,
      output_tokens: 500,
      cache_read_input_tokens: 1800,
      cache_creation_input_tokens: 248,
    };

    const result = normalizerNormalizeUsage(raw);

    expect(result.inputTokens).toBe(200);
    expect(result.outputTokens).toBe(500);
    expect(result.cacheReadTokens).toBe(1800);
    expect(result.cacheWriteTokens).toBe(248);
  });

  test('parses only cache_read without cache_write', () => {
    const raw = {
      input_tokens: 100,
      output_tokens: 50,
      cache_read_input_tokens: 500,
    };

    const result = normalizerNormalizeUsage(raw);

    expect(result.cacheReadTokens).toBe(500);
    expect(result.cacheWriteTokens).toBeUndefined();
  });

  test('parses only cache_write without cache_read (first request)', () => {
    const raw = {
      input_tokens: 100,
      output_tokens: 50,
      cache_creation_input_tokens: 300,
    };

    const result = normalizerNormalizeUsage(raw);

    expect(result.cacheReadTokens).toBeUndefined();
    expect(result.cacheWriteTokens).toBe(300);
  });
});

// ============================================================================
// AC-49.3: normalizeUsage parses OpenAI-style nested cache fields
// ============================================================================

describe('AC-49.3: normalizeUsage OpenAI-style nested cache fields', () => {
  test('parses prompt_tokens_details.cached_tokens', () => {
    const raw = {
      prompt_tokens: 1500,
      completion_tokens: 200,
      total_tokens: 1700,
      prompt_tokens_details: {
        cached_tokens: 1024,
      },
    };

    const result = normalizerNormalizeUsage(raw);

    expect(result.inputTokens).toBe(1500);
    expect(result.outputTokens).toBe(200);
    expect(result.cacheReadTokens).toBe(1024);
    // OpenAI doesn't report write tokens
    expect(result.cacheWriteTokens).toBeUndefined();
  });

  test('handles prompt_tokens_details without cached_tokens', () => {
    const raw = {
      prompt_tokens: 500,
      completion_tokens: 100,
      prompt_tokens_details: {},
    };

    const result = normalizerNormalizeUsage(raw);

    expect(result.cacheReadTokens).toBeUndefined();
    expect(result.cacheWriteTokens).toBeUndefined();
  });

  test('handles prompt_tokens_details being null/undefined', () => {
    const raw = {
      prompt_tokens: 500,
      completion_tokens: 100,
      prompt_tokens_details: null,
    };

    const result = normalizerNormalizeUsage(raw);

    expect(result.cacheReadTokens).toBeUndefined();
  });
});

// ============================================================================
// AC-49.4: Cache tokens flow through DetailedUsage to calculateCost
// ============================================================================

describe('AC-49.4: End-to-end cache token flow to cost calculation', () => {
  const pricing: UsagePricing = {
    input: 3.0,    // $3.00 per million input tokens
    output: 15.0,  // $15.00 per million output tokens
    cacheRead: 0.3,  // $0.30 per million cache-read tokens (10% of input)
    cacheWrite: 3.75, // $3.75 per million cache-write tokens (125% of input)
  };

  test('LLMUsage with cache fields flows through usage normalizer to calculateCost', () => {
    // Simulate: normalizer returns LLMUsage with cache fields
    const llmUsage: LLMUsage = {
      inputTokens: 200,
      outputTokens: 500,
      totalTokens: 700,
      cacheReadTokens: 1800,
      cacheWriteTokens: 248,
    };

    // usage.ts normalizeUsage converts LLMUsage -> DetailedUsage
    const detailed = usageNormalizeUsage(llmUsage);

    expect(detailed.cacheReadTokens).toBe(1800);
    expect(detailed.cacheWriteTokens).toBe(248);

    // Cost calculation includes cache tokens
    const cost = calculateCost(detailed, pricing);

    // 200 * $3/M + 500 * $15/M + 1800 * $0.3/M + 248 * $3.75/M
    // = $0.0006 + $0.0075 + $0.00054 + $0.00093 = $0.00957
    const expected =
      (200 * 3.0) / 1_000_000 +
      (500 * 15.0) / 1_000_000 +
      (1800 * 0.3) / 1_000_000 +
      (248 * 3.75) / 1_000_000;

    expect(cost).toBeCloseTo(expected, 8);
  });

  test('createTurnUsageRecord preserves cache tokens from LLMUsage', () => {
    const llmUsage: LLMUsage = {
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
      cacheReadTokens: 500,
      cacheWriteTokens: 100,
    };

    const record = createTurnUsageRecord(0, 'claude-opus-4', llmUsage, pricing);

    expect(record.usage.cacheReadTokens).toBe(500);
    expect(record.usage.cacheWriteTokens).toBe(100);
    expect(record.cost).toBeGreaterThan(0);
  });
});

// ============================================================================
// AC-49.5: Backward compatibility when no cache tokens
// ============================================================================

describe('AC-49.5: Backward compatibility', () => {
  test('normalizeUsage without any cache fields returns no cache properties', () => {
    const raw = {
      input_tokens: 100,
      output_tokens: 50,
    };

    const result = normalizerNormalizeUsage(raw);

    // cacheReadTokens and cacheWriteTokens should not be present (or be 0)
    expect(result.cacheReadTokens).toBeUndefined();
    expect(result.cacheWriteTokens).toBeUndefined();
    expect(result.inputTokens).toBe(100);
    expect(result.outputTokens).toBe(50);
  });

  test('null usage returns clean defaults without cache fields', () => {
    const result = normalizerNormalizeUsage(null);

    expect(result).toEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
    expect(result.cacheReadTokens).toBeUndefined();
    expect(result.cacheWriteTokens).toBeUndefined();
  });

  test('camelCase cacheReadTokens/cacheWriteTokens are also parsed', () => {
    const raw = {
      inputTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 200,
      cacheWriteTokens: 50,
    };

    const result = normalizerNormalizeUsage(raw);

    expect(result.cacheReadTokens).toBe(200);
    expect(result.cacheWriteTokens).toBe(50);
  });
});

// ============================================================================
// AC-49.6: LLMRequest includes cacheControl field
// ============================================================================

describe('AC-49.6: LLMRequest cacheControl field', () => {
  test('LLMRequest can include cacheControl with enabled and strategy', () => {
    const request: LLMRequest = {
      model: 'test-model',
      messages: [{ role: 'user', content: 'hello' }],
      cacheControl: {
        enabled: true,
        strategy: 'auto',
      },
    };

    expect(request.cacheControl?.enabled).toBe(true);
    expect(request.cacheControl?.strategy).toBe('auto');
  });

  test('LLMRequest without cacheControl is valid', () => {
    const request: LLMRequest = {
      model: 'test-model',
      messages: [{ role: 'user', content: 'hello' }],
    };

    expect(request.cacheControl).toBeUndefined();
  });
});

// ============================================================================
// AC-49.7: TIMI provider adds cache_control in auto mode
// ============================================================================

describe('AC-49.7: TIMI provider cache_control (auto mode)', () => {
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => jest.restoreAllMocks());

  test('adds top-level cache_control when cacheControl.strategy is auto', async () => {
    const provider = new TIMIProvider({
      apiKey: 'test-key',
      baseURL: 'https://api.test.com',
      model: 'test-model',
    });

    mockPostResponse({
      id: 'r', status: 'completed', output: [], usage: {},
    });

    await provider.complete(makeRequest({
      cacheControl: { enabled: true, strategy: 'auto' },
    }));

    const MockedHttpClient = HttpClient as jest.MockedClass<typeof HttpClient>;
    const wireBody = MockedHttpClient.prototype.post.mock.calls[0][1] as Record<string, unknown>;

    expect(wireBody.cache_control).toEqual({ type: 'ephemeral' });
  });

  test('adds cache_control by default when cacheControl is present without strategy', async () => {
    const provider = new TIMIProvider({
      apiKey: 'test-key',
      baseURL: 'https://api.test.com',
      model: 'test-model',
    });

    mockPostResponse({
      id: 'r', status: 'completed', output: [], usage: {},
    });

    await provider.complete(makeRequest({
      cacheControl: { enabled: true },
    }));

    const MockedHttpClient = HttpClient as jest.MockedClass<typeof HttpClient>;
    const wireBody = MockedHttpClient.prototype.post.mock.calls[0][1] as Record<string, unknown>;

    // Default strategy is 'auto'
    expect(wireBody.cache_control).toEqual({ type: 'ephemeral' });
  });

  test('does NOT add cache_control when cacheControl.enabled is false', async () => {
    const provider = new TIMIProvider({
      apiKey: 'test-key',
      baseURL: 'https://api.test.com',
      model: 'test-model',
    });

    mockPostResponse({
      id: 'r', status: 'completed', output: [], usage: {},
    });

    await provider.complete(makeRequest({
      cacheControl: { enabled: false },
    }));

    const MockedHttpClient = HttpClient as jest.MockedClass<typeof HttpClient>;
    const wireBody = MockedHttpClient.prototype.post.mock.calls[0][1] as Record<string, unknown>;

    expect(wireBody.cache_control).toBeUndefined();
  });

  test('does NOT add cache_control when no cacheControl in request', async () => {
    const provider = new TIMIProvider({
      apiKey: 'test-key',
      baseURL: 'https://api.test.com',
      model: 'test-model',
    });

    mockPostResponse({
      id: 'r', status: 'completed', output: [], usage: {},
    });

    await provider.complete(makeRequest());

    const MockedHttpClient = HttpClient as jest.MockedClass<typeof HttpClient>;
    const wireBody = MockedHttpClient.prototype.post.mock.calls[0][1] as Record<string, unknown>;

    expect(wireBody.cache_control).toBeUndefined();
  });
});

// ============================================================================
// AC-49.9: Venus provider ignores cacheControl
// ============================================================================

describe('AC-49.9: Venus provider ignores cacheControl', () => {
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => jest.restoreAllMocks());

  test('Venus does not add any cache_control field even when cacheControl is set', async () => {
    const provider = new VenusProvider({
      apiKey: 'test-key',
      baseURL: 'https://api.test.com',
      model: 'test-model',
    });

    mockPostResponse({
      id: 'r',
      model: 'test-model',
      choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });

    await provider.complete(makeRequest({
      cacheControl: { enabled: true, strategy: 'auto' },
    }));

    const MockedHttpClient = HttpClient as jest.MockedClass<typeof HttpClient>;
    const wireBody = MockedHttpClient.prototype.post.mock.calls[0][1] as Record<string, unknown>;

    // Venus (Chat Completions) should NOT have cache_control
    expect(wireBody.cache_control).toBeUndefined();
  });
});

// ============================================================================
// AC-49.10 / AC-49.11: Config caching section
// ============================================================================

describe('AC-49.10/11: Config caching section', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
    resetConfig();
  });

  afterEach(() => {
    cleanDir(tmpDir);
    resetConfig();
  });

  test('valid caching config passes schema validation', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      caching: {
        enabled: true,
        strategy: 'auto',
      },
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    expect(config.caching?.enabled).toBe(true);
    expect(config.caching?.strategy).toBe('auto');
  });

  test('caching.strategy manual is valid', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      caching: {
        enabled: true,
        strategy: 'manual',
      },
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    expect(config.caching?.strategy).toBe('manual');
  });

  test('caching.enabled false disables caching', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      caching: {
        enabled: false,
      },
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    expect(config.caching?.enabled).toBe(false);
  });

  test('no caching config means undefined (defaults applied at runtime)', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      model: 'test-model',
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    expect(config.caching).toBeUndefined();
  });

  test('invalid caching.strategy value fails validation', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      caching: {
        strategy: 'invalid_strategy',
      },
    });

    await expect(loadConfig({ cwd: tmpDir, homeDir: tmpDir }))
      .rejects.toThrow();
  });
});

// ============================================================================
// AC-49.12: Streaming done events include cache tokens
// ============================================================================

describe('AC-49.12: Streaming done events with cache tokens', () => {
  afterEach(() => jest.restoreAllMocks());

  test('TIMI streaming done event includes cache tokens from Anthropic-style usage', async () => {
    const provider = new TIMIProvider({
      apiKey: 'test-key',
      baseURL: 'https://api.test.com',
      model: 'test-model',
    });

    mockSSEStream([
      { event: '', data: JSON.stringify({ type: 'response.output_text.delta', delta: 'Hi' }) },
      { event: '', data: JSON.stringify({
        type: 'response.completed',
        response: {
          id: 'resp_cache',
          status: 'completed',
          usage: {
            input_tokens: 200,
            output_tokens: 50,
            cache_read_input_tokens: 1800,
            cache_creation_input_tokens: 248,
          },
        },
      })},
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));
    const doneEvent = events.find(e => e.type === 'done');

    expect(doneEvent).toBeDefined();
    expect(doneEvent!.usage).toBeDefined();
    expect(doneEvent!.usage!.inputTokens).toBe(200);
    expect(doneEvent!.usage!.outputTokens).toBe(50);
    expect(doneEvent!.usage!.cacheReadTokens).toBe(1800);
    expect(doneEvent!.usage!.cacheWriteTokens).toBe(248);
  });

  test('Venus streaming done event includes cache tokens from OpenAI-style usage', async () => {
    const provider = new VenusProvider({
      apiKey: 'test-key',
      baseURL: 'https://api.test.com',
      model: 'test-model',
    });

    mockSSEStream([
      // Content chunk
      { event: '', data: JSON.stringify({
        id: 'chatcmpl-1',
        choices: [{ delta: { content: 'Hi' }, index: 0 }],
      })},
      // Final chunk with usage (stream_options.include_usage)
      { event: '', data: JSON.stringify({
        id: 'chatcmpl-1',
        usage: {
          prompt_tokens: 1500,
          completion_tokens: 200,
          total_tokens: 1700,
          prompt_tokens_details: {
            cached_tokens: 1024,
          },
        },
      })},
    ]);

    const events = await collectEvents(provider.stream(makeRequest()));
    const doneEvent = events.find(e => e.type === 'done');

    expect(doneEvent).toBeDefined();
    expect(doneEvent!.usage).toBeDefined();
    expect(doneEvent!.usage!.inputTokens).toBe(1500);
    expect(doneEvent!.usage!.outputTokens).toBe(200);
    expect(doneEvent!.usage!.cacheReadTokens).toBe(1024);
  });

  test('TIMI non-streaming response includes cache tokens', async () => {
    const provider = new TIMIProvider({
      apiKey: 'test-key',
      baseURL: 'https://api.test.com',
      model: 'test-model',
    });

    mockPostResponse({
      id: 'resp_100',
      model: 'test-model',
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'Hello!' }] }],
      usage: {
        input_tokens: 50,
        output_tokens: 10,
        cache_read_input_tokens: 400,
        cache_creation_input_tokens: 100,
      },
    });

    const response = await provider.complete(makeRequest());

    expect(response.usage.inputTokens).toBe(50);
    expect(response.usage.outputTokens).toBe(10);
    expect(response.usage.cacheReadTokens).toBe(400);
    expect(response.usage.cacheWriteTokens).toBe(100);
  });

  test('Venus non-streaming response includes cache tokens from nested field', async () => {
    const provider = new VenusProvider({
      apiKey: 'test-key',
      baseURL: 'https://api.test.com',
      model: 'test-model',
    });

    mockPostResponse({
      id: 'chatcmpl-100',
      model: 'test-model',
      choices: [{ message: { content: 'Hello!' }, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: 500,
        completion_tokens: 50,
        total_tokens: 550,
        prompt_tokens_details: {
          cached_tokens: 300,
        },
      },
    });

    const response = await provider.complete(makeRequest());

    expect(response.usage.inputTokens).toBe(500);
    expect(response.usage.outputTokens).toBe(50);
    expect(response.usage.cacheReadTokens).toBe(300);
  });
});

// ============================================================================
// AC-49.13: Usage event includes cache token breakdown
// ============================================================================

describe('AC-49.13: Usage data preserves cache tokens through the pipeline', () => {
  test('LLMUsage with cache tokens converts to DetailedUsage with cache tokens', () => {
    const llmUsage: LLMUsage = {
      inputTokens: 200,
      outputTokens: 50,
      totalTokens: 250,
      cacheReadTokens: 1800,
      cacheWriteTokens: 248,
    };

    // usage.ts normalizeUsage converts LLMUsage -> DetailedUsage
    const detailed = usageNormalizeUsage(llmUsage);

    expect(detailed.inputTokens).toBe(200);
    expect(detailed.outputTokens).toBe(50);
    expect(detailed.cacheReadTokens).toBe(1800);
    expect(detailed.cacheWriteTokens).toBe(248);
    expect(detailed.totalTokens).toBe(250);
  });

  test('LLMUsage without cache tokens results in 0 cache in DetailedUsage', () => {
    const llmUsage: LLMUsage = {
      inputTokens: 200,
      outputTokens: 50,
      totalTokens: 250,
    };

    const detailed = usageNormalizeUsage(llmUsage);

    expect(detailed.cacheReadTokens).toBe(0);
    expect(detailed.cacheWriteTokens).toBe(0);
  });
});
