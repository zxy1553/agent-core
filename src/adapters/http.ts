/**
 * HTTP/SSE Adapter -- Feature #12: HTTP/SSE Adapter (Complete REST API)
 *
 * A CoreEvent-driven HTTP server with:
 *
 * Session Management:
 * - POST /sessions          -- Create a new session
 * - GET  /sessions          -- List all sessions
 * - GET  /sessions/:id      -- Get session info
 * - DELETE /sessions/:id    -- Delete a session
 *
 * Session-Scoped Operations:
 * - POST /sessions/:id/messages   -- Send user message to session
 * - GET  /sessions/:id/messages   -- Get message history
 * - GET  /sessions/:id/events     -- SSE event stream for session
 * - POST /sessions/:id/approve    -- Respond to tool approval
 * - POST /sessions/:id/interrupt  -- Interrupt current run
 *
 * Global:
 * - GET  /health            -- Health check
 * - GET  /agents            -- List available agent definitions
 * - GET  /config            -- Current configuration info
 *
 * Legacy Flat Endpoints (backward compatible, route to default session):
 * - GET  /events            -- SSE stream (default session)
 * - POST /message           -- Send message (default session)
 * - POST /approval          -- Tool approval (default session)
 * - POST /interrupt         -- Interrupt (default session)
 * - GET  /session           -- Get default session info
 * - POST /session/new       -- Create new default session
 *
 * Design:
 * - Per-session state: CoreEventEmitter, event buffer, SSE clients, TaskManager
 * - SSE heartbeat (30s keep-alive)
 * - Last-Event-ID reconnection support with per-session circular event buffer
 * - Multiple simultaneous SSE client broadcasting per session
 * - No external framework dependency -- Node.js built-in http module only
 *
 * References:
 * - architecture-monorepo-separation.md section 5.4 (target API surface)
 * - Codex SSE responses (codex-api/src/sse/)
 * - OpenCode HTTP API server mode (packages/opencode/src/server/)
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
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';

function log() {
  return getLogger().child('HTTPAdapter');
}

// ---------------------------------------------------------------------------
// SSE Client tracking
// ---------------------------------------------------------------------------

interface SSEClient {
  id: number;
  res: ServerResponse;
  heartbeatTimer: ReturnType<typeof setInterval>;
}

// ---------------------------------------------------------------------------
// Per-session state
// ---------------------------------------------------------------------------

/**
 * Encapsulates all state for a single session within the HTTP adapter.
 */
class SessionState {
  readonly session: ConversationSession;
  readonly emitter: CoreEventEmitter;
  readonly taskManager: TaskManager = new TaskManager();

  clients: Set<SSEClient> = new Set();
  eventBuffer: CoreEventEnvelope[] = [];
  pendingApprovals: Map<string, (result: ToolApprovalResult) => void> = new Map();
  isRunning = false;
  abortController: AbortController | null = null;

  private _maxBufferSize: number;

  constructor(session: ConversationSession, maxBufferSize: number) {
    this.session = session;
    this._maxBufferSize = maxBufferSize;
    this.emitter = new CoreEventEmitter();

    // Subscribe to all events for SSE broadcasting and buffering
    this.emitter.on((envelope) => {
      this.bufferEvent(envelope);
      this.broadcastSSE(envelope);
    });
  }

  /** Add an event to the circular replay buffer. */
  bufferEvent(envelope: CoreEventEnvelope): void {
    this.eventBuffer.push(envelope);
    while (this.eventBuffer.length > this._maxBufferSize) {
      this.eventBuffer.shift();
    }
  }

  /** Broadcast an event to all connected SSE clients. */
  broadcastSSE(envelope: CoreEventEnvelope): void {
    for (const client of this.clients) {
      try {
        writeSSEEvent(client.res, envelope);
      } catch (err) {
        log().debug('Failed to write to SSE client, removing', {
          clientId: client.id,
          error: String(err),
        });
        clearInterval(client.heartbeatTimer);
        this.clients.delete(client);
      }
    }
  }

  /** Close all SSE clients and cleanup. */
  closeAllClients(): void {
    for (const client of this.clients) {
      clearInterval(client.heartbeatTimer);
      client.res.end();
    }
    this.clients.clear();
  }

  /** Abort any running agent task. */
  abort(): void {
    this.taskManager.abortAll('user-interrupt').catch((err) => {
      log().warn('Failed to abort tasks via TaskManager', { error: String(err) });
    });
    if (this.abortController) {
      this.abortController.abort();
    }
  }

  /** Cleanup all resources. */
  destroy(): void {
    this.closeAllClients();
    this.abort();
    this.emitter.removeAllListeners();
  }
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
  /** Maximum events to buffer per session for reconnection. Default: 256 */
  eventBufferSize?: number;
  /** Initial session to use (becomes the default session). */
  session?: ConversationSession;
  /** SSE heartbeat interval in ms. Default: 30000 (30s) */
  heartbeatInterval?: number;
  /**
   * Directory to serve static files from (e.g., Web UI dashboard).
   * If set, GET requests not matching API routes will be served from this directory.
   * Default: undefined (no static serving).
   */
  webDir?: string;
}

// ---------------------------------------------------------------------------
// HTTPAdapter
// ---------------------------------------------------------------------------

/** Heartbeat interval default: 30 seconds */
const DEFAULT_HEARTBEAT_INTERVAL = 30_000;

/** Approval timeout: 60 seconds */
const APPROVAL_TIMEOUT_MS = 60_000;

/**
 * HTTP/SSE Adapter -- CoreEvent-driven HTTP server with full REST API.
 */
export class HTTPAdapter extends BaseAdapter {
  readonly type = 'http';

  // Server state
  private _server: Server | null = null;
  private _port: number;
  private _host: string;
  private _maxBufferSize: number;
  private _heartbeatInterval: number;
  private _webDir: string | null;

  // Multi-session support
  private _sessions: Map<string, SessionState> = new Map();
  private _defaultSessionId: string;

  // SSE client ID counter (global across all sessions)
  private _nextClientId = 0;

  constructor(agent: Agent, options: HTTPAdapterOptions = {}) {
    super(agent, options);

    this._port = options.port || 3000;
    this._host = options.host || 'localhost';
    this._maxBufferSize = options.eventBufferSize || 256;
    this._heartbeatInterval = options.heartbeatInterval ?? DEFAULT_HEARTBEAT_INTERVAL;
    this._webDir = options.webDir || null;

    // Create default session
    const defaultSession =
      options.session || new ConversationSession({ model: agent.model });
    this._defaultSessionId = defaultSession.id;
    this._sessions.set(
      defaultSession.id,
      new SessionState(defaultSession, this._maxBufferSize),
    );
  }

  // -----------------------------------------------------------------------
  // Public accessors (backward compatible)
  // -----------------------------------------------------------------------

  /** The event emitter for the default session (backward compatible). */
  get emitter(): CoreEventEmitter {
    return this._getDefaultState().emitter;
  }

  /** Number of connected SSE clients across all sessions. */
  get clientCount(): number {
    let total = 0;
    for (const state of this._sessions.values()) {
      total += state.clients.size;
    }
    return total;
  }

  /** Number of events in the default session's replay buffer. */
  get eventBufferSize(): number {
    return this._getDefaultState().eventBuffer.length;
  }

  /** Number of active sessions. */
  get sessionCount(): number {
    return this._sessions.size;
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
            sendJSON(res, 500, { error: 'Internal server error' });
          }
        });
      });

      this._server.listen(this._port, this._host, () => {
        this.running = true;
        log().info(`HTTP/SSE Adapter started at http://${this._host}:${this._port}`);
        if (this._webDir) {
          log().info(`Serving Web UI from ${this._webDir}`);
        }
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
    // Destroy all session states
    for (const state of this._sessions.values()) {
      state.destroy();
    }

    return new Promise((resolve, reject) => {
      if (!this._server) {
        this.running = false;
        resolve();
        return;
      }

      this._server.close((error) => {
        if (error) {
          reject(error);
        } else {
          this.running = false;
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
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Last-Event-ID');

    if (method === 'OPTIONS') {
      res.writeHead(200);
      res.end();
      return;
    }

    try {
      // --- Session-scoped routes: /sessions/:id/... ---
      const sessionMatch = url.pathname.match(/^\/sessions\/([^/]+)(\/.*)?$/);
      if (sessionMatch) {
        const sessionId = decodeURIComponent(sessionMatch[1]);
        const subPath = sessionMatch[2] || '';
        return await this._handleSessionRoute(method!, sessionId, subPath, req, res);
      }

      // --- Session collection routes ---
      if (url.pathname === '/sessions' && method === 'POST') {
        return this._handleCreateSession(res);
      }
      if (url.pathname === '/sessions' && method === 'GET') {
        return this._handleListSessions(res);
      }

      // --- Global routes ---
      if (url.pathname === '/health' && method === 'GET') {
        return this._handleHealth(res);
      }
      if (url.pathname === '/agents' && method === 'GET') {
        return await this._handleListAgents(res);
      }
      if (url.pathname === '/config' && method === 'GET') {
        return this._handleGetConfig(res);
      }
      if (url.pathname === '/workspace' && method === 'GET') {
        return this._handleGetWorkspace(res);
      }
      if (url.pathname === '/workspace' && method === 'POST') {
        return await this._handleSetWorkspace(req, res);
      }

      // --- Legacy flat endpoints (route to default session) ---
      if (url.pathname === '/events' && method === 'GET') {
        return this._handleSSE(this._getDefaultState(), req, res);
      }
      if (url.pathname === '/message' && method === 'POST') {
        return await this._handleMessage(this._getDefaultState(), req, res);
      }
      if (url.pathname === '/approval' && method === 'POST') {
        return await this._handleApproval(this._getDefaultState(), req, res);
      }
      if (url.pathname === '/interrupt' && method === 'POST') {
        return this._handleInterrupt(this._getDefaultState(), res);
      }
      if (url.pathname === '/session' && method === 'GET') {
        return this._handleGetSessionInfo(this._getDefaultState(), res);
      }
      if (url.pathname === '/session/new' && method === 'POST') {
        return this._handleNewDefaultSession(res);
      }

      // --- Static file serving (Web UI) ---
      if (method === 'GET' && this._webDir) {
        const served = serveStaticFile(url.pathname, this._webDir, res);
        if (served) return;
      }

      // 404
      sendJSON(res, 404, { error: 'Not found' });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      log().error('Request handler error', {
        path: url.pathname,
        error: err.message,
      });
      sendJSON(res, 500, { error: err.message });
    }
  }

  // -----------------------------------------------------------------------
  // Session-scoped route dispatch
  // -----------------------------------------------------------------------

  private async _handleSessionRoute(
    method: string,
    sessionId: string,
    subPath: string,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    // GET /sessions/:id -- session info
    if (!subPath && method === 'GET') {
      const state = this._sessions.get(sessionId);
      if (!state) {
        sendJSON(res, 404, { error: `Session not found: ${sessionId}` });
        return;
      }
      return this._handleGetSessionInfo(state, res);
    }

    // DELETE /sessions/:id -- delete session
    if (!subPath && method === 'DELETE') {
      return this._handleDeleteSession(sessionId, res);
    }

    // All sub-path routes require the session to exist
    const state = this._sessions.get(sessionId);
    if (!state) {
      sendJSON(res, 404, { error: `Session not found: ${sessionId}` });
      return;
    }

    switch (subPath) {
      case '/messages':
        if (method === 'POST') {
          return await this._handleMessage(state, req, res);
        }
        if (method === 'GET') {
          return this._handleGetMessages(state, res);
        }
        break;
      case '/events':
        if (method === 'GET') {
          return this._handleSSE(state, req, res);
        }
        break;
      case '/approve':
        if (method === 'POST') {
          return await this._handleApproval(state, req, res);
        }
        break;
      case '/interrupt':
        if (method === 'POST') {
          return this._handleInterrupt(state, res);
        }
        break;
    }

    sendJSON(res, 404, { error: 'Not found' });
  }

  // -----------------------------------------------------------------------
  // GET /health
  // -----------------------------------------------------------------------

  private _handleHealth(res: ServerResponse): void {
    sendJSON(res, 200, {
      status: 'ok',
      running: this.running,
      sessions: this._sessions.size,
      clients: this.clientCount,
    });
  }

  // -----------------------------------------------------------------------
  // POST /sessions -- create session
  // -----------------------------------------------------------------------

  private _handleCreateSession(res: ServerResponse): void {
    const session = new ConversationSession({ model: this.agent.model });
    const state = new SessionState(session, this._maxBufferSize);
    this._sessions.set(session.id, state);

    log().info('Session created', { sessionId: session.id });
    sendJSON(res, 201, {
      sessionId: session.id,
      model: session.config.model,
    });
  }

  // -----------------------------------------------------------------------
  // GET /sessions -- list sessions
  // -----------------------------------------------------------------------

  private _handleListSessions(res: ServerResponse): void {
    const sessions = [];
    for (const [id, state] of this._sessions) {
      sessions.push({
        sessionId: id,
        model: state.session.config.model,
        messageCount: state.session.messageCount,
        turnCount: state.session.turnCount,
        isRunning: state.isRunning,
        clientCount: state.clients.size,
        isDefault: id === this._defaultSessionId,
      });
    }
    sendJSON(res, 200, { sessions });
  }

  // -----------------------------------------------------------------------
  // GET /sessions/:id -- session info
  // -----------------------------------------------------------------------

  private _handleGetSessionInfo(state: SessionState, res: ServerResponse): void {
    sendJSON(res, 200, {
      sessionId: state.session.id,
      model: state.session.config.model,
      messageCount: state.session.messageCount,
      turnCount: state.session.turnCount,
      isRunning: state.isRunning,
      clientCount: state.clients.size,
      eventBufferSize: state.eventBuffer.length,
      createdAt: state.session.createdAt,
    });
  }

  // -----------------------------------------------------------------------
  // DELETE /sessions/:id -- delete session
  // -----------------------------------------------------------------------

  private _handleDeleteSession(sessionId: string, res: ServerResponse): void {
    const state = this._sessions.get(sessionId);
    if (!state) {
      sendJSON(res, 404, { error: `Session not found: ${sessionId}` });
      return;
    }

    // Prevent deleting the default session
    if (sessionId === this._defaultSessionId) {
      sendJSON(res, 400, { error: 'Cannot delete the default session' });
      return;
    }

    state.destroy();
    this._sessions.delete(sessionId);

    log().info('Session deleted', { sessionId });
    sendJSON(res, 200, { ok: true, sessionId });
  }

  // -----------------------------------------------------------------------
  // GET /sessions/:id/messages -- message history
  // -----------------------------------------------------------------------

  private _handleGetMessages(state: SessionState, res: ServerResponse): void {
    const history = state.session.getHistory();
    sendJSON(res, 200, {
      sessionId: state.session.id,
      messages: history.map((msg) => ({ ...msg })),
    });
  }

  // -----------------------------------------------------------------------
  // GET /events or GET /sessions/:id/events (SSE)
  // -----------------------------------------------------------------------

  private _handleSSE(state: SessionState, req: IncomingMessage, res: ServerResponse): void {
    // Set SSE headers
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    });

    // Send initial comment (keep-alive)
    res.write(': connected\n\n');

    // Setup heartbeat
    const heartbeatTimer = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': heartbeat\n\n');
      }
    }, this._heartbeatInterval);

    // Register client
    const client: SSEClient = {
      id: this._nextClientId++,
      res,
      heartbeatTimer,
    };
    state.clients.add(client);

    log().debug('SSE client connected', {
      clientId: client.id,
      sessionId: state.session.id,
      totalClients: state.clients.size,
    });

    // Replay missed events if Last-Event-ID is provided
    const lastEventId = req.headers['last-event-id'] as string | undefined;
    if (lastEventId !== undefined) {
      const lastSeq = parseInt(lastEventId, 10);
      if (!isNaN(lastSeq)) {
        for (const envelope of state.eventBuffer) {
          if (envelope.seq > lastSeq) {
            writeSSEEvent(res, envelope);
          }
        }
      }
    }

    // Handle client disconnect
    req.on('close', () => {
      clearInterval(heartbeatTimer);
      state.clients.delete(client);
      log().debug('SSE client disconnected', {
        clientId: client.id,
        sessionId: state.session.id,
        totalClients: state.clients.size,
      });
    });
  }

  // -----------------------------------------------------------------------
  // POST /message or POST /sessions/:id/messages
  // -----------------------------------------------------------------------

  private async _handleMessage(
    state: SessionState,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const body = await readBody(req);
    let parsed: { content?: string; options?: Partial<RunOptions> };
    try {
      parsed = JSON.parse(body);
    } catch {
      sendJSON(res, 400, { error: 'Invalid JSON body' });
      return;
    }

    if (!parsed.content || typeof parsed.content !== 'string') {
      sendJSON(res, 400, { error: 'Missing required field: content' });
      return;
    }

    const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    state.emitter.setCorrelationId(requestId);

    // Return the request ID immediately
    sendJSON(res, 200, { requestId, sessionId: state.session.id });

    // Run agent in background
    this._runAgentAsync(state, parsed.content, requestId, parsed.options);
  }

  private _runAgentAsync(
    state: SessionState,
    content: string,
    requestId: string,
    extraOptions?: Partial<RunOptions>,
  ): void {
    state.isRunning = true;
    state.abortController = new AbortController();

    state.emitter.emit({ type: 'run_start' });

    const bridge = createEventBridge(state.emitter, {
      existingHooks: {
        onToolApproval: async (request) => {
          const approvalRequestId = `approval_${Date.now()}_${request.toolName}`;
          state.emitter.emit({
            type: 'tool_approval_request',
            toolName: request.toolName,
            args: request.args,
            requestId: approvalRequestId,
          });

          // Wait for approval response from POST /approve
          return new Promise<ToolApprovalResult>((resolve) => {
            state.pendingApprovals.set(approvalRequestId, resolve);

            // Auto-deny after timeout
            setTimeout(() => {
              if (state.pendingApprovals.has(approvalRequestId)) {
                state.pendingApprovals.delete(approvalRequestId);
                resolve({ approved: false, reason: 'Approval timed out' });
              }
            }, APPROVAL_TIMEOUT_MS);
          });
        },
      },
    });

    const options: RunOptions = {
      maxTurns: 15,
      stream: true,
      session: state.session,
      hooks: bridge.hooks,
      onEvent: bridge.onEvent,
      signal: state.abortController.signal,
      ...extraOptions,
    };

    // Wrap the agent call as a SessionTask via TaskManager
    const regularTask: SessionTask = {
      kind: TaskKind.Regular,
      run: async (_ctx: TaskContext, signal: AbortSignal): Promise<TaskResult> => {
        const taskOptions: RunOptions = {
          ...options,
          signal,
        };
        const result = await this.runAgentRequest(content, taskOptions);
        if (result.error) {
          state.emitter.emit({
            type: 'run_error',
            error: result.error,
            partial: result.success,
          });
        } else {
          state.emitter.emit({ type: 'run_complete', result });
        }
        return { success: result.success, output: result.output };
      },
    };

    state.taskManager.spawn(
      regularTask,
      state.session,
      { emitEvent: bridge.onEvent },
    )
      .then((running) => running.done)
      .catch((err) => {
        const error = err instanceof Error ? err : new Error(String(err));
        state.emitter.emit({ type: 'run_error', error, partial: false });
      })
      .finally(() => {
        state.isRunning = false;
        state.abortController = null;
      });
  }

  // -----------------------------------------------------------------------
  // POST /approval or POST /sessions/:id/approve
  // -----------------------------------------------------------------------

  private async _handleApproval(
    state: SessionState,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const body = await readBody(req);
    let parsed: {
      requestId?: string;
      approved?: boolean;
      reason?: string;
    };
    try {
      parsed = JSON.parse(body);
    } catch {
      sendJSON(res, 400, { error: 'Invalid JSON body' });
      return;
    }

    if (!parsed.requestId) {
      sendJSON(res, 400, { error: 'Missing required field: requestId' });
      return;
    }

    const resolver = state.pendingApprovals.get(parsed.requestId);
    if (resolver) {
      state.pendingApprovals.delete(parsed.requestId);
      resolver({
        approved: parsed.approved !== false,
        reason: parsed.reason,
      });
      sendJSON(res, 200, { ok: true, requestId: parsed.requestId });
    } else {
      // No pending approval -- still return 200 (idempotent)
      sendJSON(res, 200, {
        ok: true,
        requestId: parsed.requestId,
        note: 'No pending approval found',
      });
    }
  }

  // -----------------------------------------------------------------------
  // POST /interrupt or POST /sessions/:id/interrupt
  // -----------------------------------------------------------------------

  private _handleInterrupt(state: SessionState, res: ServerResponse): void {
    state.abort();
    if (state.isRunning) {
      state.emitter.emit({ type: 'status', message: 'Run interrupted by user' });
    }
    sendJSON(res, 200, { ok: true, sessionId: state.session.id });
  }

  // -----------------------------------------------------------------------
  // POST /session/new -- create new default session (legacy)
  // -----------------------------------------------------------------------

  private _handleNewDefaultSession(res: ServerResponse): void {
    // Destroy old default session state (but keep it in the map for history)
    const oldState = this._sessions.get(this._defaultSessionId);
    if (oldState) {
      oldState.closeAllClients();
    }

    // Create new default session
    const newSession = new ConversationSession({ model: this.agent.model });
    const newState = new SessionState(newSession, this._maxBufferSize);
    this._defaultSessionId = newSession.id;
    this._sessions.set(newSession.id, newState);

    sendJSON(res, 200, {
      sessionId: newSession.id,
      model: newSession.config.model,
    });
  }

  // -----------------------------------------------------------------------
  // GET /agents -- list available agent definitions
  // -----------------------------------------------------------------------

  private async _handleListAgents(res: ServerResponse): Promise<void> {
    try {
      const { loadAllAgents } = await import('../agents');
      const homedir = os.homedir();
      const result = await loadAllAgents({
        userAgentsDir: path.join(homedir, '.agent-core', 'agents'),
        projectAgentsDir: path.join(process.cwd(), '.agent-core', 'agents'),
      });

      sendJSON(res, 200, {
        agents: result.agents.map((a) => ({
          name: a.name,
          description: a.description,
          model: a.model,
          mode: a.mode,
          maxTurns: a.maxTurns,
          tools: a.tools,
        })),
        errors: result.errors.map((e) => e.message),
      });
    } catch (err) {
      log().warn('Failed to load agents', { error: String(err) });
      sendJSON(res, 200, { agents: [], errors: [String(err)] });
    }
  }

  // -----------------------------------------------------------------------
  // GET /config -- current configuration info
  // -----------------------------------------------------------------------

  private _handleGetConfig(res: ServerResponse): void {
    try {
      // Lazy import to avoid circular dependencies and handle uninitialized config
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { getConfig } = require('../config');
      const config = getConfig();
      sendJSON(res, 200, {
        model: config.model,
        provider: config.provider,
        mode: config.mode,
        tools: config.tools,
        context: config.context,
        workspace: process.cwd(),
      });
    } catch {
      // Config may not be initialized
      sendJSON(res, 200, {
        model: this.agent.model,
        provider: undefined,
        workspace: process.cwd(),
        note: 'Config not yet initialized',
      });
    }
  }

  // -----------------------------------------------------------------------
  // GET /workspace -- get current workspace
  // -----------------------------------------------------------------------

  private _handleGetWorkspace(res: ServerResponse): void {
    const cwd = process.cwd();
    // List recent directories (just cwd for now)
    sendJSON(res, 200, {
      current: cwd,
      recent: [cwd],
    });
  }

  // -----------------------------------------------------------------------
  // POST /workspace -- change workspace
  // -----------------------------------------------------------------------

  private async _handleSetWorkspace(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const body = await readBody(req);
      const { path: newPath } = JSON.parse(body || '{}');

      if (!newPath || typeof newPath !== 'string') {
        sendJSON(res, 400, { error: 'Missing "path" in request body' });
        return;
      }

      // Resolve and validate path
      const resolved = require('path').resolve(newPath);

      // Check if directory exists
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
        sendJSON(res, 400, { error: `Directory not found: ${resolved}` });
        return;
      }

      const oldCwd = process.cwd();

      // Change working directory
      process.chdir(resolved);
      log().info(`Workspace changed to: ${resolved}`);

      // Clear all existing sessions (like opening a new folder in VSCode)
      const sessionCount = this._sessions.size;
      for (const [sessionId, state] of this._sessions.entries()) {
        // Close all SSE connections for this session
        for (const client of state.clients.values()) {
          try {
            client.res.end();
          } catch { /* ignore */ }
        }
        state.clients.clear();
      }
      this._sessions.clear();

      // Create a fresh default session for the new workspace
      const newSession = new ConversationSession({ model: this.agent.model });
      this._defaultSessionId = newSession.id;
      this._sessions.set(newSession.id, new SessionState(newSession, this._maxBufferSize));

      log().info(`Cleared ${sessionCount} session(s), created new default session: ${newSession.id}`);

      sendJSON(res, 200, {
        success: true,
        workspace: resolved,
        previousWorkspace: oldCwd,
        message: `Workspace changed to: ${resolved}`,
        sessionsCleared: sessionCount,
        newSessionId: newSession.id,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log().warn('Failed to change workspace', { error: msg });
      sendJSON(res, 400, { error: msg });
    }
  }

  // -----------------------------------------------------------------------
  // Internal helpers
  // -----------------------------------------------------------------------

  /** Get the default session state. */
  private _getDefaultState(): SessionState {
    const state = this._sessions.get(this._defaultSessionId);
    if (!state) {
      throw new Error('Default session state not found -- this should not happen');
    }
    return state;
  }
}

// ---------------------------------------------------------------------------
// Module-level helper functions (stateless)
// ---------------------------------------------------------------------------

/** Write a single SSE event to a response stream. */
function writeSSEEvent(res: ServerResponse, envelope: CoreEventEnvelope): void {
  if (res.writableEnded) return;

  const eventType = envelope.event.type;
  const data = JSON.stringify(envelope);

  res.write(`id: ${envelope.seq}\n`);
  res.write(`event: ${eventType}\n`);
  res.write(`data: ${data}\n`);
  res.write('\n');
}

/** Read the full request body as a string. */
function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

/** Send a JSON response. */
function sendJSON(res: ServerResponse, status: number, data: unknown): void {
  if (res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

// ---------------------------------------------------------------------------
// Static file serving
// ---------------------------------------------------------------------------

/** Common MIME types for static file serving. */
const STATIC_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json',
};

/**
 * Attempt to serve a static file from the given webDir.
 * Returns true if a file was served, false otherwise.
 */
function serveStaticFile(
  pathname: string,
  webDir: string,
  res: ServerResponse,
): boolean {
  let filePath = pathname;

  // Serve index.html for root path
  if (filePath === '/' || filePath === '') {
    filePath = '/index.html';
  }

  // Security: normalize and prevent path traversal
  const safePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(webDir, safePath);

  // Ensure the resolved path is still within webDir
  if (!fullPath.startsWith(path.resolve(webDir))) {
    return false;
  }

  try {
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      return false;
    }
  } catch {
    return false;
  }

  const ext = path.extname(fullPath).toLowerCase();
  const contentType = STATIC_MIME_TYPES[ext] || 'application/octet-stream';

  try {
    const content = fs.readFileSync(fullPath);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': content.length,
      'Cache-Control': 'no-cache',
    });
    res.end(content);
    return true;
  } catch (err) {
    log().warn('Error serving static file', { path: fullPath, error: String(err) });
    return false;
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
