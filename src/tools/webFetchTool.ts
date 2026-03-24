/**
 * Web Fetch Tool Module
 * @description Fetches content from URLs and converts HTML to markdown for LLM consumption.
 * Design reference: OpenCode webfetch.ts (direct fetch approach).
 */
import type { ToolDefinition } from '../types';
import TurndownService from 'turndown';
import { getLogger } from '../logger';

function log() { return getLogger().child('Tool:WebFetch'); }

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Maximum response body size in bytes (5 MB) */
export const MAX_RESPONSE_SIZE = 5 * 1024 * 1024;

/** Default request timeout in milliseconds */
export const DEFAULT_TIMEOUT_MS = 30_000;

/** Maximum allowed timeout in milliseconds (2 minutes) */
export const MAX_TIMEOUT_MS = 120_000;

/** Maximum characters returned to the LLM */
export const MAX_CONTENT_LENGTH = 100_000;

/** Browser-like User-Agent for fetching */
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

// ---------------------------------------------------------------------------
// Helpers (exported for testing)
// ---------------------------------------------------------------------------

/**
 * Convert a GitHub blob URL to the raw.githubusercontent.com equivalent.
 * Returns the original URL if it does not match the GitHub blob pattern.
 */
export function normalizeGitHubUrl(url: string): string {
  if (url.includes('github.com') && url.includes('/blob/')) {
    return url
      .replace('github.com', 'raw.githubusercontent.com')
      .replace('/blob/', '/');
  }
  return url;
}

/**
 * Validate that a string is a valid http(s) URL.
 * Returns null on success, or an error message string.
 */
export function validateUrl(url: string): string | null {
  if (!url || url.trim() === '') {
    return 'URL must not be empty.';
  }
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    return 'URL must start with http:// or https://.';
  }
  try {
    new URL(url);
  } catch {
    return `Malformed URL: "${url}".`;
  }
  return null;
}

/**
 * Convert HTML string to markdown using Turndown.
 */
export function convertHtmlToMarkdown(html: string): string {
  const td = new TurndownService({
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '*',
  });
  // Strip script, style, meta, link tags
  td.remove(['script', 'style', 'meta', 'link']);
  return td.turndown(html);
}

/**
 * Strip HTML tags to extract plain text (lightweight, no DOM parser needed).
 */
export function extractTextFromHtml(html: string): string {
  // Remove script/style blocks first
  let text = html.replace(/<script[\s\S]*?<\/script>/gi, '');
  text = text.replace(/<style[\s\S]*?<\/style>/gi, '');
  // Remove all tags
  text = text.replace(/<[^>]+>/g, ' ');
  // Collapse whitespace
  text = text.replace(/\s+/g, ' ').trim();
  return text;
}

// ---------------------------------------------------------------------------
// Core fetch logic (exported for testing)
// ---------------------------------------------------------------------------

export type WebFetchFormat = 'markdown' | 'text' | 'html';

export interface WebFetchParams {
  url: string;
  format: WebFetchFormat;
  timeout?: number;
}

/**
 * Perform the actual URL fetch and content conversion.
 * Separated from the tool definition for testability.
 */
export async function fetchUrlContent(params: WebFetchParams): Promise<string> {
  const { format } = params;
  let url = params.url.trim();

  // Validate
  const validationError = validateUrl(url);
  if (validationError) {
    return `Error: ${validationError}`;
  }

  // Normalize GitHub URLs
  url = normalizeGitHubUrl(url);

  // Compute timeout
  const timeoutMs = params.timeout
    ? Math.min(Math.max(params.timeout * 1000, 1000), MAX_TIMEOUT_MS)
    : DEFAULT_TIMEOUT_MS;

  log().debug(`Fetching url="${url}", format="${format}", timeout=${timeoutMs}ms`);

  // Build Accept header based on format
  let acceptHeader: string;
  switch (format) {
    case 'markdown':
      acceptHeader = 'text/markdown;q=1.0, text/x-markdown;q=0.9, text/plain;q=0.8, text/html;q=0.7, */*;q=0.1';
      break;
    case 'text':
      acceptHeader = 'text/plain;q=1.0, text/markdown;q=0.9, text/html;q=0.8, */*;q=0.1';
      break;
    case 'html':
      acceptHeader = 'text/html;q=1.0, application/xhtml+xml;q=0.9, */*;q=0.1';
      break;
    default:
      acceptHeader = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
  }

  const headers: Record<string, string> = {
    'User-Agent': USER_AGENT,
    'Accept': acceptHeader,
    'Accept-Language': 'en-US,en;q=0.9',
  };

  let response: Response;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const initial = await fetch(url, { signal: controller.signal, headers });

      // Retry with honest UA if Cloudflare blocks (ref: OpenCode pattern)
      response =
        initial.status === 403 && initial.headers.get('cf-mitigated') === 'challenge'
          ? await fetch(url, { signal: controller.signal, headers: { ...headers, 'User-Agent': 'agent-core' } })
          : initial;
    } finally {
      clearTimeout(timer);
    }
  } catch (err: unknown) {
    const error = err as Error;
    if (error.name === 'AbortError') {
      return `Error: Request timed out after ${timeoutMs / 1000}s for URL: ${url}`;
    }
    return `Error: Failed to fetch URL "${url}": ${error.message}`;
  }

  if (!response.ok) {
    return `Error: HTTP ${response.status} ${response.statusText} for URL: ${url}`;
  }

  // Check Content-Length header before downloading body
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader && parseInt(contentLengthHeader, 10) > MAX_RESPONSE_SIZE) {
    return `Error: Response too large (${contentLengthHeader} bytes, max ${MAX_RESPONSE_SIZE}). URL: ${url}`;
  }

  // Read body
  let bodyBuffer: ArrayBuffer;
  try {
    bodyBuffer = await response.arrayBuffer();
  } catch (err: unknown) {
    return `Error: Failed to read response body from "${url}": ${(err as Error).message}`;
  }

  if (bodyBuffer.byteLength > MAX_RESPONSE_SIZE) {
    return `Error: Response too large (${bodyBuffer.byteLength} bytes, max ${MAX_RESPONSE_SIZE}). URL: ${url}`;
  }

  const rawContent = new TextDecoder().decode(bodyBuffer);
  const contentType = response.headers.get('content-type') || '';
  const isHtml = contentType.toLowerCase().includes('text/html') || contentType === '';
  const title = `${url} (${contentType || 'unknown'})`;

  let output: string;

  switch (format) {
    case 'markdown':
      output = isHtml ? convertHtmlToMarkdown(rawContent) : rawContent;
      break;
    case 'text':
      output = isHtml ? extractTextFromHtml(rawContent) : rawContent;
      break;
    case 'html':
      output = rawContent;
      break;
    default:
      output = rawContent;
  }

  // Truncate if needed
  let truncated = false;
  if (output.length > MAX_CONTENT_LENGTH) {
    output = output.substring(0, MAX_CONTENT_LENGTH);
    truncated = true;
  }

  let result = `--- ${title} ---\n\n${output}`;
  if (truncated) {
    result += '\n\n[Content truncated -- exceeded 100,000 character limit]';
  }

  return result;
}

// ---------------------------------------------------------------------------
// Tool definition
// ---------------------------------------------------------------------------

export const webFetchTool: ToolDefinition = {
  name: 'web_fetch',
  description:
    'Fetch content from a URL and return it as markdown, plain text, or raw HTML. ' +
    'Use this to retrieve documentation, API references, error lookups, or any web content. ' +
    'HTML pages are automatically converted to clean markdown by default. ' +
    'The URL must start with http:// or https://.',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The URL to fetch content from (must start with http:// or https://)' },
      format: { type: 'string', enum: ['markdown', 'text', 'html'], description: 'Output format: "markdown" (default, converts HTML), "text" (strips tags), or "html" (raw)' },
      timeout: { type: 'number', description: 'Request timeout in seconds (default 30, max 120)' },
    },
    required: ['url'],
  },
  requiresApproval: 'always',
  supportsParallel: true,
  execute: async (args) => {
    const { url, format, timeout } = args as {
      url: string;
      format?: WebFetchFormat;
      timeout?: number;
    };
    return fetchUrlContent({
      url,
      format: format || 'markdown',
      timeout,
    });
  },
};

// ---------------------------------------------------------------------------
// Export array (follows pattern of other tool modules)
// ---------------------------------------------------------------------------

export const webFetchTools: ToolDefinition[] = [webFetchTool];

export default webFetchTools;
