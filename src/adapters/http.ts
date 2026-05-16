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
} from '../events';
import type { CoreEventEnvelope } from '../events';
import type { Agent } from '../agent';
import type { RunOptions } from '../types';
import { ConversationSession } from '../session';
import { getLogger } from '../logger';
import { RuntimeController } from '../runtimeController';
import { ApprovalController } from '../approvalController';
import { getModelDisplayList } from '../modelRegistry';
import { ContextRuntime, DefaultCompactionPolicy } from '../contextRuntime';
import type { ContextRuntimeConfig } from '../contextRuntime';
import http, { IncomingMessage, ServerResponse, Server } from 'http';
import { URL } from 'url';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';
import { parseAtFileReferences, expandAtFileReferences } from '../inputExpansion';
import type { LLMContentPart } from '../llm/types';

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
  readonly controller: RuntimeController;
  readonly emitter: CoreEventEmitter;

  clients: Set<SSEClient> = new Set();
  private _unsubscribeBroadcast: (() => void) | null = null;

  constructor(
    agent: Agent,
    session: ConversationSession,
    maxBufferSize: number,
    runAgent: (
      input: string | import('../llm').LLMContentPart[],
      options?: Partial<RunOptions>,
    ) => Promise<import('../types').AgentRunResult>,
  ) {
    this.session = session;

    const emitter = new CoreEventEmitter();

    const contextConfig: ContextRuntimeConfig = {
      contextWindow: 128000,
      reservedOutputTokens: 8000,
      warningRatio: 0.7,
      compactRatio: 0.85,
      blockingRatio: 0.95,
      pruneKeepTokens: 40000,
      keepRecentCount: 4,
      circuitBreakerThreshold: 3,
    };

    const contextRuntime = new ContextRuntime(contextConfig, new DefaultCompactionPolicy());

    const approvalController = new ApprovalController({ emitter });

    this.controller = new RuntimeController({
      session,
      emitter,
      contextRuntime,
      approvalController,
      runAgent,
      eventBufferSize: maxBufferSize,
    });
    this.emitter = this.controller.emitter;

    this._unsubscribeBroadcast = this.controller.subscribe((envelope) => {
      this.broadcastSSE(envelope);
    });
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

  /** Cleanup all resources. */
  async destroy(): Promise<void> {
    this.closeAllClients();
    this._unsubscribeBroadcast?.();
    this._unsubscribeBroadcast = null;
    await this.controller.destroy();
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

  // Model override (set via POST /config/model, used for new sessions and runs)
  private _modelOverride: string | null = null;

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
      new SessionState(
        this.agent,
        defaultSession,
        this._maxBufferSize,
        (input, runOptions) => this.runAgentRequest(input, runOptions),
      ),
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
    return this._getDefaultState().controller.getSessionInfo().eventBufferSize;
  }

  /** Effective model (override or agent default). */
  private get _effectiveModel(): string {
    return this._modelOverride || this.agent.model;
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
      if (url.pathname === '/models' && method === 'GET') {
        return this._handleListModels(res);
      }
      if (url.pathname === '/config/model' && method === 'POST') {
        return await this._handleSetModel(req, res);
      }
      if (url.pathname === '/workspace' && method === 'GET') {
        return this._handleGetWorkspace(res);
      }
      if (url.pathname === '/workspace' && method === 'POST') {
        return await this._handleSetWorkspace(req, res);
      }
      if (url.pathname === '/workspace/files' && method === 'GET') {
        return this._handleListFiles(url, res);
      }
      if (url.pathname === '/workspace/file' && method === 'GET') {
        return this._handleReadFile(url, res);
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
    const session = new ConversationSession({ model: this._effectiveModel });
    const state = new SessionState(
      this.agent,
      session,
      this._maxBufferSize,
      (input, runOptions) => this.runAgentRequest(input, runOptions),
    );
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
      const info = state.controller.getSessionInfo();
      sessions.push({
        sessionId: id,
        model: info.model,
        messageCount: info.messageCount,
        turnCount: info.turnCount,
        isRunning: info.isRunning,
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
    const info = state.controller.getSessionInfo();
    sendJSON(res, 200, {
      sessionId: state.session.id,
      model: info.model,
      messageCount: info.messageCount,
      turnCount: info.turnCount,
      isRunning: info.isRunning,
      clientCount: state.clients.size,
      eventBufferSize: info.eventBufferSize,
      createdAt: state.session.createdAt,
    });
  }

  // -----------------------------------------------------------------------
  // DELETE /sessions/:id -- delete session
  // -----------------------------------------------------------------------

  private async _handleDeleteSession(sessionId: string, res: ServerResponse): Promise<void> {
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

    await state.destroy();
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
        for (const envelope of state.controller.getEventsSince(lastSeq)) {
          writeSSEEvent(res, envelope);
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

    // --- @path expansion (same as CLI adapter) ---
    // Parse and expand @path references before sending to the agent.
    // Text files are inlined, images become multipart content parts.
    let agentInput: string | LLMContentPart[] = parsed.content;
    const atRefs = parseAtFileReferences(parsed.content);
    if (atRefs.length > 0) {
      try {
        const expanded = await expandAtFileReferences(parsed.content);
        if (expanded.contentParts.length > 0) {
          agentInput = [
            { type: 'text', text: expanded.expandedText },
            ...expanded.contentParts,
          ];
        } else {
          agentInput = expanded.expandedText;
        }
      } catch {
        // Fall back to raw string on expansion failure
      }
    }

    const modelOpts = this._modelOverride ? { model: this._modelOverride } : {};
    const result = await state.controller.submit({
      type: 'user_message',
      content: agentInput,
      options: { maxTurns: 30, ...modelOpts, ...parsed.options },
    });

    if (!result.accepted || !result.requestId) {
      sendJSON(res, 409, {
        error: result.note ?? 'Message submission was rejected',
        sessionId: state.session.id,
      });
      return;
    }

    sendJSON(res, 200, { requestId: result.requestId, sessionId: state.session.id });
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

    const result = await state.controller.submit({
      type: 'approval_response',
      requestId: parsed.requestId,
      approved: parsed.approved !== false,
      reason: parsed.reason,
    });

    sendJSON(res, 200, {
      ok: true,
      requestId: parsed.requestId,
      ...(result.note ? { note: result.note } : {}),
    });
  }

  // -----------------------------------------------------------------------
  // POST /interrupt or POST /sessions/:id/interrupt
  // -----------------------------------------------------------------------

  private async _handleInterrupt(state: SessionState, res: ServerResponse): Promise<void> {
    const result = await state.controller.submit({ type: 'interrupt' });
    sendJSON(res, 200, {
      ok: true,
      sessionId: state.session.id,
      ...(result.note ? { note: result.note } : {}),
    });
  }

  // -----------------------------------------------------------------------
  // POST /session/new -- create new default session (legacy)
  // -----------------------------------------------------------------------

  private _handleNewDefaultSession(res: ServerResponse): void {
    // Close old default session clients but keep the session state for history.
    const oldState = this._sessions.get(this._defaultSessionId);
    if (oldState) {
      oldState.closeAllClients();
    }

    // Create new default session
    const newSession = new ConversationSession({ model: this._effectiveModel });
    const newState = new SessionState(
      this.agent,
      newSession,
      this._maxBufferSize,
      (input, runOptions) => this.runAgentRequest(input, runOptions),
    );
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
    const config = this.config;
    if (config) {
      sendJSON(res, 200, {
        model: this._effectiveModel,
        provider: config.provider,
        mode: config.mode,
        tools: config.tools,
        context: config.context,
        workspace: process.cwd(),
      });
    } else {
      // Config may not be provided via options
      sendJSON(res, 200, {
        model: this._effectiveModel,
        provider: undefined,
        workspace: process.cwd(),
        note: 'Config not available via adapter options',
      });
    }
  }

  // -----------------------------------------------------------------------
  // GET /models -- list available models
  // -----------------------------------------------------------------------

  private _handleListModels(res: ServerResponse): void {
    try {
      const entries = getModelDisplayList();
      sendJSON(res, 200, {
        models: entries.map(e => ({
          model: e.model,
          provider: e.provider,
          display: e.display,
        })),
        current: this._effectiveModel,
      });
    } catch {
      sendJSON(res, 200, { models: [], current: this._effectiveModel });
    }
  }

  // -----------------------------------------------------------------------
  // POST /config/model -- switch active model
  // -----------------------------------------------------------------------

  private async _handleSetModel(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req);
    let parsed: { model?: string };
    try {
      parsed = JSON.parse(body);
    } catch {
      sendJSON(res, 400, { error: 'Invalid JSON' });
      return;
    }

    if (!parsed.model || typeof parsed.model !== 'string') {
      sendJSON(res, 400, { error: 'Missing required field: model' });
      return;
    }

    this._modelOverride = parsed.model;
    log().info('Model override set', { model: parsed.model });
    sendJSON(res, 200, { ok: true, model: parsed.model });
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
  // GET /workspace/files?path=... -- list directory contents
  // -----------------------------------------------------------------------

  private _handleListFiles(url: URL, res: ServerResponse): void {
    const cwd = process.cwd();
    const relPath = url.searchParams.get('path') || '.';
    const absPath = path.resolve(cwd, relPath);

    if (!isInsideWorkspace(cwd, absPath)) {
      sendJSON(res, 403, { error: 'Path outside workspace' });
      return;
    }

    try {
      const stat = fs.statSync(absPath);
      if (!stat.isDirectory()) {
        sendJSON(res, 400, { error: 'Not a directory' });
        return;
      }

      const entries = fs.readdirSync(absPath, { withFileTypes: true });
      const result: Array<{ name: string; type: 'file' | 'dir'; size?: number }> = [];

      // Directories first, then files, alphabetical within each group
      const dirs: typeof result = [];
      const files: typeof result = [];

      for (const entry of entries) {
        // Skip hidden/system entries
        if (entry.name.startsWith('.') && entry.name !== '.env') continue;
        if (entry.name === 'node_modules') continue;

        if (entry.isDirectory()) {
          dirs.push({ name: entry.name, type: 'dir' });
        } else if (entry.isFile()) {
          try {
            const fileStat = fs.statSync(path.join(absPath, entry.name));
            files.push({ name: entry.name, type: 'file', size: fileStat.size });
          } catch {
            files.push({ name: entry.name, type: 'file' });
          }
        }
      }

      dirs.sort((a, b) => a.name.localeCompare(b.name));
      files.sort((a, b) => a.name.localeCompare(b.name));

      sendJSON(res, 200, {
        path: path.relative(cwd, absPath) || '.',
        entries: [...dirs, ...files],
      });
    } catch (err) {
      sendJSON(res, 500, { error: `Failed to list: ${err instanceof Error ? err.message : String(err)}` });
    }
  }

  // -----------------------------------------------------------------------
  // GET /workspace/file?path=... -- read file content
  // -----------------------------------------------------------------------

  private _handleReadFile(url: URL, res: ServerResponse): void {
    const cwd = process.cwd();
    const relPath = url.searchParams.get('path') || '';
    if (!relPath) {
      sendJSON(res, 400, { error: 'Missing path parameter' });
      return;
    }

    const absPath = path.resolve(cwd, relPath);

    if (!isInsideWorkspace(cwd, absPath)) {
      sendJSON(res, 403, { error: 'Path outside workspace' });
      return;
    }

    try {
      const stat = fs.statSync(absPath);
      if (!stat.isFile()) {
        sendJSON(res, 400, { error: 'Not a file' });
        return;
      }

      // Limit to 500KB for safety
      if (stat.size > 512_000) {
        sendJSON(res, 200, {
          path: path.relative(cwd, absPath),
          size: stat.size,
          truncated: true,
          content: fs.readFileSync(absPath, 'utf-8').slice(0, 100_000),
        });
        return;
      }

      // Detect binary
      const buffer = fs.readFileSync(absPath);
      const isBinary = buffer.some((b, i) => i < 8192 && b === 0);
      if (isBinary) {
        sendJSON(res, 200, {
          path: path.relative(cwd, absPath),
          size: stat.size,
          binary: true,
          content: null,
        });
        return;
      }

      sendJSON(res, 200, {
        path: path.relative(cwd, absPath),
        size: stat.size,
        content: buffer.toString('utf-8'),
      });
    } catch (err) {
      sendJSON(res, 500, { error: `Failed to read: ${err instanceof Error ? err.message : String(err)}` });
    }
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
      const resolved = path.resolve(newPath);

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
      for (const [, state] of this._sessions.entries()) {
        await state.destroy();
      }
      this._sessions.clear();

      // Create a fresh default session for the new workspace
      const newSession = new ConversationSession({ model: this._effectiveModel });
      this._defaultSessionId = newSession.id;
      this._sessions.set(
        newSession.id,
        new SessionState(
          this.agent,
          newSession,
          this._maxBufferSize,
          (input, runOptions) => this.runAgentRequest(input, runOptions),
        ),
      );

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
  // Serialize with Error handling -- JSON.stringify(Error) produces "{}",
  // so we need to convert Error objects to plain objects for transmission.
  const data = JSON.stringify(envelope, (_key, value) => {
    if (value instanceof Error) {
      return { message: value.message, name: value.name, stack: value.stack };
    }
    return value;
  });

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

/**
 * Check that `target` is within `base` using path.relative(),
 * preventing sibling prefix attacks (e.g. /workspace-evil vs /workspace)
 * and handling Windows case-insensitive paths.
 */
function isInsideWorkspace(base: string, target: string): boolean {
  const resolvedBase = path.resolve(base);
  const resolvedTarget = path.resolve(target);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (rel === '') return true;
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  return true;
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
