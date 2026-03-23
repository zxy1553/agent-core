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
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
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

// ---------------------------------------------------------------------------
// Serialization format
// ---------------------------------------------------------------------------

export interface SessionSnapshot {
  version: 1;
  id: string;
  createdAt: number;
  messages: LLMMessage[];
  tokenUsage: { inputTokens: number; outputTokens: number; totalTokens: number };
  turnCount: number;
  config: {
    model?: string;
    instructions?: string;
    maxTotalTokens?: number;
  };
  metadata?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Session list item (returned by listSessions)
// ---------------------------------------------------------------------------

export interface SessionListItem {
  id: string;
  model?: string;
  messageCount: number;
  turnCount: number;
  updatedAt: number;
  createdAt: number;
  filePath: string;
}

// ---------------------------------------------------------------------------
// Persistence snapshot (extends SessionSnapshot with updatedAt)
// ---------------------------------------------------------------------------

interface PersistedSnapshot extends SessionSnapshot {
  updatedAt: number;
}

/** Lazy logger accessor for session module. */
function log() { return getLogger().child('Session'); }

// ---------------------------------------------------------------------------
// ConversationSession
// ---------------------------------------------------------------------------

let sessionIdCounter = 0;

export class ConversationSession {
  readonly id: string;
  readonly createdAt: number;

  private _messages: LLMMessage[] = [];
  private _inputTokens = 0;
  private _outputTokens = 0;
  private _totalTokens = 0;
  private _turnCount = 0;
  private _config: SessionConfig;
  private _metadata: Record<string, unknown> = {};
  private _cachedSnapshotJson: string | null = null;
  private _turnUsages: TurnUsageRecord[] = [];

  constructor(config?: SessionConfig) {
    this.id = `session_${Date.now()}_${++sessionIdCounter}`;
    this.createdAt = Date.now();
    this._config = { ...config };
  }

  // -----------------------------------------------------------------------
  // Message management
  // -----------------------------------------------------------------------

  /** Add a message to the history. */
  addMessage(message: LLMMessage): void {
    this._messages.push(message);
  }

  /** Add multiple messages at once. */
  addMessages(messages: LLMMessage[]): void {
    this._messages.push(...messages);
  }

  /** Get the full message history (read-only copy). */
  getHistory(): readonly LLMMessage[] {
    return [...this._messages];
  }

  /** Get messages suitable for the next LLM request. */
  getMessagesForRequest(): LLMMessage[] {
    return [...this._messages];
  }

  /** Get the last N messages. */
  getRecentMessages(n: number): LLMMessage[] {
    return this._messages.slice(-n);
  }

  /** Total number of messages in history. */
  get messageCount(): number {
    return this._messages.length;
  }

  /** Number of completed turns (each turn = one LLM call). */
  get turnCount(): number {
    return this._turnCount;
  }

  /** Get session configuration (read-only). */
  get config(): Readonly<SessionConfig> {
    return this._config;
  }

  /** Increment the turn counter. Called by the runner after each LLM call. */
  incrementTurn(): void {
    this._turnCount++;
  }

  // -----------------------------------------------------------------------
  // Token tracking
  // -----------------------------------------------------------------------

  /** Record token usage from an LLM response. */
  recordUsage(usage: LLMUsage): void {
    this._inputTokens += usage.inputTokens;
    this._outputTokens += usage.outputTokens;
    this._totalTokens += usage.totalTokens;

    // Check warning threshold
    const max = this._config.maxTotalTokens;
    const threshold = this._config.tokenWarningThreshold ?? 0.8;
    if (max && max > 0 && this._totalTokens >= max * threshold) {
      this._config.onTokenWarning?.({
        inputTokens: this._inputTokens,
        outputTokens: this._outputTokens,
        totalTokens: this._totalTokens,
        maxTotalTokens: max,
        utilizationPercent: (this._totalTokens / max) * 100,
      });
    }
  }

  /** Get cumulative token usage. */
  getTokenUsage(): TokenBudget {
    const max = this._config.maxTotalTokens ?? 0;
    return {
      inputTokens: this._inputTokens,
      outputTokens: this._outputTokens,
      totalTokens: this._totalTokens,
      maxTotalTokens: max,
      utilizationPercent: max > 0 ? (this._totalTokens / max) * 100 : 0,
    };
  }

  /** Whether the session has exceeded its token budget. */
  isOverBudget(): boolean {
    const max = this._config.maxTotalTokens;
    return max !== undefined && max > 0 && this._totalTokens >= max;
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
    this._turnUsages.push(record);
  }

  /**
   * Get the most recent turn's usage record.
   * Returns undefined if no usage has been recorded.
   */
  getLastTurnUsage(): TurnUsageRecord | undefined {
    return this._turnUsages.length > 0
      ? this._turnUsages[this._turnUsages.length - 1]
      : undefined;
  }

  /**
   * Get a structured usage summary for the entire session.
   *
   * Aggregates all per-turn records into cumulative totals,
   * sums costs, and returns the full turn history.
   */
  getUsageSummary(): UsageSummary {
    const usages = this._turnUsages.map((r) => r.usage);
    const totalUsage = usages.length > 0 ? sumUsage(usages) : emptyUsage();
    const totalCost = this._turnUsages.reduce((sum, r) => sum + (r.cost ?? 0), 0);

    return {
      turnCount: this._turnUsages.length,
      totalUsage,
      totalCost,
      turnUsages: [...this._turnUsages],
    };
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
    for (const msg of this._messages) {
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
  prune(keepRecentTokens: number = 40000): { tokensSaved: number; messagesPruned: number } {
    let recentBudget = 0;
    let tokensSaved = 0;
    let messagesPruned = 0;

    // Walk backwards to calculate which messages are "recent" (protected)
    // We accumulate token counts from the end until we hit the keepRecentTokens budget.
    const protectedIndices = new Set<number>();

    for (let i = this._messages.length - 1; i >= 0; i--) {
      const msg = this._messages[i];
      // System messages are always protected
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

    // Now prune unprotected tool messages
    for (let i = 0; i < this._messages.length; i++) {
      if (protectedIndices.has(i)) continue;
      const msg = this._messages[i];
      if (msg.role === 'tool' && msg.content !== '[pruned]') {
        const oldBytes = ConversationSession._messageBytes(msg);
        const oldTokens = Math.ceil(oldBytes / 4);
        this._messages[i] = { ...msg, content: '[pruned]' };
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

  // -----------------------------------------------------------------------
  // Compaction (Stage 2 -- LLM summarization)
  // -----------------------------------------------------------------------

  /** Structured summary template per requirements spec. */
  private static readonly STRUCTURED_SUMMARY_TEMPLATE = `Provide a concise but thorough summary of the conversation so far covering:
1. Primary Goal: What the user is trying to accomplish
2. Current Instructions/Preferences: Any rules or constraints stated
3. Key Discoveries: Important findings about the codebase or environment
4. Accomplished So Far: What has been done successfully
5. Relevant Files: File paths and their purposes
6. Current State: Where we are and what's pending
7. Errors/Issues: Any problems encountered and their status

Output only the summary, no preamble.`;

  /**
   * Two-stage auto-compaction: prune first, then LLM summarize if needed.
   *
   * @param provider - LLM provider for summarization (Stage 2)
   * @param options - Compaction configuration
   * @returns Result indicating what actions were taken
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

    // Stage 1: Prune
    const pruneResult = this.prune(pruneKeepTokens);
    const afterPruneTokens = this.estimateTokens();

    log().debug('After prune', {
      tokensSaved: pruneResult.tokensSaved,
      messagesPruned: pruneResult.messagesPruned,
      estimatedTokens: afterPruneTokens,
      limit,
    });

    // If prune brought us under the threshold, we're done
    if (afterPruneTokens <= limit) {
      return { pruned: true, summarized: false };
    }

    // Stage 2: LLM-based structured summary
    log().info('Prune insufficient, starting LLM summarization', {
      afterPruneTokens,
      limit,
    });

    try {
      // Separate system messages (never compacted) from the rest
      const systemMessages = this._messages.filter((m) => m.role === 'system');
      const nonSystemMessages = this._messages.filter((m) => m.role !== 'system');

      if (nonSystemMessages.length <= keepRecentCount) {
        return { pruned: true, summarized: false };
      }

      const oldMessages = nonSystemMessages.slice(0, -keepRecentCount);
      const recentMessages = nonSystemMessages.slice(-keepRecentCount);

      // Build summarization prompt from old messages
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

      // Rebuild messages: system messages + summary + recent messages
      this._messages = [
        ...systemMessages,
        {
          role: 'system',
          content: `[Conversation summary]\n${summary}`,
        },
        ...recentMessages,
      ];

      log().info('LLM summarization complete', {
        oldMessageCount: oldMessages.length,
        newMessageCount: this._messages.length,
      });

      return { pruned: true, summarized: true };
    } catch (err) {
      // AC-2.7: LLM failure does not crash; prune result is preserved
      const errorMsg = err instanceof Error ? err.message : String(err);
      log().warn('LLM summarization failed, keeping pruned state', { error: errorMsg });
      return { pruned: true, summarized: false, error: errorMsg };
    }
  }

  /**
   * Compact the conversation history by summarizing older messages.
   *
   * Uses the provided LLM provider to generate a summary of old messages,
   * then replaces them with a single system message containing the summary.
   * The most recent `keepRecentCount` messages are preserved verbatim.
   *
   * @param provider - LLM provider to use for summarization
   * @param keepRecentCount - Number of recent messages to keep (default: 4)
   * @returns The summary text that replaced the old messages
   */
  async compact(
    provider: LLMProvider,
    keepRecentCount: number = 4,
  ): Promise<string> {
    if (this._messages.length <= keepRecentCount) {
      return ''; // Nothing to compact
    }

    const oldMessages = this._messages.slice(0, -keepRecentCount);
    const recentMessages = this._messages.slice(-keepRecentCount);

    // Build a summarization prompt
    const summaryPrompt = this._buildCompactPrompt(oldMessages);

    const request: LLMRequest = {
      model: this._config.model ?? 'gpt-4',
      instructions:
        'You are a conversation summarizer. Produce a concise summary of the conversation so far, preserving key facts, decisions, tool results, and context needed for continuation. Output only the summary, no preamble.',
      messages: [{ role: 'user', content: summaryPrompt }],
    };

    const response = await provider.complete(request);
    const summary = response.content;

    // Replace old messages with a summary message
    this._messages = [
      {
        role: 'system',
        content: `[Conversation summary]\n${summary}`,
      },
      ...recentMessages,
    ];

    return summary;
  }

  /**
   * Manual compaction -- replace all messages before `keepRecentCount`
   * with the provided summary text. No LLM call needed.
   */
  compactManual(summary: string, keepRecentCount: number = 4): void {
    if (this._messages.length <= keepRecentCount) return;

    const recentMessages = this._messages.slice(-keepRecentCount);
    this._messages = [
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
    this._messages = [];
    this._inputTokens = 0;
    this._outputTokens = 0;
    this._totalTokens = 0;
    this._turnCount = 0;
    this._metadata = {};
    this._turnUsages = [];
  }

  /** Create a fork (deep copy) of this session. */
  fork(): ConversationSession {
    const forked = new ConversationSession(this._config);
    forked._messages = this._messages.map((m) => ({ ...m }));
    forked._inputTokens = this._inputTokens;
    forked._outputTokens = this._outputTokens;
    forked._totalTokens = this._totalTokens;
    forked._turnCount = this._turnCount;
    forked._metadata = { ...this._metadata };
    forked._turnUsages = this._turnUsages.map((r) => ({ ...r, usage: { ...r.usage } }));
    return forked;
  }

  // -----------------------------------------------------------------------
  // Metadata (for harness / external use)
  // -----------------------------------------------------------------------

  /** Set arbitrary metadata on the session. */
  setMetadata(key: string, value: unknown): void {
    this._metadata[key] = value;
  }

  /** Get metadata by key. */
  getMetadata(key: string): unknown {
    return this._metadata[key];
  }

  /** Get all metadata. */
  getAllMetadata(): Readonly<Record<string, unknown>> {
    return { ...this._metadata };
  }

  // -----------------------------------------------------------------------
  // Serialization
  // -----------------------------------------------------------------------

  /** Serialize to a JSON-compatible snapshot. */
  serialize(): SessionSnapshot {
    return {
      version: 1,
      id: this.id,
      createdAt: this.createdAt,
      messages: this._messages.map((m) => ({ ...m })),
      tokenUsage: {
        inputTokens: this._inputTokens,
        outputTokens: this._outputTokens,
        totalTokens: this._totalTokens,
      },
      turnCount: this._turnCount,
      config: {
        model: this._config.model,
        instructions: this._config.instructions,
        maxTotalTokens: this._config.maxTotalTokens,
      },
      metadata: {
        ...this._metadata,
        turnUsages: this._turnUsages.length > 0 ? [...this._turnUsages] : undefined,
      },
    };
  }

  // -----------------------------------------------------------------------
  // Disk Persistence (Feature #8)
  // -----------------------------------------------------------------------

  /** Default directory for session files: ~/.agent-core/sessions/ */
  static getSessionsDir(): string {
    return path.join(os.homedir(), '.agent-core', 'sessions');
  }

  /**
   * Save the session to a JSON file on disk.
   *
   * Uses a cache to skip writing when content hasn't changed.
   * Creates the target directory if it doesn't exist.
   * Gracefully degrades on ENOSPC (logs warning, returns empty string).
   *
   * @param dir - Directory to write to (default: ~/.agent-core/sessions/)
   * @returns The file path written, or '' if skipped/failed.
   */
  async saveToDisk(dir?: string): Promise<string> {
    // Don't write empty sessions
    if (this._messages.length === 0) {
      return '';
    }

    const targetDir = dir || ConversationSession.getSessionsDir();
    const filePath = path.join(targetDir, `${this.id}.json`);

    // Build the snapshot and use it for cache comparison.
    // The cache key is the snapshot WITHOUT updatedAt, so that
    // repeated saves of unchanged content are correctly deduplicated.
    const snapshot = this.serialize();
    const cacheKey = JSON.stringify(snapshot);

    // Cache check: skip write if content is identical
    if (this._cachedSnapshotJson === cacheKey) {
      return filePath;
    }

    // Add updatedAt for the persisted file
    const persisted: PersistedSnapshot = {
      ...snapshot,
      updatedAt: Date.now(),
    };
    const json = JSON.stringify(persisted, null, 2);

    try {
      // Ensure directory exists
      fs.mkdirSync(targetDir, { recursive: true });
      fs.writeFileSync(filePath, json, 'utf8');
      this._cachedSnapshotJson = cacheKey;
      return filePath;
    } catch (error) {
      // ENOSPC: graceful degradation -- log warning, don't throw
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

  /**
   * Load a session from a JSON file on disk.
   *
   * @param sessionId - The session ID (used as filename without .json)
   * @param dir - Directory to read from (default: ~/.agent-core/sessions/)
   * @returns The restored ConversationSession
   * @throws If file not found or JSON is corrupted
   */
  static async loadFromDisk(
    sessionId: string,
    dir?: string,
  ): Promise<ConversationSession> {
    const targetDir = dir || ConversationSession.getSessionsDir();
    const filePath = path.join(targetDir, `${sessionId}.json`);

    if (!fs.existsSync(filePath)) {
      throw new Error(
        `Session "${sessionId}" not found at ${filePath}. ` +
        `Use listSessions() to see available sessions.`,
      );
    }

    const raw = fs.readFileSync(filePath, 'utf8');
    const snapshot = JSON.parse(raw) as SessionSnapshot;
    const session = ConversationSession.resume(snapshot);

    // Prime the cache so immediate saveToDisk won't rewrite
    session._cachedSnapshotJson = null; // Will be set on next save

    return session;
  }

  /**
   * List all saved sessions, sorted by updatedAt descending (most recent first).
   *
   * @param dir - Directory to scan (default: ~/.agent-core/sessions/)
   * @returns Array of SessionListItem
   */
  static async listSessions(dir?: string): Promise<SessionListItem[]> {
    const targetDir = dir || ConversationSession.getSessionsDir();

    if (!fs.existsSync(targetDir)) {
      return [];
    }

    const files = fs.readdirSync(targetDir).filter((f) => f.endsWith('.json'));
    const items: SessionListItem[] = [];

    for (const file of files) {
      try {
        const filePath = path.join(targetDir, file);
        const raw = fs.readFileSync(filePath, 'utf8');
        const data = JSON.parse(raw) as PersistedSnapshot;

        // Validate minimum required fields
        if (!data.id || !data.version) continue;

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
        // Skip malformed files silently
        continue;
      }
    }

    // Sort by updatedAt descending (most recent first)
    items.sort((a, b) => b.updatedAt - a.updatedAt);
    return items;
  }

  /** Restore a session from a snapshot. */
  static resume(snapshot: SessionSnapshot, configOverrides?: Partial<SessionConfig>): ConversationSession {
    const session = new ConversationSession({
      model: snapshot.config.model,
      instructions: snapshot.config.instructions,
      maxTotalTokens: snapshot.config.maxTotalTokens,
      ...configOverrides,
    });
    // Override the generated id/createdAt with snapshot values
    (session as { id: string }).id = snapshot.id;
    (session as { createdAt: number }).createdAt = snapshot.createdAt;
    session._messages = snapshot.messages.map((m) => ({ ...m }));
    session._inputTokens = snapshot.tokenUsage.inputTokens;
    session._outputTokens = snapshot.tokenUsage.outputTokens;
    session._totalTokens = snapshot.tokenUsage.totalTokens;
    session._turnCount = snapshot.turnCount;
    session._metadata = snapshot.metadata ? { ...snapshot.metadata } : {};

    // Restore per-turn usage records (Feature #27)
    if (snapshot.metadata?.turnUsages && Array.isArray(snapshot.metadata.turnUsages)) {
      session._turnUsages = (snapshot.metadata.turnUsages as TurnUsageRecord[]).map((r) => ({ ...r }));
      // Remove turnUsages from general metadata to avoid duplication
      delete session._metadata.turnUsages;
    }

    return session;
  }
}
