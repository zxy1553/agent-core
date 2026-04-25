/**
 * ConversationSession -- manages multi-turn conversation state.
 *
 * Responsibilities:
 * - Maintain ordered message history (LLMMessage[])
 * - Track cumulative token usage
 * - Provide compact() -- summarize older messages to save context
 * - Serialize / resume -- persist session to JSON and restore
 * - Fork -- create a branch from the current session
 *
 * The runner feeds messages into the session after each turn and reads
 * the full history when building the next LLMRequest.
 *
 * Harness integration:
 * - A harness can inspect session.getHistory() after each turn
 * - A harness can inject messages via session.addMessage() to simulate
 *   tool results or user inputs
 * - A harness can call session.serialize() to snapshot and later
 *   session = ConversationSession.resume(snapshot) to replay
 */

import type { LLMMessage, LLMUsage, LLMProvider, LLMRequest } from './llm';
import { getLogger } from './logger';
import {
  sumUsage,
  createTurnUsageRecord,
  emptyUsage,
} from './usage';
import type {
  DetailedUsage,
  TurnUsageRecord,
  UsagePricing,
  UsageSummary,
} from './usage';
import {
  cloneSessionRecord,
  createSessionRecord,
  createSessionSnapshot,
  type SessionRecord,
  type SessionSnapshot as SessionSnapshotModel,
} from './sessionRecord';
import {
  SessionRepository,
  type SessionListItem as SessionListItemModel,
} from './sessionRepository';
import {
  SessionRuntimeState,
  type SessionRuntimeStateSnapshot,
} from './sessionRuntimeState';
import {
  buildMessageHistoryView,
  buildSessionSummaryView,
  buildLiveRuntimeView,
  buildUsageView,
  type MessageHistoryView,
  type SessionSummaryView,
  type LiveRuntimeView,
  type UsageView,
} from './sessionViews';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export interface SessionConfig {
  /** Maximum total tokens before auto-compact is suggested.
   *  Set to 0 to disable tracking. Default: 0 (disabled). */
  maxTotalTokens?: number;

  /** When total tokens exceed this fraction of maxTotalTokens,
   *  the session emits a warning via onTokenWarning. Default: 0.8 */
  tokenWarningThreshold?: number;

  /** Model name (informational, used in compact prompt). */
  model?: string;

  /** System instructions (preserved across compactions). */
  instructions?: string;

  /** Callback when token usage crosses the warning threshold. */
  onTokenWarning?: (usage: TokenBudget) => void;
}

export interface TokenBudget {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  maxTotalTokens: number;
  utilizationPercent: number;
}

export type { SessionSnapshot } from './sessionRecord';
export type { SessionListItem } from './sessionRepository';

/** Lazy logger accessor for session module. */
function log() { return getLogger().child('Session'); }

// ---------------------------------------------------------------------------
// ConversationSession
// ---------------------------------------------------------------------------

let sessionIdCounter = 0;

export class ConversationSession {
  readonly id: string;
  readonly createdAt: number;

  private _config: SessionConfig;
  private _record: SessionRecord;
  private _runtimeState = new SessionRuntimeState();
  private _cachedSnapshotJson: string | null = null;

  constructor(config?: SessionConfig) {
    this.id = `session_${Date.now()}_${++sessionIdCounter}`;
    this.createdAt = Date.now();
    this._config = { ...config };
    this._record = {
      version: 1,
      id: this.id,
      createdAt: this.createdAt,
      messages: [],
      tokenUsage: {
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
      },
      turnCount: 0,
      config: {
        model: this._config.model,
        instructions: this._config.instructions,
        maxTotalTokens: this._config.maxTotalTokens,
      },
      metadata: {},
      usageHistory: [],
    };
  }

  // -----------------------------------------------------------------------
  // Message management
  // -----------------------------------------------------------------------

  /** Add a message to the history. */
  addMessage(message: LLMMessage): void {
    this._record.messages.push({
      ...message,
      content: Array.isArray(message.content)
        ? message.content.map((part) => ({ ...part }))
        : message.content,
      toolCalls: message.toolCalls?.map((toolCall) => ({
        ...toolCall,
        function: { ...toolCall.function },
      })),
    });
  }

  /** Add multiple messages at once. */
  addMessages(messages: LLMMessage[]): void {
    for (const message of messages) {
      this.addMessage(message);
    }
  }

  /** Get the raw message array (mutable reference -- for compaction use). */
  getMessages(): LLMMessage[] {
    return this._record.messages;
  }

  /** Replace the entire message history (for compaction use). */
  replaceMessages(messages: LLMMessage[]): void {
    this._record.messages = messages;
  }

  /** Build a compact prompt from a list of messages (public wrapper). */
  buildCompactPrompt(messages: LLMMessage[]): string {
    return this._buildCompactPrompt(messages);
  }

  /** Get the full message history (read-only copy). */
  getHistory(): readonly LLMMessage[] {
    return this._record.messages.map((message) => ({
      ...message,
      content: Array.isArray(message.content)
        ? message.content.map((part) => ({ ...part }))
        : message.content,
      toolCalls: message.toolCalls?.map((toolCall) => ({
        ...toolCall,
        function: { ...toolCall.function },
      })),
    }));
  }

  /** Get messages suitable for the next LLM request (with tool-call pairing repair). */
  getMessagesForRequest(): LLMMessage[] {
    const messages = this.getHistory() as LLMMessage[];
    return ConversationSession.repairToolCallPairing(messages);
  }

  /**
   * Ensure every assistant tool_use has a matching tool_result and vice-versa.
   *
   * The Anthropic API (and others) require strict pairing: each tool_use ID in
   * an assistant message must be followed by a tool role message with a matching
   * toolCallId. Compaction, summarization, or interrupted tool execution can
   * break this invariant.
   *
   * Repairs performed:
   * 1. Orphaned tool_use (assistant has toolCalls but no matching tool result):
   *    inject a synthetic tool result "[No result recorded]".
   * 2. Orphaned tool_result (tool message whose ID does not match any preceding
   *    assistant toolCall): remove it from the output.
   */
  static repairToolCallPairing(messages: LLMMessage[]): LLMMessage[] {
    const toolCallIds = new Set<string>();
    const toolResultIds = new Set<string>();

    for (const msg of messages) {
      if (msg.role === 'assistant' && msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          toolCallIds.add(tc.id);
        }
      }
      if (msg.role === 'tool' && msg.toolCallId) {
        toolResultIds.add(msg.toolCallId);
      }
    }

    const missingResults = new Set<string>();
    for (const id of toolCallIds) {
      if (!toolResultIds.has(id)) {
        missingResults.add(id);
      }
    }
    const orphanedResults = new Set<string>();
    for (const id of toolResultIds) {
      if (!toolCallIds.has(id)) {
        orphanedResults.add(id);
      }
    }

    if (missingResults.size === 0 && orphanedResults.size === 0) {
      return messages;
    }

    if (missingResults.size > 0) {
      log().warn('Repairing orphaned tool_use (missing tool_result)', {
        count: missingResults.size,
        ids: [...missingResults],
      });
    }
    if (orphanedResults.size > 0) {
      log().warn('Removing orphaned tool_result (no matching tool_use)', {
        count: orphanedResults.size,
        ids: [...orphanedResults],
      });
    }

    const repaired: LLMMessage[] = [];
    for (const msg of messages) {
      if (msg.role === 'tool' && msg.toolCallId && orphanedResults.has(msg.toolCallId)) {
        continue;
      }
      repaired.push(msg);

      if (msg.role === 'assistant' && msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          if (missingResults.has(tc.id)) {
            repaired.push({
              role: 'tool',
              content: '[No result recorded]',
              toolCallId: tc.id,
            });
          }
        }
      }
    }

    return repaired;
  }

  /** Get the last N messages. */
  getRecentMessages(n: number): LLMMessage[] {
    return this.getHistory().slice(-n);
  }

  /** Total number of messages in history. */
  get messageCount(): number {
    return this._record.messages.length;
  }

  /** Number of completed turns (each turn = one LLM call). */
  get turnCount(): number {
    return this._record.turnCount;
  }

  /** Get session configuration (read-only). */
  get config(): Readonly<SessionConfig> {
    return this._config;
  }

  /** Runtime-only session state snapshot. */
  get runtimeState(): SessionRuntimeStateSnapshot {
    return this._runtimeState.snapshot();
  }

  /** Increment the turn counter. Called by the runner after each LLM call. */
  incrementTurn(): void {
    this._record.turnCount++;
  }

  beginActiveRun(requestId: string, abortController: AbortController | null): void {
    this._runtimeState.beginRun(requestId, abortController);
  }

  finishActiveRun(status: 'completed' | 'failed' | 'interrupted' | 'idle'): void {
    this._runtimeState.finishRun(status);
  }

  setRunAbortController(abortController: AbortController | null): void {
    this._runtimeState.setAbortController(abortController);
  }

  getRunAbortController(): AbortController | null {
    return this._runtimeState.getAbortController();
  }

  markTaskActive(taskId: string): void {
    this._runtimeState.addActiveTask(taskId);
  }

  markTaskInactive(taskId: string): void {
    this._runtimeState.removeActiveTask(taskId);
  }

  markApprovalPending(requestId: string): void {
    this._runtimeState.addPendingApproval(requestId);
  }

  markApprovalResolved(requestId: string): void {
    this._runtimeState.removePendingApproval(requestId);
  }

  clearPendingApprovals(): void {
    this._runtimeState.clearPendingApprovals();
  }

  // -----------------------------------------------------------------------
  // Token tracking
  // -----------------------------------------------------------------------

  /** Record token usage from an LLM response. */
  recordUsage(usage: LLMUsage): void {
    this._record.tokenUsage.inputTokens += usage.inputTokens;
    this._record.tokenUsage.outputTokens += usage.outputTokens;
    this._record.tokenUsage.totalTokens += usage.totalTokens;

    // Check warning threshold
    const max = this._config.maxTotalTokens;
    const threshold = this._config.tokenWarningThreshold ?? 0.8;
    if (max && max > 0 && this._record.tokenUsage.totalTokens >= max * threshold) {
      this._config.onTokenWarning?.({
        inputTokens: this._record.tokenUsage.inputTokens,
        outputTokens: this._record.tokenUsage.outputTokens,
        totalTokens: this._record.tokenUsage.totalTokens,
        maxTotalTokens: max,
        utilizationPercent: (this._record.tokenUsage.totalTokens / max) * 100,
      });
    }
  }

  /** Get cumulative token usage. */
  getTokenUsage(): TokenBudget {
    const max = this._config.maxTotalTokens ?? 0;
    return {
      inputTokens: this._record.tokenUsage.inputTokens,
      outputTokens: this._record.tokenUsage.outputTokens,
      totalTokens: this._record.tokenUsage.totalTokens,
      maxTotalTokens: max,
      utilizationPercent: max > 0 ? (this._record.tokenUsage.totalTokens / max) * 100 : 0,
    };
  }

  /** Whether the session has exceeded its token budget. */
  isOverBudget(): boolean {
    const max = this._config.maxTotalTokens;
    return max !== undefined && max > 0 && this._record.tokenUsage.totalTokens >= max;
  }

  // -----------------------------------------------------------------------
  // Detailed usage tracking (Feature #27)
  // -----------------------------------------------------------------------

  /**
   * Record detailed usage for a completed turn.
   *
   * Creates a TurnUsageRecord with normalized token breakdown, optional
   * cost calculation, and appends it to the per-turn history.
   * Also updates the cumulative input/output/total token counters.
   *
   * @param turnIndex - Zero-based turn number
   * @param model - Model identifier
   * @param raw - Raw usage from LLM response
   * @param pricing - Optional pricing for cost calculation
   */
  recordDetailedUsage(
    turnIndex: number,
    model: string,
    raw: LLMUsage | DetailedUsage,
    pricing?: UsagePricing,
  ): void {
    const record = createTurnUsageRecord(turnIndex, model, raw, pricing);
    const usageHistory = this._record.usageHistory ?? [];
    usageHistory.push(record);
    this._record.usageHistory = usageHistory;
  }

  /**
   * Get the most recent turn's usage record.
   * Returns undefined if no usage has been recorded.
   */
  getLastTurnUsage(): TurnUsageRecord | undefined {
    const usageHistory = this._record.usageHistory ?? [];
    return usageHistory.length > 0
      ? usageHistory[usageHistory.length - 1]
      : undefined;
  }

  /**
   * Get a structured usage summary for the entire session.
   *
   * Aggregates all per-turn records into cumulative totals,
   * sums costs, and returns the full turn history.
   */
  getUsageSummary(): UsageSummary {
    const usageHistory = this._record.usageHistory ?? [];
    const usages = usageHistory.map((record) => record.usage);
    const totalUsage = usages.length > 0 ? sumUsage(usages) : emptyUsage();
    const totalCost = usageHistory.reduce((sum, record) => sum + (record.cost ?? 0), 0);

    return {
      turnCount: usageHistory.length,
      totalUsage,
      totalCost,
      turnUsages: usageHistory.map((record) => ({ ...record, usage: { ...record.usage } })),
    };
  }

  // --- Adapter-Neutral Views (Feature 78, AC-78.8) ---

  /** Read-only message history view for adapters. */
  getMessageHistoryView(): MessageHistoryView {
    return buildMessageHistoryView(this._record);
  }

  /** Read-only session summary view for adapters. */
  getSessionSummaryView(): SessionSummaryView {
    return buildSessionSummaryView(this._record);
  }

  /** Read-only live runtime state view for adapters. */
  getLiveRuntimeView(): LiveRuntimeView {
    return buildLiveRuntimeView(this._runtimeState.snapshot());
  }

  /** Read-only usage/cost view for adapters. */
  getUsageView(): UsageView {
    return buildUsageView(this._record);
  }

  // -----------------------------------------------------------------------
  // Token estimation
  // -----------------------------------------------------------------------

  /**
   * Estimate the total tokens in the current message history.
   * Uses the bytes/4 heuristic (same as Codex).
   */
  estimateTokens(): number {
    let totalBytes = 0;
    for (const msg of this._record.messages) {
      totalBytes += ConversationSession._messageBytes(msg);
    }
    return Math.ceil(totalBytes / 4);
  }

  /** Get byte length of a single message's content. */
  private static _messageBytes(msg: LLMMessage): number {
    if (typeof msg.content === 'string') {
      return Buffer.byteLength(msg.content, 'utf8');
    }
    // Array of content parts
    let bytes = 0;
    for (const part of msg.content) {
      if (part.text) {
        bytes += Buffer.byteLength(part.text, 'utf8');
      }
    }
    return bytes;
  }

  // -----------------------------------------------------------------------
  // Prune (Stage 1 -- zero-cost)
  // -----------------------------------------------------------------------

  /**
   * Prune old tool outputs to free context space (no LLM call).
   *
   * Walks messages in reverse. For the most recent `keepRecentTokens` worth
   * of messages, tool outputs are kept intact. For older tool messages,
   * content is replaced with '[pruned]'.
   *
   * System messages are never pruned.
   *
   * @param keepRecentTokens - Token budget for recent messages to protect (default: 40000)
   * @returns Object with tokensSaved and messagesPruned counts
   */
  /**
   * @deprecated Compaction is owned by ContextRuntime (Feature 73).
   * Use contextRuntime.evaluateAndCompact() instead.
   * Kept for backward compatibility (Feature 78, AC-78.6).
   */
  prune(keepRecentTokens: number = 40000): { tokensSaved: number; messagesPruned: number } {
    let recentBudget = 0;
    let tokensSaved = 0;
    let messagesPruned = 0;

    const protectedIndices = new Set<number>();

    for (let i = this._record.messages.length - 1; i >= 0; i--) {
      const msg = this._record.messages[i];
      if (msg.role === 'system') {
        protectedIndices.add(i);
        continue;
      }
      const msgTokens = Math.ceil(ConversationSession._messageBytes(msg) / 4);
      if (recentBudget < keepRecentTokens) {
        recentBudget += msgTokens;
        protectedIndices.add(i);
      }
    }

    for (let i = 0; i < this._record.messages.length; i++) {
      if (protectedIndices.has(i)) continue;
      const msg = this._record.messages[i];
      if (msg.role === 'tool' && msg.content !== '[pruned]') {
        const oldBytes = ConversationSession._messageBytes(msg);
        const oldTokens = Math.ceil(oldBytes / 4);
        this._record.messages[i] = { ...msg, content: '[pruned]' };
        const newTokens = Math.ceil(Buffer.byteLength('[pruned]', 'utf8') / 4);
        tokensSaved += oldTokens - newTokens;
        messagesPruned++;
      }
    }

    if (messagesPruned > 0) {
      log().info('Pruned old tool outputs', { tokensSaved, messagesPruned });
    }

    return { tokensSaved, messagesPruned };
  }

  /**
   * Find a safe split index in a message array that does not break tool call
   * round boundaries.  A "tool round" is an assistant message with toolCalls
   * followed by its matching tool-result messages.  The returned index is the
   * earliest position >= targetIndex that sits on a round boundary (i.e. just
   * before a user/assistant/system message, not in the middle of tool results).
   *
   * Falls back to targetIndex if the array is too short or no safe boundary
   * is found within a reasonable scan window.
   */
  static findSafeCompactionSplit(messages: LLMMessage[], targetIndex: number): number {
    if (targetIndex <= 0) return 0;
    if (targetIndex >= messages.length) return messages.length;

    for (let i = targetIndex; i < messages.length; i++) {
      const msg = messages[i];
      if (msg.role !== 'tool') {
        return i;
      }
    }
    return targetIndex;
  }

  // -----------------------------------------------------------------------
  // Compaction (Stage 2 -- LLM summarization)
  // -----------------------------------------------------------------------

  /** Structured summary template per requirements spec. */
  static readonly STRUCTURED_SUMMARY_TEMPLATE = `Provide a concise but thorough summary of the conversation so far covering:
1. Primary Goal: What the user is trying to accomplish
2. Current Instructions/Preferences: Any rules or constraints stated
3. Key Discoveries: Important findings about the codebase or environment
4. Accomplished So Far: What has been done successfully
5. Relevant Files: File paths and their purposes
6. Current State: Where we are and what's pending
7. Errors/Issues: Any problems encountered and their status

Output only the summary, no preamble.`;

  /**
   * @deprecated Compaction is owned by ContextRuntime (Feature 73).
   * Use contextRuntime.evaluateAndCompact() instead.
   * Kept for backward compatibility (Feature 78, AC-78.6).
   */
  async autoCompact(
    provider: LLMProvider,
    options: {
      contextWindow: number;
      compactThreshold?: number;
      pruneKeepTokens?: number;
      keepRecentCount?: number;
    },
  ): Promise<{ pruned: boolean; summarized: boolean; error?: string }> {
    const {
      contextWindow,
      compactThreshold = 0.9,
      pruneKeepTokens = 40000,
      keepRecentCount = 4,
    } = options;
    const limit = Math.floor(contextWindow * compactThreshold);

    const pruneResult = this.prune(pruneKeepTokens);
    const afterPruneTokens = this.estimateTokens();

    log().debug('After prune', {
      tokensSaved: pruneResult.tokensSaved,
      messagesPruned: pruneResult.messagesPruned,
      estimatedTokens: afterPruneTokens,
      limit,
    });

    if (afterPruneTokens <= limit) {
      return { pruned: true, summarized: false };
    }

    log().info('Prune insufficient, starting LLM summarization', {
      afterPruneTokens,
      limit,
    });

    try {
      const systemMessages = this._record.messages.filter((m) => m.role === 'system');
      const nonSystemMessages = this._record.messages.filter((m) => m.role !== 'system');

      if (nonSystemMessages.length <= keepRecentCount) {
        return { pruned: true, summarized: false };
      }

      const rawSplitIndex = nonSystemMessages.length - keepRecentCount;
      const safeSplitIndex = ConversationSession.findSafeCompactionSplit(
        nonSystemMessages,
        rawSplitIndex,
      );
      const oldMessages = nonSystemMessages.slice(0, safeSplitIndex);
      const recentMessages = nonSystemMessages.slice(safeSplitIndex);

      if (oldMessages.length === 0) {
        return { pruned: true, summarized: false };
      }

      const conversationText = this._buildCompactPrompt(oldMessages);

      const request: LLMRequest = {
        model: this._config.model ?? 'gpt-4',
        instructions: ConversationSession.STRUCTURED_SUMMARY_TEMPLATE,
        messages: [
          {
            role: 'user',
            content: `Summarize the following conversation history:\n\n${conversationText}`,
          },
        ],
      };

      const response = await provider.complete(request);
      const summary = response.content;

      this._record.messages = [
        ...systemMessages,
        {
          role: 'system',
          content: `[Conversation summary]\n${summary}`,
        },
        ...recentMessages,
      ];

      log().info('LLM summarization complete', {
        oldMessageCount: oldMessages.length,
        newMessageCount: this._record.messages.length,
      });

      return { pruned: true, summarized: true };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      log().warn('LLM summarization failed, keeping pruned state', { error: errorMsg });
      return { pruned: true, summarized: false, error: errorMsg };
    }
  }

  /**
   * @deprecated Compaction is owned by ContextRuntime (Feature 73).
   * Use contextRuntime.evaluateAndCompact() instead.
   * Kept for backward compatibility (Feature 78, AC-78.6).
   */
  async compact(
    provider: LLMProvider,
    keepRecentCount: number = 4,
  ): Promise<string> {
    if (this._record.messages.length <= keepRecentCount) {
      return '';
    }

    const rawSplitIndex = this._record.messages.length - keepRecentCount;
    const safeSplitIndex = ConversationSession.findSafeCompactionSplit(
      this._record.messages,
      rawSplitIndex,
    );
    if (safeSplitIndex === 0) return '';
    const oldMessages = this._record.messages.slice(0, safeSplitIndex);
    const recentMessages = this._record.messages.slice(safeSplitIndex);
    const summaryPrompt = this._buildCompactPrompt(oldMessages);

    const request: LLMRequest = {
      model: this._config.model ?? 'gpt-4',
      instructions:
        'You are a conversation summarizer. Produce a concise summary of the conversation so far, preserving key facts, decisions, tool results, and context needed for continuation. Output only the summary, no preamble.',
      messages: [{ role: 'user', content: summaryPrompt }],
    };

    const response = await provider.complete(request);
    const summary = response.content;

    this._record.messages = [
      {
        role: 'system',
        content: `[Conversation summary]\n${summary}`,
      },
      ...recentMessages,
    ];

    return summary;
  }

  /**
   * @deprecated Compaction is owned by ContextRuntime (Feature 73).
   * Kept for backward compatibility (Feature 78, AC-78.6).
   */
  compactManual(summary: string, keepRecentCount: number = 4): void {
    if (this._record.messages.length <= keepRecentCount) return;

    const rawSplitIndex = this._record.messages.length - keepRecentCount;
    const safeSplitIndex = ConversationSession.findSafeCompactionSplit(
      this._record.messages,
      rawSplitIndex,
    );
    if (safeSplitIndex === 0) return;
    const recentMessages = this._record.messages.slice(safeSplitIndex);
    this._record.messages = [
      {
        role: 'system',
        content: `[Conversation summary]\n${summary}`,
      },
      ...recentMessages,
    ];
  }

  private _buildCompactPrompt(messages: LLMMessage[]): string {
    const lines: string[] = ['Summarize the following conversation history:\n'];
    for (const msg of messages) {
      const content =
        typeof msg.content === 'string'
          ? msg.content
          : msg.content.map((p) => p.text ?? '[image]').join(' ');

      if (msg.role === 'tool') {
        lines.push(`[Tool Result (${msg.toolCallId})]: ${content.substring(0, 500)}`);
      } else if (msg.role === 'assistant' && msg.toolCalls?.length) {
        const callNames = msg.toolCalls.map((tc) => tc.function.name).join(', ');
        lines.push(`Assistant: ${content || `[called tools: ${callNames}]`}`);
      } else {
        lines.push(`${msg.role}: ${content}`);
      }
    }
    return lines.join('\n');
  }

  // -----------------------------------------------------------------------
  // Reset / Fork
  // -----------------------------------------------------------------------

  /** Clear all messages and reset counters. Keeps config. */
  reset(): void {
    this._record.messages = [];
    this._record.tokenUsage = {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
    };
    this._record.turnCount = 0;
    this._record.metadata = {};
    this._record.usageHistory = [];
    this._runtimeState.reset();
  }

  /** Create a fork (deep copy) of this session. */
  fork(): ConversationSession {
    const forked = new ConversationSession(this._config);
    forked._record = cloneSessionRecord(this._record);
    return forked;
  }

  // -----------------------------------------------------------------------
  // Metadata (for harness / external use)
  // -----------------------------------------------------------------------

  /** Set arbitrary metadata on the session. */
  setMetadata(key: string, value: unknown): void {
    const metadata = this._record.metadata ?? {};
    metadata[key] = value;
    this._record.metadata = metadata;
  }

  /** Get metadata by key. */
  getMetadata(key: string): unknown {
    return this._record.metadata?.[key];
  }

  /** Get all metadata. */
  getAllMetadata(): Readonly<Record<string, unknown>> {
    return { ...(this._record.metadata ?? {}) };
  }

  // -----------------------------------------------------------------------
  // Serialization
  // -----------------------------------------------------------------------

  /** Serialize to a JSON-compatible snapshot. */
  serialize(): SessionSnapshotModel {
    this._record.config = {
      model: this._config.model,
      instructions: this._config.instructions,
      maxTotalTokens: this._config.maxTotalTokens,
    };
    return createSessionSnapshot(this._record);
  }

  // -----------------------------------------------------------------------
  // Disk Persistence (Feature #8)
  // -----------------------------------------------------------------------

  /**
   * @deprecated Use SessionRepository.getDefaultDir() directly.
   * Kept for backward compatibility (Feature 78, AC-78.5).
   */
  static getSessionsDir(): string {
    return SessionRepository.getDefaultDir();
  }

  /**
   * @deprecated Use SessionRepository.save() directly.
   * Kept for backward compatibility (Feature 78, AC-78.5).
   */
  async saveToDisk(dir?: string): Promise<string> {
    const snapshot = this.serialize();
    const cacheKey = JSON.stringify(snapshot);
    const repository = new SessionRepository(dir);
    const filePath = repository.getFilePath(this.id);

    if (this._cachedSnapshotJson === cacheKey) {
      return this.messageCount > 0 ? filePath : '';
    }

    const result = await repository.save(createSessionRecord(snapshot));
    if (result) {
      this._cachedSnapshotJson = cacheKey;
    }
    return result;
  }

  /**
   * @deprecated Use SessionRepository.load() + ConversationSession.resume() directly.
   * Kept for backward compatibility (Feature 78, AC-78.5).
   */
  static async loadFromDisk(
    sessionId: string,
    dir?: string,
  ): Promise<ConversationSession> {
    const repository = new SessionRepository(dir);
    const record = await repository.load(sessionId);
    const session = ConversationSession.resume(createSessionSnapshot(record));
    session._cachedSnapshotJson = JSON.stringify(session.serialize());
    return session;
  }

  /**
   * @deprecated Use SessionRepository.list() directly.
   * Kept for backward compatibility (Feature 78, AC-78.5).
   */
  static async listSessions(dir?: string): Promise<SessionListItemModel[]> {
    const repository = new SessionRepository(dir);
    return repository.list();
  }

  /**
   * Resume a session from a persisted snapshot.
   *
   * ## Resume Contract (Feature 78, AC-78.4)
   *
   * **Restored from durable state:**
   * - id, createdAt (session identity)
   * - messages (conversation history)
   * - tokenUsage (cumulative token counters)
   * - turnCount
   * - config (model, instructions, maxTotalTokens)
   * - metadata (key-value pairs)
   * - usageHistory (per-turn usage records)
   *
   * **Reconstructed as fresh runtime state:**
   * - SessionRuntimeState (idle, no active tasks/approvals/requests)
   * - _cachedSnapshotJson (null, forces re-save on next saveToDisk)
   * - AbortController (null)
   *
   * **Not restored (ephemeral, lost on exit):**
   * - In-flight tool executions
   * - Pending approval requests
   * - Context compaction observations
   * - Active run status
   */
  static resume(snapshot: SessionSnapshotModel, configOverrides?: Partial<SessionConfig>): ConversationSession {
    const session = new ConversationSession({
      model: snapshot.config.model,
      instructions: snapshot.config.instructions,
      maxTotalTokens: snapshot.config.maxTotalTokens,
      ...configOverrides,
    });

    const record = createSessionRecord(snapshot);
    session._record = record;
    session._config = {
      ...session._config,
      model: record.config.model,
      instructions: record.config.instructions,
      maxTotalTokens: record.config.maxTotalTokens,
      ...configOverrides,
    };
    session._record.config = {
      model: session._config.model,
      instructions: session._config.instructions,
      maxTotalTokens: session._config.maxTotalTokens,
    };

    (session as { id: string }).id = record.id;
    (session as { createdAt: number }).createdAt = record.createdAt;

    return session;
  }
}
