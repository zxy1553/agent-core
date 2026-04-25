import type { LLMMessage } from './llm';
import type { TurnUsageRecord } from './usage';

export interface SessionRecordConfig {
  model?: string;
  instructions?: string;
  maxTotalTokens?: number;
}

export interface SessionRecordTokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface SessionRecord {
  version: 1;
  id: string;
  createdAt: number;
  messages: LLMMessage[];
  tokenUsage: SessionRecordTokenUsage;
  turnCount: number;
  config: SessionRecordConfig;
  metadata?: Record<string, unknown>;
  usageHistory?: TurnUsageRecord[];
}

export interface SessionSnapshot {
  version: 1;
  id: string;
  createdAt: number;
  messages: LLMMessage[];
  tokenUsage: SessionRecordTokenUsage;
  turnCount: number;
  config: SessionRecordConfig;
  metadata?: Record<string, unknown>;
  usageHistory?: TurnUsageRecord[];
}

export interface PersistedSessionSnapshot extends SessionSnapshot {
  updatedAt: number;
}

function cloneMessage(message: LLMMessage): LLMMessage {
  return {
    ...message,
    content: Array.isArray(message.content)
      ? message.content.map((part) => ({ ...part }))
      : message.content,
    toolCalls: message.toolCalls?.map((toolCall) => ({
      ...toolCall,
      function: { ...toolCall.function },
    })),
  };
}

function cloneUsageRecord(record: TurnUsageRecord): TurnUsageRecord {
  return {
    ...record,
    usage: { ...record.usage },
    cost: record.cost,
  };
}

function cloneMetadata(metadata?: Record<string, unknown>): Record<string, unknown> | undefined {
  return metadata ? { ...metadata } : undefined;
}

export function createSessionRecord(snapshot: SessionSnapshot): SessionRecord {
  const metadata = cloneMetadata(snapshot.metadata) ?? {};
  const usageHistory = Array.isArray(snapshot.usageHistory)
    ? snapshot.usageHistory.map(cloneUsageRecord)
    : Array.isArray(metadata.turnUsages)
      ? (metadata.turnUsages as TurnUsageRecord[]).map(cloneUsageRecord)
      : [];

  delete metadata.turnUsages;

  return {
    version: 1,
    id: snapshot.id,
    createdAt: snapshot.createdAt,
    messages: snapshot.messages.map(cloneMessage),
    tokenUsage: { ...snapshot.tokenUsage },
    turnCount: snapshot.turnCount,
    config: { ...snapshot.config },
    metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
    usageHistory: usageHistory.length > 0 ? usageHistory : undefined,
  };
}

export function createSessionSnapshot(record: SessionRecord): SessionSnapshot {
  const metadata = cloneMetadata(record.metadata) ?? {};
  const usageHistory = record.usageHistory?.map(cloneUsageRecord) ?? [];

  if (usageHistory.length > 0) {
    metadata.turnUsages = usageHistory.map(cloneUsageRecord);
  }

  return {
    version: 1,
    id: record.id,
    createdAt: record.createdAt,
    messages: record.messages.map(cloneMessage),
    tokenUsage: { ...record.tokenUsage },
    turnCount: record.turnCount,
    config: { ...record.config },
    metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
    usageHistory: usageHistory.length > 0 ? usageHistory : undefined,
  };
}

export function cloneSessionRecord(record: SessionRecord): SessionRecord {
  return createSessionRecord(createSessionSnapshot(record));
}
