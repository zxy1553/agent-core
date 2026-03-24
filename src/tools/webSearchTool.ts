/**
 * Web Search Tool Module (Feature #42)
 * @description Provider-agnostic web search for real-time information grounding.
 * Default backend: Tavily. Future: SearXNG.
 * Design reference: gemini-cli google_web_search, DeerFlow multi-engine approach.
 */
import type { ToolDefinition } from '../types';
import { getLogger } from '../logger';

function log() { return getLogger().child('Tool:WebSearch'); }

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Default number of search results */
export const DEFAULT_MAX_RESULTS = 5;

/** Maximum number of search results */
export const MAX_MAX_RESULTS = 10;

/** Tavily API endpoint */
const TAVILY_API_URL = 'https://api.tavily.com/search';

/** Request timeout in milliseconds */
const REQUEST_TIMEOUT_MS = 30_000;

// ---------------------------------------------------------------------------
// Interfaces (exported for extensibility)
// ---------------------------------------------------------------------------

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  score?: number;
  publishedDate?: string;
}

export interface SearchResponse {
  results: SearchResult[];
  answer?: string;
  query: string;
  provider: string;
}

export interface SearchOptions {
  maxResults?: number;
  searchDepth?: 'basic' | 'advanced';
  includeAnswer?: boolean;
  topic?: 'general' | 'news';
}

export interface SearchProvider {
  readonly name: string;
  search(query: string, options?: SearchOptions): Promise<SearchResponse>;
}

// ---------------------------------------------------------------------------
// Tavily Search Provider
// ---------------------------------------------------------------------------

/**
 * Tavily API response shape (subset of fields we use).
 */
interface TavilyApiResult {
  title: string;
  url: string;
  content: string;
  score?: number;
  published_date?: string;
}

interface TavilyApiResponse {
  query: string;
  answer?: string;
  results: TavilyApiResult[];
}

export class TavilySearchProvider implements SearchProvider {
  readonly name = 'tavily';
  private readonly apiKey: string;

  constructor(apiKey: string) {
    this.apiKey = apiKey;
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResponse> {
    const maxResults = options?.maxResults ?? DEFAULT_MAX_RESULTS;
    const searchDepth = options?.searchDepth ?? 'basic';
    const includeAnswer = options?.includeAnswer ?? true;
    const topic = options?.topic ?? 'general';

    const requestBody = {
      query,
      api_key: this.apiKey,
      max_results: maxResults,
      search_depth: searchDepth,
      include_answer: includeAnswer,
      include_raw_content: false,
      topic,
    };

    log().debug(`Tavily search: query="${query}", depth=${searchDepth}, max=${maxResults}`);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    let response: Response;
    try {
      response = await fetch(TAVILY_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });
    } catch (err: unknown) {
      clearTimeout(timer);
      const error = err as Error;
      if (error.name === 'AbortError') {
        const timeoutError = new Error(
          `Tavily API request timed out after ${REQUEST_TIMEOUT_MS / 1000}s`,
        );
        // Preserve the original error stack for debugging
        timeoutError.stack = `${timeoutError.stack}\nCaused by: ${error.stack}`;
        throw timeoutError;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      if (response.status === 429) {
        throw new Error(
          'Tavily API rate limit exceeded. Free tier allows 1,000 queries/month. ' +
          'Check your usage at https://tavily.com'
        );
      }
      if (response.status === 401) {
        throw new Error(
          'Tavily API unauthorized -- invalid API key. ' +
          'Verify your TAVILY_API_KEY in .env'
        );
      }
      throw new Error(`Tavily API server error (HTTP ${response.status})`);
    }

    const data = (await response.json()) as TavilyApiResponse;

    // Normalize into SearchResponse
    const results: SearchResult[] = data.results.map((r) => {
      const result: SearchResult = {
        title: r.title,
        url: r.url,
        snippet: r.content,
      };
      if (r.score !== undefined) result.score = r.score;
      if (r.published_date) result.publishedDate = r.published_date;
      return result;
    });

    return {
      query,
      provider: this.name,
      results,
      answer: data.answer || undefined,
    };
  }
}

// ---------------------------------------------------------------------------
// Provider resolver
// ---------------------------------------------------------------------------

/**
 * Resolve the SearchProvider based on environment configuration.
 * Reads SEARCH_PROVIDER env var (default: "tavily").
 */
export function resolveSearchProvider(): SearchProvider {
  const providerName = (process.env.SEARCH_PROVIDER || 'tavily').toLowerCase();

  switch (providerName) {
    case 'tavily': {
      const apiKey = process.env.TAVILY_API_KEY;
      if (!apiKey || apiKey.trim() === '') {
        throw new Error(
          'TAVILY_API_KEY is not set. Get a free API key at https://tavily.com and add it to your .env file:\n' +
          '  TAVILY_API_KEY=tvly-your-key-here'
        );
      }
      return new TavilySearchProvider(apiKey);
    }
    default:
      throw new Error(
        `Unsupported search provider "${providerName}". ` +
        'Currently supported: tavily. Set SEARCH_PROVIDER=tavily in your .env file.'
      );
  }
}

// ---------------------------------------------------------------------------
// Output formatting
// ---------------------------------------------------------------------------

/**
 * Format a SearchResponse into a human-readable string for LLM consumption.
 */
export function formatSearchResponse(response: SearchResponse): string {
  const lines: string[] = [];

  lines.push(`Web Search Results for: "${response.query}"`);
  lines.push('');

  if (response.answer) {
    lines.push(`Answer: ${response.answer}`);
    lines.push('');
  }

  if (response.results.length === 0) {
    lines.push(`No results found for: "${response.query}"`);
    lines.push('');
  } else {
    for (let i = 0; i < response.results.length; i++) {
      const r = response.results[i];
      lines.push(`[${i + 1}] ${r.title}`);
      lines.push(`    URL: ${r.url}`);
      lines.push(`    ${r.snippet}`);
      lines.push('');
    }
  }

  lines.push('---');
  lines.push(`Source: ${response.provider} | Results: ${response.results.length}`);

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Core search logic (exported for testing)
// ---------------------------------------------------------------------------

export interface PerformSearchParams {
  query: string;
  maxResults?: number;
  searchDepth?: 'basic' | 'advanced';
  topic?: 'general' | 'news';
}

/**
 * Perform a web search and return formatted results.
 * Separated from the tool definition for testability.
 */
export async function performSearch(params: PerformSearchParams): Promise<string> {
  const { query, searchDepth, topic } = params;

  // Validate query
  if (!query || query.trim() === '') {
    return 'Error: query must not be empty.';
  }

  // Resolve provider (catches missing API key etc.)
  let provider: SearchProvider;
  try {
    provider = resolveSearchProvider();
  } catch (err: unknown) {
    return `Error: ${(err as Error).message}`;
  }

  // Clamp maxResults
  const maxResults = Math.max(1, Math.min(params.maxResults ?? DEFAULT_MAX_RESULTS, MAX_MAX_RESULTS));

  log().info(`Web search: query="${query.substring(0, 80)}", provider=${provider.name}, max=${maxResults}`);

  // Execute search
  let response: SearchResponse;
  try {
    response = await provider.search(query, {
      maxResults,
      searchDepth: searchDepth ?? 'basic',
      includeAnswer: true,
      topic: topic ?? 'general',
    });
  } catch (err: unknown) {
    const message = (err as Error).message;
    log().error(`Web search failed: ${message}`);
    return `Error: ${message}`;
  }

  return formatSearchResponse(response);
}

// ---------------------------------------------------------------------------
// Tool definition
// ---------------------------------------------------------------------------

export const webSearchTool: ToolDefinition = {
  name: 'web_search',
  description:
    'Search the web for real-time information using a search query. ' +
    'Returns relevant results with titles, URLs, and content snippets. ' +
    'Use this to find current documentation, recent news, error solutions, ' +
    'API references, or any information that may not be in your training data.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'The search query to look up on the web' },
      max_results: { type: 'number', description: 'Number of results to return (1-10, default 5)' },
      search_depth: { type: 'string', enum: ['basic', 'advanced'], description: 'Search depth: "basic" (fast, default) or "advanced" (thorough, 2x cost)' },
      topic: { type: 'string', enum: ['general', 'news'], description: 'Search category: "general" (default) or "news" for recent events' },
    },
    required: ['query'],
  },
  requiresApproval: 'always',
  supportsParallel: true,
  execute: async (args) => {
    const {
      query,
      max_results,
      search_depth,
      topic,
    } = args as {
      query: string;
      max_results?: number;
      search_depth?: 'basic' | 'advanced';
      topic?: 'general' | 'news';
    };
    return performSearch({
      query,
      maxResults: max_results,
      searchDepth: search_depth,
      topic,
    });
  },
};

// ---------------------------------------------------------------------------
// Export array
// ---------------------------------------------------------------------------

export const webSearchTools: ToolDefinition[] = [webSearchTool];

export default webSearchTools;
