# Features 73+74 Implementation Plan: Context Runtime Hardening + Shared Runtime Controller

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extract context management and session orchestration from runner.ts and adapters into dedicated, testable runtime modules.

**Architecture:** ContextRuntime owns token budgeting, compaction policy, and post-compaction invariants. ApprovalController (renamed from SharedRuntimeController) keeps its existing narrow scope. A new RuntimeController composes both and becomes the single entry point for adapters. Adapters shrink to transport + rendering only.

**Tech Stack:** TypeScript strict mode, Jest, existing LLMProvider/ConversationSession/CoreEvent types.

**Design Spec:** `docs/specs/73-74-unified-design.md`

---

## File Structure

### New Files

| File | Responsibility |
|---|---|
| `src/contextRuntime.ts` | ContextRuntimeState, ContextRuntimeConfig, CompactionPolicy interface, CompactionDecision, CompactionResult, DefaultCompactionPolicy class, ContextRuntime class |
| `src/approvalController.ts` | ApprovalController class (extracted from SharedRuntimeController approval/interrupt methods) |
| `src/__tests__/contextRuntime.test.ts` | Unit tests for ContextRuntime + DefaultCompactionPolicy |
| `src/__tests__/approvalController.test.ts` | Unit tests for ApprovalController (migrated from SharedRuntimeController tests) |

### Modified Files

| File | Change Summary |
|---|---|
| `src/runtimeController.ts` | Rewrite: new RuntimeController composing ApprovalController + ContextRuntime |
| `src/runner.ts` | Remove inline compaction (lines 1254-1286), accept ContextRuntime via RunOptions |
| `src/session.ts` | Remove autoCompact() (lines 450-533), keep prune() as public helper |
| `src/bootstrap.ts` | Add ContextRuntime + ApprovalController + RuntimeController assembly |
| `src/adapters/cli.ts` | Replace SharedRuntimeController with RuntimeController |
| `src/adapters/http.ts` | Replace SharedRuntimeController with RuntimeController |
| `src/types.ts` | Add contextRuntime to RunOptions |
| `src/__tests__/runtimeController.test.ts` | Rewrite for new RuntimeController |

---

## Task 1: ContextRuntime Types and State Model

**Files:**
- Create: `src/contextRuntime.ts`
- Test: `src/__tests__/contextRuntime.test.ts`

- [ ] **Step 1: Write failing test for ContextRuntimeState initialization**

```typescript
// src/__tests__/contextRuntime.test.ts
import { ContextRuntime } from '../contextRuntime';
import type { ContextRuntimeConfig } from '../contextRuntime';

describe('ContextRuntime', () => {
  const defaultConfig: ContextRuntimeConfig = {
    contextWindow: 128000,
    reservedOutputTokens: 8000,
    warningRatio: 0.7,
    compactRatio: 0.85,
    blockingRatio: 0.95,
    pruneKeepTokens: 40000,
    keepRecentCount: 4,
    circuitBreakerThreshold: 3,
  };

  describe('initialization', () => {
    it('should compute effectiveWindow and thresholds from config', () => {
      const runtime = new ContextRuntime(defaultConfig);
      const state = runtime.getState();

      expect(state.contextWindow).toBe(128000);
      expect(state.reservedOutputTokens).toBe(8000);
      expect(state.effectiveWindow).toBe(120000); // 128000 - 8000
      expect(state.warningThreshold).toBe(84000); // 120000 * 0.7
      expect(state.compactThreshold).toBe(102000); // 120000 * 0.85
      expect(state.blockingThreshold).toBe(114000); // 120000 * 0.95
      expect(state.stage).toBe('healthy');
      expect(state.estimatedTokens).toBe(0);
      expect(state.consecutiveFailures).toBe(0);
      expect(state.circuitBreakerOpen).toBe(false);
      expect(state.lastCompaction).toBeUndefined();
    });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest src/__tests__/contextRuntime.test.ts --no-coverage`
Expected: FAIL with "Cannot find module '../contextRuntime'"

- [ ] **Step 3: Write ContextRuntime types and constructor**

```typescript
// src/contextRuntime.ts
import type { ConversationSession } from './session';
import type { LLMProvider } from './llm';
import type { LLMMessage } from './llm';
import { log } from './logger';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ContextRuntimeConfig {
  contextWindow: number;
  reservedOutputTokens: number;
  warningRatio: number;       // fraction of effectiveWindow (default 0.7)
  compactRatio: number;       // fraction of effectiveWindow (default 0.85)
  blockingRatio: number;      // fraction of effectiveWindow (default 0.95)
  pruneKeepTokens: number;    // tokens to protect from pruning (default 40000)
  keepRecentCount: number;    // messages to keep in summarization (default 4)
  circuitBreakerThreshold: number; // consecutive failures before prune-only (default 3)
}

export type ContextStage = 'healthy' | 'warning' | 'compact_required' | 'compacting';

export interface ContextRuntimeState {
  estimatedTokens: number;
  contextWindow: number;
  reservedOutputTokens: number;
  effectiveWindow: number;
  warningThreshold: number;
  compactThreshold: number;
  blockingThreshold: number;
  stage: ContextStage;
  consecutiveFailures: number;
  circuitBreakerOpen: boolean;
  lastCompaction?: CompactionRecord;
}

export interface CompactionRecord {
  method: CompactionMethod;
  beforeTokens: number;
  afterTokens: number;
  freedTokens: number;
  turnIndex: number;
  timestamp: string;
}

export type CompactionMethod = 'prune' | 'summarize' | 'hybrid' | 'none';

export interface CompactionDecision {
  action: 'none' | 'prune' | 'summarize' | 'hybrid' | 'blocked';
  reason?: string;
}

export interface CompactionOptions {
  pruneKeepTokens?: number;
  keepRecentCount?: number;
  summaryModel?: string;
  turnIndex?: number;
}

export interface CompactionResult {
  method: CompactionMethod;
  beforeTokens: number;
  afterTokens: number;
  freedTokens: number;
  summaryInserted: boolean;
  warnings: string[];
}

// ---------------------------------------------------------------------------
// CompactionPolicy interface
// ---------------------------------------------------------------------------

export interface CompactionPolicy {
  evaluate(state: ContextRuntimeState): CompactionDecision;
  execute(
    session: ConversationSession,
    provider: LLMProvider,
    options: CompactionOptions,
  ): Promise<CompactionResult>;
}

// ---------------------------------------------------------------------------
// Invariant types
// ---------------------------------------------------------------------------

export interface InvariantViolation {
  invariant: string;
  message: string;
}

// ---------------------------------------------------------------------------
// ContextRuntime
// ---------------------------------------------------------------------------

export class ContextRuntime {
  private _state: ContextRuntimeState;
  private _policy: CompactionPolicy;
  private _config: ContextRuntimeConfig;

  constructor(config: ContextRuntimeConfig, policy?: CompactionPolicy) {
    this._config = config;
    const effectiveWindow = config.contextWindow - config.reservedOutputTokens;
    this._state = {
      estimatedTokens: 0,
      contextWindow: config.contextWindow,
      reservedOutputTokens: config.reservedOutputTokens,
      effectiveWindow,
      warningThreshold: Math.floor(effectiveWindow * config.warningRatio),
      compactThreshold: Math.floor(effectiveWindow * config.compactRatio),
      blockingThreshold: Math.floor(effectiveWindow * config.blockingRatio),
      stage: 'healthy',
      consecutiveFailures: 0,
      circuitBreakerOpen: false,
    };
    // Default policy assigned in Task 2; stub for now
    this._policy = policy ?? ({ evaluate: () => ({ action: 'none' }), execute: async () => ({ method: 'none', beforeTokens: 0, afterTokens: 0, freedTokens: 0, summaryInserted: false, warnings: [] }) } as CompactionPolicy);
  }

  getState(): Readonly<ContextRuntimeState> {
    return { ...this._state };
  }

  getStage(): ContextStage {
    return this._state.stage;
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest src/__tests__/contextRuntime.test.ts --no-coverage`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/contextRuntime.ts src/__tests__/contextRuntime.test.ts
git commit -m "feat(73): add ContextRuntime types and state initialization"
```

---

## Task 2: Token Refresh and Stage Derivation

**Files:**
- Modify: `src/contextRuntime.ts`
- Test: `src/__tests__/contextRuntime.test.ts`

- [ ] **Step 1: Write failing tests for refreshTokenEstimate and stage transitions**

```typescript
// Append to src/__tests__/contextRuntime.test.ts

describe('refreshTokenEstimate', () => {
  it('should update estimatedTokens and derive healthy stage', () => {
    const runtime = new ContextRuntime(defaultConfig);
    const messages: LLMMessage[] = [
      { role: 'system', content: makeContent(10000) },
      { role: 'user', content: makeContent(5000) },
    ];
    runtime.refreshTokenEstimate(messages);
    const state = runtime.getState();
    expect(state.estimatedTokens).toBe(15000);
    expect(state.stage).toBe('healthy');
  });

  it('should derive warning stage when above warningThreshold', () => {
    const runtime = new ContextRuntime(defaultConfig);
    // warningThreshold = 84000, need > 84000
    const messages: LLMMessage[] = [
      { role: 'user', content: makeContent(85000) },
    ];
    runtime.refreshTokenEstimate(messages);
    expect(runtime.getStage()).toBe('warning');
  });

  it('should derive compact_required stage when above compactThreshold', () => {
    const runtime = new ContextRuntime(defaultConfig);
    // compactThreshold = 102000
    const messages: LLMMessage[] = [
      { role: 'user', content: makeContent(105000) },
    ];
    runtime.refreshTokenEstimate(messages);
    expect(runtime.getStage()).toBe('compact_required');
  });

  it('should derive compact_required stage when above blockingThreshold', () => {
    const runtime = new ContextRuntime(defaultConfig);
    // blockingThreshold = 114000
    const messages: LLMMessage[] = [
      { role: 'user', content: makeContent(115000) },
    ];
    runtime.refreshTokenEstimate(messages);
    // still compact_required -- 'compacting' is only set during active compaction
    expect(runtime.getStage()).toBe('compact_required');
  });
});

// helper at top of file
function makeContent(approxTokens: number): string {
  return 'x'.repeat(approxTokens * 4);
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/contextRuntime.test.ts --no-coverage`
Expected: FAIL (refreshTokenEstimate does not exist)

- [ ] **Step 3: Implement refreshTokenEstimate and stage derivation**

Add to `ContextRuntime` class in `src/contextRuntime.ts`:

```typescript
refreshTokenEstimate(messages: LLMMessage[]): void {
  let totalBytes = 0;
  for (const msg of messages) {
    totalBytes += ContextRuntime._messageBytes(msg);
  }
  this._state.estimatedTokens = Math.ceil(totalBytes / 4);
  this._deriveStage();
}

private _deriveStage(): void {
  if (this._state.stage === 'compacting') return; // don't override during active compaction
  const tokens = this._state.estimatedTokens;
  if (tokens >= this._state.compactThreshold) {
    this._state.stage = 'compact_required';
  } else if (tokens >= this._state.warningThreshold) {
    this._state.stage = 'warning';
  } else {
    this._state.stage = 'healthy';
  }
}

private static _messageBytes(msg: LLMMessage): number {
  if (typeof msg.content === 'string') {
    return Buffer.byteLength(msg.content, 'utf8');
  }
  if (Array.isArray(msg.content)) {
    let bytes = 0;
    for (const part of msg.content) {
      if ('text' in part && typeof part.text === 'string') {
        bytes += Buffer.byteLength(part.text, 'utf8');
      }
    }
    return bytes;
  }
  return 0;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/contextRuntime.test.ts --no-coverage`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/contextRuntime.ts src/__tests__/contextRuntime.test.ts
git commit -m "feat(73): add token estimation and stage derivation to ContextRuntime"
```

---

## Task 3: DefaultCompactionPolicy -- evaluate()

**Files:**
- Modify: `src/contextRuntime.ts`
- Test: `src/__tests__/contextRuntime.test.ts`

- [ ] **Step 1: Write failing tests for evaluate()**

```typescript
// Append to src/__tests__/contextRuntime.test.ts
import { DefaultCompactionPolicy } from '../contextRuntime';
import type { ContextRuntimeState } from '../contextRuntime';

describe('DefaultCompactionPolicy', () => {
  const policy = new DefaultCompactionPolicy();

  function makeState(overrides: Partial<ContextRuntimeState>): ContextRuntimeState {
    return {
      estimatedTokens: 0,
      contextWindow: 128000,
      reservedOutputTokens: 8000,
      effectiveWindow: 120000,
      warningThreshold: 84000,
      compactThreshold: 102000,
      blockingThreshold: 114000,
      stage: 'healthy',
      consecutiveFailures: 0,
      circuitBreakerOpen: false,
      ...overrides,
    };
  }

  describe('evaluate', () => {
    it('should return none when below compactThreshold', () => {
      const state = makeState({ estimatedTokens: 80000, stage: 'healthy' });
      expect(policy.evaluate(state)).toEqual({ action: 'none' });
    });

    it('should return none when in warning stage but below compactThreshold', () => {
      const state = makeState({ estimatedTokens: 90000, stage: 'warning' });
      expect(policy.evaluate(state)).toEqual({ action: 'none' });
    });

    it('should return hybrid when above compactThreshold', () => {
      const state = makeState({ estimatedTokens: 105000, stage: 'compact_required' });
      expect(policy.evaluate(state)).toEqual({ action: 'hybrid' });
    });

    it('should return blocked when above blockingThreshold', () => {
      const state = makeState({ estimatedTokens: 115000, stage: 'compact_required' });
      const decision = policy.evaluate(state);
      expect(decision.action).toBe('blocked');
      expect(decision.reason).toBeDefined();
    });

    it('should return prune when circuit breaker is open', () => {
      const state = makeState({
        estimatedTokens: 105000,
        stage: 'compact_required',
        circuitBreakerOpen: true,
      });
      expect(policy.evaluate(state)).toEqual({ action: 'prune' });
    });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/contextRuntime.test.ts --no-coverage`
Expected: FAIL (DefaultCompactionPolicy not exported)

- [ ] **Step 3: Implement DefaultCompactionPolicy.evaluate()**

Add to `src/contextRuntime.ts`:

```typescript
export class DefaultCompactionPolicy implements CompactionPolicy {
  evaluate(state: ContextRuntimeState): CompactionDecision {
    if (state.estimatedTokens < state.compactThreshold) {
      return { action: 'none' };
    }
    if (state.estimatedTokens >= state.blockingThreshold) {
      return {
        action: 'blocked',
        reason: `Token count ${state.estimatedTokens} exceeds blocking threshold ${state.blockingThreshold}`,
      };
    }
    if (state.circuitBreakerOpen) {
      return { action: 'prune' };
    }
    return { action: 'hybrid' };
  }

  async execute(
    _session: ConversationSession,
    _provider: LLMProvider,
    _options: CompactionOptions,
  ): Promise<CompactionResult> {
    // Implemented in Task 4
    return { method: 'none', beforeTokens: 0, afterTokens: 0, freedTokens: 0, summaryInserted: false, warnings: [] };
  }
}
```

Update constructor default in ContextRuntime:

```typescript
this._policy = policy ?? new DefaultCompactionPolicy();
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/contextRuntime.test.ts --no-coverage`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/contextRuntime.ts src/__tests__/contextRuntime.test.ts
git commit -m "feat(73): implement DefaultCompactionPolicy.evaluate() with three-tier thresholds"
```

---

## Task 4: DefaultCompactionPolicy -- execute() (Prune + Summarize + Hybrid)

**Files:**
- Modify: `src/contextRuntime.ts`
- Test: `src/__tests__/contextRuntime.test.ts`

- [ ] **Step 1: Write failing tests for execute()**

```typescript
// Append to DefaultCompactionPolicy describe block

describe('execute', () => {
  function createMockSession(estimatedTokens: number, afterPruneTokens?: number) {
    const session = {
      prune: jest.fn().mockReturnValue({ tokensSaved: estimatedTokens - (afterPruneTokens ?? estimatedTokens * 0.7), messagesPruned: 3 }),
      estimateTokens: jest.fn()
        .mockReturnValueOnce(estimatedTokens)             // before
        .mockReturnValueOnce(afterPruneTokens ?? estimatedTokens * 0.7)  // after prune
        .mockReturnValueOnce(50000),                      // after summarize
      getMessages: jest.fn().mockReturnValue([
        { role: 'system', content: 'instructions' },
        { role: 'user', content: 'old message 1' },
        { role: 'assistant', content: 'old reply 1' },
        { role: 'user', content: 'old message 2' },
        { role: 'assistant', content: 'old reply 2' },
        { role: 'user', content: 'recent 1' },
        { role: 'assistant', content: 'recent 2' },
        { role: 'user', content: 'recent 3' },
        { role: 'assistant', content: 'recent 4' },
      ]),
      replaceMessages: jest.fn(),
      _buildCompactPrompt: jest.fn().mockReturnValue('conversation text'),
      runtimeState: { recordCompaction: jest.fn() },
    } as unknown as ConversationSession;
    return session;
  }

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
      }),
      stream: jest.fn(),
    } as unknown as LLMProvider;
  }

  it('should execute prune-only when action is prune', async () => {
    const session = createMockSession(110000, 80000);
    const provider = createMockProvider('summary');
    const result = await policy.execute(session, provider, {
      pruneKeepTokens: 40000,
      keepRecentCount: 4,
    });
    expect(result.method).toBe('prune');
    expect(session.prune).toHaveBeenCalledWith(40000);
    expect(provider.complete).not.toHaveBeenCalled();
  });

  it('should execute hybrid: prune first, then summarize if still over', async () => {
    const session = createMockSession(110000, 105000); // after prune still over
    const provider = createMockProvider('A concise summary');
    const result = await policy.execute(session, provider, {
      pruneKeepTokens: 40000,
      keepRecentCount: 4,
    });
    expect(result.method).toBe('hybrid');
    expect(session.prune).toHaveBeenCalledWith(40000);
    expect(provider.complete).toHaveBeenCalled();
    expect(result.summaryInserted).toBe(true);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/contextRuntime.test.ts --no-coverage`
Expected: FAIL (execute returns stub)

- [ ] **Step 3: Implement DefaultCompactionPolicy.execute()**

Replace the stub `execute()` in `DefaultCompactionPolicy`:

```typescript
async execute(
  session: ConversationSession,
  provider: LLMProvider,
  options: CompactionOptions,
): Promise<CompactionResult> {
  const pruneKeepTokens = options.pruneKeepTokens ?? 40000;
  const keepRecentCount = options.keepRecentCount ?? 4;
  const beforeTokens = session.estimateTokens();
  const warnings: string[] = [];

  // Stage 1: Prune
  const pruneResult = session.prune(pruneKeepTokens);
  const afterPruneTokens = session.estimateTokens();

  log().debug('Compaction prune stage', {
    tokensSaved: pruneResult.tokensSaved,
    messagesPruned: pruneResult.messagesPruned,
    afterPruneTokens,
  });

  // Check if prune was sufficient
  // We need to know the compactThreshold -- use a simple heuristic:
  // if the caller is invoking execute(), tokens were over threshold.
  // After prune, re-evaluate: if we freed significant tokens, prune-only is fine.
  if (pruneResult.tokensSaved > 0 && afterPruneTokens <= beforeTokens * 0.85) {
    return {
      method: 'prune',
      beforeTokens,
      afterTokens: afterPruneTokens,
      freedTokens: beforeTokens - afterPruneTokens,
      summaryInserted: false,
      warnings,
    };
  }

  // Stage 2: LLM Summarization
  try {
    const messages = session.getMessages();
    const systemMessages = messages.filter((m) => m.role === 'system');
    const nonSystemMessages = messages.filter((m) => m.role !== 'system');

    if (nonSystemMessages.length <= keepRecentCount) {
      warnings.push('Too few non-system messages to summarize');
      return {
        method: 'prune',
        beforeTokens,
        afterTokens: afterPruneTokens,
        freedTokens: beforeTokens - afterPruneTokens,
        summaryInserted: false,
        warnings,
      };
    }

    const oldMessages = nonSystemMessages.slice(0, -keepRecentCount);
    const recentMessages = nonSystemMessages.slice(-keepRecentCount);
    const conversationText = session._buildCompactPrompt(oldMessages);

    const response = await provider.complete({
      model: options.summaryModel ?? session.model ?? 'gpt-4',
      instructions: ConversationSession.STRUCTURED_SUMMARY_TEMPLATE,
      messages: [{
        role: 'user',
        content: `Summarize the following conversation history:\n\n${conversationText}`,
      }],
    });

    const summary = response.content;
    session.replaceMessages([
      ...systemMessages,
      { role: 'system', content: `[Conversation summary]\n${summary}` },
      ...recentMessages,
    ]);

    const afterTokens = session.estimateTokens();
    return {
      method: pruneResult.tokensSaved > 0 ? 'hybrid' : 'summarize',
      beforeTokens,
      afterTokens,
      freedTokens: beforeTokens - afterTokens,
      summaryInserted: true,
      warnings,
    };
  } catch (err) {
    warnings.push(`Summarization failed: ${String(err)}`);
    return {
      method: 'prune',
      beforeTokens,
      afterTokens: afterPruneTokens,
      freedTokens: beforeTokens - afterPruneTokens,
      summaryInserted: false,
      warnings,
    };
  }
}
```

Note: This requires `session.getMessages()`, `session.replaceMessages()`, and `session._buildCompactPrompt()` to be accessible. Session already has `getMessages()` (returns `this._record.messages`). We may need to add `replaceMessages()` as a thin setter -- see Task 7.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/contextRuntime.test.ts --no-coverage`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/contextRuntime.ts src/__tests__/contextRuntime.test.ts
git commit -m "feat(73): implement DefaultCompactionPolicy.execute() with prune/summarize/hybrid"
```

---

## Task 5: ContextRuntime.evaluateAndCompact() with Circuit Breaker

**Files:**
- Modify: `src/contextRuntime.ts`
- Test: `src/__tests__/contextRuntime.test.ts`

- [ ] **Step 1: Write failing tests for evaluateAndCompact()**

```typescript
// Append to ContextRuntime describe block

describe('evaluateAndCompact', () => {
  function createMockSession(tokens: number) {
    return {
      estimateTokens: jest.fn().mockReturnValue(tokens),
      getMessages: jest.fn().mockReturnValue([
        { role: 'system', content: 'instructions' },
        { role: 'user', content: 'msg' },
      ]),
      prune: jest.fn().mockReturnValue({ tokensSaved: 5000, messagesPruned: 2 }),
      replaceMessages: jest.fn(),
      _buildCompactPrompt: jest.fn().mockReturnValue('text'),
      runtimeState: { recordCompaction: jest.fn() },
      model: 'gpt-4',
    } as unknown as ConversationSession;
  }

  function createMockProvider(summary = 'Summary text') {
    return {
      name: 'mock',
      complete: jest.fn().mockResolvedValue({
        id: 'r1', model: 'm', content: summary, toolCalls: [],
        finishReason: 'stop',
        usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
        message: { role: 'assistant', content: summary },
      }),
      stream: jest.fn(),
    } as unknown as LLMProvider;
  }

  it('should return none when tokens are below compactThreshold', async () => {
    const runtime = new ContextRuntime(defaultConfig);
    const session = createMockSession(50000);
    const provider = createMockProvider();
    const result = await runtime.evaluateAndCompact(session, provider);
    expect(result.method).toBe('none');
    expect(session.prune).not.toHaveBeenCalled();
  });

  it('should execute compaction when tokens exceed compactThreshold', async () => {
    const runtime = new ContextRuntime(defaultConfig);
    const session = createMockSession(105000);
    const provider = createMockProvider();
    const result = await runtime.evaluateAndCompact(session, provider);
    expect(result.method).not.toBe('none');
    expect(session.prune).toHaveBeenCalled();
  });

  it('should record lastCompaction after successful compaction', async () => {
    const runtime = new ContextRuntime(defaultConfig);
    const session = createMockSession(105000);
    const provider = createMockProvider();
    await runtime.evaluateAndCompact(session, provider, { turnIndex: 5 });
    const state = runtime.getState();
    expect(state.lastCompaction).toBeDefined();
    expect(state.lastCompaction!.turnIndex).toBe(5);
  });

  it('should open circuit breaker after 3 consecutive summarization failures', async () => {
    const runtime = new ContextRuntime(defaultConfig);
    const failingProvider = {
      name: 'mock',
      complete: jest.fn().mockRejectedValue(new Error('LLM timeout')),
      stream: jest.fn(),
    } as unknown as LLMProvider;

    // Need session that stays over threshold after prune
    const stubSession = {
      estimateTokens: jest.fn().mockReturnValue(105000),
      getMessages: jest.fn().mockReturnValue([
        { role: 'system', content: 'sys' },
        { role: 'user', content: makeContent(50000) },
        { role: 'assistant', content: makeContent(50000) },
        { role: 'user', content: 'recent1' },
        { role: 'assistant', content: 'recent2' },
        { role: 'user', content: 'recent3' },
        { role: 'assistant', content: 'recent4' },
      ]),
      prune: jest.fn().mockReturnValue({ tokensSaved: 0, messagesPruned: 0 }),
      replaceMessages: jest.fn(),
      _buildCompactPrompt: jest.fn().mockReturnValue('text'),
      runtimeState: { recordCompaction: jest.fn() },
      model: 'gpt-4',
    } as unknown as ConversationSession;

    // Trigger 3 times
    for (let i = 0; i < 3; i++) {
      await runtime.evaluateAndCompact(stubSession, failingProvider);
    }

    const state = runtime.getState();
    expect(state.consecutiveFailures).toBe(3);
    expect(state.circuitBreakerOpen).toBe(true);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/contextRuntime.test.ts --no-coverage`
Expected: FAIL (evaluateAndCompact not defined)

- [ ] **Step 3: Implement evaluateAndCompact()**

Add to `ContextRuntime` class:

```typescript
async evaluateAndCompact(
  session: ConversationSession,
  provider: LLMProvider,
  options?: CompactionOptions,
): Promise<CompactionResult> {
  // Refresh token count from session
  this.refreshTokenEstimate(session.getMessages());

  // Evaluate policy
  const decision = this._policy.evaluate(this._state);

  if (decision.action === 'none') {
    return {
      method: 'none',
      beforeTokens: this._state.estimatedTokens,
      afterTokens: this._state.estimatedTokens,
      freedTokens: 0,
      summaryInserted: false,
      warnings: [],
    };
  }

  if (decision.action === 'blocked') {
    log().warn('Context blocked', { reason: decision.reason });
    return {
      method: 'none',
      beforeTokens: this._state.estimatedTokens,
      afterTokens: this._state.estimatedTokens,
      freedTokens: 0,
      summaryInserted: false,
      warnings: [decision.reason ?? 'Tokens exceed blocking threshold'],
    };
  }

  // Execute compaction
  const prevStage = this._state.stage;
  this._state.stage = 'compacting';

  try {
    const result = await this._policy.execute(session, provider, {
      pruneKeepTokens: this._config.pruneKeepTokens,
      keepRecentCount: this._config.keepRecentCount,
      turnIndex: options?.turnIndex,
      ...options,
    });

    // Record result
    this._state.lastCompaction = {
      method: result.method,
      beforeTokens: result.beforeTokens,
      afterTokens: result.afterTokens,
      freedTokens: result.freedTokens,
      turnIndex: options?.turnIndex ?? 0,
      timestamp: new Date().toISOString(),
    };

    // Update circuit breaker
    if (result.summaryInserted) {
      this._state.consecutiveFailures = 0;
      this._state.circuitBreakerOpen = false;
    } else if (result.warnings.some((w) => w.startsWith('Summarization failed'))) {
      this._state.consecutiveFailures++;
      if (this._state.consecutiveFailures >= this._config.circuitBreakerThreshold) {
        this._state.circuitBreakerOpen = true;
        log().warn('Circuit breaker opened: falling back to prune-only', {
          consecutiveFailures: this._state.consecutiveFailures,
        });
      }
    }

    // Refresh state after compaction
    this.refreshTokenEstimate(session.getMessages());

    return result;
  } catch (err) {
    this._state.consecutiveFailures++;
    if (this._state.consecutiveFailures >= this._config.circuitBreakerThreshold) {
      this._state.circuitBreakerOpen = true;
    }
    log().warn('Compaction failed', { error: String(err) });
    return {
      method: 'none',
      beforeTokens: this._state.estimatedTokens,
      afterTokens: this._state.estimatedTokens,
      freedTokens: 0,
      summaryInserted: false,
      warnings: [`Compaction failed: ${String(err)}`],
    };
  } finally {
    if (this._state.stage === 'compacting') {
      this._deriveStage(); // restore from compacting
    }
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/contextRuntime.test.ts --no-coverage`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/contextRuntime.ts src/__tests__/contextRuntime.test.ts
git commit -m "feat(73): implement evaluateAndCompact() with circuit breaker"
```

---

## Task 6: Post-Compaction Invariant Validation

**Files:**
- Modify: `src/contextRuntime.ts`
- Test: `src/__tests__/contextRuntime.test.ts`

- [ ] **Step 1: Write failing tests for validateInvariants()**

```typescript
// Append to ContextRuntime describe block

describe('validateInvariants', () => {
  it('should pass when all invariants are satisfied', () => {
    const runtime = new ContextRuntime(defaultConfig);
    const messages: LLMMessage[] = [
      { role: 'system', content: 'You are a helpful assistant' },
      { role: 'user', content: 'Build a feature' },
      { role: 'assistant', content: 'Done' },
    ];
    const violations = runtime.validateInvariants(messages);
    expect(violations).toHaveLength(0);
  });

  it('should report violation when no system message exists', () => {
    const runtime = new ContextRuntime(defaultConfig);
    const messages: LLMMessage[] = [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
    ];
    const violations = runtime.validateInvariants(messages);
    expect(violations.some((v) => v.invariant === 'system_instructions_present')).toBe(true);
  });

  it('should report violation when no user message or summary exists', () => {
    const runtime = new ContextRuntime(defaultConfig);
    const messages: LLMMessage[] = [
      { role: 'system', content: 'instructions' },
      { role: 'assistant', content: 'response' },
    ];
    const violations = runtime.validateInvariants(messages);
    expect(violations.some((v) => v.invariant === 'user_goal_recoverable')).toBe(true);
  });

  it('should accept conversation summary as goal substitute', () => {
    const runtime = new ContextRuntime(defaultConfig);
    const messages: LLMMessage[] = [
      { role: 'system', content: 'instructions' },
      { role: 'system', content: '[Conversation summary]\nUser wants to build X' },
      { role: 'assistant', content: 'response' },
    ];
    const violations = runtime.validateInvariants(messages);
    expect(violations.some((v) => v.invariant === 'user_goal_recoverable')).toBe(false);
  });

  it('should report violation when estimatedTokens exceed contextWindow', () => {
    const runtime = new ContextRuntime(defaultConfig);
    // Manually set tokens high to trigger usage_continuity check
    runtime.refreshTokenEstimate([{ role: 'user', content: makeContent(200000) }]);
    const violations = runtime.validateInvariants([{ role: 'system', content: 's' }, { role: 'user', content: makeContent(200000) }]);
    expect(violations.some((v) => v.invariant === 'usage_continuity')).toBe(true);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/contextRuntime.test.ts --no-coverage`
Expected: FAIL (validateInvariants not implemented)

- [ ] **Step 3: Implement validateInvariants()**

Add to `ContextRuntime` class:

```typescript
validateInvariants(messages: LLMMessage[]): InvariantViolation[] {
  const violations: InvariantViolation[] = [];

  // Invariant 1: System instructions present
  const hasSystem = messages.some((m) => m.role === 'system');
  if (!hasSystem) {
    violations.push({
      invariant: 'system_instructions_present',
      message: 'No system message found after compaction',
    });
  }

  // Invariant 2: User goal recoverable
  const hasUserMessage = messages.some((m) => m.role === 'user');
  const hasSummaryWithGoal = messages.some(
    (m) => m.role === 'system' && typeof m.content === 'string' && m.content.includes('[Conversation summary]'),
  );
  if (!hasUserMessage && !hasSummaryWithGoal) {
    violations.push({
      invariant: 'user_goal_recoverable',
      message: 'No user message or conversation summary found after compaction',
    });
  }

  // Invariant 3: Pending approvals preserved
  // (Checked at runtime level by RuntimeController, not message-level.
  //  Included as a no-op placeholder for completeness.)

  // Invariant 4: Plan/todo state preserved
  // (Plan state is in messages or summary. If summary exists, plan should be encoded.
  //  This is a soft check -- plan detection is best-effort.)

  // Invariant 5: File references represented
  // (Soft check -- recent edits should appear in recent messages or summary.
  //  Not enforceable at message level alone.)

  // Invariant 6: Usage continuity
  if (this._state.estimatedTokens > this._state.contextWindow) {
    violations.push({
      invariant: 'usage_continuity',
      message: `Estimated tokens (${this._state.estimatedTokens}) exceed context window (${this._state.contextWindow})`,
    });
  }

  if (violations.length > 0) {
    log().warn('Post-compaction invariant violations', { violations });
  }

  return violations;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/contextRuntime.test.ts --no-coverage`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/contextRuntime.ts src/__tests__/contextRuntime.test.ts
git commit -m "feat(73): add post-compaction invariant validation (6 invariants)"
```

---

## Task 7: Session.ts -- Expose Helpers, Remove autoCompact()

**Files:**
- Modify: `src/session.ts`
- Test: `src/__tests__/context-management.test.ts` (verify existing tests still pass)

- [ ] **Step 1: Add replaceMessages() and getMessages() to session.ts if not already public**

Check if `getMessages()` and `replaceMessages()` exist. If not, add them:

```typescript
// Add to ConversationSession class in src/session.ts

/** Get all messages in the conversation. */
getMessages(): LLMMessage[] {
  return this._record.messages;
}

/** Replace the entire message array (used by compaction policy). */
replaceMessages(messages: LLMMessage[]): void {
  this._record.messages = messages;
}
```

- [ ] **Step 2: Deprecate autoCompact() -- add @deprecated JSDoc, keep method body for backward compat**

```typescript
/**
 * @deprecated Use ContextRuntime.evaluateAndCompact() instead. This method
 * will be removed in a future version.
 */
async autoCompact(
  provider: LLMProvider,
  options: { ... },
): Promise<{ pruned: boolean; summarized: boolean; error?: string }> {
  // existing implementation unchanged
}
```

- [ ] **Step 3: Make _buildCompactPrompt() public (rename to buildCompactPrompt())**

Change visibility from private to public:

```typescript
// In session.ts, rename _buildCompactPrompt to buildCompactPrompt
// Update DefaultCompactionPolicy to call session.buildCompactPrompt()
```

- [ ] **Step 4: Run existing context-management tests to confirm no regressions**

Run: `npx jest src/__tests__/context-management.test.ts --no-coverage`
Expected: PASS (all 7 existing ACs still pass)

- [ ] **Step 5: Run full build to check types**

Run: `npm run build`
Expected: Clean compilation

- [ ] **Step 6: Commit**

```bash
git add src/session.ts
git commit -m "refactor(73): expose session helpers for ContextRuntime, deprecate autoCompact()"
```

---

## Task 8: Extract ApprovalController from SharedRuntimeController

**Files:**
- Create: `src/approvalController.ts`
- Create: `src/__tests__/approvalController.test.ts`

- [ ] **Step 1: Write failing test for ApprovalController**

```typescript
// src/__tests__/approvalController.test.ts
import { ApprovalController } from '../approvalController';
import type { ToolApprovalRequest, ToolApprovalResult } from '../types';
import { CoreEventEmitter } from '../events';

describe('ApprovalController', () => {
  function createController(options?: { timeoutMs?: number }) {
    const emitter = new CoreEventEmitter();
    return new ApprovalController({
      emitter,
      approvalTimeoutMs: options?.timeoutMs ?? 5000,
      approvalIdFactory: () => `approval_${Date.now()}`,
    });
  }

  const mockRequest: ToolApprovalRequest = {
    toolName: 'shell',
    args: { command: 'rm -rf /' },
    rawArgs: '{"command":"rm -rf /"}',
    tool: { name: 'shell', description: 'run shell', parameters: {} } as any,
  };

  it('should create approval and resolve when responded', async () => {
    const controller = createController();
    const approvalId = 'test-approval-1';

    const approvalPromise = controller.waitForApproval(approvalId, mockRequest);
    expect(controller.hasPendingApprovals()).toBe(true);

    controller.resolveApproval(approvalId, { approved: true });
    const result = await approvalPromise;
    expect(result.approved).toBe(true);
    expect(controller.hasPendingApprovals()).toBe(false);
  });

  it('should resolve all pending approvals on interrupt', async () => {
    const controller = createController();

    const p1 = controller.waitForApproval('a1', mockRequest);
    const p2 = controller.waitForApproval('a2', mockRequest);

    controller.resolveAllPending({ approved: false, reason: 'interrupted' });

    const r1 = await p1;
    const r2 = await p2;
    expect(r1.approved).toBe(false);
    expect(r2.approved).toBe(false);
    expect(controller.getPendingApprovals()).toHaveLength(0);
  });

  it('should timeout approval after configured ms', async () => {
    const controller = createController({ timeoutMs: 100 });
    const result = await controller.waitForApproval('t1', mockRequest);
    expect(result.approved).toBe(false);
    expect(result.reason).toContain('timeout');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/approvalController.test.ts --no-coverage`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement ApprovalController**

```typescript
// src/approvalController.ts
import type { ToolApprovalRequest, ToolApprovalResult } from './types';
import type { CoreEventEmitter } from './events';
import { log } from './logger';

export interface ApprovalControllerOptions {
  emitter: CoreEventEmitter;
  approvalTimeoutMs?: number;
  approvalIdFactory?: (request?: ToolApprovalRequest) => string;
  approvalResponseDriver?: (requestId: string, request: ToolApprovalRequest) => void;
}

interface PendingApproval {
  resolve: (result: ToolApprovalResult) => void;
  timer: ReturnType<typeof setTimeout>;
  request: ToolApprovalRequest;
}

const DEFAULT_APPROVAL_TIMEOUT = 60_000;

export class ApprovalController {
  private _pendingApprovals = new Map<string, PendingApproval>();
  private _emitter: CoreEventEmitter;
  private _timeoutMs: number;
  private _idFactory: (request?: ToolApprovalRequest) => string;
  private _responseDriver?: (requestId: string, request: ToolApprovalRequest) => void;

  constructor(options: ApprovalControllerOptions) {
    this._emitter = options.emitter;
    this._timeoutMs = options.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT;
    this._idFactory = options.approvalIdFactory ?? (() => `approval_${Date.now()}_${Math.random().toString(36).slice(2)}`);
    this._responseDriver = options.approvalResponseDriver;
  }

  waitForApproval(requestId: string, request: ToolApprovalRequest): Promise<ToolApprovalResult> {
    return new Promise<ToolApprovalResult>((resolve) => {
      const timer = setTimeout(() => {
        this._pendingApprovals.delete(requestId);
        resolve({ approved: false, reason: 'Approval timeout' });
      }, this._timeoutMs);

      this._pendingApprovals.set(requestId, { resolve, timer, request });

      if (this._responseDriver) {
        this._responseDriver(requestId, request);
      }
    });
  }

  resolveApproval(requestId: string, result: ToolApprovalResult): boolean {
    const pending = this._pendingApprovals.get(requestId);
    if (!pending) {
      log().warn('No pending approval found', { requestId });
      return false;
    }
    clearTimeout(pending.timer);
    this._pendingApprovals.delete(requestId);
    pending.resolve(result);
    return true;
  }

  resolveAllPending(result: ToolApprovalResult): void {
    for (const [id, pending] of this._pendingApprovals.entries()) {
      clearTimeout(pending.timer);
      this._pendingApprovals.delete(id);
      pending.resolve(result);
    }
  }

  hasPendingApprovals(): boolean {
    return this._pendingApprovals.size > 0;
  }

  getPendingApprovals(): Array<{ requestId: string; request: ToolApprovalRequest }> {
    return Array.from(this._pendingApprovals.entries()).map(([requestId, p]) => ({
      requestId,
      request: p.request,
    }));
  }

  get idFactory(): (request?: ToolApprovalRequest) => string {
    return this._idFactory;
  }

  destroy(): void {
    this.resolveAllPending({ approved: false, reason: 'Controller destroyed' });
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/approvalController.test.ts --no-coverage`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/approvalController.ts src/__tests__/approvalController.test.ts
git commit -m "feat(74): extract ApprovalController from SharedRuntimeController"
```

---

## Task 9: Rewrite RuntimeController

**Files:**
- Rewrite: `src/runtimeController.ts`
- Rewrite: `src/__tests__/runtimeController.test.ts`

- [ ] **Step 1: Write failing tests for new RuntimeController**

```typescript
// src/__tests__/runtimeController.test.ts
import { RuntimeController } from '../runtimeController';
import { ApprovalController } from '../approvalController';
import { ContextRuntime } from '../contextRuntime';
import { CoreEventEmitter } from '../events';
import type { CoreSubmission } from '../events';
import type { ConversationSession } from '../session';
import type { Agent } from '../agent';

describe('RuntimeController', () => {
  function createController(overrides?: { runAgent?: jest.Mock }) {
    const emitter = new CoreEventEmitter();
    const contextRuntime = new ContextRuntime({
      contextWindow: 128000,
      reservedOutputTokens: 8000,
      warningRatio: 0.7,
      compactRatio: 0.85,
      blockingRatio: 0.95,
      pruneKeepTokens: 40000,
      keepRecentCount: 4,
      circuitBreakerThreshold: 3,
    });
    const approvalController = new ApprovalController({ emitter });
    const mockSession = {
      id: 'session_1',
      getMessages: jest.fn().mockReturnValue([]),
      estimateTokens: jest.fn().mockReturnValue(0),
      turnCount: 0,
      messageCount: 0,
      runtimeState: {
        snapshot: () => ({
          lastRunStatus: 'idle',
          activeTaskIds: [],
          pendingApprovalIds: [],
          contextState: {},
        }),
        beginRun: jest.fn(),
        finishRun: jest.fn(),
        markApprovalPending: jest.fn(),
        markApprovalResolved: jest.fn(),
      },
      beginActiveRun: jest.fn(),
      finishActiveRun: jest.fn(),
      getRunAbortController: jest.fn(),
    } as unknown as ConversationSession;

    const mockRunAgent = overrides?.runAgent ?? jest.fn().mockResolvedValue({
      success: true, output: 'done', toolCalls: [],
    });

    const controller = new RuntimeController({
      session: mockSession,
      emitter,
      contextRuntime,
      approvalController,
      runAgent: mockRunAgent,
    });

    return { controller, emitter, mockSession, mockRunAgent, approvalController, contextRuntime };
  }

  it('should accept user_message submission when idle', async () => {
    const { controller } = createController();
    const result = await controller.submit({
      type: 'user_message',
      content: 'hello',
    } as CoreSubmission);
    expect(result.accepted).toBe(true);
  });

  it('should reject user_message submission when a run is active', async () => {
    const neverResolve = jest.fn().mockReturnValue(new Promise(() => {}));
    const { controller } = createController({ runAgent: neverResolve });

    await controller.submit({ type: 'user_message', content: 'first' } as CoreSubmission);
    const result = await controller.submit({ type: 'user_message', content: 'second' } as CoreSubmission);
    expect(result.accepted).toBe(false);
  });

  it('should handle interrupt submission', async () => {
    const neverResolve = jest.fn().mockReturnValue(new Promise(() => {}));
    const { controller } = createController({ runAgent: neverResolve });

    await controller.submit({ type: 'user_message', content: 'first' } as CoreSubmission);
    const result = await controller.submit({ type: 'interrupt' } as CoreSubmission);
    expect(result.accepted).toBe(true);
  });

  it('should subscribe to events', () => {
    const { controller, emitter } = createController();
    const received: unknown[] = [];
    controller.subscribe((envelope) => received.push(envelope));

    emitter.emit({ type: 'status', message: 'test' } as any);
    expect(received).toHaveLength(1);
  });

  it('should report isRunning correctly', async () => {
    const { controller } = createController();
    expect(controller.isRunning()).toBe(false);
  });

  it('should expose context state from ContextRuntime', () => {
    const { controller } = createController();
    const state = controller.getContextState();
    expect(state.contextWindow).toBe(128000);
    expect(state.stage).toBe('healthy');
  });

  it('should buffer events for replay', () => {
    const { controller, emitter } = createController();
    emitter.emit({ type: 'status', message: 'msg1' } as any);
    emitter.emit({ type: 'status', message: 'msg2' } as any);

    const events = controller.getEventsSince(0);
    expect(events.length).toBeGreaterThanOrEqual(2);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/runtimeController.test.ts --no-coverage`
Expected: FAIL (RuntimeController export changed)

- [ ] **Step 3: Rewrite src/runtimeController.ts**

```typescript
// src/runtimeController.ts
import type { CoreEventEmitter, CoreEventEnvelope, CoreSubmission } from './events';
import type { ConversationSession } from './session';
import type { ContextRuntime, ContextRuntimeState } from './contextRuntime';
import type { ApprovalController } from './approvalController';
import type { AgentRunResult, RunOptions } from './types';
import { log } from './logger';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface RuntimeControllerOptions {
  session: ConversationSession;
  emitter: CoreEventEmitter;
  contextRuntime: ContextRuntime;
  approvalController: ApprovalController;
  runAgent: (input: string, options?: RunOptions) => Promise<AgentRunResult>;
  eventBufferSize?: number;
  maxTurns?: number;
}

export interface RuntimeControllerSubmissionResult {
  accepted: boolean;
  sessionId: string;
  requestId?: string;
  note?: string;
}

export interface RuntimeControllerSessionInfo {
  sessionId: string;
  isRunning: boolean;
  messageCount: number;
  turnCount: number;
  pendingApprovalCount: number;
  eventBufferSize: number;
  contextStage: ContextRuntimeState['stage'];
}

// ---------------------------------------------------------------------------
// RuntimeController
// ---------------------------------------------------------------------------

const DEFAULT_EVENT_BUFFER_SIZE = 256;

export class RuntimeController {
  private _session: ConversationSession;
  private _emitter: CoreEventEmitter;
  private _contextRuntime: ContextRuntime;
  private _approvalController: ApprovalController;
  private _runAgent: (input: string, options?: RunOptions) => Promise<AgentRunResult>;

  // Run state (moved from adapters)
  private _activeRun: Promise<AgentRunResult> | null = null;
  private _abortController: AbortController | null = null;

  // Event buffer
  private _eventBuffer: CoreEventEnvelope[] = [];
  private _maxBufferSize: number;
  private _bufferUnsubscribe: (() => void) | null = null;

  private _maxTurns?: number;

  constructor(options: RuntimeControllerOptions) {
    this._session = options.session;
    this._emitter = options.emitter;
    this._contextRuntime = options.contextRuntime;
    this._approvalController = options.approvalController;
    this._runAgent = options.runAgent;
    this._maxBufferSize = options.eventBufferSize ?? DEFAULT_EVENT_BUFFER_SIZE;
    this._maxTurns = options.maxTurns;

    // Subscribe to emitter for buffering
    this._bufferUnsubscribe = this._emitter.on((envelope) => {
      this._eventBuffer.push(envelope);
      if (this._eventBuffer.length > this._maxBufferSize) {
        this._eventBuffer.shift();
      }
    });
  }

  // --- SQ: Submissions ---

  async submit(input: CoreSubmission): Promise<RuntimeControllerSubmissionResult> {
    const sessionId = this._session.id;

    switch (input.type) {
      case 'user_message':
        return this._submitUserMessage(input.content, sessionId);
      case 'approval_response':
        return this._submitApprovalResponse(input, sessionId);
      case 'interrupt':
        return this._submitInterrupt(sessionId);
      default:
        return { accepted: false, sessionId, note: `Unknown submission type` };
    }
  }

  private async _submitUserMessage(content: string, sessionId: string): Promise<RuntimeControllerSubmissionResult> {
    if (this._activeRun) {
      return { accepted: false, sessionId, note: 'A run is already active' };
    }

    this._abortController = new AbortController();
    const requestId = `req_${Date.now()}`;

    this._activeRun = this._runAgent(content, {
      signal: this._abortController.signal,
      session: this._session,
      maxTurns: this._maxTurns,
      stream: true,
      contextRuntime: this._contextRuntime,
    }).finally(() => {
      this._activeRun = null;
      this._abortController = null;
    });

    return { accepted: true, sessionId, requestId };
  }

  private _submitApprovalResponse(
    input: { requestId: string; approved: boolean; reason?: string },
    sessionId: string,
  ): Promise<RuntimeControllerSubmissionResult> {
    const success = this._approvalController.resolveApproval(input.requestId, {
      approved: input.approved,
      reason: input.reason,
    });
    return Promise.resolve({
      accepted: success,
      sessionId,
      note: success ? undefined : 'No pending approval with that ID',
    });
  }

  private async _submitInterrupt(sessionId: string): Promise<RuntimeControllerSubmissionResult> {
    this._approvalController.resolveAllPending({ approved: false, reason: 'Run interrupted' });
    if (this._abortController) {
      this._abortController.abort();
    }
    return { accepted: true, sessionId };
  }

  // --- EQ: Events ---

  subscribe(handler: (event: CoreEventEnvelope) => void): () => void {
    return this._emitter.on(handler);
  }

  getEventsSince(afterSeq: number): CoreEventEnvelope[] {
    return this._eventBuffer.filter((e) => e.seq > afterSeq);
  }

  // --- State queries ---

  isRunning(): boolean {
    return this._activeRun !== null;
  }

  getContextState(): Readonly<ContextRuntimeState> {
    return this._contextRuntime.getState();
  }

  getSessionInfo(): RuntimeControllerSessionInfo {
    return {
      sessionId: this._session.id,
      isRunning: this.isRunning(),
      messageCount: this._session.messageCount,
      turnCount: this._session.turnCount,
      pendingApprovalCount: this._approvalController.getPendingApprovals().length,
      eventBufferSize: this._eventBuffer.length,
      contextStage: this._contextRuntime.getStage(),
    };
  }

  get session(): ConversationSession {
    return this._session;
  }

  get emitter(): CoreEventEmitter {
    return this._emitter;
  }

  get approvalController(): ApprovalController {
    return this._approvalController;
  }

  get contextRuntime(): ContextRuntime {
    return this._contextRuntime;
  }

  // --- Cleanup ---

  async destroy(): Promise<void> {
    this._approvalController.destroy();
    if (this._abortController) {
      this._abortController.abort();
    }
    if (this._bufferUnsubscribe) {
      this._bufferUnsubscribe();
    }
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/runtimeController.test.ts --no-coverage`
Expected: PASS

- [ ] **Step 5: Run build to check types**

Run: `npm run build`
Expected: Clean (existing adapters may have import errors -- expected, fixed in Task 11-12)

- [ ] **Step 6: Commit**

```bash
git add src/runtimeController.ts src/__tests__/runtimeController.test.ts
git commit -m "feat(74): rewrite RuntimeController composing ApprovalController + ContextRuntime"
```

---

## Task 10: Integrate ContextRuntime into runner.ts

**Files:**
- Modify: `src/runner.ts`
- Modify: `src/types.ts`

- [ ] **Step 1: Add contextRuntime to RunOptions in types.ts**

```typescript
// In src/types.ts, add to RunOptions interface:
import type { ContextRuntime } from './contextRuntime';

// Add field:
/** Context runtime for compaction management. If provided, runner delegates compaction to it. */
contextRuntime?: ContextRuntime;
```

- [ ] **Step 2: Replace inline compaction in runner.ts**

Find the inline compaction block (around lines 1254-1286) and replace:

```typescript
// BEFORE (remove this block):
// const estimatedTokens = session.estimateTokens();
// if (estimatedTokens > autoCompactLimit) {
//   ... 30 lines of inline compaction logic ...
// }

// AFTER (replace with):
if (options?.contextRuntime) {
  try {
    const compactResult = await options.contextRuntime.evaluateAndCompact(
      session,
      provider,
      { turnIndex: turnCount },
    );
    if (compactResult.method !== 'none' && stream) {
      emitEvent({
        type: AgentStreamEventType.status,
        message: compactResult.summaryInserted
          ? 'Context compacted (pruned + summarized)'
          : compactResult.method === 'prune'
            ? 'Context compacted (pruned)'
            : 'Context compaction skipped',
      });
    }
    // Validate invariants
    options.contextRuntime.validateInvariants(session.getMessages());
  } catch (compactErr) {
    log().warn('Context runtime compaction failed', { error: String(compactErr) });
  }
} else {
  // Legacy fallback: inline compaction for backward compatibility
  const estimatedTokens = session.estimateTokens();
  if (estimatedTokens > autoCompactLimit) {
    try {
      const compactResult = await session.autoCompact(provider, {
        contextWindow: effectiveContextWindow,
        compactThreshold,
        pruneKeepTokens,
      });
      if (stream) {
        emitEvent({
          type: AgentStreamEventType.status,
          message: compactResult.summarized
            ? 'Context compacted (pruned + summarized)'
            : compactResult.pruned
              ? 'Context compacted (pruned)'
              : 'Context compaction skipped',
        });
      }
    } catch (compactErr) {
      log().warn('Auto-compact failed', { error: String(compactErr) });
    }
  }
}
```

- [ ] **Step 3: Run build to check types**

Run: `npm run build`
Expected: Clean compilation

- [ ] **Step 4: Run existing runner tests**

Run: `npx jest src/__tests__/runner.test.ts --no-coverage`
Expected: PASS (existing tests use legacy path without contextRuntime)

- [ ] **Step 5: Commit**

```bash
git add src/runner.ts src/types.ts
git commit -m "feat(73-74): integrate ContextRuntime into runner, keep legacy fallback"
```

---

## Task 11: Migrate CLI Adapter to RuntimeController

**Files:**
- Modify: `src/adapters/cli.ts`

- [ ] **Step 1: Update imports**

Replace:
```typescript
import { SharedRuntimeController } from '../runtimeController';
```
With:
```typescript
import { RuntimeController } from '../runtimeController';
import { ApprovalController } from '../approvalController';
import { ContextRuntime, DefaultCompactionPolicy } from '../contextRuntime';
import type { ContextRuntimeConfig } from '../contextRuntime';
```

- [ ] **Step 2: Update controller construction in constructor**

Replace the `SharedRuntimeController` creation (around lines 186-199) with:

```typescript
// Build context runtime config from resolved config
const contextConfig: ContextRuntimeConfig = {
  contextWindow: this._config?.context?.contextWindow ?? 128000,
  reservedOutputTokens: this._config?.context?.reservedOutputTokens ?? 8000,
  warningRatio: 0.7,
  compactRatio: this._config?.context?.compactThreshold ?? 0.85,
  blockingRatio: 0.95,
  pruneKeepTokens: this._config?.context?.pruneKeepTokens ?? 40000,
  keepRecentCount: 4,
  circuitBreakerThreshold: 3,
};

const emitter = new CoreEventEmitter();
const contextRuntime = new ContextRuntime(contextConfig, new DefaultCompactionPolicy());
const approvalController = new ApprovalController({
  emitter,
  approvalResponseDriver: async (requestId, request) => {
    const result = await this._promptApproval(request.toolName, request.args);
    this._controller.submit({
      type: 'approval_response',
      requestId,
      approved: result.approved,
      reason: result.reason,
    });
  },
});

this._controller = new RuntimeController({
  session: this._session,
  emitter,
  contextRuntime,
  approvalController,
  runAgent: (input, runOptions) => this.runAgentRequest(input, runOptions),
});
```

- [ ] **Step 3: Update type references from SharedRuntimeController to RuntimeController**

Search and replace `SharedRuntimeController` -> `RuntimeController` in the field declaration and any other references.

- [ ] **Step 4: Run build and lint**

Run: `npm run build && npm run lint`
Expected: Clean

- [ ] **Step 5: Commit**

```bash
git add src/adapters/cli.ts
git commit -m "feat(74): migrate CLI adapter to RuntimeController"
```

---

## Task 12: Migrate HTTP Adapter to RuntimeController

**Files:**
- Modify: `src/adapters/http.ts`

- [ ] **Step 1: Update imports**

Same pattern as CLI:
```typescript
import { RuntimeController } from '../runtimeController';
import { ApprovalController } from '../approvalController';
import { ContextRuntime, DefaultCompactionPolicy } from '../contextRuntime';
```

- [ ] **Step 2: Update SessionState class to use RuntimeController**

Replace `SharedRuntimeController` in the inner `SessionState` class constructor (around lines 100-110):

```typescript
// Build context runtime
const contextConfig = { /* same as CLI */ };
const emitter = new CoreEventEmitter();
const contextRuntime = new ContextRuntime(contextConfig, new DefaultCompactionPolicy());
const approvalController = new ApprovalController({ emitter });

this.controller = new RuntimeController({
  session,
  emitter,
  contextRuntime,
  approvalController,
  runAgent,
  eventBufferSize: maxBufferSize,
});
```

- [ ] **Step 3: Update type references**

Replace all `SharedRuntimeController` references with `RuntimeController`.
Update `this.emitter = this.controller.emitter` if the accessor changed.

- [ ] **Step 4: Run build and lint**

Run: `npm run build && npm run lint`
Expected: Clean

- [ ] **Step 5: Commit**

```bash
git add src/adapters/http.ts
git commit -m "feat(74): migrate HTTP adapter to RuntimeController"
```

---

## Task 13: Update Bootstrap Assembly

**Files:**
- Modify: `src/bootstrap.ts`

- [ ] **Step 1: Add imports and factory function**

```typescript
import { ContextRuntime, DefaultCompactionPolicy } from './contextRuntime';
import type { ContextRuntimeConfig } from './contextRuntime';
import { ApprovalController } from './approvalController';
import { RuntimeController } from './runtimeController';

export function createContextRuntimeConfig(appConfig: ResolvedConfig): ContextRuntimeConfig {
  return {
    contextWindow: appConfig.context?.contextWindow ?? 128000,
    reservedOutputTokens: appConfig.context?.reservedOutputTokens ?? 8000,
    warningRatio: 0.7,
    compactRatio: appConfig.context?.compactThreshold ?? 0.85,
    blockingRatio: 0.95,
    pruneKeepTokens: appConfig.context?.pruneKeepTokens ?? 40000,
    keepRecentCount: 4,
    circuitBreakerThreshold: 3,
  };
}
```

- [ ] **Step 2: Run build to confirm**

Run: `npm run build`
Expected: Clean

- [ ] **Step 3: Commit**

```bash
git add src/bootstrap.ts
git commit -m "feat(73-74): add context runtime config factory to bootstrap"
```

---

## Task 14: Full Integration Test and Cleanup

**Files:**
- Modify: `src/__tests__/contextRuntime.test.ts` (final integration tests)
- All test files

- [ ] **Step 1: Run all affected test files**

```bash
npx jest src/__tests__/contextRuntime.test.ts src/__tests__/approvalController.test.ts src/__tests__/runtimeController.test.ts src/__tests__/context-management.test.ts --no-coverage
```

Expected: ALL PASS

- [ ] **Step 2: Run build**

Run: `npm run build`
Expected: Clean

- [ ] **Step 3: Run lint**

Run: `npm run lint`
Expected: Clean (fix any issues)

- [ ] **Step 4: Run broader test suite for regressions**

```bash
npx jest src/__tests__/runner.test.ts src/__tests__/cli-adapter.test.ts src/__tests__/http-adapter.test.ts --no-coverage
```

Expected: PASS (adapter tests may need minor import updates)

- [ ] **Step 5: Commit integration verification**

```bash
git add -A src/
git commit -m "test(73-74): verify full integration, all tests pass"
```

---

## Task 15: Status Update

**Files:**
- Modify: `.codebuddy/feature_list.json`
- Modify: `.claude/progress.md` (if exists)

- [ ] **Step 1: Update feature_list.json**

Set `passes: true` for features 73 and 74. Add test file references:

```json
{
  "id": 73,
  "passes": true,
  "test_files": ["src/__tests__/contextRuntime.test.ts"]
}
```

```json
{
  "id": 74,
  "passes": true,
  "test_files": ["src/__tests__/runtimeController.test.ts", "src/__tests__/approvalController.test.ts"]
}
```

- [ ] **Step 2: Append to progress.md**

```
[2026-04-09 XX:XX] Task ID: 73 - Context Runtime Hardening - Status: COMPLETE
[2026-04-09 XX:XX] Task ID: 74 - Shared Runtime Controller Extraction - Status: COMPLETE
```

- [ ] **Step 3: Commit status update**

```bash
git add .codebuddy/feature_list.json .claude/progress.md
git commit -m "status(73-74): mark context runtime hardening and runtime controller as complete"
```
