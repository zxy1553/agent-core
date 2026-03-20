import { BaseAdapter, AdapterOptions, AdapterEvent } from './base';
import type { Agent } from '../agent';
import http, { IncomingMessage, ServerResponse, Server } from 'http';
import { URL } from 'url';
import { getLogger } from '../logger';

function log() { return getLogger().child('HTTPAdapter'); }

/**
 * HTTP Adapter - REST API interface
 */
export class HTTPAdapter extends BaseAdapter {
  readonly type = 'http';
  
  private server: Server | null = null;
  private port: number;
  private host: string;

  constructor(
    agent: Agent, 
    options: HTTPAdapterOptions = {}
  ) {
    super(agent, options);
    this.port = options.port || 3000;
    this.host = options.host || 'localhost';
  }

  async start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => {
        this.handleRequest(req, res);
      });

      this.server.listen(this.port, this.host, () => {
        this.running = true;
        this.log(`HTTP Adapter started at http://${this.host}:${this.port}`);
        resolve();
      });

      this.server.on('error', (error) => {
        this.emitEvent({ type: 'error', timestamp: new Date(), error });
        if (!this.running) {
          reject(error);
        }
      });
    });
  }

  async stop(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.server) {
        resolve();
        return;
      }

      this.server.close((error) => {
        if (error) {
          reject(error);
        } else {
          super.stop();
          this.log('HTTP Adapter stopped');
          resolve();
        }
      });
    });
  }

  /**
   * Handle incoming HTTP request
   */
  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url || '/', `http://${req.headers.host}`);
    const method = req.method?.toUpperCase();

    // CORS headers
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (method === 'OPTIONS') {
      res.writeHead(200);
      res.end();
      return;
    }

    try {
      // Health check
      if (url.pathname === '/health' && method === 'GET') {
        this.sendJSON(res, 200, { status: 'ok', running: this.running });
        return;
      }

      // Agent info
      if (url.pathname === '/agent' && method === 'GET') {
        this.sendJSON(res, 200, { 
          name: this.agent.name,
          instructions: this.agent.instructions 
        });
        return;
      }

      // Run agent
      if (url.pathname === '/run' && method === 'POST') {
        const body = await this.readBody(req);
        const { input, options } = JSON.parse(body);

        if (!input) {
          this.sendJSON(res, 400, { error: 'Missing input' });
          return;
        }

        this.emitEvent({ type: 'request', timestamp: new Date(), data: input });

        const result = await this.runAgentRequest(input, options);

        this.emitEvent({ type: 'response', timestamp: new Date(), data: result });

        this.sendJSON(res, 200, result);
        return;
      }

      // 404 for unknown routes
      this.sendJSON(res, 404, { error: 'Not found' });

    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.emitEvent({ type: 'error', timestamp: new Date(), error: err });
      this.sendJSON(res, 500, { error: err.message });
    }
  }

  /**
   * Read request body
   */
  private readBody(req: IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', () => resolve(body));
      req.on('error', reject);
    });
  }

  /**
   * Send JSON response
   */
  private sendJSON(res: ServerResponse, status: number, data: any): void {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data, null, 2));
  }

  private log(message: string): void {
    if (this.options.enableLogging) {
log().info(message);
    }
  }

  private emitEvent(event: AdapterEvent): void {
    if (this.options.onEvent) {
      this.options.onEvent(event);
    }
  }
}

/**
 * HTTP Adapter options
 */
export interface HTTPAdapterOptions extends AdapterOptions {
  /**
   * Server port
   */
  port?: number;

  /**
   * Server host
   */
  host?: string;
}

/**
 * Create HTTP adapter
 */
export function createHTTPAdapter(
  agent: Agent, 
  options?: HTTPAdapterOptions
): HTTPAdapter {
  return new HTTPAdapter(agent, options);
}
