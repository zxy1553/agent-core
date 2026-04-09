import type { LLMMessage } from './llm/types';
import type { SessionRecord } from './sessionRecord';
import type { SessionRuntimeStateSnapshot } from './sessionRuntimeState';
import type { TurnUsageRecord, UsageSummary } from './usage';
import { sumUsage, emptyUsage } from './usage';

export interface MessageHistoryView {
  messages: readonly LLMMessage[];
  messageCount: number;
  turnCount: number;
}

export interface SessionSummaryView {
  id: string;
  createdAt: number;
  model?: string;
  instructions?: string;
  messageCount: number;
  turnCount: number;
  metadata: Readonly<Record<string, unknown>>;
}

export interface LiveRuntimeView {
  isRunning: boolean;
  lastRunStatus: string;
  activeTaskCount: number;
  pendingApprovalCount: number;
  activeRequestId: string | null;
}

export interface UsageView {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  turnCount: number;
  usageHistory: readonly TurnUsageRecord[];
  summary: UsageSummary;
}

export function buildMessageHistoryView(record: SessionRecord): MessageHistoryView {
  return {
    messages: Object.freeze([...record.messages]),
    messageCount: record.messages.length,
    turnCount: record.turnCount,
  };
}

export function buildSessionSummaryView(record: SessionRecord): SessionSummaryView {
  return {
    id: record.id,
    createdAt: record.createdAt,
    model: record.config.model,
    instructions: record.config.instructions,
    messageCount: record.messages.length,
    turnCount: record.turnCount,
    metadata: Object.freeze({ ...(record.metadata ?? {}) }),
  };
}

export function buildLiveRuntimeView(snapshot: SessionRuntimeStateSnapshot): LiveRuntimeView {
  return {
    isRunning: snapshot.lastRunStatus === 'running',
    lastRunStatus: snapshot.lastRunStatus,
    activeTaskCount: snapshot.activeTaskIds.length,
    pendingApprovalCount: snapshot.pendingApprovalIds.length,
    activeRequestId: snapshot.activeRequestId,
  };
}

export function buildUsageView(record: SessionRecord): UsageView {
  const history = record.usageHistory ?? [];
  const usages = history.map((h) => h.usage);
  const totalUsage = usages.length > 0 ? sumUsage(usages) : emptyUsage();
  const totalCost = history.reduce((sum, h) => sum + (h.cost ?? 0), 0);

  return {
    inputTokens: record.tokenUsage.inputTokens,
    outputTokens: record.tokenUsage.outputTokens,
    totalTokens: record.tokenUsage.totalTokens,
    turnCount: record.turnCount,
    usageHistory: Object.freeze([...history]),
    summary: {
      turnCount: history.length,
      totalUsage,
      totalCost,
      turnUsages: history.map((h) => ({ ...h, usage: { ...h.usage } })),
    },
  };
}
