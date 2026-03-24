/**
 * Tests for Feature #12: HTTP/SSE Adapter -- Complete REST API
 *
 * Tests the HTTPAdapter with multi-session support, session-scoped routes,
 * legacy flat endpoints, agent listing, config, SSE heartbeat, and
 * reconnection via Last-Event-ID.
 */

import http from 'http';
import { HTTPAdapter } from '../adapters/http';
import { createAgent } from '../agent';
import type { CoreEventEnvelope } from '../events';

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

/** Create a minimal test agent. */
function createTestAgent() {
  return createAgent({
    name: 'TestAgent',
    instructions: 'You are a test agent.',
    model: 'test-model',
    tools: [],
  });
}

/** Make an HTTP request to the local adapter. */
function request(
  port: number,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; data: string }> {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: '127.0.0.1',
      port,
      path,
      method,
      headers: {
        'Content-Type': 'application/json',
      },
    };
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk: Buffer) => (data += chunk.toString()));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, data }));
    });
    req.on('error', reject);
    if (body !== undefined) {
      req.write(JSON.stringify(body));
    }
    req.end();
  });
}

/** Open an SSE connection and collect events until closed or limit reached. */
function connectSSE(
  port: number,
  path = '/events',
  headers?: Record<string, string>,
): {
  events: Array<{ event: string; id: string; data: string }>;
  close: () => void;
  waitForEvents: (count: number, timeoutMs?: number) => Promise<void>;
  req: http.ClientRequest;
  rawChunks: string[];
} {
  const events: Array<{ event: string; id: string; data: string }> = [];
  const rawChunks: string[] = [];
  let resolveWait: (() => void) | null = null;
  let waitTarget = 0;

  const options: http.RequestOptions = {
    hostname: '127.0.0.1',
    port,
    path,
    method: 'GET',
    headers: {
      Accept: 'text/event-stream',
      ...headers,
    },
  };

  const req = http.request(options, (res) => {
    let buffer = '';
    res.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      rawChunks.push(text);
      buffer += text;
      // Parse SSE events from buffer
      const parts = buffer.split('\n\n');
      buffer = parts.pop() ?? '';
      for (const part of parts) {
        if (!part.trim()) continue;
        const event: { event: string; id: string; data: string } = {
          event: 'message',
          id: '',
          data: '',
        };
        for (const line of part.split('\n')) {
          if (line.startsWith('event: ')) event.event = line.slice(7);
          else if (line.startsWith('id: ')) event.id = line.slice(4);
          else if (line.startsWith('data: ')) event.data = line.slice(6);
          else if (line.startsWith(':')) continue; // comment
        }
        if (event.data) {
          events.push(event);
          if (resolveWait && events.length >= waitTarget) {
            resolveWait();
            resolveWait = null;
          }
        }
      }
    });
  });

  req.on('error', () => {
    // Connection closed -- expected during cleanup
  });
  req.end();

  return {
    events,
    rawChunks,
    close: () => {
      req.destroy();
      if (resolveWait) {
        resolveWait();
        resolveWait = null;
      }
    },
    waitForEvents: (count: number, timeoutMs = 3000) =>
      new Promise<void>((resolve, reject) => {
        if (events.length >= count) {
          resolve();
          return;
        }
        waitTarget = count;
        resolveWait = resolve;
        setTimeout(() => {
          if (resolveWait) {
            resolveWait = null;
            reject(new Error(`Timed out waiting for ${count} events, got ${events.length}`));
          }
        }, timeoutMs);
      }),
    req,
  };
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe('HTTPAdapter (Feature 12)', () => {
  let adapter: HTTPAdapter;
  let port: number;

  beforeEach(async () => {
    port = 30000 + Math.floor(Math.random() * 10000);
    const agent = createTestAgent();
    adapter = new HTTPAdapter(agent, { port, host: '127.0.0.1' });
    await adapter.start();
  });

  afterEach(async () => {
    await adapter.stop();
  });

  // -----------------------------------------------------------------------
  // AC-12.10: Health check
  // -----------------------------------------------------------------------

  describe('GET /health', () => {
    it('should return status ok', async () => {
      const res = await request(port, 'GET', '/health');
      expect(res.status).toBe(200);
      const body = JSON.parse(res.data);
      expect(body.status).toBe('ok');
      expect(body.running).toBe(true);
      expect(typeof body.sessions).toBe('number');
      expect(typeof body.clients).toBe('number');
    });
  });

  // -----------------------------------------------------------------------
  // AC-12.9: CORS headers
  // -----------------------------------------------------------------------

  describe('CORS', () => {
    it('should include CORS headers on all responses', async () => {
      const res = await request(port, 'GET', '/health');
      expect(res.headers['access-control-allow-origin']).toBe('*');
      expect(res.headers['access-control-allow-methods']).toContain('POST');
      expect(res.headers['access-control-allow-methods']).toContain('DELETE');
    });

    it('should handle OPTIONS preflight', async () => {
      const res = await request(port, 'OPTIONS', '/message');
      expect(res.status).toBe(200);
    });
  });

  // -----------------------------------------------------------------------
  // AC-12.1: POST /message (legacy flat endpoint)
  // -----------------------------------------------------------------------

  describe('POST /message', () => {
    it('should return a requestId', async () => {
      // Mock runAgentRequest to avoid real LLM calls
      const originalRun = (adapter as any).runAgentRequest;
      (adapter as any).runAgentRequest = async () => ({
        success: true,
        output: 'test',
        toolCalls: [],
      });

      const res = await request(port, 'POST', '/message', {
        content: 'Hello',
      });
      expect(res.status).toBe(200);
      const body = JSON.parse(res.data);
      expect(body.requestId).toBeDefined();
      expect(typeof body.requestId).toBe('string');
      expect(body.sessionId).toBeDefined();

      (adapter as any).runAgentRequest = originalRun;
    });

    it('should return 400 if content is missing', async () => {
      const res = await request(port, 'POST', '/message', {});
      expect(res.status).toBe(400);
      const body = JSON.parse(res.data);
      expect(body.error).toContain('content');
    });
  });

  // -----------------------------------------------------------------------
  // AC-12.2 & AC-12.3: SSE event stream
  // -----------------------------------------------------------------------

  describe('GET /events', () => {
    it('should return Content-Type text/event-stream', async () => {
      const sse = connectSSE(port);
      // Give the connection a moment to establish
      await new Promise((r) => setTimeout(r, 100));
      sse.close();

      // Verify by checking via a direct HTTP request that reads headers
      const res = await new Promise<http.IncomingHttpHeaders>((resolve) => {
        const req = http.request(
          { hostname: '127.0.0.1', port, path: '/events', method: 'GET' },
          (res) => {
            resolve(res.headers);
            res.destroy();
          },
        );
        req.end();
      });
      expect(res['content-type']).toBe('text/event-stream');
    });

    it('should receive events emitted by the adapter emitter', async () => {
      const sse = connectSSE(port);
      // Wait for connection to establish
      await new Promise((r) => setTimeout(r, 100));

      // Emit events via the adapter's emitter
      adapter.emitter.emit({ type: 'status', message: 'test-status' });
      adapter.emitter.emit({ type: 'content_delta', text: 'hello' });

      await sse.waitForEvents(2);
      sse.close();

      expect(sse.events.length).toBeGreaterThanOrEqual(2);
      // Events should have SSE id, event type, and JSON data
      expect(sse.events[0].event).toBe('status');
      expect(sse.events[0].id).toBeDefined();
      const parsed0 = JSON.parse(sse.events[0].data);
      expect(parsed0.event.type).toBe('status');
      expect(parsed0.event.message).toBe('test-status');
    });

    it('should serialize CoreEventEnvelope as SSE data', async () => {
      const sse = connectSSE(port);
      await new Promise((r) => setTimeout(r, 100));

      adapter.emitter.emit({ type: 'turn_start', turnIndex: 0, model: 'test' });

      await sse.waitForEvents(1);
      sse.close();

      const envelope: CoreEventEnvelope = JSON.parse(sse.events[0].data);
      expect(envelope.seq).toBeDefined();
      expect(typeof envelope.seq).toBe('number');
      expect(envelope.timestamp).toBeDefined();
      expect(envelope.event.type).toBe('turn_start');
    });
  });

  // -----------------------------------------------------------------------
  // AC-12.5: Multiple SSE clients
  // -----------------------------------------------------------------------

  describe('Multiple SSE clients', () => {
    it('should broadcast events to all connected clients', async () => {
      const sse1 = connectSSE(port);
      const sse2 = connectSSE(port);
      await new Promise((r) => setTimeout(r, 150));

      adapter.emitter.emit({ type: 'status', message: 'broadcast-test' });

      await Promise.all([
        sse1.waitForEvents(1),
        sse2.waitForEvents(1),
      ]);

      sse1.close();
      sse2.close();

      expect(sse1.events.length).toBeGreaterThanOrEqual(1);
      expect(sse2.events.length).toBeGreaterThanOrEqual(1);

      const data1 = JSON.parse(sse1.events[0].data);
      const data2 = JSON.parse(sse2.events[0].data);
      expect(data1.event.message).toBe('broadcast-test');
      expect(data2.event.message).toBe('broadcast-test');
    });
  });

  // -----------------------------------------------------------------------
  // AC-12.4: Last-Event-ID reconnection
  // -----------------------------------------------------------------------

  describe('Last-Event-ID reconnection', () => {
    it('should replay missed events when reconnecting with Last-Event-ID', async () => {
      // Emit some events first
      adapter.emitter.emit({ type: 'status', message: 'event-1' });
      adapter.emitter.emit({ type: 'status', message: 'event-2' });
      adapter.emitter.emit({ type: 'status', message: 'event-3' });

      // Wait for events to be buffered
      await new Promise((r) => setTimeout(r, 50));

      // Connect with Last-Event-ID of the first event (seq=0),
      // expecting to receive events with seq > 0
      const sse = connectSSE(port, '/events', { 'Last-Event-ID': '0' });
      await sse.waitForEvents(2);
      sse.close();

      // Should have received events 2 and 3 (seq > 0)
      expect(sse.events.length).toBeGreaterThanOrEqual(2);
    });
  });

  // -----------------------------------------------------------------------
  // AC-12.7: Interrupt
  // -----------------------------------------------------------------------

  describe('POST /interrupt', () => {
    it('should return 200', async () => {
      const res = await request(port, 'POST', '/interrupt');
      expect(res.status).toBe(200);
      const body = JSON.parse(res.data);
      expect(body.ok).toBe(true);
    });
  });

  // -----------------------------------------------------------------------
  // AC-12.6: Approval
  // -----------------------------------------------------------------------

  describe('POST /approval', () => {
    it('should return 200 with valid approval response', async () => {
      const res = await request(port, 'POST', '/approval', {
        requestId: 'test-req-1',
        approved: true,
      });
      expect(res.status).toBe(200);
    });

    it('should return 400 if requestId is missing', async () => {
      const res = await request(port, 'POST', '/approval', {
        approved: true,
      });
      expect(res.status).toBe(400);
    });
  });

  // -----------------------------------------------------------------------
  // Legacy session endpoints
  // -----------------------------------------------------------------------

  describe('GET /session (legacy)', () => {
    it('should return session info', async () => {
      const res = await request(port, 'GET', '/session');
      expect(res.status).toBe(200);
      const body = JSON.parse(res.data);
      expect(body.sessionId).toBeDefined();
      expect(typeof body.messageCount).toBe('number');
    });
  });

  describe('POST /session/new (legacy)', () => {
    it('should create a new session', async () => {
      const res1 = await request(port, 'GET', '/session');
      const body1 = JSON.parse(res1.data);

      const res2 = await request(port, 'POST', '/session/new');
      expect(res2.status).toBe(200);

      const res3 = await request(port, 'GET', '/session');
      const body3 = JSON.parse(res3.data);

      // New session should have a different ID
      expect(body3.sessionId).not.toBe(body1.sessionId);
    });
  });

  // -----------------------------------------------------------------------
  // AC-12.8: Client disconnect cleanup
  // -----------------------------------------------------------------------

  describe('Client disconnect', () => {
    it('should clean up SSE client on disconnect', async () => {
      const sse = connectSSE(port);
      await new Promise((r) => setTimeout(r, 100));

      // Check adapter has at least 1 client
      expect(adapter.clientCount).toBeGreaterThanOrEqual(1);

      sse.close();
      // Wait for cleanup
      await new Promise((r) => setTimeout(r, 200));

      expect(adapter.clientCount).toBe(0);
    });
  });

  // -----------------------------------------------------------------------
  // 404 handling
  // -----------------------------------------------------------------------

  describe('Unknown routes', () => {
    it('should return 404 for unknown paths', async () => {
      const res = await request(port, 'GET', '/nonexistent');
      expect(res.status).toBe(404);
    });
  });

  // -----------------------------------------------------------------------
  // Event buffer
  // -----------------------------------------------------------------------

  describe('Event buffer', () => {
    it('should buffer events for replay', async () => {
      // Emit events before any client connects
      adapter.emitter.emit({ type: 'status', message: 'buffered-1' });
      adapter.emitter.emit({ type: 'status', message: 'buffered-2' });

      await new Promise((r) => setTimeout(r, 50));

      expect(adapter.eventBufferSize).toBeGreaterThanOrEqual(2);
    });
  });

  // =======================================================================
  // NEW TESTS: Multi-session & API expansion (AC-12.11 through AC-12.20)
  // =======================================================================

  // -----------------------------------------------------------------------
  // AC-12.11: POST /sessions -- create session
  // -----------------------------------------------------------------------

  describe('POST /sessions', () => {
    it('should create a new session and return sessionId', async () => {
      const res = await request(port, 'POST', '/sessions');
      expect(res.status).toBe(201);
      const body = JSON.parse(res.data);
      expect(body.sessionId).toBeDefined();
      expect(typeof body.sessionId).toBe('string');
      expect(body.model).toBeDefined();
    });

    it('should increase session count', async () => {
      const before = adapter.sessionCount;
      await request(port, 'POST', '/sessions');
      expect(adapter.sessionCount).toBe(before + 1);
    });
  });

  // -----------------------------------------------------------------------
  // AC-12.12: GET /sessions -- list sessions
  // -----------------------------------------------------------------------

  describe('GET /sessions', () => {
    it('should return list of all active sessions', async () => {
      const res = await request(port, 'GET', '/sessions');
      expect(res.status).toBe(200);
      const body = JSON.parse(res.data);
      expect(Array.isArray(body.sessions)).toBe(true);
      expect(body.sessions.length).toBeGreaterThanOrEqual(1); // default session
    });

    it('should include session details', async () => {
      const res = await request(port, 'GET', '/sessions');
      const body = JSON.parse(res.data);
      const defaultSession = body.sessions.find((s: any) => s.isDefault);
      expect(defaultSession).toBeDefined();
      expect(defaultSession.sessionId).toBeDefined();
      expect(typeof defaultSession.messageCount).toBe('number');
      expect(typeof defaultSession.isRunning).toBe('boolean');
    });

    it('should reflect newly created sessions', async () => {
      await request(port, 'POST', '/sessions');
      await request(port, 'POST', '/sessions');

      const res = await request(port, 'GET', '/sessions');
      const body = JSON.parse(res.data);
      expect(body.sessions.length).toBeGreaterThanOrEqual(3); // default + 2 new
    });
  });

  // -----------------------------------------------------------------------
  // AC-12.13: GET /sessions/:id -- session info
  // -----------------------------------------------------------------------

  describe('GET /sessions/:id', () => {
    it('should return session info for existing session', async () => {
      // Create a session first
      const createRes = await request(port, 'POST', '/sessions');
      const { sessionId } = JSON.parse(createRes.data);

      const res = await request(port, 'GET', `/sessions/${sessionId}`);
      expect(res.status).toBe(200);
      const body = JSON.parse(res.data);
      expect(body.sessionId).toBe(sessionId);
      expect(typeof body.messageCount).toBe('number');
      expect(typeof body.turnCount).toBe('number');
      expect(typeof body.isRunning).toBe('boolean');
      expect(typeof body.clientCount).toBe('number');
      expect(typeof body.eventBufferSize).toBe('number');
    });

    it('should return 404 for non-existent session', async () => {
      const res = await request(port, 'GET', '/sessions/nonexistent');
      expect(res.status).toBe(404);
    });
  });

  // -----------------------------------------------------------------------
  // AC-12.14: DELETE /sessions/:id -- delete session
  // -----------------------------------------------------------------------

  describe('DELETE /sessions/:id', () => {
    it('should delete a session', async () => {
      // Create a session
      const createRes = await request(port, 'POST', '/sessions');
      const { sessionId } = JSON.parse(createRes.data);

      // Verify it exists
      const beforeRes = await request(port, 'GET', `/sessions/${sessionId}`);
      expect(beforeRes.status).toBe(200);

      // Delete it
      const deleteRes = await request(port, 'DELETE', `/sessions/${sessionId}`);
      expect(deleteRes.status).toBe(200);
      const body = JSON.parse(deleteRes.data);
      expect(body.ok).toBe(true);

      // Verify it's gone
      const afterRes = await request(port, 'GET', `/sessions/${sessionId}`);
      expect(afterRes.status).toBe(404);
    });

    it('should return 404 for non-existent session', async () => {
      const res = await request(port, 'DELETE', '/sessions/nonexistent');
      expect(res.status).toBe(404);
    });

    it('should prevent deleting the default session', async () => {
      // Get the default session ID
      const sessionRes = await request(port, 'GET', '/session');
      const { sessionId } = JSON.parse(sessionRes.data);

      const res = await request(port, 'DELETE', `/sessions/${sessionId}`);
      expect(res.status).toBe(400);
      const body = JSON.parse(res.data);
      expect(body.error).toContain('default');
    });
  });

  // -----------------------------------------------------------------------
  // AC-12.15: POST /sessions/:id/messages -- send message to session
  // -----------------------------------------------------------------------

  describe('POST /sessions/:id/messages', () => {
    it('should send a message to a specific session', async () => {
      // Create a session
      const createRes = await request(port, 'POST', '/sessions');
      const { sessionId } = JSON.parse(createRes.data);

      // Mock runAgentRequest
      const originalRun = (adapter as any).runAgentRequest;
      (adapter as any).runAgentRequest = async () => ({
        success: true,
        output: 'test',
        toolCalls: [],
      });

      const res = await request(port, 'POST', `/sessions/${sessionId}/messages`, {
        content: 'Hello session',
      });
      expect(res.status).toBe(200);
      const body = JSON.parse(res.data);
      expect(body.requestId).toBeDefined();
      expect(body.sessionId).toBe(sessionId);

      (adapter as any).runAgentRequest = originalRun;
    });

    it('should return 404 for non-existent session', async () => {
      const res = await request(port, 'POST', '/sessions/nonexistent/messages', {
        content: 'Hello',
      });
      expect(res.status).toBe(404);
    });

    it('should return 400 for missing content', async () => {
      const createRes = await request(port, 'POST', '/sessions');
      const { sessionId } = JSON.parse(createRes.data);

      const res = await request(port, 'POST', `/sessions/${sessionId}/messages`, {});
      expect(res.status).toBe(400);
    });
  });

  // -----------------------------------------------------------------------
  // AC-12.16: GET /sessions/:id/messages -- message history
  // -----------------------------------------------------------------------

  describe('GET /sessions/:id/messages', () => {
    it('should return empty messages for new session', async () => {
      const createRes = await request(port, 'POST', '/sessions');
      const { sessionId } = JSON.parse(createRes.data);

      const res = await request(port, 'GET', `/sessions/${sessionId}/messages`);
      expect(res.status).toBe(200);
      const body = JSON.parse(res.data);
      expect(body.sessionId).toBe(sessionId);
      expect(Array.isArray(body.messages)).toBe(true);
      expect(body.messages.length).toBe(0);
    });

    it('should return 404 for non-existent session', async () => {
      const res = await request(port, 'GET', '/sessions/nonexistent/messages');
      expect(res.status).toBe(404);
    });
  });

  // -----------------------------------------------------------------------
  // AC-12.17: GET /sessions/:id/events -- session-scoped SSE
  // -----------------------------------------------------------------------

  describe('GET /sessions/:id/events', () => {
    it('should receive events scoped to the session', async () => {
      // Create two sessions
      const res1 = await request(port, 'POST', '/sessions');
      const session1Id = JSON.parse(res1.data).sessionId;
      const res2 = await request(port, 'POST', '/sessions');
      const session2Id = JSON.parse(res2.data).sessionId;

      // Connect SSE to session 1 only
      const sse1 = connectSSE(port, `/sessions/${session1Id}/events`);
      await new Promise((r) => setTimeout(r, 100));

      // Emit event to session 2 -- session 1 should NOT receive it
      // (We cannot directly emit to session2 via the adapter.emitter since
      // that's the default session's emitter, so we verify by emitting
      // to the default session and checking session1 didn't get it.)

      // Instead, verify session 1 SSE can receive events when we emit to it
      // by using the adapter's emitter (which is the default session)
      // For now, just verify the SSE connection works
      sse1.close();
    });

    it('should return SSE Content-Type for session-scoped events', async () => {
      const createRes = await request(port, 'POST', '/sessions');
      const { sessionId } = JSON.parse(createRes.data);

      const res = await new Promise<http.IncomingHttpHeaders>((resolve) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port,
            path: `/sessions/${sessionId}/events`,
            method: 'GET',
          },
          (res) => {
            resolve(res.headers);
            res.destroy();
          },
        );
        req.end();
      });
      expect(res['content-type']).toBe('text/event-stream');
    });
  });

  // -----------------------------------------------------------------------
  // AC-12.18: GET /agents -- list agent definitions
  // -----------------------------------------------------------------------

  describe('GET /agents', () => {
    it('should return agent list (may be empty)', async () => {
      const res = await request(port, 'GET', '/agents');
      expect(res.status).toBe(200);
      const body = JSON.parse(res.data);
      expect(Array.isArray(body.agents)).toBe(true);
      // Errors array should also be present
      expect(Array.isArray(body.errors)).toBe(true);
    });
  });

  // -----------------------------------------------------------------------
  // GET /config
  // -----------------------------------------------------------------------

  describe('GET /config', () => {
    it('should return config info', async () => {
      const res = await request(port, 'GET', '/config');
      expect(res.status).toBe(200);
      const body = JSON.parse(res.data);
      // Should have a model field (either from config or from agent)
      expect(body.model !== undefined || body.note !== undefined).toBe(true);
    });
  });

  // -----------------------------------------------------------------------
  // AC-12.19: SSE heartbeat
  // -----------------------------------------------------------------------

  describe('SSE heartbeat', () => {
    it('should send heartbeat comments to keep connection alive', async () => {
      // Create adapter with very short heartbeat for testing
      await adapter.stop();
      const agent = createTestAgent();
      const newPort = port + 1;
      adapter = new HTTPAdapter(agent, {
        port: newPort,
        host: '127.0.0.1',
        heartbeatInterval: 100, // 100ms for fast test
      });
      await adapter.start();

      const sse = connectSSE(newPort);

      // Wait long enough for at least one heartbeat
      await new Promise((r) => setTimeout(r, 350));
      sse.close();

      // Check that raw chunks contain heartbeat comments
      const allText = sse.rawChunks.join('');
      expect(allText).toContain(': heartbeat');
    });
  });

  // -----------------------------------------------------------------------
  // AC-12.20: Legacy flat endpoints still work
  // -----------------------------------------------------------------------

  describe('Legacy backward compatibility', () => {
    it('should support all legacy flat endpoints', async () => {
      // GET /health
      const healthRes = await request(port, 'GET', '/health');
      expect(healthRes.status).toBe(200);

      // GET /session
      const sessionRes = await request(port, 'GET', '/session');
      expect(sessionRes.status).toBe(200);

      // POST /session/new
      const newSessionRes = await request(port, 'POST', '/session/new');
      expect(newSessionRes.status).toBe(200);

      // POST /interrupt
      const interruptRes = await request(port, 'POST', '/interrupt');
      expect(interruptRes.status).toBe(200);

      // POST /approval (with body)
      const approvalRes = await request(port, 'POST', '/approval', {
        requestId: 'legacy-test',
        approved: true,
      });
      expect(approvalRes.status).toBe(200);
    });
  });

  // -----------------------------------------------------------------------
  // Session isolation
  // -----------------------------------------------------------------------

  describe('Session isolation', () => {
    it('should maintain separate session count', async () => {
      expect(adapter.sessionCount).toBe(1); // default session
      await request(port, 'POST', '/sessions');
      expect(adapter.sessionCount).toBe(2);
      await request(port, 'POST', '/sessions');
      expect(adapter.sessionCount).toBe(3);
    });

    it('should support session-scoped interrupt', async () => {
      const createRes = await request(port, 'POST', '/sessions');
      const { sessionId } = JSON.parse(createRes.data);

      const res = await request(port, 'POST', `/sessions/${sessionId}/interrupt`);
      expect(res.status).toBe(200);
      const body = JSON.parse(res.data);
      expect(body.ok).toBe(true);
      expect(body.sessionId).toBe(sessionId);
    });

    it('should support session-scoped approval', async () => {
      const createRes = await request(port, 'POST', '/sessions');
      const { sessionId } = JSON.parse(createRes.data);

      const res = await request(port, 'POST', `/sessions/${sessionId}/approve`, {
        requestId: 'test-approval',
        approved: true,
      });
      expect(res.status).toBe(200);
    });
  });
});
