/**
 * Tests for LLM Response Normalizer
 */
import {
  deepCleanNulls,
  normalizeFinishReason,
  normalizeUsage,
  normalizeToolCalls,
  extractContentFromChoices,
  extractContentFromOutput,
} from '../llm/normalizer';

// ---------------------------------------------------------------------------
// deepCleanNulls
// ---------------------------------------------------------------------------

describe('deepCleanNulls', () => {
  it('should remove null values from objects', () => {
    const result = deepCleanNulls({ a: 1, b: null, c: 'hello' });
    expect(result).toEqual({ a: 1, c: 'hello' });
  });

  it('should remove undefined values from objects', () => {
    const result = deepCleanNulls({ a: 1, b: undefined });
    expect(result).toEqual({ a: 1 });
  });

  it('should filter null entries from arrays', () => {
    const result = deepCleanNulls([1, null, 2, undefined, 3]);
    expect(result).toEqual([1, 2, 3]);
  });

  it('should clean nested objects', () => {
    const result = deepCleanNulls({ a: { b: null, c: 1 }, d: 2 });
    expect(result).toEqual({ a: { c: 1 }, d: 2 });
  });

  it('should handle primitives unchanged', () => {
    expect(deepCleanNulls('hello')).toBe('hello');
    expect(deepCleanNulls(42)).toBe(42);
    expect(deepCleanNulls(true)).toBe(true);
  });

  it('should handle null and undefined at top level', () => {
    expect(deepCleanNulls(null)).toBeNull();
    expect(deepCleanNulls(undefined)).toBeUndefined();
  });

  it('should handle deeply nested arrays and objects', () => {
    const result = deepCleanNulls({
      items: [{ name: 'a', value: null }, null, { name: 'b' }],
    });
    expect(result).toEqual({
      items: [{ name: 'a' }, { name: 'b' }],
    });
  });
});

// ---------------------------------------------------------------------------
// normalizeFinishReason
// ---------------------------------------------------------------------------

describe('normalizeFinishReason', () => {
  it('should normalize stop variants', () => {
    expect(normalizeFinishReason('stop')).toBe('stop');
    expect(normalizeFinishReason('end_turn')).toBe('stop');
    expect(normalizeFinishReason('completed')).toBe('stop');
    expect(normalizeFinishReason('complete')).toBe('stop');
  });

  it('should normalize tool_calls variants', () => {
    expect(normalizeFinishReason('tool_calls')).toBe('tool_calls');
    expect(normalizeFinishReason('tool_use')).toBe('tool_calls');
    expect(normalizeFinishReason('requires_action')).toBe('tool_calls');
    expect(normalizeFinishReason('function_call')).toBe('tool_calls');
  });

  it('should normalize length variants', () => {
    expect(normalizeFinishReason('length')).toBe('length');
    expect(normalizeFinishReason('max_tokens')).toBe('length');
    expect(normalizeFinishReason('max_output_tokens')).toBe('length');
    expect(normalizeFinishReason('incomplete')).toBe('length');
  });

  it('should normalize content_filter variants', () => {
    expect(normalizeFinishReason('content_filter')).toBe('content_filter');
    expect(normalizeFinishReason('content_filtered')).toBe('content_filter');
  });

  it('should default null/undefined to stop', () => {
    expect(normalizeFinishReason(null)).toBe('stop');
    expect(normalizeFinishReason(undefined)).toBe('stop');
    expect(normalizeFinishReason('')).toBe('stop');
  });

  it('should treat unknown values as stop', () => {
    expect(normalizeFinishReason('something_weird')).toBe('stop');
  });

  it('should be case-insensitive', () => {
    expect(normalizeFinishReason('STOP')).toBe('stop');
    expect(normalizeFinishReason('Tool_Calls')).toBe('tool_calls');
  });
});

// ---------------------------------------------------------------------------
// normalizeUsage
// ---------------------------------------------------------------------------

describe('normalizeUsage', () => {
  it('should handle null/undefined input', () => {
    expect(normalizeUsage(null)).toEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
    expect(normalizeUsage(undefined)).toEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
  });

  it('should handle snake_case keys (OpenAI style)', () => {
    const result = normalizeUsage({ prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 });
    expect(result).toEqual({ inputTokens: 100, outputTokens: 50, totalTokens: 150 });
  });

  it('should handle Responses API style keys', () => {
    const result = normalizeUsage({ input_tokens: 200, output_tokens: 80 });
    expect(result).toEqual({ inputTokens: 200, outputTokens: 80, totalTokens: 280 });
  });

  it('should handle camelCase keys', () => {
    const result = normalizeUsage({ inputTokens: 300, outputTokens: 100 });
    expect(result).toEqual({ inputTokens: 300, outputTokens: 100, totalTokens: 400 });
  });

  it('should calculate totalTokens if not provided', () => {
    const result = normalizeUsage({ input_tokens: 10, output_tokens: 20 });
    expect(result.totalTokens).toBe(30);
  });

  it('should handle string numeric values', () => {
    const result = normalizeUsage({ input_tokens: '100', output_tokens: '50' } as unknown as Record<string, unknown>);
    expect(result).toEqual({ inputTokens: 100, outputTokens: 50, totalTokens: 150 });
  });
});

// ---------------------------------------------------------------------------
// normalizeToolCalls
// ---------------------------------------------------------------------------

describe('normalizeToolCalls', () => {
  it('should handle null/undefined input', () => {
    expect(normalizeToolCalls(null)).toEqual([]);
    expect(normalizeToolCalls(undefined)).toEqual([]);
  });

  it('should handle empty array', () => {
    expect(normalizeToolCalls([])).toEqual([]);
  });

  it('should normalize standard tool calls', () => {
    const raw = [{
      id: 'call_123',
      type: 'function',
      function: { name: 'read_file', arguments: '{"path":"test.ts"}' },
    }];
    const result = normalizeToolCalls(raw);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('call_123');
    expect(result[0].function.name).toBe('read_file');
    expect(result[0].function.arguments).toBe('{"path":"test.ts"}');
  });

  it('should handle call_id field (Responses API)', () => {
    const raw = [{
      call_id: 'call_abc',
      function: { name: 'search', arguments: '{}' },
    }];
    const result = normalizeToolCalls(raw);
    expect(result[0].id).toBe('call_abc');
  });

  it('should generate fallback id when missing', () => {
    const raw = [{
      function: { name: 'test', arguments: '{}' },
    }];
    const result = normalizeToolCalls(raw);
    expect(result[0].id).toMatch(/^call_/);
  });

  it('should handle non-string arguments (serialize as JSON)', () => {
    const raw = [{
      id: 'call_1',
      function: { name: 'test', arguments: { key: 'value' } },
    }];
    const result = normalizeToolCalls(raw);
    expect(result[0].function.arguments).toBe('{"key":"value"}');
  });

  it('should filter out null entries', () => {
    const raw = [
      { id: 'call_1', function: { name: 'a', arguments: '{}' } },
      null,
      { id: 'call_2', function: { name: 'b', arguments: '{}' } },
    ];
    const result = normalizeToolCalls(raw as unknown[]);
    expect(result).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// extractContentFromChoices (Chat Completions API)
// ---------------------------------------------------------------------------

describe('extractContentFromChoices', () => {
  it('should extract content from a standard response', () => {
    const choices = [{
      message: { content: 'Hello world', tool_calls: undefined },
      finish_reason: 'stop',
    }];
    const result = extractContentFromChoices(choices);
    expect(result.content).toBe('Hello world');
    expect(result.toolCalls).toEqual([]);
    expect(result.finishReason).toBe('stop');
  });

  it('should extract tool calls from choices', () => {
    const choices = [{
      message: {
        content: '',
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{}' } }],
      },
      finish_reason: 'tool_calls',
    }];
    const result = extractContentFromChoices(choices);
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0].function.name).toBe('read_file');
    expect(result.finishReason).toBe('tool_calls');
  });

  it('should handle empty/null choices', () => {
    expect(extractContentFromChoices(null)).toEqual({ content: '', toolCalls: [], finishReason: 'stop' });
    expect(extractContentFromChoices([])).toEqual({ content: '', toolCalls: [], finishReason: 'stop' });
    expect(extractContentFromChoices(undefined)).toEqual({ content: '', toolCalls: [], finishReason: 'stop' });
  });
});

// ---------------------------------------------------------------------------
// extractContentFromOutput (Responses API)
// ---------------------------------------------------------------------------

describe('extractContentFromOutput', () => {
  it('should extract text from message items', () => {
    const output = [{
      type: 'message',
      content: [{ type: 'output_text', text: 'Hello from responses API' }],
    }];
    const result = extractContentFromOutput(output);
    expect(result.content).toBe('Hello from responses API');
    expect(result.finishReason).toBe('stop');
  });

  it('should extract function_call items as tool calls', () => {
    const output = [{
      type: 'function_call',
      call_id: 'call_abc',
      name: 'read_file',
      arguments: '{"path":"test.ts"}',
    }];
    const result = extractContentFromOutput(output);
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0].id).toBe('call_abc');
    expect(result.toolCalls[0].function.name).toBe('read_file');
    expect(result.finishReason).toBe('tool_calls');
  });

  it('should handle mixed message and function_call items', () => {
    const output = [
      { type: 'message', content: [{ type: 'output_text', text: 'I will call a tool.' }] },
      { type: 'function_call', call_id: 'call_1', name: 'search', arguments: '{}' },
    ];
    const result = extractContentFromOutput(output);
    expect(result.content).toBe('I will call a tool.');
    expect(result.toolCalls).toHaveLength(1);
    expect(result.finishReason).toBe('tool_calls');
  });

  it('should handle empty/null output', () => {
    expect(extractContentFromOutput(null)).toEqual({ content: '', toolCalls: [], finishReason: 'stop' });
    expect(extractContentFromOutput([])).toEqual({ content: '', toolCalls: [], finishReason: 'stop' });
    expect(extractContentFromOutput(undefined)).toEqual({ content: '', toolCalls: [], finishReason: 'stop' });
  });

  it('should handle text type content parts', () => {
    const output = [{
      type: 'message',
      content: [{ type: 'text', text: 'fallback text type' }],
    }];
    const result = extractContentFromOutput(output);
    expect(result.content).toBe('fallback text type');
  });
});
