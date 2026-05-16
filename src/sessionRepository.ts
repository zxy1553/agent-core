import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getLogger } from './logger';
import {
  createSessionRecord,
  createSessionSnapshot,
  type PersistedSessionSnapshot,
  type SessionRecord,
} from './sessionRecord';

export interface SessionListItem {
  id: string;
  model?: string;
  messageCount: number;
  turnCount: number;
  updatedAt: number;
  createdAt: number;
  filePath: string;
}

function log() {
  return getLogger().child('SessionRepository');
}

export class SessionRepository {
  constructor(private readonly dir: string = SessionRepository.getDefaultDir()) {}

  static getDefaultDir(): string {
    return path.join(os.homedir(), '.agent-core', 'sessions');
  }

  getFilePath(sessionId: string): string {
    return path.join(this.dir, `${sessionId}.json`);
  }

  async save(record: SessionRecord): Promise<string> {
    if (record.messages.length === 0) {
      return '';
    }

    const filePath = this.getFilePath(record.id);
    const persisted: PersistedSessionSnapshot = {
      ...createSessionSnapshot(record),
      updatedAt: Date.now(),
    };

    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(persisted, null, 2), 'utf8');
      return filePath;
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        (error as NodeJS.ErrnoException).code === 'ENOSPC'
      ) {
        log().warn('Session persistence disabled: no space left on device');
        return '';
      }
      throw error;
    }
  }

  async load(sessionId: string): Promise<SessionRecord> {
    const filePath = this.getFilePath(sessionId);

    if (!fs.existsSync(filePath)) {
      throw new Error(
        `Session "${sessionId}" not found at ${filePath}. Use listSessions() to see available sessions.`,
      );
    }

    const raw = fs.readFileSync(filePath, 'utf8');
    const snapshot = JSON.parse(raw) as PersistedSessionSnapshot;
    return createSessionRecord(snapshot);
  }

  async list(): Promise<SessionListItem[]> {
    if (!fs.existsSync(this.dir)) {
      return [];
    }

    const files = fs.readdirSync(this.dir).filter((file) => file.endsWith('.json'));
    const items: SessionListItem[] = [];

    for (const file of files) {
      try {
        const filePath = path.join(this.dir, file);
        const raw = fs.readFileSync(filePath, 'utf8');
        const data = JSON.parse(raw) as PersistedSessionSnapshot;

        if (!data.id || !data.version) {
          continue;
        }

        items.push({
          id: data.id,
          model: data.config?.model,
          messageCount: data.messages?.length ?? 0,
          turnCount: data.turnCount ?? 0,
          updatedAt: data.updatedAt ?? data.createdAt ?? 0,
          createdAt: data.createdAt ?? 0,
          filePath,
        });
      } catch {
        continue;
      }
    }

    items.sort((a, b) => b.updatedAt - a.updatedAt);
    return items;
  }
}
