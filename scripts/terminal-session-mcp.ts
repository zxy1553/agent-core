/**
 * Terminal Session MCP Server
 *
 * A minimal MCP server that provides persistent interactive terminal sessions.
 * Uses @lydell/node-pty (pre-built, no node-gyp needed) for PTY management.
 *
 * Tools:
 *   - open_terminal    : spawn a new terminal session
 *   - write_terminal   : send input to a session
 *   - read_terminal    : read buffered output from a session
 *   - list_terminals   : list all active sessions
 *   - close_terminal   : kill a session
 *
 * Runs as a stdio MCP server — launched by CodeBuddy via mcp.json.
 */

import * as pty from '@lydell/node-pty';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

// ---------------------------------------------------------------------------
// Session store
// ---------------------------------------------------------------------------

interface TerminalSession {
  id: string;
  ptyProcess: pty.IPty;
  buffer: string[];         // ring buffer of output chunks
  readCursor: number;       // how many chunks have been read
  createdAt: number;
  shell: string;
  cwd: string;
}

const sessions = new Map<string, TerminalSession>();
let idCounter = 0;

const MAX_BUFFER_LINES = 5000;
const SESSION_TIMEOUT_MS = 24 * 60 * 60 * 1000; // 24h

// Clean ANSI escape sequences for readability
function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
    .replace(/\x1b\][^\x07]*\x07/g, '')    // OSC sequences
    .replace(/\x1b\[\?[0-9;]*[a-zA-Z]/g, '') // DEC private modes
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ''); // control chars except \n \r \t
}

// ---------------------------------------------------------------------------
// Tool implementations
// ---------------------------------------------------------------------------

function openTerminal(args: Record<string, unknown>): string {
  const shell = (args.shell as string) || (process.platform === 'win32' ? 'powershell.exe' : 'bash');
  const cwd = (args.cwd as string) || process.cwd();
  const cols = (args.cols as number) || 120;
  const rows = (args.rows as number) || 30;

  const id = `term_${++idCounter}`;

  const ptyProcess = pty.spawn(shell, [], {
    name: 'xterm-256color',
    cols,
    rows,
    cwd,
    env: { ...process.env } as Record<string, string>,
  });

  const session: TerminalSession = {
    id,
    ptyProcess,
    buffer: [],
    readCursor: 0,
    createdAt: Date.now(),
    shell,
    cwd,
  };

  ptyProcess.onData((data: string) => {
    session.buffer.push(data);
    // Trim ring buffer
    if (session.buffer.length > MAX_BUFFER_LINES) {
      const excess = session.buffer.length - MAX_BUFFER_LINES;
      session.buffer.splice(0, excess);
      session.readCursor = Math.max(0, session.readCursor - excess);
    }
  });

  ptyProcess.onExit(({ exitCode }) => {
    // Mark as exited but keep in map so output can still be read
    session.buffer.push(`\n[Process exited with code ${exitCode}]\n`);
  });

  sessions.set(id, session);

  return JSON.stringify({
    session_id: id,
    shell,
    cwd,
    message: `Terminal session "${id}" created. Use write_terminal to send commands, read_terminal to see output.`,
  });
}

function writeTerminal(args: Record<string, unknown>): string {
  const sessionId = args.session_id as string;
  const input = args.input as string;
  const pressEnter = args.press_enter !== false; // default true

  if (!sessionId || !input && input !== '') {
    return JSON.stringify({ error: 'session_id and input are required' });
  }

  const session = sessions.get(sessionId);
  if (!session) {
    return JSON.stringify({ error: `Session "${sessionId}" not found. Use list_terminals to see active sessions.` });
  }

  const toSend = pressEnter ? input + '\r\n' : input;
  session.ptyProcess.write(toSend);

  return JSON.stringify({
    session_id: sessionId,
    sent: input,
    press_enter: pressEnter,
    message: 'Input sent. Use read_terminal to see new output.',
  });
}

function readTerminal(args: Record<string, unknown>): string {
  const sessionId = args.session_id as string;
  const clean = args.strip_ansi !== false; // default true
  const sinceStr = args.since as string | undefined;

  if (!sessionId) {
    return JSON.stringify({ error: 'session_id is required' });
  }

  const session = sessions.get(sessionId);
  if (!session) {
    return JSON.stringify({ error: `Session "${sessionId}" not found.` });
  }

  let startIdx: number;
  if (sinceStr === 'all') {
    startIdx = 0;
  } else {
    startIdx = session.readCursor;
  }

  const newChunks = session.buffer.slice(startIdx);
  session.readCursor = session.buffer.length;

  let output = newChunks.join('');
  if (clean) {
    output = stripAnsi(output);
  }

  // Trim excessive output
  const MAX_OUTPUT = 50000;
  if (output.length > MAX_OUTPUT) {
    output = '...(truncated)\n' + output.slice(-MAX_OUTPUT);
  }

  return JSON.stringify({
    session_id: sessionId,
    output: output || '(no new output)',
    chunks_read: newChunks.length,
    total_buffered: session.buffer.length,
  });
}

function listTerminals(): string {
  if (sessions.size === 0) {
    return JSON.stringify({ sessions: [], message: 'No active terminal sessions.' });
  }

  const list = Array.from(sessions.values()).map((s) => ({
    session_id: s.id,
    shell: s.shell,
    cwd: s.cwd,
    buffer_size: s.buffer.length,
    age_seconds: Math.floor((Date.now() - s.createdAt) / 1000),
  }));

  return JSON.stringify({ sessions: list });
}

function closeTerminal(args: Record<string, unknown>): string {
  const sessionId = args.session_id as string;

  if (!sessionId) {
    return JSON.stringify({ error: 'session_id is required' });
  }

  const session = sessions.get(sessionId);
  if (!session) {
    return JSON.stringify({ error: `Session "${sessionId}" not found.` });
  }

  try {
    session.ptyProcess.kill();
  } catch {
    // already dead
  }
  sessions.delete(sessionId);

  return JSON.stringify({
    session_id: sessionId,
    message: `Session "${sessionId}" closed.`,
  });
}

// ---------------------------------------------------------------------------
// MCP Server setup
// ---------------------------------------------------------------------------

const TOOLS = [
  {
    name: 'open_terminal',
    description:
      'Open a new persistent terminal session. Returns a session_id for subsequent operations. ' +
      'The terminal stays alive across calls — shell state (cd, env vars, etc.) is preserved.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        shell: { type: 'string', description: 'Shell to use. Default: powershell.exe (Windows) / bash (Unix).' },
        cwd: { type: 'string', description: 'Working directory. Default: current directory.' },
        cols: { type: 'number', description: 'Terminal width in columns. Default: 120.' },
        rows: { type: 'number', description: 'Terminal height in rows. Default: 30.' },
      },
    },
  },
  {
    name: 'write_terminal',
    description:
      'Send input to an existing terminal session. By default appends Enter (\\r\\n). ' +
      'Set press_enter=false to send raw keystrokes without Enter.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        session_id: { type: 'string', description: 'The terminal session ID.' },
        input: { type: 'string', description: 'Text to send to the terminal.' },
        press_enter: { type: 'boolean', description: 'Whether to append Enter after input. Default: true.' },
      },
      required: ['session_id', 'input'],
    },
  },
  {
    name: 'read_terminal',
    description:
      'Read new output from a terminal session since the last read. ' +
      'Returns only incremental output by default. Set since="all" to get full buffer.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        session_id: { type: 'string', description: 'The terminal session ID.' },
        strip_ansi: { type: 'boolean', description: 'Strip ANSI escape codes for clean text. Default: true.' },
        since: { type: 'string', description: '"all" to read entire buffer, omit for incremental.' },
      },
      required: ['session_id'],
    },
  },
  {
    name: 'list_terminals',
    description: 'List all active terminal sessions with their status.',
    inputSchema: {
      type: 'object' as const,
      properties: {},
    },
  },
  {
    name: 'close_terminal',
    description: 'Close and destroy a terminal session.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        session_id: { type: 'string', description: 'The terminal session ID to close.' },
      },
      required: ['session_id'],
    },
  },
];

async function main() {
  const server = new Server(
    { name: 'terminal-session', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const toolArgs = (args ?? {}) as Record<string, unknown>;

    let result: string;
    switch (name) {
      case 'open_terminal':
        result = openTerminal(toolArgs);
        break;
      case 'write_terminal':
        result = writeTerminal(toolArgs);
        break;
      case 'read_terminal':
        result = readTerminal(toolArgs);
        break;
      case 'list_terminals':
        result = listTerminals();
        break;
      case 'close_terminal':
        result = closeTerminal(toolArgs);
        break;
      default:
        result = JSON.stringify({ error: `Unknown tool: ${name}` });
    }

    return {
      content: [{ type: 'text', text: result }],
    };
  });

  // Cleanup on exit
  process.on('SIGINT', () => {
    for (const s of sessions.values()) {
      try { s.ptyProcess.kill(); } catch { /* */ }
    }
    process.exit(0);
  });

  // Auto-cleanup expired sessions
  setInterval(() => {
    const now = Date.now();
    for (const [id, s] of sessions) {
      if (now - s.createdAt > SESSION_TIMEOUT_MS) {
        try { s.ptyProcess.kill(); } catch { /* */ }
        sessions.delete(id);
      }
    }
  }, 60_000);

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(`Terminal Session MCP fatal: ${err}\n`);
  process.exit(1);
});
