/**
 * HTTP API client for agent-core server.
 * Uses native fetch -- no external dependencies.
 */

const BASE_URL = process.env.AGENT_CORE_URL || 'http://localhost:3000';

async function request<T>(
  path: string,
  options?: RequestInit,
): Promise<T> {
  const url = `${BASE_URL}${path}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...options?.headers,
    },
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`HTTP ${res.status}: ${body}`);
  }

  return res.json() as Promise<T>;
}

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

export interface HealthResponse {
  status: string;
  running: boolean;
  sessions: number;
  clients: number;
}

export async function getHealth(): Promise<HealthResponse> {
  return request<HealthResponse>('/health');
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export interface CreateSessionResponse {
  sessionId: string;
  model: string;
}

export async function createSession(): Promise<CreateSessionResponse> {
  return request<CreateSessionResponse>('/sessions', { method: 'POST' });
}

export interface ListSessionsResponse {
  sessions: Array<{
    sessionId: string;
    model: string;
    messageCount: number;
    turnCount: number;
    isRunning: boolean;
    clientCount: number;
    isDefault: boolean;
  }>;
}

export async function getSessions(): Promise<ListSessionsResponse> {
  return request<ListSessionsResponse>('/sessions');
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

export interface SendMessageResponse {
  ok: boolean;
  sessionId: string;
}

export async function sendMessage(
  sessionId: string,
  content: string,
): Promise<SendMessageResponse> {
  return request<SendMessageResponse>(`/sessions/${sessionId}/messages`, {
    method: 'POST',
    body: JSON.stringify({ content }),
  });
}

// ---------------------------------------------------------------------------
// Approval
// ---------------------------------------------------------------------------

export async function approveToolCall(
  sessionId: string,
  requestId: string,
  approved: boolean,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/sessions/${sessionId}/approve`, {
    method: 'POST',
    body: JSON.stringify({ requestId, approved }),
  });
}

// ---------------------------------------------------------------------------
// Interrupt
// ---------------------------------------------------------------------------

export async function interruptRun(
  sessionId: string,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/sessions/${sessionId}/interrupt`, {
    method: 'POST',
  });
}

// ---------------------------------------------------------------------------
// SSE URL helper
// ---------------------------------------------------------------------------

export function getSSEUrl(sessionId: string): string {
  return `${BASE_URL}/sessions/${sessionId}/events`;
}

export { BASE_URL };
