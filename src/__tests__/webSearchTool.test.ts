/**
 * Tests for Web Search Tool (Feature #42)
 */
import {
  webSearchTool,
  webSearchTools,
  performSearch,
  formatSearchResponse,
  resolveSearchProvider,
  TavilySearchProvider,
  DEFAULT_MAX_RESULTS,
  MAX_MAX_RESULTS,
} from '../tools/webSearchTool';
import type {
  SearchResult,
  SearchResponse,
  SearchOptions,
  SearchProvider,
} from '../tools/webSearchTool';

// ---------------------------------------------------------------------------
// Mock global fetch
// ---------------------------------------------------------------------------
const mockFetch = jest.fn();
(global as unknown as Record<string, unknown>).fetch = mockFetch;

// Store original env and restore after each test
const originalEnv = { ...process.env };
afterEach(() => {
  mockFetch.mockReset();
  process.env = { ...originalEnv };
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Create a mock Tavily API response */
function createTavilyResponse(options: {
  query?: string;
  answer?: string;
  results?: Array<{
    title: string;
    url: string;
    content: string;
    score?: number;
    published_date?: string;
  }>;
  status?: number;
  ok?: boolean;
}) {
  const {
    query = 'test query',
    answer,
    results = [],
    status = 200,
    ok = true,
  } = options;

  const body = JSON.stringify({
    query,
    answer: answer ?? undefined,
    results,
  });

  return {
    ok,
    status,
    statusText: ok ? 'OK' : 'Error',
    json: jest.fn().mockResolvedValue(JSON.parse(body)),
    headers: new Headers({ 'content-type': 'application/json' }),
  } as unknown as Response;
}

const sampleResults = [
  {
    title: 'TypeScript 6.0 Release Notes',
    url: 'https://devblogs.microsoft.com/typescript/announcing-typescript-6-0/',
    content: 'Today we are excited to announce TypeScript 6.0 with isolated declarations.',
    score: 0.95,
    published_date: '2025-03-01',
  },
  {
    title: 'What is new in TypeScript 6.0',
    url: 'https://blog.example.com/ts-6-features',
    content: 'A deep dive into the new features of TypeScript 6.0.',
    score: 0.88,
  },
  {
    title: 'TypeScript 6 Migration Guide',
    url: 'https://example.com/ts6-migration',
    content: 'How to migrate your project from TypeScript 5.x to 6.0.',
    score: 0.75,
  },
];

// ============================================================================
// TavilySearchProvider
// ============================================================================
describe('TavilySearchProvider', () => {
  it('should have name "tavily"', () => {
    const provider = new TavilySearchProvider('test-key');
    expect(provider.name).toBe('tavily');
  });

  it('should call Tavily API with correct parameters', async () => {
    mockFetch.mockResolvedValueOnce(
      createTavilyResponse({
        query: 'typescript 6',
        results: sampleResults,
        answer: 'TypeScript 6.0 introduces isolated declarations...',
      })
    );

    const provider = new TavilySearchProvider('tvly-test-key');
    await provider.search('typescript 6', {
      maxResults: 3,
      searchDepth: 'basic',
      includeAnswer: true,
      topic: 'general',
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, fetchOptions] = mockFetch.mock.calls[0];
    expect(url).toBe('https://api.tavily.com/search');
    expect(fetchOptions.method).toBe('POST');

    const body = JSON.parse(fetchOptions.body);
    expect(body.query).toBe('typescript 6');
    expect(body.api_key).toBe('tvly-test-key');
    expect(body.max_results).toBe(3);
    expect(body.search_depth).toBe('basic');
    expect(body.include_answer).toBe(true);
    expect(body.include_raw_content).toBe(false);
    expect(body.topic).toBe('general');
  });

  it('should return normalized SearchResponse', async () => {
    mockFetch.mockResolvedValueOnce(
      createTavilyResponse({
        query: 'test',
        results: sampleResults.slice(0, 2),
        answer: 'Summary answer',
      })
    );

    const provider = new TavilySearchProvider('tvly-key');
    const response = await provider.search('test');

    expect(response.query).toBe('test');
    expect(response.provider).toBe('tavily');
    expect(response.answer).toBe('Summary answer');
    expect(response.results).toHaveLength(2);
    expect(response.results[0]).toEqual({
      title: 'TypeScript 6.0 Release Notes',
      url: 'https://devblogs.microsoft.com/typescript/announcing-typescript-6-0/',
      snippet: 'Today we are excited to announce TypeScript 6.0 with isolated declarations.',
      score: 0.95,
      publishedDate: '2025-03-01',
    });
    expect(response.results[1].publishedDate).toBeUndefined();
  });

  it('should use default options when none provided', async () => {
    mockFetch.mockResolvedValueOnce(
      createTavilyResponse({ query: 'defaults', results: [] })
    );

    const provider = new TavilySearchProvider('tvly-key');
    await provider.search('defaults');

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.max_results).toBe(DEFAULT_MAX_RESULTS);
    expect(body.search_depth).toBe('basic');
    expect(body.include_answer).toBe(true);
    expect(body.topic).toBe('general');
  });

  it('should handle API error (rate limit 429)', async () => {
    mockFetch.mockResolvedValueOnce(
      createTavilyResponse({ status: 429, ok: false })
    );

    const provider = new TavilySearchProvider('tvly-key');
    await expect(provider.search('test')).rejects.toThrow('rate limit');
  });

  it('should handle API error (401 unauthorized)', async () => {
    mockFetch.mockResolvedValueOnce(
      createTavilyResponse({ status: 401, ok: false })
    );

    const provider = new TavilySearchProvider('tvly-key');
    await expect(provider.search('test')).rejects.toThrow(/invalid.*api.*key|unauthorized/i);
  });

  it('should handle API error (500 server error)', async () => {
    mockFetch.mockResolvedValueOnce(
      createTavilyResponse({ status: 500, ok: false })
    );

    const provider = new TavilySearchProvider('tvly-key');
    await expect(provider.search('test')).rejects.toThrow(/server error|500/i);
  });

  it('should handle network error', async () => {
    mockFetch.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    const provider = new TavilySearchProvider('tvly-key');
    await expect(provider.search('test')).rejects.toThrow('ECONNREFUSED');
  });

  it('should handle response without answer field', async () => {
    mockFetch.mockResolvedValueOnce(
      createTavilyResponse({
        query: 'no answer',
        results: sampleResults.slice(0, 1),
      })
    );

    const provider = new TavilySearchProvider('tvly-key');
    const response = await provider.search('no answer', { includeAnswer: false });

    expect(response.answer).toBeUndefined();
  });
});

// ============================================================================
// resolveSearchProvider
// ============================================================================
describe('resolveSearchProvider', () => {
  it('should return TavilySearchProvider when SEARCH_PROVIDER is "tavily"', () => {
    process.env.SEARCH_PROVIDER = 'tavily';
    process.env.TAVILY_API_KEY = 'tvly-key';
    const provider = resolveSearchProvider();
    expect(provider.name).toBe('tavily');
  });

  it('should default to TavilySearchProvider when SEARCH_PROVIDER is unset', () => {
    delete process.env.SEARCH_PROVIDER;
    process.env.TAVILY_API_KEY = 'tvly-key';
    const provider = resolveSearchProvider();
    expect(provider.name).toBe('tavily');
  });

  it('should throw when SEARCH_PROVIDER is "tavily" but TAVILY_API_KEY is missing', () => {
    process.env.SEARCH_PROVIDER = 'tavily';
    delete process.env.TAVILY_API_KEY;
    expect(() => resolveSearchProvider()).toThrow(/TAVILY_API_KEY/);
  });

  it('should throw when SEARCH_PROVIDER is "tavily" and TAVILY_API_KEY is empty', () => {
    process.env.SEARCH_PROVIDER = 'tavily';
    process.env.TAVILY_API_KEY = '';
    expect(() => resolveSearchProvider()).toThrow(/TAVILY_API_KEY/);
  });

  it('should throw for unsupported provider', () => {
    process.env.SEARCH_PROVIDER = 'google';
    expect(() => resolveSearchProvider()).toThrow(/unsupported.*provider|not supported/i);
  });
});

// ============================================================================
// formatSearchResponse
// ============================================================================
describe('formatSearchResponse', () => {
  const baseResponse: SearchResponse = {
    query: 'typescript 6',
    provider: 'tavily',
    results: [
      {
        title: 'TypeScript 6.0 Release Notes',
        url: 'https://devblogs.microsoft.com/typescript/ts-6/',
        snippet: 'Today we announce TypeScript 6.0.',
        score: 0.95,
        publishedDate: '2025-03-01',
      },
      {
        title: 'TS6 Features',
        url: 'https://example.com/ts6',
        snippet: 'A deep dive into TS6.',
      },
    ],
    answer: 'TypeScript 6.0 introduces isolated declarations.',
  };

  it('should include query in header', () => {
    const output = formatSearchResponse(baseResponse);
    expect(output).toContain('typescript 6');
  });

  it('should include answer when present', () => {
    const output = formatSearchResponse(baseResponse);
    expect(output).toContain('Answer:');
    expect(output).toContain('TypeScript 6.0 introduces isolated declarations.');
  });

  it('should not include Answer section when answer is absent', () => {
    const noAnswer = { ...baseResponse, answer: undefined };
    const output = formatSearchResponse(noAnswer);
    expect(output).not.toContain('Answer:');
  });

  it('should include numbered results with title, URL, and snippet', () => {
    const output = formatSearchResponse(baseResponse);
    expect(output).toContain('[1]');
    expect(output).toContain('TypeScript 6.0 Release Notes');
    expect(output).toContain('https://devblogs.microsoft.com/typescript/ts-6/');
    expect(output).toContain('Today we announce TypeScript 6.0.');
    expect(output).toContain('[2]');
    expect(output).toContain('TS6 Features');
  });

  it('should include metadata footer', () => {
    const output = formatSearchResponse(baseResponse);
    expect(output).toContain('Source: tavily');
    expect(output).toContain('Results: 2');
  });

  it('should handle empty results', () => {
    const empty: SearchResponse = {
      query: 'nonexistent thing',
      provider: 'tavily',
      results: [],
    };
    const output = formatSearchResponse(empty);
    expect(output).toContain('No results found');
    expect(output).toContain('nonexistent thing');
  });
});

// ============================================================================
// performSearch (core logic)
// ============================================================================
describe('performSearch', () => {
  it('should return validation error for empty query', async () => {
    process.env.TAVILY_API_KEY = 'tvly-key';
    const result = await performSearch({ query: '' });
    expect(result).toContain('Error:');
    expect(result).toContain('query must not be empty');
  });

  it('should return validation error for whitespace-only query', async () => {
    process.env.TAVILY_API_KEY = 'tvly-key';
    const result = await performSearch({ query: '   ' });
    expect(result).toContain('Error:');
    expect(result).toContain('query must not be empty');
  });

  it('should return error when API key is missing', async () => {
    delete process.env.TAVILY_API_KEY;
    delete process.env.SEARCH_PROVIDER;
    const result = await performSearch({ query: 'test' });
    expect(result).toContain('Error:');
    expect(result).toContain('TAVILY_API_KEY');
  });

  it('should return formatted results on success', async () => {
    process.env.TAVILY_API_KEY = 'tvly-key';
    mockFetch.mockResolvedValueOnce(
      createTavilyResponse({
        query: 'typescript 6',
        results: sampleResults.slice(0, 2),
        answer: 'TypeScript 6 summary',
      })
    );

    const result = await performSearch({ query: 'typescript 6', maxResults: 2 });
    expect(result).toContain('typescript 6');
    expect(result).toContain('TypeScript 6.0 Release Notes');
    expect(result).toContain('TypeScript 6 summary');
    expect(result).toContain('[1]');
    expect(result).toContain('[2]');
  });

  it('should clamp max_results to MAX_MAX_RESULTS', async () => {
    process.env.TAVILY_API_KEY = 'tvly-key';
    mockFetch.mockResolvedValueOnce(
      createTavilyResponse({ query: 'test', results: [] })
    );

    await performSearch({ query: 'test', maxResults: 999 });
    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.max_results).toBe(MAX_MAX_RESULTS);
  });

  it('should clamp max_results minimum to 1', async () => {
    process.env.TAVILY_API_KEY = 'tvly-key';
    mockFetch.mockResolvedValueOnce(
      createTavilyResponse({ query: 'test', results: [] })
    );

    await performSearch({ query: 'test', maxResults: 0 });
    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.max_results).toBe(1);
  });

  it('should return error message on rate limit', async () => {
    process.env.TAVILY_API_KEY = 'tvly-key';
    mockFetch.mockResolvedValueOnce(
      createTavilyResponse({ status: 429, ok: false })
    );

    const result = await performSearch({ query: 'test' });
    expect(result).toContain('Error:');
    expect(result).toContain('rate limit');
  });

  it('should return error message on network failure', async () => {
    process.env.TAVILY_API_KEY = 'tvly-key';
    mockFetch.mockRejectedValueOnce(new Error('Network error'));

    const result = await performSearch({ query: 'test' });
    expect(result).toContain('Error:');
    expect(result).toContain('Network error');
  });

  it('should pass searchDepth and topic through', async () => {
    process.env.TAVILY_API_KEY = 'tvly-key';
    mockFetch.mockResolvedValueOnce(
      createTavilyResponse({ query: 'news', results: [] })
    );

    await performSearch({
      query: 'news',
      searchDepth: 'advanced',
      topic: 'news',
    });

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.search_depth).toBe('advanced');
    expect(body.topic).toBe('news');
  });
});

// ============================================================================
// Tool definition shape
// ============================================================================
describe('webSearchTool', () => {
  it('should have name "web_search"', () => {
    expect(webSearchTool.name).toBe('web_search');
  });

  it('should have a description mentioning search', () => {
    expect(webSearchTool.description.toLowerCase()).toContain('search');
  });

  it('should require approval always (network + cost)', () => {
    expect(webSearchTool.requiresApproval).toBe('always');
  });

  it('should support parallel execution', () => {
    expect(webSearchTool.supportsParallel).toBe(true);
  });

  it('should have parameters schema', () => {
    expect(webSearchTool.parameters).toBeDefined();
  });

  it('should execute via the tool interface', async () => {
    process.env.TAVILY_API_KEY = 'tvly-key';
    mockFetch.mockResolvedValueOnce(
      createTavilyResponse({
        query: 'hello world',
        results: [sampleResults[0]],
        answer: 'Hello!',
      })
    );

    const result = await webSearchTool.execute({ query: 'hello world' });
    expect(typeof result).toBe('string');
    expect(result as string).toContain('hello world');
    expect(result as string).toContain('TypeScript 6.0 Release Notes');
  });

  it('should return error string for empty query via execute', async () => {
    const result = await webSearchTool.execute({ query: '' });
    expect(typeof result).toBe('string');
    expect(result as string).toContain('Error:');
  });
});

// ============================================================================
// webSearchTools array
// ============================================================================
describe('webSearchTools', () => {
  it('should export array with one tool', () => {
    expect(webSearchTools).toHaveLength(1);
    expect(webSearchTools[0]).toBe(webSearchTool);
  });
});

// ============================================================================
// Constants
// ============================================================================
describe('constants', () => {
  it('DEFAULT_MAX_RESULTS should be 5', () => {
    expect(DEFAULT_MAX_RESULTS).toBe(5);
  });

  it('MAX_MAX_RESULTS should be 10', () => {
    expect(MAX_MAX_RESULTS).toBe(10);
  });
});

// ============================================================================
// SearchProvider interface contract (duck typing)
// ============================================================================
describe('SearchProvider interface', () => {
  it('should be satisfiable by a custom implementation', async () => {
    const customProvider: SearchProvider = {
      name: 'custom',
      search: async (query: string, _options?: SearchOptions): Promise<SearchResponse> => ({
        query,
        provider: 'custom',
        results: [
          { title: 'Custom Result', url: 'https://custom.example.com', snippet: 'Custom snippet' },
        ],
      }),
    };

    const response = await customProvider.search('test');
    expect(response.provider).toBe('custom');
    expect(response.results).toHaveLength(1);
    expect(response.results[0].title).toBe('Custom Result');
  });
});
