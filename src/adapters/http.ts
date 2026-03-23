/**
 * HTTP/SSE Adapter -- Feature #12: HTTP/SSE Adapter Upgrade
 *
 * A CoreEvent-driven HTTP server with:
 * - POST /message for user message submission
 * - GET /events for SSE event streaming
 * - POST /approval for tool approval responses
 * - POST /interrupt for run interruption
 * - GET /session and POST /session/new for session management
 * - GET /health for health checks
 * - Last-Event-ID reconnection support
 * - Multiple simultaneous SSE client broadcasting
 *
 * Design:
 * - Owns a CoreEventEmitter instance, subscribes for broadcasting
 * - Uses createEventBridge() to connect runAgent hooks/events to emitter
 * - Maintains a circular event buffer for reconnection replay
 * - No external framework dependency -- Node.js built-in http module only
 *
 * References:
 * - Codex SSE responses (codex-api/src/sse/)
 * - Gemini CLI headless streaming JSON output
 * - OpenCode HTTP API server mode
 */

import { BaseAdapter, AdapterOptions } from './base';
import {
  CoreEventEmitter,
  createEventBridge,
} from '../events';
import type { CoreEventEnvelope } from '../events';
import type { Agent } from '../agent';
import type { RunOptions, ToolApprovalResult } from '../types';
import { ConversationSession } from '../session';
import { getLogger } from '../logger';
import { TaskManager, TaskKind } from '../task';
import type { SessionTask, TaskContext, TaskResult } from '../task';
import http, { IncomingMessage, ServerResponse, Server } from 'http';
import { URL } from 'url';

function log() {
  return getLogger().child('HTTPAdapter');
}

// ---------------------------------------------------------------------------
// SSE Client tracking
// ---------------------------------------------------------------------------

interface SSEClient {
  id: number;
  res: ServerResponse;
}

// ---------------------------------------------------------------------------
// HTTPAdapterOptions
// ---------------------------------------------------------------------------

/**
 * HTTP Adapter options.
 */
export interface HTTPAdapterOptions extends AdapterOptions {
  /** Server port. Default: 3000 */
  port?: number;
  /** Server host. Default: 'localhost' */
  host?: string;
  /** Maximum events to buffer for reconnection. Default: 256 */
  eventBufferSize?: number;
  /** Initial session to use. */
  session?: ConversationSession;
}

// ---------------------------------------------------------------------------
// HTTPAdapter
// ---------------------------------------------------------------------------

/**
 * HTTP/SSE Adapter -- CoreEvent-driven HTTP server.
 */
export class HTTPAdapter extends BaseAdapter {
  readonly type = 'http';

  /** The event emitter this adapter broadcasts from. */
  readonly emitter: CoreEventEmitter;

  // Server state
  private _server: Server | null = null;
  private _port: number;
  private _host: string;

  // SSE clients
  private _clients: Set<SSEClient> = new Set();
  private _nextClientId = 0;

  // Event buffer for reconnection
  private _eventBuffer: CoreEventEnvelope[] = [];
  private _maxBufferSize: number;

  // Session
  private _session: ConversationSession;

  // Run state
  private _isRunning = false;
  private _abortController: AbortController | null = null;

  // Pending approvals: requestId -> resolver
  private _pendingApprovals: Map<
    string,
    (result: ToolApprovalResult) => void
  > = new Map();

  // Task system (Feature 21 integration)
  private _taskManager: TaskManager = new TaskManager();

  constructor(agent: Agent, options: HTTPAdapterOptions = {}) {
    super(agent, options);

    this.emitter = new CoreEventEmitter();
    this._port = options.port || 3000;
    this._host = options.host || 'localhost';
    this._maxBufferSize = options.eventBufferSize || 256;
    this._session =
      options.session || new ConversationSession({ model: agent.model });

    // Subscribe to all events for SSE broadcasting and buffering
    this.emitter.on((envelope) => {
      this._bufferEvent(envelope);
      this._broadcastSSE(envelope);
    });
  }

  // -----------------------------------------------------------------------
  // Public accessors
  // -----------------------------------------------------------------------

  /** Number of connected SSE clients. */
  get clientCount(): number {
    return this._clients.size;
  }

  /** Number of events currently in the replay buffer. */
  get eventBufferSize(): number {
    return this._eventBuffer.length;
  }

  // -----------------------------------------------------------------------
  // Lifecycle
  // -----------------------------------------------------------------------

  async start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this._server = http.createServer((req, res) => {
        this._handleRequest(req, res).catch((err) => {
          log().error('Unhandled request error', { error: String(err) });
          if (!res.writableEnded) {
            this._sendJSON(res, 500, { error: 'Internal server error' });
          }
        });
      });

      this._server.listen(this._port, this._host, () => {
        this.running = true;
        log().info(`HTTP/SSE Adapter started at http://${this._host}:${this._port}`);
        resolve();
      });

      this._server.on('error', (error) => {
        log().error('Server error', { error: String(error) });
        if (!this.running) {
          reject(error);
        }
      });
    });
  }

  async stop(): Promise<void> {
    // Close all SSE clients
    for (const client of this._clients) {
      client.res.end();
    }
    this._clients.clear();

    // Abort any running agent
    if (this._abortController) {
      this._abortController.abort();
    }

    return new Promise((resolve, reject) => {
      if (!this._server) {
        resolve();
        return;
      }

      this._server.close((error) => {
        if (error) {
          reject(error);
        } else {
          this.running = false;
          this.emitter.removeAllListeners();
          log().info('HTTP/SSE Adapter stopped');
          resolve();
        }
      });
    });
  }

  // -----------------------------------------------------------------------
  // Request routing
  // -----------------------------------------------------------------------

  private async _handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const url = new URL(req.url || '/', `http://${req.headers.host}`);
    const method = req.method?.toUpperCase();

    // CORS headers on every response
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Last-Event-ID');

    if (method === 'OPTIONS') {
      res.writeHead(200);
      res.end();
      return;
    }

    try {
      // Route dispatch
      if (url.pathname === '/health' && method === 'GET') {
        return this._handleHealth(res);
      }
      if (url.pathname === '/events' && method === 'GET') {
        return this._handleSSE(req, res);
      }
      if (url.pathname === '/message' && method === 'POST') {
        return await this._handleMessage(req, res);
      }
      if (url.pathname === '/approval' && method === 'POST') {
        return await this._handleApproval(req, res);
      }
      if (url.pathname === '/interrupt' && method === 'POST') {
        return this._handleInterrupt(res);
      }
      if (url.pathname === '/session' && method === 'GET') {
        return this._handleGetSession(res);
      }
      if (url.pathname === '/session/new' && method === 'POST') {
        return this._handleNewSession(res);
      }

      // 404
      this._sendJSON(res, 404, { error: 'Not found' });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      log().error('Request handler error', {
        path: url.pathname,
        error: err.message,
      });
      this._sendJSON(res, 500, { error: err.message });
    }
  }

  // -----------------------------------------------------------------------
  // GET /health
  // -----------------------------------------------------------------------

  private _handleHealth(res: ServerResponse): void {
    this._sendJSON(res, 200, {
      status: 'ok',
      running: this.running,
      clients: this._clients.size,
      eventBuffer: this._eventBuffer.length,
    });
  }

  // -----------------------------------------------------------------------
  // GET /events (SSE)
  // -----------------------------------------------------------------------

  private _handleSSE(req: IncomingMessage, res: ServerResponse): void {
    // Set SSE headers
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    });

    // Send initial comment (keep-alive)
    res.write(': connected\n\n');

    // Register client
    const client: SSEClient = { id: this._nextClientId++, res };
    this._clients.add(client);

    log().debug('SSE client connected', {
      clientId: client.id,
      totalClients: this._clients.size,
    });

    // Replay missed events if Last-Event-ID is provided
    const lastEventId = req.headers['last-event-id'] as string | undefined;
    if (lastEventId !== undefined) {
      const lastSeq = parseInt(lastEventId, 10);
      if (!isNaN(lastSeq)) {
        for (const envelope of this._eventBuffer) {
          if (envelope.seq > lastSeq) {
            this._writeSSEEvent(res, envelope);
          }
        }
      }
    }

    // Handle client disconnect
    req.on('close', () => {
      this._clients.delete(client);
      log().debug('SSE client disconnected', {
        clientId: client.id,
        totalClients: this._clients.size,
      });
    });
  }

  // -----------------------------------------------------------------------
  // POST /message
  // -----------------------------------------------------------------------

  private async _handleMessage(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const body = await this._readBody(req);
    let parsed: { content?: string; options?: Partial<RunOptions> };
    try {
      parsed = JSON.parse(body);
    } catch {
      this._sendJSON(res, 400, { error: 'Invalid JSON body' });
      return;
    }

    if (!parsed.content || typeof parsed.content !== 'string') {
      this._sendJSON(res, 400, { error: 'Missing required field: content' });
      return;
    }

    const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    this.emitter.setCorrelationId(requestId);

    // Return the request ID immediately
    this._sendJSON(res, 200, { requestId });

    // Run agent in background
    this._runAgentAsync(parsed.content, requestId, parsed.options);
  }

  private _runAgentAsync(
    content: string,
    requestId: string,
    extraOptions?: Partial<RunOptions>,
  ): void {
    this._isRunning = true;
    this._abortController = new AbortController();

    this.emitter.emit({ type: 'run_start' });

    const bridge = createEventBridge(this.emitter, {
      existingHooks: {
        onToolApproval: async (request) => {
          const approvalRequestId = `approval_${Date.now()}_${request.toolName}`;
          this.emitter.emit({
            type: 'tool_approval_request',
            toolName: request.toolName,
            args: request.args,
            requestId: approvalRequestId,
          });

          // Wait for approval response from POST /approval
          return new Promise<ToolApprovalResult>((resolve) => {
            this._pendingApprovals.set(approvalRequestId, resolve);

            // Auto-deny after timeout (60 seconds)
            setTimeout(() => {
              if (this._pendingApprovals.has(approvalRequestId)) {
                this._pendingApprovals.delete(approvalRequestId);
                resolve({ approved: false, reason: 'Approval timed out' });
              }
            }, 60_000);
          });
        },
      },
    });

    const options: RunOptions = {
      maxTurns: 15,
      stream: true,
      session: this._session,
      hooks: bridge.hooks,
      onEvent: bridge.onEvent,
      signal: this._abortController.signal,
      ...extraOptions,
    };

    // Wrap the agent call as a SessionTask via TaskManager (Feature 21)
    const regularTask: SessionTask = {
      kind: TaskKind.Regular,
      run: async (_ctx: TaskContext, signal: AbortSignal): Promise<TaskResult> => {
        const taskOptions: RunOptions = {
          ...options,
          signal,
        };
        const result = await this.runAgentRequest(content, taskOptions);
        if (result.error) {
          this.emitter.emit({
            type: 'run_error',
            error: result.error,
            partial: result.success,
          });
        } else {
          this.emitter.emit({ type: 'run_complete', result });
        }
        return { success: result.success, output: result.output };
      },
    };

    this._taskManager.spawn(
      regularTask,
      this._session,
      { emitEvent: bridge.onEvent },
    )
      .then((running) => running.done)
      .catch((err) => {
        const error = err instanceof Error ? err : new Error(String(err));
        this.emitter.emit({ type: 'run_error', error, partial: false });
      })
      .finally(() => {
        this._isRunning = false;
        this._abortController = null;
      });
  }

  // -----------------------------------------------------------------------
  // POST /approval
  // -----------------------------------------------------------------------

  private async _handleApproval(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const body = await this._readBody(req);
    let parsed: {
      requestId?: string;
      approved?: boolean;
      reason?: string;
    };
    try {
      parsed = JSON.parse(body);
    } catch {
      this._sendJSON(res, 400, { error: 'Invalid JSON body' });
      return;
    }

    if (!parsed.requestId) {
      this._sendJSON(res, 400, { error: 'Missing required field: requestId' });
      return;
    }

    const resolver = this._pendingApprovals.get(parsed.requestId);
    if (resolver) {
      this._pendingApprovals.delete(parsed.requestId);
      resolver({
        approved: parsed.approved !== false,
        reason: parsed.reason,
      });
      this._sendJSON(res, 200, { ok: true, requestId: parsed.requestId });
    } else {
      // No pending approval -- still return 200 (idempotent)
      this._sendJSON(res, 200, {
        ok: true,
        requestId: parsed.requestId,
        note: 'No pending approval found',
      });
    }
  }

  // -----------------------------------------------------------------------
  // POST /interrupt
  // -----------------------------------------------------------------------

  private _handleInterrupt(res: ServerResponse): void {
    // Interrupt via TaskManager (Feature 21) + legacy AbortController
    this._taskManager.abortAll('user-interrupt').catch((err) => {
      log().warn('Failed to abort tasks via TaskManager', { error: String(err) });
    });
    if (this._abortController) {
      this._abortController.abort();
      this.emitter.emit({ type: 'status', message: 'Run interrupted by user' });
    }
    this._sendJSON(res, 200, { ok: true });
  }

  // -----------------------------------------------------------------------
  // GET /session
  // -----------------------------------------------------------------------

  private _handleGetSession(res: ServerResponse): void {
    this._sendJSON(res, 200, {
      sessionId: this._session.id,
      model: this._session.config.model,
      messageCount: this._session.messageCount,
      turnCount: this._session.turnCount,
    });
  }

  // -----------------------------------------------------------------------
  // POST /session/new
  // -----------------------------------------------------------------------

  private _handleNewSession(res: ServerResponse): void {
    this._session = new ConversationSession({ model: this.agent.model });
    this._sendJSON(res, 200, {
      sessionId: this._session.id,
      model: this._session.config.model,
    });
  }

  // -----------------------------------------------------------------------
  // SSE helpers
  // -----------------------------------------------------------------------

  /** Write a single SSE event to a response stream. */
  private _writeSSEEvent(res: ServerResponse, envelope: CoreEventEnvelope): void {
    if (res.writableEnded) return;

    const eventType = envelope.event.type;
    const data = JSON.stringify(envelope);

    res.write(`id: ${envelope.seq}\n`);
    res.write(`event: ${eventType}\n`);
    res.write(`data: ${data}\n`);
    res.write('\n');
  }

  /** Broadcast an event to all connected SSE clients. */
  private _broadcastSSE(envelope: CoreEventEnvelope): void {
    for (const client of this._clients) {
      try {
        this._writeSSEEvent(client.res, envelope);
      } catch (err) {
        log().debug('Failed to write to SSE client, removing', {
          clientId: client.id,
          error: String(err),
        });
        this._clients.delete(client);
      }
    }
  }

  /** Add an event to the circular replay buffer. */
  private _bufferEvent(envelope: CoreEventEnvelope): void {
    this._eventBuffer.push(envelope);
    while (this._eventBuffer.length > this._maxBufferSize) {
      this._eventBuffer.shift();
    }
  }

  // -----------------------------------------------------------------------
  // HTTP helpers
  // -----------------------------------------------------------------------

  /** Read the full request body as a string. */
  private _readBody(req: IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => resolve(body));
      req.on('error', reject);
    });
  }

  /** Send a JSON response. */
  private _sendJSON(res: ServerResponse, status: number, data: unknown): void {
    if (res.writableEnded) return;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  }
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Create an HTTP/SSE adapter instance.
 */
export function createHTTPAdapter(
  agent: Agent,
  options?: HTTPAdapterOptions,
): HTTPAdapter {
  return new HTTPAdapter(agent, options);
}
