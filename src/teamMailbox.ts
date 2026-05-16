/**
 * Team Mailbox System
 *
 * @deprecated Part of the deprecated team system (Feature 82).
 * Sub-agents (Feature 18) should be used directly instead.
 */

import * as fs from 'fs';
import * as path from 'path';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ShutdownRequestMessage {
  type: 'shutdown_request';
  reason?: string;
}

export interface ShutdownResponseMessage {
  type: 'shutdown_response';
  approve: boolean;
  reason?: string;
}

export interface StatusUpdateMessage {
  type: 'status_update';
  status: 'idle' | 'active';
  task?: string;
}

export type StructuredMessage =
  | ShutdownRequestMessage
  | ShutdownResponseMessage
  | StatusUpdateMessage;

export interface TeamMessage {
  from: string;
  text: string;
  timestamp: string;
  read: boolean;
  summary?: string;
}

export interface LockOptions {
  retries?: number;
  delayMs?: number;
}

const DEFAULT_LOCK_OPTIONS: Required<LockOptions> = {
  retries: 20,
  delayMs: 25,
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeMessages(raw: string): TeamMessage[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];

    return parsed
      .filter((item): item is TeamMessage => {
        if (!item || typeof item !== 'object') return false;
        const candidate = item as Partial<TeamMessage>;
        return typeof candidate.from === 'string'
          && typeof candidate.text === 'string'
          && typeof candidate.timestamp === 'string'
          && typeof candidate.read === 'boolean';
      })
      .map((item) => ({
        from: item.from,
        text: item.text,
        timestamp: item.timestamp,
        read: item.read,
        summary: item.summary,
      }));
  } catch {
    return [];
  }
}

export function sanitizeMailboxAgentName(name: string): string {
  return name.trim().replace(/@/g, '-');
}

export function getInboxPath(teamDir: string, agentName: string): string {
  return path.join(teamDir, 'inboxes', `${sanitizeMailboxAgentName(agentName)}.json`);
}

export function ensureInboxFile(teamDir: string, agentName: string): string {
  const inboxPath = getInboxPath(teamDir, agentName);
  fs.mkdirSync(path.dirname(inboxPath), { recursive: true });
  if (!fs.existsSync(inboxPath)) {
    fs.writeFileSync(inboxPath, '[]', 'utf8');
  }
  return inboxPath;
}

export async function withLockedFile<T>(
  targetPath: string,
  action: () => Promise<T> | T,
  options?: LockOptions,
): Promise<T> {
  const { retries, delayMs } = { ...DEFAULT_LOCK_OPTIONS, ...options };
  const lockPath = `${targetPath}.lock`;
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });

  for (let attempt = 0; attempt <= retries; attempt++) {
    let lockFd: number | undefined;
    let acquiredLock = false;
    try {
      lockFd = fs.openSync(lockPath, 'wx');
      acquiredLock = true;
      const result = await action();
      return result;
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code !== 'EEXIST' || attempt === retries) {
        throw error;
      }
      await sleep(delayMs * (attempt + 1));
    } finally {
      if (lockFd !== undefined) {
        try {
          fs.closeSync(lockFd);
        } catch {
          // Ignore close errors during cleanup.
        }
      }
      if (acquiredLock && fs.existsSync(lockPath)) {
        try {
          fs.unlinkSync(lockPath);
        } catch {
          // Ignore unlink races during cleanup.
        }
      }
    }
  }

  throw new Error(`Failed to acquire lock for ${targetPath}`);
}

export function readMailbox(teamDir: string, agentName: string): TeamMessage[] {
  const inboxPath = ensureInboxFile(teamDir, agentName);
  return normalizeMessages(fs.readFileSync(inboxPath, 'utf8'));
}

export async function writeMailboxMessage(
  teamDir: string,
  agentName: string,
  message: TeamMessage,
): Promise<void> {
  const inboxPath = ensureInboxFile(teamDir, agentName);
  await withLockedFile(inboxPath, async () => {
    const current = readMailbox(teamDir, agentName);
    current.push(message);
    fs.writeFileSync(inboxPath, JSON.stringify(current, null, 2), 'utf8');
  });
}

export function readUnreadMessages(teamDir: string, agentName: string): TeamMessage[] {
  return readMailbox(teamDir, agentName).filter((message) => !message.read);
}

export async function markMessagesRead(
  teamDir: string,
  agentName: string,
  timestamps?: string[],
): Promise<void> {
  const inboxPath = ensureInboxFile(teamDir, agentName);
  const targetTimestamps = timestamps ? new Set(timestamps) : null;

  await withLockedFile(inboxPath, async () => {
    const messages = readMailbox(teamDir, agentName);
    const updated = messages.map((message) => {
      if (targetTimestamps && !targetTimestamps.has(message.timestamp)) {
        return message;
      }
      return { ...message, read: true };
    });
    fs.writeFileSync(inboxPath, JSON.stringify(updated, null, 2), 'utf8');
  });
}

export function parseStructuredMessage(text: string): StructuredMessage | undefined {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object') return undefined;

    const candidate = parsed as Record<string, unknown>;
    switch (candidate.type) {
      case 'shutdown_request':
        return {
          type: 'shutdown_request',
          reason: typeof candidate.reason === 'string' ? candidate.reason : undefined,
        };
      case 'shutdown_response':
        if (typeof candidate.approve !== 'boolean') return undefined;
        return {
          type: 'shutdown_response',
          approve: candidate.approve,
          reason: typeof candidate.reason === 'string' ? candidate.reason : undefined,
        };
      case 'status_update':
        if (candidate.status !== 'idle' && candidate.status !== 'active') return undefined;
        return {
          type: 'status_update',
          status: candidate.status,
          task: typeof candidate.task === 'string' ? candidate.task : undefined,
        };
      default:
        return undefined;
    }
  } catch {
    return undefined;
  }
}
