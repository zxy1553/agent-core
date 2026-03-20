# Phase 2: Context Window Management

> Feature ID: 6 | Priority: P4 | Dependencies: Feature 5 (System Prompt Builder)

## Background

Long conversations exceed the context window. Without automatic management the agent either
crashes or forgets everything. Every reference project implements context compaction.

## Objective

Implement OpenCode's two-stage approach: prune (free, no LLM call) then structured summarize
(LLM call only if still over threshold).

## Design Choice

**OpenCode model**: Two-stage prune + structured summary.

Rationale:
- Prune-first is highest-ROI: clearing old tool outputs is free and removes 70-80% of bulk
- Structured summary template ensures critical information survives compaction
- Codex single-pass loses too much structure
- Gemini two-LLM-call verification is expensive
- Aider recursive splitting is hard to reason about

## Feature Description

### Stage 1: Prune (zero-cost)

Walk messages in reverse. For the most recent `keepRecentTokens` (default 40K) worth of
messages, keep tool outputs intact. For older messages with role='tool', replace content
with `'[pruned]'`.

### Stage 2: Structured Summarize (LLM call)

If after pruning, total tokens still exceed threshold * 0.9, send the pruned conversation
to the LLM with a structured summary template:

```
Provide a concise but thorough summary covering:
1. Primary Goal: What the user is trying to accomplish
2. Current Instructions/Preferences: Any rules or constraints stated
3. Key Discoveries: Important findings about the codebase or environment
4. Accomplished So Far: What has been done successfully
5. Relevant Files: File paths and their purposes
6. Current State: Where we are and what's pending
7. Errors/Issues: Any problems encountered and their status
```

### Auto-compact Trigger

After each turn in the agent loop:
- Estimate total tokens via `session.estimateTokens()`
- If exceeds 80% of model's context window, trigger compaction
- System prompt messages are never pruned or compacted

### Parameters

| Parameter | Default | Configurable |
|---|---|---|
| `compactThreshold` | 0.8 (80% of context window) | Yes, via config |
| `pruneKeepTokens` | 40000 | Yes, via config |
| Summary model | Same model as conversation | Yes, revisit if cost is issue |

## Acceptance Criteria

| # | Criterion | Verification |
|---|---|---|
| AC-2.1 | `session.prune(keepRecentTokens)` replaces old tool outputs with '[pruned]', returns tokens freed | Unit test: 10 messages, 5 tool outputs, assert older ones replaced |
| AC-2.2 | Pruning preserves all non-tool messages intact regardless of age | Unit test: after prune, user/assistant messages retain original content |
| AC-2.3 | Auto-compact triggers when estimateTokens() exceeds 80% of context window | Integration test: mock session above threshold, assert compact triggered |
| AC-2.4 | Two-stage: prune first, LLM summary only if still over threshold after prune | Integration test: (a) prune sufficient -- no LLM call; (b) prune insufficient -- LLM call made |
| AC-2.5 | LLM summary uses structured template, replaces old messages with summary | Unit test: mock LLM response, assert old messages replaced |
| AC-2.6 | System prompt messages are never pruned or compacted | Integration test: after compaction, system prompt prefix unchanged |
| AC-2.7 | If LLM summary fails, system does not crash; prune result is kept | Unit test: mock LLM failure, assert no exception, pruned state preserved |

## Technical Approach

- Modified: `src/session.ts` (add `prune()` method, enhance `compact()`)
- Modified: `src/runner.ts` (add auto-compact trigger after each turn)
- Token estimation: `estimateTokens()` uses bytes/4 heuristic (same as Codex)

### Context Window Resolution

The context window size is resolved via a four-layer priority chain (low -> high):

1. **Built-in Registry** (`client.ts` `BUILTIN_MODEL_REGISTRY`): Each `ModelEntry` carries
   a `contextWindow` field with the model's known token limit. This is the last-resort
   fallback for when all other sources are unavailable. Unknown models fall back to
   `DEFAULT_CONTEXT_WINDOW` (128K). Lookup uses exact match first, then longest-prefix match.

2. **models.dev External Data** (`src/models-dev.ts`): Community-maintained model metadata
   fetched from `https://models.dev/api.json`. Data is cached locally at
   `~/.agent-core/cache/models.json` and refreshed hourly in the background (non-blocking).
   Covers 75+ providers with accurate context window, output limits, and capability flags.
   This is the primary authoritative source for model metadata.
   Reference: OpenCode's `ModelsDev` namespace (`packages/opencode/src/provider/models.ts`).

3. **Config File** (`agent-core.json` `providers.*.models.*.contextWindow`): User can override
   the models.dev value per-model in their config file. Useful for custom/fine-tuned models
   not in models.dev, or for internal proxy endpoints with different limits.

4. **RunOptions** (`options.contextWindow`): Runtime override with highest priority.
   Allows programmatic per-run control from the calling application.

The auto-compact trigger threshold is:
```
autoCompactLimit = effectiveContextWindow * compactThreshold
```
where `compactThreshold` defaults to 0.9 (90%) and is configurable via
`context.compactThreshold` in the config file.

Reference implementations:
- OpenCode: models.dev API + config override (primary reference for agent-core)
- Codex: hardcoded model registry + `model_context_window` config override
- Aider: `model-metadata.json` + litellm + user override file
- Gemini CLI: switch-case per model name
