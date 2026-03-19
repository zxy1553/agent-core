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
  // Compaction
  // -----------------------------------------------------------------------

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
      metadata: { ...this._metadata },
    };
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
    return session;
  }
}
