# Phase 7: Parallel Tool Execution

> Feature ID: 15 | Priority: P6 | Dependencies: None

## Background

When the LLM requests multiple tool calls in a single turn, the current runner
executes them sequentially using a `for...of` + `await` loop. For read-only
tools (file reads, searches, directory listings) that have no side effects and
no inter-dependencies, this adds unnecessary latency -- especially when tools
involve I/O waits (file system, network/MCP calls).

Codex solves this with an `RwLock`-based model: read-only tools acquire a shared
read lock and run concurrently; mutating tools acquire an exclusive write lock
and run serially. This ensures correctness while maximizing throughput.

## Objective

Execute independent, read-only tool calls concurrently using `Promise.all`
while preserving serial execution for tools that have side effects. Zero
behavioral change for mutating tools. Results are always collected in the
original order.

## Design Choice

**Hybrid model** inspired by Codex `parallel.rs`:

- Add `supportsParallel?: boolean` to `ToolDefinition` (default: `true`).
- If ALL tool calls in a turn target tools with `supportsParallel !== false`,
  execute them concurrently via `Promise.all`.
- If ANY tool call targets a tool with `supportsParallel === false`, fall back
  to the current serial execution (identical to existing behavior).
- Tool approval checks still run before execution (serially, before dispatch).

## Feature Description

### Type Changes

```typescript
// src/types.ts -- ToolDefinition
export interface ToolDefinition {
  // ... existing fields ...

  /**
   * Whether this tool can be executed in parallel with other parallel-safe
   * tools. Default: true (most read-only tools).
   *
   * Set to false for tools that mutate state (write_file, edit_file,
   * delete_file, execute_command, apply_patch).
   */
  supportsParallel?: boolean;
}
```

### Built-in Tool Classification

| Tool              | supportsParallel | Rationale                          |
|-------------------|------------------|------------------------------------|
| read_file         | true (default)   | Pure read                          |
| list_dir          | true (default)   | Pure read                          |
| file_exists       | true (default)   | Pure read                          |
| grep_search       | true (default)   | Pure read                          |
| search_files      | true (default)   | Pure read                          |
| write_file        | false            | Mutates filesystem                 |
| edit_file         | false            | Mutates filesystem                 |
| delete_file       | false            | Mutates filesystem                 |
| execute_command   | false            | Side effects, mutating             |
| apply_patch       | false            | Mutates filesystem                 |

### Runner Changes (src/runner.ts)

Replace the serial `for...of` loop with:

1. Check if all tool calls in the turn support parallel execution.
2. If yes: `Promise.all` over `executeToolCall()` for all calls.
3. If no: fall back to serial `for...of` (current behavior, unchanged).
4. Collect results in original order regardless of execution mode.
5. Push tool results to session and emit events in order.

### Logging

- Log whether parallel or serial mode was chosen for each turn.
- Log individual tool completion times for performance analysis.

## Acceptance Criteria

| # | Criterion | Verification |
|---|---|---|
| AC-15.1 | `ToolDefinition` has optional `supportsParallel` field, defaults to `true` | Unit test: tool without field defaults to parallel-safe |
| AC-15.2 | All read-only built-in tools omit or set `supportsParallel: true` | Code inspection |
| AC-15.3 | Mutating built-in tools set `supportsParallel: false` | Code inspection |
| AC-15.4 | When all tools in a turn are parallel-safe, they execute concurrently | Unit test: mock tools with delays, verify total time < sum of delays |
| AC-15.5 | When any tool is not parallel-safe, all tools execute serially | Unit test: mix of parallel/serial tools, verify serial execution |
| AC-15.6 | Tool results are added to session in original call order | Unit test: verify session message order matches call order |
| AC-15.7 | Existing tests pass without modification | npm test |
| AC-15.8 | Runner logs parallel vs serial mode per turn | Log inspection |

## Technical Approach

- Modified files: `src/types.ts`, `src/runner.ts`, `src/tools/fileTools.ts`,
  `src/tools/shellTools.ts`, `src/tools/patchTools.ts`
- New test cases in: `src/__tests__/runner.test.ts`
- No new dependencies
