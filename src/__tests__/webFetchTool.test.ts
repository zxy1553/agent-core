/**
 * Tests for Web Fetch Tool (Feature #31)
 */
import {
  webFetchTool,
  webFetchTools,
  fetchUrlContent,
  validateUrl,
  normalizeGitHubUrl,
  convertHtmlToMarkdown,
  extractTextFromHtml,
  MAX_RESPONSE_SIZE,
  MAX_CONTENT_LENGTH,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
} from '../tools/webFetchTool';

// ---------------------------------------------------------------------------
// Mock global fetch
// ---------------------------------------------------------------------------
const mockFetch = jest.fn();
(global as unknown as Record<string, unknown>).fetch = mockFetch;

function createMockResponse(options: {
  ok?: boolean;
  status?: number;
  statusText?: string;
  body?: string;
  contentType?: string;
  contentLength?: string;
  cfMitigated?: string;
}): Response {
  const {
    ok = true,
    status = 200,
    statusText = 'OK',
    body = '',
    contentType = 'text/html',
    contentLength,
    cfMitigated,
  } = options;

  const headers = new Headers();
  if (contentType) headers.set('content-type', contentType);
  if (contentLength) headers.set('content-length', contentLength);
  if (cfMitigated) headers.set('cf-mitigated', cfMitigated);

  const encoder = new TextEncoder();
  const buffer = encoder.encode(body).buffer;

  return {
    ok,
    status,
    statusText,
    headers,
    arrayBuffer: jest.fn().mockResolvedValue(buffer),
  } as unknown as Response;
}

beforeEach(() => {
  mockFetch.mockReset();
});

// ============================================================================
// validateUrl
// ============================================================================
describe('validateUrl', () => {
  it('should accept valid http URL', () => {
    expect(validateUrl('http://example.com')).toBeNull();
  });

  it('should accept valid https URL', () => {
    expect(validateUrl('https://example.com/path?q=1')).toBeNull();
  });

  it('should reject empty string', () => {
    expect(validateUrl('')).toContain('must not be empty');
  });

  it('should reject URL without protocol', () => {
    expect(validateUrl('example.com')).toContain('must start with http');
  });

  it('should reject ftp protocol', () => {
    expect(validateUrl('ftp://example.com')).toContain('must start with http');
  });

  it('should reject malformed URL', () => {
    expect(validateUrl('http://')).not.toBeNull();
  });
});

// ============================================================================
// normalizeGitHubUrl
// ============================================================================
describe('normalizeGitHubUrl', () => {
  it('should convert github blob URL to raw URL', () => {
    const input = 'https://github.com/user/repo/blob/main/README.md';
    const expected = 'https://raw.githubusercontent.com/user/repo/main/README.md';
    expect(normalizeGitHubUrl(input)).toBe(expected);
  });

  it('should not modify non-github URLs', () => {
    const input = 'https://example.com/some/page';
    expect(normalizeGitHubUrl(input)).toBe(input);
  });

  it('should not modify github URLs without /blob/', () => {
    const input = 'https://github.com/user/repo';
    expect(normalizeGitHubUrl(input)).toBe(input);
  });
});

// ============================================================================
// convertHtmlToMarkdown
// ============================================================================
describe('convertHtmlToMarkdown', () => {
  it('should convert basic HTML to markdown', () => {
    const html = '<h1>Title</h1><p>Hello <strong>world</strong></p>';
    const md = convertHtmlToMarkdown(html);
    expect(md).toContain('Title');
    expect(md).toContain('**world**');
  });

  it('should strip script tags', () => {
    const html = '<p>Text</p><script>alert("xss")</script>';
    const md = convertHtmlToMarkdown(html);
    expect(md).not.toContain('alert');
    expect(md).toContain('Text');
  });

  it('should strip style tags', () => {
    const html = '<style>body{color:red}</style><p>Content</p>';
    const md = convertHtmlToMarkdown(html);
    expect(md).not.toContain('color:red');
    expect(md).toContain('Content');
  });

  it('should convert links', () => {
    const html = '<a href="https://example.com">Click</a>';
    const md = convertHtmlToMarkdown(html);
    expect(md).toContain('Click');
    expect(md).toContain('https://example.com');
  });
});

// ============================================================================
// extractTextFromHtml
// ============================================================================
describe('extractTextFromHtml', () => {
  it('should extract text from HTML', () => {
    const html = '<h1>Title</h1><p>Hello <em>world</em></p>';
    const text = extractTextFromHtml(html);
    expect(text).toContain('Title');
    expect(text).toContain('Hello');
    expect(text).toContain('world');
    expect(text).not.toContain('<');
  });

  it('should remove script content', () => {
    const html = '<script>var x = 1;</script><p>Safe</p>';
    const text = extractTextFromHtml(html);
    expect(text).not.toContain('var x');
    expect(text).toContain('Safe');
  });

  it('should remove style content', () => {
    const html = '<style>.a{color:red}</style><p>Visible</p>';
    const text = extractTextFromHtml(html);
    expect(text).not.toContain('color');
    expect(text).toContain('Visible');
  });
});

// ============================================================================
// fetchUrlContent
// ============================================================================
describe('fetchUrlContent', () => {
  it('should return error for invalid URL', async () => {
    const result = await fetchUrlContent({ url: 'not-a-url', format: 'markdown' });
    expect(result).toContain('Error:');
    expect(result).toContain('must start with http');
  });

  it('should return error for empty URL', async () => {
    const result = await fetchUrlContent({ url: '', format: 'markdown' });
    expect(result).toContain('Error:');
    expect(result).toContain('must not be empty');
  });

  it('should fetch and convert HTML to markdown', async () => {
    mockFetch.mockResolvedValueOnce(
      createMockResponse({
        body: '<h1>Hello</h1><p>World</p>',
        contentType: 'text/html; charset=utf-8',
      })
    );

    const result = await fetchUrlContent({ url: 'https://example.com', format: 'markdown' });
    expect(result).toContain('Hello');
    expect(result).toContain('World');
    expect(result).toContain('https://example.com');
  });

  it('should fetch and extract plain text from HTML', async () => {
    mockFetch.mockResolvedValueOnce(
      createMockResponse({
        body: '<h1>Title</h1><script>bad()</script><p>Content</p>',
        contentType: 'text/html',
      })
    );

    const result = await fetchUrlContent({ url: 'https://example.com', format: 'text' });
    expect(result).toContain('Title');
    expect(result).toContain('Content');
    expect(result).not.toContain('bad()');
  });

  it('should return raw HTML when format is html', async () => {
    const html = '<h1>Title</h1><p>Body</p>';
    mockFetch.mockResolvedValueOnce(
      createMockResponse({ body: html, contentType: 'text/html' })
    );

    const result = await fetchUrlContent({ url: 'https://example.com', format: 'html' });
    expect(result).toContain('<h1>Title</h1>');
    expect(result).toContain('<p>Body</p>');
  });

  it('should return JSON content as-is for markdown format', async () => {
    const json = '{"key": "value"}';
    mockFetch.mockResolvedValueOnce(
      createMockResponse({ body: json, contentType: 'application/json' })
    );

    const result = await fetchUrlContent({ url: 'https://api.example.com/data', format: 'markdown' });
    expect(result).toContain('{"key": "value"}');
  });

  it('should return plain text content as-is', async () => {
    mockFetch.mockResolvedValueOnce(
      createMockResponse({ body: 'plain text content', contentType: 'text/plain' })
    );

    const result = await fetchUrlContent({ url: 'https://example.com/readme.txt', format: 'text' });
    expect(result).toContain('plain text content');
  });

  it('should handle HTTP error status', async () => {
    mockFetch.mockResolvedValueOnce(
      createMockResponse({ ok: false, status: 404, statusText: 'Not Found' })
    );

    const result = await fetchUrlContent({ url: 'https://example.com/missing', format: 'markdown' });
    expect(result).toContain('Error:');
    expect(result).toContain('404');
  });

  it('should handle 500 server error', async () => {
    mockFetch.mockResolvedValueOnce(
      createMockResponse({ ok: false, status: 500, statusText: 'Internal Server Error' })
    );

    const result = await fetchUrlContent({ url: 'https://example.com', format: 'markdown' });
    expect(result).toContain('Error:');
    expect(result).toContain('500');
  });

  it('should reject response exceeding content-length limit', async () => {
    mockFetch.mockResolvedValueOnce(
      createMockResponse({
        contentLength: String(MAX_RESPONSE_SIZE + 1),
      })
    );

    const result = await fetchUrlContent({ url: 'https://example.com/huge', format: 'markdown' });
    expect(result).toContain('Error:');
    expect(result).toContain('too large');
  });

  it('should truncate content exceeding MAX_CONTENT_LENGTH', async () => {
    const longContent = 'x'.repeat(MAX_CONTENT_LENGTH + 500);
    mockFetch.mockResolvedValueOnce(
      createMockResponse({ body: longContent, contentType: 'text/plain' })
    );

    const result = await fetchUrlContent({ url: 'https://example.com/long', format: 'text' });
    expect(result).toContain('[Content truncated');
    // The result should contain the title + content, total length capped
    expect(result.length).toBeLessThan(MAX_CONTENT_LENGTH + 500);
  });

  it('should handle network errors', async () => {
    mockFetch.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    const result = await fetchUrlContent({ url: 'https://example.com', format: 'markdown' });
    expect(result).toContain('Error:');
    expect(result).toContain('ECONNREFUSED');
  });

  it('should handle timeout (AbortError)', async () => {
    const abortErr = new Error('The operation was aborted');
    abortErr.name = 'AbortError';
    mockFetch.mockRejectedValueOnce(abortErr);

    const result = await fetchUrlContent({ url: 'https://example.com', format: 'markdown', timeout: 5 });
    expect(result).toContain('Error:');
    expect(result).toContain('timed out');
  });

  it('should normalize GitHub blob URLs', async () => {
    mockFetch.mockResolvedValueOnce(
      createMockResponse({ body: '# README', contentType: 'text/plain' })
    );

    await fetchUrlContent({
      url: 'https://github.com/user/repo/blob/main/README.md',
      format: 'markdown',
    });

    expect(mockFetch).toHaveBeenCalledWith(
      'https://raw.githubusercontent.com/user/repo/main/README.md',
      expect.anything()
    );
  });

  it('should clamp timeout to MAX_TIMEOUT_MS', async () => {
    mockFetch.mockResolvedValueOnce(
      createMockResponse({ body: 'ok', contentType: 'text/plain' })
    );

    // Pass 999 seconds -- should be clamped to MAX_TIMEOUT_MS (120s)
    const result = await fetchUrlContent({ url: 'https://example.com', format: 'text', timeout: 999 });
    expect(result).toContain('ok');
    // We cannot directly check the timeout value, but the fetch should have been called
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('should retry with honest UA on Cloudflare challenge', async () => {
    // First call returns 403 with cf-mitigated: challenge
    mockFetch.mockResolvedValueOnce(
      createMockResponse({
        ok: false,
        status: 403,
        statusText: 'Forbidden',
        cfMitigated: 'challenge',
      })
    );
    // Second call succeeds
    mockFetch.mockResolvedValueOnce(
      createMockResponse({ body: 'success', contentType: 'text/plain' })
    );

    const result = await fetchUrlContent({ url: 'https://example.com', format: 'text' });
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result).toContain('success');
    // Second call should use 'agent-core' as UA
    const secondCallHeaders = mockFetch.mock.calls[1][1].headers;
    expect(secondCallHeaders['User-Agent']).toBe('agent-core');
  });

  it('should treat missing content-type as HTML for markdown format', async () => {
    mockFetch.mockResolvedValueOnce(
      createMockResponse({ body: '<h1>No CT</h1>', contentType: '' })
    );

    const result = await fetchUrlContent({ url: 'https://example.com', format: 'markdown' });
    // Should attempt HTML-to-markdown conversion
    expect(result).toContain('No CT');
  });
});

// ============================================================================
// Tool definition
// ============================================================================
describe('webFetchTool', () => {
  it('should have correct name', () => {
    expect(webFetchTool.name).toBe('web_fetch');
  });

  it('should have description', () => {
    expect(webFetchTool.description).toContain('Fetch content from a URL');
  });

  it('should require approval', () => {
    expect(webFetchTool.requiresApproval).toBe('always');
  });

  it('should support parallel execution', () => {
    expect(webFetchTool.supportsParallel).toBe(true);
  });

  it('should have parameters schema', () => {
    expect(webFetchTool.parameters).toBeDefined();
  });

  it('should execute via the tool interface', async () => {
    mockFetch.mockResolvedValueOnce(
      createMockResponse({ body: '<p>Hello</p>', contentType: 'text/html' })
    );

    const result = await webFetchTool.execute({
      url: 'https://example.com',
      format: 'markdown',
    });
    expect(typeof result).toBe('string');
    expect(result).toContain('Hello');
  });

  it('should default to markdown format', async () => {
    mockFetch.mockResolvedValueOnce(
      createMockResponse({ body: '<h2>Header</h2>', contentType: 'text/html' })
    );

    const result = await webFetchTool.execute({
      url: 'https://example.com',
    });
    // Should have converted HTML to markdown
    expect(result).toContain('Header');
  });
});

// ============================================================================
// webFetchTools array
// ============================================================================
describe('webFetchTools', () => {
  it('should export array with one tool', () => {
    expect(webFetchTools).toHaveLength(1);
    expect(webFetchTools[0]).toBe(webFetchTool);
  });
});

// ============================================================================
// Constants
// ============================================================================
describe('constants', () => {
  it('MAX_RESPONSE_SIZE should be 5MB', () => {
    expect(MAX_RESPONSE_SIZE).toBe(5 * 1024 * 1024);
  });

  it('MAX_CONTENT_LENGTH should be 100000', () => {
    expect(MAX_CONTENT_LENGTH).toBe(100_000);
  });

  it('DEFAULT_TIMEOUT_MS should be 30000', () => {
    expect(DEFAULT_TIMEOUT_MS).toBe(30_000);
  });

  it('MAX_TIMEOUT_MS should be 120000', () => {
    expect(MAX_TIMEOUT_MS).toBe(120_000);
  });
});
