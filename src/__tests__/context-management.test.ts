/**
 * Context Window Management tests -- Feature 6
 *
 * Covers all 7 acceptance criteria:
 * AC-2.1: session.prune() replaces old tool outputs with '[pruned]'
 * AC-2.2: Pruning preserves all non-tool messages intact
 * AC-2.3: Auto-compact triggers when estimateTokens() exceeds threshold
 * AC-2.4: Two-stage: prune first, LLM summary only if still over threshold
 * AC-2.5: LLM summary uses structured template
 * AC-2.6: System prompt messages are never pruned or compacted
 * AC-2.7: If LLM summary fails, system does not crash; prune result is kept
 */

import { ConversationSession } from '../session';
import type { LLMMessage, LLMProvider, LLMRequest, LLMResponse, LLMStreamEvent } from '../llm';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeToolMessage(content: string, toolCallId: string): LLMMessage {
  return { role: 'tool', content, toolCallId };
}

function makeAssistantMessage(content: string, toolCalls?: LLMMessage['toolCalls']): LLMMessage {
  return { role: 'assistant', content, toolCalls };
}

function makeUserMessage(content: string): LLMMessage {
  return { role: 'user', content };
}

function makeSystemMessage(content: string): LLMMessage {
  return { role: 'system', content };
}

/** Build a string of approximately N bytes (tokens ~ bytes/4). */
function makeContent(approxTokens: number): string {
  // 4 bytes per token heuristic
  return 'x'.repeat(approxTokens * 4);
}

/** Create a mock LLM provider that returns a fixed summary. */
function createMockProvider(summary: string): LLMProvider {
  return {
    name: 'mock',
    complete: jest.fn().mockResolvedValue({
      id: 'resp_1',
      model: 'mock-model',
      content: summary,
      toolCalls: [],
      finishReason: 'stop',
      usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
      message: { role: 'assistant', content: summary },
    } satisfies LLMResponse),
    stream: jest.fn(),
  };
}

/** Create a mock LLM provider that throws on complete(). */
function createFailingProvider(error: Error): LLMProvider {
  return {
    name: 'mock-failing',
    complete: jest.fn().mockRejectedValue(error),
    stream: jest.fn(),
  };
}

// ---------------------------------------------------------------------------
// AC-2.1: session.prune() replaces old tool outputs with '[pruned]'
// ---------------------------------------------------------------------------
describe('AC-2.1: session.prune()', () => {
  it('should replace old tool outputs with [pruned] and return tokens freed', () => {
    const session = new ConversationSession({ model: 'test-model' });

    // Add 10 messages: alternating assistant(tool_call) + tool results
    // Messages 0-5 are "old", messages 6-9 are "recent"
    const bigContent = makeContent(10000); // ~10K tokens each

    // Old messages (should be pruned)
    session.addMessage(makeUserMessage('start'));
    session.addMessage(makeAssistantMessage('calling tool', [
      { id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{}' } },
    ]));
    session.addMessage(makeToolMessage(bigContent, 'call_1'));
    session.addMessage(makeAssistantMessage('calling tool 2', [
      { id: 'call_2', type: 'function', function: { name: 'grep', arguments: '{}' } },
    ]));
    session.addMessage(makeToolMessage(bigContent, 'call_2'));
    session.addMessage(makeAssistantMessage('calling tool 3', [
      { id: 'call_3', type: 'function', function: { name: 'list_dir', arguments: '{}' } },
    ]));
    session.addMessage(makeToolMessage(bigContent, 'call_3'));

    // Recent messages (should be kept)
    session.addMessage(makeUserMessage('now do something'));
    session.addMessage(makeAssistantMessage('calling tool 4', [
      { id: 'call_4', type: 'function', function: { name: 'write_file', arguments: '{}' } },
    ]));
    session.addMessage(makeToolMessage(bigContent, 'call_4'));

    // keepRecentTokens = 15000, so only ~15K tokens of recent messages are protected
    // This protects the last ~1.5 tool outputs, leaving older ones to be pruned
    const result = session.prune(15000);

    expect(result.tokensSaved).toBeGreaterThan(0);
    expect(result.messagesPruned).toBeGreaterThan(0);

    // Verify older tool outputs are replaced
    const history = session.getHistory();
    const prunedMessages = history.filter(
      (m) => m.role === 'tool' && m.content === '[pruned]',
    );
    expect(prunedMessages.length).toBeGreaterThan(0);

    // At least the most recent tool output should be intact
    const lastToolMsg = [...history].reverse().find((m) => m.role === 'tool');
    expect(lastToolMsg?.content).not.toBe('[pruned]');
  });

  it('should return zero when there is nothing to prune', () => {
    const session = new ConversationSession({ model: 'test-model' });
    session.addMessage(makeUserMessage('hello'));
    session.addMessage(makeAssistantMessage('hi there'));

    const result = session.prune(40000);

    expect(result.tokensSaved).toBe(0);
    expect(result.messagesPruned).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// AC-2.2: Pruning preserves all non-tool messages intact
// ---------------------------------------------------------------------------
describe('AC-2.2: prune preserves non-tool messages', () => {
  it('should keep all user and assistant messages with original content', () => {
    const session = new ConversationSession({ model: 'test-model' });

    const userContent = 'This is the user message';
    const assistantContent = 'This is the assistant response';
    const bigToolContent = makeContent(20000);

    session.addMessage(makeUserMessage(userContent));
    session.addMessage(makeAssistantMessage(assistantContent, [
      { id: 'call_1', type: 'function', function: { name: 'tool1', arguments: '{}' } },
    ]));
    session.addMessage(makeToolMessage(bigToolContent, 'call_1'));
    session.addMessage(makeUserMessage('second user message'));
    session.addMessage(makeAssistantMessage('second assistant'));

    // Prune with 0 keep tokens to force maximum pruning
    session.prune(0);

    const history = session.getHistory();
    const userMessages = history.filter((m) => m.role === 'user');
    const assistantMessages = history.filter((m) => m.role === 'assistant');

    // All user messages preserved
    expect(userMessages.length).toBe(2);
    expect(userMessages[0].content).toBe(userContent);
    expect(userMessages[1].content).toBe('second user message');

    // All assistant messages preserved
    expect(assistantMessages.length).toBe(2);
    expect(assistantMessages[0].content).toBe(assistantContent);
    expect(assistantMessages[1].content).toBe('second assistant');
  });
});

// ---------------------------------------------------------------------------
// AC-2.3: estimateTokens() and auto-compact trigger
// ---------------------------------------------------------------------------
describe('AC-2.3: estimateTokens()', () => {
  it('should estimate tokens based on message content size (bytes/4 heuristic)', () => {
    const session = new ConversationSession({ model: 'test-model' });

    // 4000 bytes => ~1000 tokens
    session.addMessage(makeUserMessage('x'.repeat(4000)));

    const estimate = session.estimateTokens();
    // bytes/4 heuristic: 4000 bytes / 4 = 1000 tokens
    expect(estimate).toBeCloseTo(1000, -2);
  });

  it('should sum tokens across all messages', () => {
    const session = new ConversationSession({ model: 'test-model' });

    session.addMessage(makeUserMessage('x'.repeat(4000)));  // ~1000 tokens
    session.addMessage(makeAssistantMessage('y'.repeat(8000))); // ~2000 tokens
    session.addMessage(makeToolMessage('z'.repeat(4000), 'call_1')); // ~1000 tokens

    const estimate = session.estimateTokens();
    expect(estimate).toBeCloseTo(4000, -2);
  });

  it('should handle content that is an array of parts', () => {
    const session = new ConversationSession({ model: 'test-model' });

    session.addMessage({
      role: 'user',
      content: [
        { type: 'text', text: 'x'.repeat(400) },
        { type: 'text', text: 'y'.repeat(400) },
      ],
    });

    const estimate = session.estimateTokens();
    // 800 bytes / 4 = 200 tokens
    expect(estimate).toBeCloseTo(200, -2);
  });
});

// ---------------------------------------------------------------------------
// AC-2.4: Two-stage: prune first, LLM summary only if still over threshold
// ---------------------------------------------------------------------------
describe('AC-2.4: two-stage compaction', () => {
  it('should only prune (no LLM call) when prune alone brings tokens under threshold', async () => {
    const session = new ConversationSession({ model: 'test-model' });

    // Add messages where tool outputs are large but user/assistant are small
    session.addMessage(makeUserMessage('start'));
    session.addMessage(makeAssistantMessage('ok', [
      { id: 'call_1', type: 'function', function: { name: 'tool1', arguments: '{}' } },
    ]));
    session.addMessage(makeToolMessage(makeContent(50000), 'call_1')); // ~50K tokens
    session.addMessage(makeUserMessage('continue'));
    session.addMessage(makeAssistantMessage('done'));

    const provider = createMockProvider('summary');

    // contextWindow = 100K, threshold = 0.9 => limit = 90K
    // After pruning the 50K tool output, we should be well under 90K
    const result = await session.autoCompact(provider, {
      contextWindow: 100000,
      compactThreshold: 0.9,
      pruneKeepTokens: 1000,
    });

    expect(result.pruned).toBe(true);
    expect(result.summarized).toBe(false);
    // LLM should NOT have been called
    expect(provider.complete).not.toHaveBeenCalled();
  });

  it('should prune then summarize when prune alone is insufficient', async () => {
    const session = new ConversationSession({ model: 'test-model' });

    // Add many large user and assistant messages that can't be pruned
    for (let i = 0; i < 20; i++) {
      session.addMessage(makeUserMessage(makeContent(3000))); // ~3K tokens each
      session.addMessage(makeAssistantMessage(makeContent(3000)));
    }

    const provider = createMockProvider('This is the structured summary of the conversation.');

    // contextWindow = 10K, threshold = 0.9 => limit = 9K
    // total = 20 * 6K = 120K tokens, way over. Prune won't help (no tool messages).
    const result = await session.autoCompact(provider, {
      contextWindow: 10000,
      compactThreshold: 0.9,
      pruneKeepTokens: 1000,
    });

    expect(result.pruned).toBe(true); // prune was attempted (even if 0 freed)
    expect(result.summarized).toBe(true);
    expect(provider.complete).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// AC-2.5: LLM summary uses structured template
// ---------------------------------------------------------------------------
describe('AC-2.5: structured summary template', () => {
  it('should include the structured template sections in the summarization prompt', async () => {
    const session = new ConversationSession({ model: 'test-model' });

    // Fill session to exceed threshold
    for (let i = 0; i < 20; i++) {
      session.addMessage(makeUserMessage(makeContent(3000)));
      session.addMessage(makeAssistantMessage(makeContent(3000)));
    }

    const provider = createMockProvider('Structured summary result');

    await session.autoCompact(provider, {
      contextWindow: 10000,
      compactThreshold: 0.9,
      pruneKeepTokens: 1000,
    });

    // Verify the prompt sent to LLM contains the structured template
    const calls = (provider.complete as jest.Mock).mock.calls;
    expect(calls.length).toBe(1);

    const request: LLMRequest = calls[0][0];
    const promptContent = request.messages
      .map((m) => (typeof m.content === 'string' ? m.content : ''))
      .join(' ');

    // Check for key template sections -- they are in the instructions field
    const instructions = request.instructions ?? '';
    expect(instructions).toContain('Primary Goal');
    expect(instructions).toContain('Current Instructions');
    expect(instructions).toContain('Key Discoveries');
    expect(instructions).toContain('Accomplished So Far');
    expect(instructions).toContain('Relevant Files');
    expect(instructions).toContain('Current State');
    expect(instructions).toContain('Errors/Issues');
  });

  it('should replace old messages with summary after compaction', async () => {
    const session = new ConversationSession({ model: 'test-model' });

    for (let i = 0; i < 20; i++) {
      session.addMessage(makeUserMessage(makeContent(3000)));
      session.addMessage(makeAssistantMessage(makeContent(3000)));
    }

    const summaryText = 'This is the final structured summary';
    const provider = createMockProvider(summaryText);

    await session.autoCompact(provider, {
      contextWindow: 10000,
      compactThreshold: 0.9,
      pruneKeepTokens: 1000,
    });

    const history = session.getHistory();
    // Should have a summary message at the beginning
    const summaryMsg = history.find(
      (m) => m.role === 'system' && typeof m.content === 'string' && m.content.includes(summaryText),
    );
    expect(summaryMsg).toBeDefined();

    // Total messages should be much fewer than original 40
    expect(history.length).toBeLessThan(40);
  });
});

// ---------------------------------------------------------------------------
// AC-2.6: System prompt messages are never pruned or compacted
// ---------------------------------------------------------------------------
describe('AC-2.6: system prompt protection', () => {
  it('should preserve system messages through prune', () => {
    const session = new ConversationSession({ model: 'test-model' });

    const systemContent = 'You are a helpful assistant. Follow these rules...';
    session.addMessage(makeSystemMessage(systemContent));
    session.addMessage(makeUserMessage('hello'));
    session.addMessage(makeAssistantMessage('ok', [
      { id: 'call_1', type: 'function', function: { name: 'tool1', arguments: '{}' } },
    ]));
    session.addMessage(makeToolMessage(makeContent(50000), 'call_1'));

    session.prune(0);

    const history = session.getHistory();
    const systemMessages = history.filter((m) => m.role === 'system');
    expect(systemMessages.length).toBe(1);
    expect(systemMessages[0].content).toBe(systemContent);
  });

  it('should preserve system messages through full compaction', async () => {
    const session = new ConversationSession({ model: 'test-model' });

    const systemContent = 'You are a helpful assistant.';
    session.addMessage(makeSystemMessage(systemContent));

    for (let i = 0; i < 20; i++) {
      session.addMessage(makeUserMessage(makeContent(3000)));
      session.addMessage(makeAssistantMessage(makeContent(3000)));
    }

    const provider = createMockProvider('summary');

    await session.autoCompact(provider, {
      contextWindow: 10000,
      compactThreshold: 0.9,
      pruneKeepTokens: 1000,
    });

    const history = session.getHistory();
    // Original system message should be at the front
    expect(history[0].role).toBe('system');
    expect(history[0].content).toBe(systemContent);
  });
});

// ---------------------------------------------------------------------------
// AC-2.7: LLM summary failure does not crash; prune result is kept
// ---------------------------------------------------------------------------
describe('AC-2.7: LLM failure resilience', () => {
  it('should not throw when LLM summarization fails', async () => {
    const session = new ConversationSession({ model: 'test-model' });

    for (let i = 0; i < 20; i++) {
      session.addMessage(makeUserMessage(makeContent(3000)));
      session.addMessage(makeAssistantMessage(makeContent(3000)));
    }

    const provider = createFailingProvider(new Error('LLM API timeout'));

    // Should not throw
    const result = await session.autoCompact(provider, {
      contextWindow: 10000,
      compactThreshold: 0.9,
      pruneKeepTokens: 1000,
    });

    expect(result.pruned).toBe(true);
    expect(result.summarized).toBe(false);
    expect(result.error).toBeDefined();
  });

  it('should preserve the prune result when LLM fails', async () => {
    const session = new ConversationSession({ model: 'test-model' });

    // Mix of tool and non-tool messages
    session.addMessage(makeUserMessage('start'));
    session.addMessage(makeAssistantMessage('ok', [
      { id: 'call_1', type: 'function', function: { name: 'tool1', arguments: '{}' } },
    ]));
    session.addMessage(makeToolMessage(makeContent(20000), 'call_1'));

    // Add enough non-tool content to still exceed threshold after prune
    for (let i = 0; i < 20; i++) {
      session.addMessage(makeUserMessage(makeContent(3000)));
      session.addMessage(makeAssistantMessage(makeContent(3000)));
    }

    const beforeCount = session.getHistory().length;
    const provider = createFailingProvider(new Error('Network error'));

    await session.autoCompact(provider, {
      contextWindow: 10000,
      compactThreshold: 0.9,
      pruneKeepTokens: 1000,
    });

    // Messages should still exist (pruned tool outputs but not summarized)
    const history = session.getHistory();
    expect(history.length).toBe(beforeCount); // same count, just tool content replaced

    // The tool message should be pruned
    const toolMsg = history.find((m) => m.role === 'tool');
    expect(toolMsg?.content).toBe('[pruned]');
  });
});
