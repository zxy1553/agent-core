# Phase 4: Session Persistence

> Feature ID: 8 | Priority: P5 | Dependencies: none

## Background

A user closes the terminal and comes back. The conversation must survive. Currently sessions
are in-memory only -- every restart is a cold start.

Reference implementations studied:
- **Gemini-CLI**: JSON file per session, full overwrite on each change, ENOSPC graceful degradation
- **Codex**: JSONL append-only, date-based directory structure, session index
- **Aider**: Markdown append, human-readable, `--restore-chat-history` flag
- **OpenCode**: SQLite database, full CRUD, compaction support

## Objective

Add JSON file persistence for sessions, following Gemini-CLI's simple serialization model
with agent-core's existing `serialize()` / `resume()` infrastructure.

## Design Choice

**Gemini-CLI model**: JSON file, full overwrite per save, memory cache to skip redundant writes.

Rationale:
- SQLite (OpenCode) is powerful but heavyweight for current needs
- JSONL (Codex) is append-safe but harder to read/resume in TypeScript
- Markdown (Aider) loses structured data
- JSON serialization is already built (`ConversationSession.serialize()` / `.resume()`)
- Store at `~/.agent-core/sessions/<id>.json`

## Feature Description

### API Surface

```typescript
// Add to ConversationSession (instance methods):

async saveToDisk(dir?: string): Promise<string>;
// Writes JSON to dir/<id>.json (default: ~/.agent-core/sessions/)
// Returns the file path written
// Uses cache to skip write when content unchanged
// Gracefully degrades on ENOSPC (logs warning, returns empty string)

// Add to ConversationSession (static methods):

static async loadFromDisk(sessionId: string, dir?: string): Promise<ConversationSession>;
// Reads JSON from disk, returns restored session via resume()
// Throws descriptive error if file not found or corrupted

static async listSessions(dir?: string): Promise<SessionListItem[]>;
// Lists all saved sessions sorted by updatedAt descending
// Returns id, model, messageCount, updatedAt for each

static getSessionsDir(): string;
// Returns the default sessions directory path (~/.agent-core/sessions/)
```

### Types

```typescript
interface SessionListItem {
  id: string;
  model?: string;
  messageCount: number;
  turnCount: number;
  updatedAt: number;   // epoch ms
  createdAt: number;   // epoch ms
  filePath: string;
}
```

### Session File Format

Uses the existing `SessionSnapshot` interface with an added `updatedAt` field:

```json
{
  "version": 1,
  "id": "session_1234567890_1",
  "createdAt": 1234567890000,
  "updatedAt": 1234567890000,
  "messages": [ ... ],
  "tokenUsage": { "inputTokens": 0, "outputTokens": 0, "totalTokens": 0 },
  "turnCount": 3,
  "config": { "model": "gpt-4" },
  "metadata": {}
}
```

### CLI Integration (chat.ts)

- **Auto-save**: After each successful `runAgent` call, call `session.saveToDisk()`
- **`--resume <id>`**: CLI flag to resume a specific session on startup
- **`--resume-last`**: CLI flag to resume the most recent session
- **`/sessions`**: Slash command to list saved sessions
- **`/resume <id>`**: Slash command to switch to a different session mid-conversation
- **ENOSPC handling**: If disk write fails with ENOSPC, log a warning and continue
  the conversation without persistence (following Gemini-CLI pattern)

### Write Optimization

- Cache the last serialized JSON string in memory
- Compare before writing; skip if unchanged (Gemini-CLI pattern)
- Only write after at least 1 message exists (no empty session files)

## Acceptance Criteria

| # | Criterion | Verification |
|---|---|---|
| AC-8.1 | `saveToDisk()` writes JSON to `~/.agent-core/sessions/<id>.json` | Test: create session, save, read file, assert valid JSON matching snapshot |
| AC-8.2 | `loadFromDisk(id)` restores identical session (messages, metadata, tokens) | Test: create, add messages, save, load, assert all fields match |
| AC-8.3 | `listSessions()` returns all saved sessions sorted by updatedAt desc | Test: save 3 sessions, list, assert all 3 in correct order |
| AC-8.4 | Loading non-existent session ID throws clear error | Test: assert throws with descriptive message |
| AC-8.5 | Session directory auto-created if not exists | Test: delete dir, save, assert dir created and file written |
| AC-8.6 | Cache optimization skips write when content unchanged | Test: save twice without changes, assert file mtime unchanged |
| AC-8.7 | ENOSPC error degrades gracefully (no throw) | Test: mock fs.writeFileSync to throw ENOSPC, assert no exception |
| AC-8.8 | chat.ts auto-saves after each successful turn | Integration: verify saveToDisk called after runAgent |
| AC-8.9 | `--resume` / `--resume-last` flags restore session on startup | Manual verification |

## Technical Approach

- Modified: `src/session.ts` (add persistence methods + SessionListItem type)
- Modified: `src/chat.ts` (auto-save, CLI flags, /sessions command)
- New: `src/__tests__/session-persistence.test.ts`
- No new dependencies (uses Node.js `fs` and `path`, `os.homedir()`)
