# Phase 4: Session Persistence

> Feature ID: 8 | Priority: P5 | Dependencies: none

## Background

A user closes the terminal and comes back. The conversation must survive. Currently sessions
are in-memory only -- every restart is a cold start.

## Objective

Add JSON file persistence for sessions, following Codex's simple serialization model.

## Design Choice

**Codex model**: JSON file serialization/deserialization.

Rationale:
- SQLite (OpenCode) is powerful but heavyweight for current needs
- JSON serialization is already half-built (`ConversationSession.serialize()` / `.resume()`)
- Store at `~/.agent-core/sessions/<id>.json`
- Migrate to SQLite later if query performance becomes an issue

## Feature Description

### API Surface

```typescript
// Add to ConversationSession:

async saveToDisk(dir?: string): Promise<string>;
// Writes JSON to ~/.agent-core/sessions/<id>.json, returns file path

static async loadFromDisk(sessionId: string, dir?: string): Promise<ConversationSession>;
// Reads JSON from disk, returns restored session

static async listSessions(dir?: string): Promise<{ id: string; title: string; updatedAt: number }[]>;
// Lists all saved sessions, sorted by most recent
```

### Session File Format

```json
{
  "id": "session-uuid",
  "metadata": { "title": "...", "createdAt": 1234567890, "updatedAt": 1234567890 },
  "messages": [ ... ],
  "tokenUsage": { ... }
}
```

## Acceptance Criteria

| # | Criterion | Verification |
|---|---|---|
| AC-4.1 | `saveToDisk()` writes JSON to `~/.agent-core/sessions/<id>.json` with full serialized state | Integration test: create session, save, read file, assert valid JSON |
| AC-4.2 | `loadFromDisk(id)` restores functionally identical session (messages, metadata, tokens) | Integration test: create, add messages, save, load, assert identical |
| AC-4.3 | `listSessions()` returns all saved sessions with id/title/updatedAt, sorted descending | Integration test: save 3 sessions, list, assert all 3 in order |
| AC-4.4 | Loading non-existent session ID produces clear error | Unit test: assert throws with descriptive message |
| AC-4.5 | Session directory auto-created if not exists | Integration test: delete dir, save, assert dir created |
| AC-4.6 | Saved session can be resumed and agent continues conversation | E2E test: start, send 2 messages, save, load, send 3rd, assert full history |

## Technical Approach

- Modified: `src/session.ts` (add file I/O methods)
- No new dependencies (uses Node.js `fs` and `path`)
