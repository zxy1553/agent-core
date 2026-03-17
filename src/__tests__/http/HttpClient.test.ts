import { HttpClient } from '../../http/HttpClient';
import type {
  HttpTransport,
  HttpResponse,
  RequestConfig,
  StreamResponse,
} from '../../http/types';
import { HttpError } from '../../http/types';

// ---------------------------------------------------------------------------
// Mock Transport
// ---------------------------------------------------------------------------

/**
 * A minimal mock transport for testing HttpClient logic
 * without making any real HTTP requests.
 */
function createMockTransport(overrides?: {
  request?: <T>(config: RequestConfig) => Promise<HttpResponse<T>>;
  requestStream?: (config: RequestConfig) => Promise<StreamResponse>;
}): HttpTransport {
  return {
    request: overrides?.request ?? (async <T>(_config: RequestConfig) => ({
      status: 200,
      statusText: 'OK',
      headers: {},
      data: {} as T,
    })),
    requestStream: overrides?.requestStream ?? (async (_config: RequestConfig) => ({
      status: 200,
      statusText: 'OK',
      headers: {},
      body: (async function* () { /* empty */ })(),
    })),
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('HttpClient', () => {
  describe('URL resolution', () => {
    it('should prepend baseURL to relative paths', async () => {
      let capturedURL = '';
      const transport = createMockTransport({
        request: async <T>(config: RequestConfig) => {
          capturedURL = config.url;
          return { status: 200, statusText: 'OK', headers: {}, data: {} as T };
        },
      });

      const client = new HttpClient(transport, {
        baseURL: 'https://api.example.com/v1',
      });

      await client.get('/chat/completions');
      expect(capturedURL).toBe('https://api.example.com/v1/chat/completions');
    });

    it('should not modify absolute URLs', async () => {
      let capturedURL = '';
      const transport = createMockTransport({
        request: async <T>(config: RequestConfig) => {
          capturedURL = config.url;
          return { status: 200, statusText: 'OK', headers: {}, data: {} as T };
        },
      });

      const client = new HttpClient(transport, {
        baseURL: 'https://api.example.com/v1',
      });

      await client.get('https://other.api.com/endpoint');
      expect(capturedURL).toBe('https://other.api.com/endpoint');
    });

    it('should strip trailing slashes from baseURL', async () => {
      let capturedURL = '';
      const transport = createMockTransport({
        request: async <T>(config: RequestConfig) => {
          capturedURL = config.url;
          return { status: 200, statusText: 'OK', headers: {}, data: {} as T };
        },
      });

      const client = new HttpClient(transport, {
        baseURL: 'https://api.example.com/v1/',
      });

      await client.get('/test');
      expect(capturedURL).toBe('https://api.example.com/v1/test');
    });
  });

  describe('headers', () => {
    it('should include default Content-Type header', async () => {
      let capturedHeaders: Record<string, string> = {};
      const transport = createMockTransport({
        request: async <T>(config: RequestConfig) => {
          capturedHeaders = config.headers ?? {};
          return { status: 200, statusText: 'OK', headers: {}, data: {} as T };
        },
      });

      const client = new HttpClient(transport, {
        baseURL: 'https://api.example.com',
      });

      await client.get('/test');
      expect(capturedHeaders['Content-Type']).toBe('application/json');
    });

    it('should merge custom default headers', async () => {
      let capturedHeaders: Record<string, string> = {};
      const transport = createMockTransport({
        request: async <T>(config: RequestConfig) => {
          capturedHeaders = config.headers ?? {};
          return { status: 200, statusText: 'OK', headers: {}, data: {} as T };
        },
      });

      const client = new HttpClient(transport, {
        baseURL: 'https://api.example.com',
        defaultHeaders: { Authorization: 'Bearer sk-xxx' },
      });

      await client.get('/test');
      expect(capturedHeaders['Authorization']).toBe('Bearer sk-xxx');
      expect(capturedHeaders['Content-Type']).toBe('application/json');
    });

    it('should allow per-request headers to override defaults', async () => {
      let capturedHeaders: Record<string, string> = {};
      const transport = createMockTransport({
        request: async <T>(config: RequestConfig) => {
          capturedHeaders = config.headers ?? {};
          return { status: 200, statusText: 'OK', headers: {}, data: {} as T };
        },
      });

      const client = new HttpClient(transport, {
        baseURL: 'https://api.example.com',
        defaultHeaders: { 'X-Custom': 'default' },
      });

      await client.get('/test', { headers: { 'X-Custom': 'override' } });
      expect(capturedHeaders['X-Custom']).toBe('override');
    });
  });

  describe('POST method', () => {
    it('should send body in POST requests', async () => {
      let capturedBody: unknown;
      const transport = createMockTransport({
        request: async <T>(config: RequestConfig) => {
          capturedBody = config.body;
          return { status: 200, statusText: 'OK', headers: {}, data: { ok: true } as T };
        },
      });

      const client = new HttpClient(transport, {
        baseURL: 'https://api.example.com',
      });

      const body = { model: 'gpt-4', messages: [{ role: 'user', content: 'hi' }] };
      await client.post('/chat', body);
      expect(capturedBody).toEqual(body);
    });
  });

  describe('retry logic', () => {
    it('should retry on transient errors', async () => {
      let attempts = 0;
      const transport = createMockTransport({
        request: async <T>(_config: RequestConfig) => {
          attempts++;
          if (attempts < 3) {
            throw new HttpError('Server error', 'API_ERROR', 500);
          }
          return { status: 200, statusText: 'OK', headers: {}, data: { ok: true } as T };
        },
      });

      const client = new HttpClient(transport, {
        baseURL: 'https://api.example.com',
        maxRetries: 2,
        retryDelay: 10, // Fast retries for testing
      });

      const response = await client.get<{ ok: boolean }>('/test');
      expect(response.data.ok).toBe(true);
      expect(attempts).toBe(3); // 1 initial + 2 retries
    });

    it('should not retry on non-retryable errors (e.g. 401)', async () => {
      let attempts = 0;
      const transport = createMockTransport({
        request: async <T>(_config: RequestConfig) => {
          attempts++;
          throw new HttpError('Unauthorized', 'AUTH_ERROR', 401);
        },
      });

      const client = new HttpClient(transport, {
        baseURL: 'https://api.example.com',
        maxRetries: 3,
        retryDelay: 10,
      });

      await expect(client.get('/test')).rejects.toThrow(HttpError);
      expect(attempts).toBe(1); // No retries
    });

    it('should retry on RATE_LIMIT errors', async () => {
      let attempts = 0;
      const transport = createMockTransport({
        request: async <T>(_config: RequestConfig) => {
          attempts++;
          if (attempts < 2) {
            throw new HttpError('Rate limited', 'RATE_LIMIT', 429);
          }
          return { status: 200, statusText: 'OK', headers: {}, data: {} as T };
        },
      });

      const client = new HttpClient(transport, {
        baseURL: 'https://api.example.com',
        maxRetries: 2,
        retryDelay: 10,
      });

      await client.get('/test');
      expect(attempts).toBe(2);
    });

    it('should throw after all retries exhausted', async () => {
      const transport = createMockTransport({
        request: async <T>(_config: RequestConfig) => {
          throw new HttpError('Server error', 'API_ERROR', 500);
        },
      });

      const client = new HttpClient(transport, {
        baseURL: 'https://api.example.com',
        maxRetries: 1,
        retryDelay: 10,
      });

      await expect(client.get('/test')).rejects.toThrow(HttpError);
    });
  });

  describe('postStream', () => {
    it('should return an SSE event stream', async () => {
      const encoder = new TextEncoder();
      const sseData = 'data: {"content":"hi"}\n\ndata: [DONE]\n\n';

      const transport = createMockTransport({
        requestStream: async (_config: RequestConfig) => ({
          status: 200,
          statusText: 'OK',
          headers: {},
          body: (async function* () {
            yield encoder.encode(sseData);
          })(),
        }),
      });

      const client = new HttpClient(transport, {
        baseURL: 'https://api.example.com',
      });

      const events = [];
      for await (const event of await client.postStream('/stream', {})) {
        events.push(event);
      }

      expect(events).toHaveLength(1);
      expect(events[0].data).toBe('{"content":"hi"}');
    });
  });
});
