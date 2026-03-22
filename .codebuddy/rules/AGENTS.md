---
# Please note: Do not modify the header of this document. If modified, CodeBuddy (Internal Edition) will apply the default logic settings.
type: always
---
# agent-core Development Protocol

> You should always reference the implementation of codex, gemini cli, opencode, and aider in workspace to design and build this agent-core project.

> **PowerShell**: Do NOT chain with `&&` or `||`. Execute one command at a time.

---

## Key Directories

- `src/` -- Source code
- `src/__tests__/*.test.ts` -- Unit tests
- `src/__tests__/e2e/*.test.ts` -- E2E tests (PTY-based, require `--forceExit`)
- `docs/specs/*.md` -- Requirements & specifications
- `docs/knowledge/*.md` -- Knowledge base & best practices
- `logs/` -- Runtime logs (gitignored)

---

## Development Workflow (5 Phases, TDD)

### Phase 0 -- Context Recovery (user-triggered via `/init` command)
- The agent does NOT automatically run context recovery on session start.
- The user triggers Phase 0 by running the `/init` command when they want to restore context.
- See `.codebuddy/commands/init.md` for the full recovery procedure.

### Phase 1 -- Requirement Understanding
- Listen to user requirement; ask for details if unclear.
- Register task in `feature_list.json` with unique ID (`passes: false`).

### Phase 2 -- Requirement Document (before any code)
- Create `docs/specs/<feature-id>.md` with: Background, Objective, Feature Description, Acceptance Criteria, Technical Approach.
- Set `requirements_doc` in `feature_list.json`.
- Commit: `docs(<id>): add requirements for <title>`.

### Phase 3 -- TDD Implementation
- Red -> Green -> Refactor.
- Run `npm run test:unit` + `npm run lint` after changes.
- After unit tests pass, run `npm run test:e2e` to execute end-to-end PTY tests.
- Both unit and E2E tests must pass before proceeding to Phase 4.
- Use `VERBOSE=true` for debugging E2E failures; use `KEEP_OUTPUT=true` to preserve temp dirs.

### Phase 4 -- Commit (separated)
- **Implementation commit**: `git add src/...` -> `git commit` (source + tests only).
- **Status commit**: `git add .codebuddy/... docs/...` -> `git commit` (feature_list, progress, docs).
- Update `feature_list.json` (`passes: true`), append to `progress.md`.
- **Format**: `<type>(<feature-id>): <description>` -- e.g. `feat(3): implement structured logger`.
- **Forbidden**: Never mix `src/` and `.codebuddy/` files in one commit.

### Phase 5 -- Bug Fix
- Reference original feature ID: `fix(<original-id>): <description>`.
- If regression, set `passes: false`; re-run Phase 3-4.

---

## Coding Standards

- **Language**: TypeScript strict mode. Avoid `any`.
- **Logging**: Use `src/logger.ts` (structured logger). Never use raw `console.log` in src/ code.
- **No Emoji** in output, code, or commits.
- **Lint**: Run `npm run lint` before committing.

---

## Project Management Files

- **`feature_list.json`**: `{id, title, dependencies, passes, priority, requirements_doc}` -- `passes: true` only when tests pass.
- **`progress.md`**: `[YYYY-MM-DD HH:MM] Task ID: <id> - <title> - Status: <status>` -- append after each task.
- **`state.json`**: Runtime state tracking (last test result, warnings, edited files).

---

## Logging Convention

All log output goes through the structured logger (`src/logger.ts`):
- **DEBUG**: Detailed internal state, request/response payloads.
- **INFO**: Key lifecycle events (agent init, turn start/end, tool calls).
- **WARN**: Recoverable issues (retries, fallbacks).
- **ERROR**: Failures that stop execution.

Log files are written to `logs/` directory with daily rotation. Set `LOG_LEVEL` env var to control verbosity (default: `info`, use `debug` during development).

---

## Quick Reference

| What | Where |
|------|-------|
| Source code | `src/` |
| Tests (unit) | `src/__tests__/` |
| Tests (e2e) | `src/__tests__/e2e/` |
| Feature tracking | `.codebuddy/feature_list.json` |
| Progress log | `.codebuddy/progress.md` |
| Requirement docs | `docs/specs/` |
| Knowledge base | `docs/knowledge/` |
| Runtime logs | `logs/` |
| Environment config | `.env` (from `.env.example`) |
| Design document | `DESIGN.md` |
| TODO roadmap | `TODO.md` |
