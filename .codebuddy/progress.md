# agent-core Development Progress

## Log

[2026-04-08 00:00] Task ID: 73 - Context Runtime Hardening (Task 4: DefaultCompactionPolicy.execute()) - Status: DONE
  - Implemented two-stage compaction: prune first, LLM summarize if insufficient
  - Added getMessages(), replaceMessages(), buildCompactPrompt() public wrappers to session.ts
  - Made STRUCTURED_SUMMARY_TEMPLATE public static
  - Graceful degradation on summarization failure (prune-only with warning)
  - 4 new tests: prune-only, hybrid, error fallback, skip on few messages

[2026-03-30 21:19] Task ID: 17 - Repository Map (Phase A) - Status: DONE
  - Tree-sitter WASM parsing (TypeScript/TSX/JavaScript) via web-tree-sitter
  - Merkle tree incremental index (Cursor-inspired content-hash change detection)
  - Dependency graph + PageRank ranking with personalization
  - Token-budgeted renderer (2048 default)
  - Tag cache with content-hash validation
  - Prompt injection as <repository_map> section (priority 15)
  - Runner integration (first turn generation)
  - Config schema (repoMap section in agent-core.json)
  - 81 tests (3 suites), 0 failures
  - E2E verified: 172 files scanned, 1390 definitions, 2029 tokens, 1471ms
  - Follow-up: Phase B (multi-language), Phase C (session-level refresh)

[2026-03-30 16:30] Task ID: 67 - Mid-Run Dynamic Tool Injection - Status: DONE
  - Phase A: Mid-Run Tool Injection (core fix)
    - Changed `const llmTools` to `let llmTools` in runner.ts
    - createToolDiscoveryTool callback now ACTUALLY injects tools into effectiveTools and rebuilds llmTools
    - Injected tools are functional and available in the next LLM turn
    - API limit (128 tools) enforced: overflow is dropped with warning
    - request_tools response now includes `available_next_turn: true` field
    - Added `tools_injected` event type to AgentStreamEventType for observability
    - emitEvent moved earlier in runAgent() so tool selection callbacks can use it
  - Phase B: Tool Description Compression
    - Created src/toolCompression.ts with compressToolDescription(), pruneParameterDescriptions()
    - isSelfExplanatoryParam() heuristic: prunes "The file path" from file_path param, etc.
    - Built-in tool descriptions are NEVER compressed (AC-67.12)
    - MCP/plugin tool descriptions truncated to configurable max chars (default: 200)
    - Auto-enabled when tool count > 80, configurable via toolSelector.compressDescriptions
    - >30% token reduction verified for 100+ tool sets (AC-67.10)
    - estimateToolTokens() / estimateTotalToolTokens() for token cost measurement
    - Compression applied in runner.ts after toLLMTools() and in dynamic injection callback
  - Config: added compressDescriptions to toolSelector schema in config.ts
  - Exported from index.ts barrel
  - Tests: 47 toolSelector + 18 toolCompression + 23 runner = 88 tests (all passing)
  - 0 new lint errors, 0 TypeScript compilation errors
  - Files modified: src/runner.ts, src/toolSelector.ts, src/types.ts, src/config.ts, src/index.ts
  - Files created: src/toolCompression.ts, src/__tests__/toolCompression.test.ts

[2026-03-30 15:40] Task ID: 64 - Agent Workflow Enforcement and Command Obedience - Status: DONE
  - Completed Phase C: Recovery-turn enforcement in runner.ts
    - No-tool assistant turn is now treated as candidate completion, not automatic success
    - validateWorkflowCompletion() called at completion point, injects recovery turn on violation
    - Recovery message injected as user-role message with <workflow_correction> XML tag
    - At most one recovery turn per run; if violation persists, returns success: false
    - Three violation types enforced: missing_observation, missing_plan, missing_verification
  - Completed Phase D: Verification and command-obedience hardening
    - Added validateCommandObedience() for inspect-only / no-changes enforcement
    - Two new violation types: mutation_in_inspect_only, mutation_in_no_changes
    - Added COMMAND_OBEDIENCE_POLICY to authoritative system instructions (prompt.ts)
    - Added WORKFLOW_PROTOCOL rules to authoritative system instructions (prompt.ts)
    - Enhanced intent detection: inspect-only, no-code-changes, exact-scope regexes expanded
  - Bug fixes discovered during implementation:
    - Fixed duplicate updateWorkflowStateFromTool() call in parallel execution path (runner.ts)
    - Added missing updateWorkflowStateFromTool() to serial execution path (was absent)
    - Expanded OBSERVATION_TOOLS set to include file_exists, view_image, MCP observation tools
    - Expanded MUTATION_TOOLS set to include multi_edit_file
    - Added spawn_background_task to VERIFICATION_TOOLS
  - Tests: 33 workflow tests (all passing), 23 runner tests (all passing), 35 prompt tests (all passing)
  - All Feature 64 TDD skeleton tests now pass (were previously red by design)
  - Files modified: src/workflow.ts, src/runner.ts, src/prompt.ts
  - Files modified (tests): src/__tests__/workflow.test.ts, src/__tests__/runner.test.ts

[2026-03-24 10:30] Task ID: 64 - Agent Workflow Enforcement and Command Obedience - Status: IN PROGRESS
  - Added spec: docs/specs/64.md and registered feature in .codebuddy/feature_list.json
  - Added TDD test skeletons for workflow/prompt/runner behavior (Feature 64 red phase)
  - Completed Phase A prompt-authority refactor: workflow-critical prompt content now consolidated into authoritative instructions
  - Added buildSystemPromptBundle(), buildAuthoritativeInstructions(), buildAuxiliaryContextMessages() in src/prompt.ts
  - Updated runner to pass consolidated instructions through provider-level strongest instruction channel while keeping AGENTS.md/env/tools as auxiliary context
  - Updated prompt tests for new authority model; Feature 64 enforcement tests remain red by design until later phases
  - Completed Phase B scaffolding: added src/workflow.ts with workflow classification, state model, tool-based state updates, and completion validation helpers
  - Integrated non-enforcing workflow bootstrap/state tracking into runner with debug logging
  - Tests: src/__tests__/workflow.test.ts passing (5/5)

[2026-03-23 21:30] Task ID: 49 - Token Caching / Context Caching - Status: DONE
  - Spec: docs/specs/49.md (full design with Anthropic/OpenAI API reference)
  - LLMUsage extended: added optional cacheReadTokens/cacheWriteTokens (AC-49.1)
  - LLMRequest extended: added cacheControl field with enabled/strategy (AC-49.6)
  - normalizeUsage() enhanced: parses Anthropic cache_read_input_tokens,
    cache_creation_input_tokens, OpenAI prompt_tokens_details.cached_tokens (AC-49.2/3)
  - TIMI provider: adds cache_control:{type:"ephemeral"} in auto mode (AC-49.7)
  - Venus provider: no changes needed, OpenAI auto-caches (AC-49.9)
  - Config: added caching section (enabled, strategy) to ConfigSchema (AC-49.10/11)
  - Runner: passes cacheControl from config to LLMRequest construction
  - Data flow: API response → normalizeUsage → LLMUsage → DetailedUsage → calculateCost
  - Tests: 31 passed (src/__tests__/token-caching.test.ts)
  - No regressions: 110 existing related tests still pass
  - Files modified: src/llm/types.ts, src/llm/normalizer.ts, src/llm/providers/timi.ts,
    src/config.ts, src/runner.ts

[2026-03-02 09:13] Task ID: 2 - Tool Output Truncation - Status: DONE
  - Unified truncation in runner.ts executeToolCall
  - Created src/tools/truncation.ts
  - Tests: 50 passed

[2026-03-19 17:00] Task ID: 3 - Structured Logger - Status: IN PROGRESS
  - Creating src/logger.ts with log levels, file output, child loggers
  - Setting up development infrastructure (feature_list, progress, docs, rules)

[2026-03-19 17:20] Task ID: 1 - OpenAI SDK Cleanup - Status: DONE
  - Removed @openai/agents, openai, patch-package from package.json
  - Deleted patches/ directory
  - Verified no runtime SDK references remain

[2026-03-19 17:20] Task ID: 3 - Structured Logger - Status: DONE
  - src/logger.ts fully integrated across 8 source files
  - 22 unit tests in src/__tests__/logger.test.ts (all passing)

[2026-03-19 17:20] Task ID: 4 - Expand Core Tool Set - Status: DONE
  - Created src/tools/searchTools.ts (grep_search, search_files)
  - Created src/tools/patchTools.ts (apply_patch with Codex-style format)
  - Updated src/tools/index.ts to export new tools (10 total tools)
  - 47 new tests: 22 search tool tests + 25 patch tool tests (all passing)
  - Total test count: 9 suites, 144 tests

[2026-03-19 17:20] DESIGN.md -> feature_list/specs alignment - Status: DONE
  - Registered Phase 1-6 features as task IDs 5-12
  - Created 6 spec documents under docs/specs/

[2026-03-19 20:55] Task ID: 5 - System Prompt Builder - Status: DONE
  - Created src/prompt.ts with composable prompt construction pipeline
  - Functions: buildEnvironmentContext, buildToolDescriptions, discoverProjectInstructions, assemblePromptMessages, createPromptContext
  - Codex-style multi-section injection via separate messages with XML tags
  - AGENTS.md discovery walks from CWD to git root, concatenating all found files
  - Integrated into runner.ts: prompt context injected before first LLM call on new sessions
  - Added customInstructions to RunOptions for per-run instruction overrides
  - Exported from src/index.ts barrel
  - 24 unit tests in src/__tests__/prompt.test.ts (all passing)
  - TypeScript strict: zero errors, zero lint warnings

[2026-03-20 10:38] Task ID: 15 - Parallel Tool Execution - Status: DONE
  - Added supportsParallel?: boolean field to ToolDefinition (default: true)
  - Tagged mutating tools (write_file, edit_file, delete_file, execute_command, apply_patch) with supportsParallel: false
  - Implemented hybrid parallel/serial execution in runner.ts: Promise.all for parallel-safe batches, serial fallback when any tool is non-parallel-safe
  - Results always collected in original call order regardless of execution mode
  - 5 new tests in runner.test.ts: parallel timing, serial fallback, order preservation, single-tool serial, default-to-true behavior
  - All 309 unit tests passing (16 suites), integration timeout is pre-existing
  - Design reference: Codex parallel.rs RwLock model

[2026-03-20 20:40] Task ID: 8 - Session Persistence - Status: DONE
  - Added saveToDisk(), loadFromDisk(), listSessions(), getSessionsDir() to ConversationSession
  - JSON file persistence at ~/.agent-core/sessions/<id>.json
  - Write cache optimization: skips disk write when snapshot unchanged (Gemini-CLI pattern)
  - ENOSPC graceful degradation: logs warning, continues without persistence
  - Auto-save in chat.ts after each successful runAgent call
  - Save on exit (exit/quit command)
  - CLI flags: --resume <id>, --resume-last
  - /sessions slash command to list saved sessions
  - 16 unit tests in session-persistence.test.ts (all passing)
  - Design reference: Gemini-CLI ChatRecordingService JSON overwrite + cache model

[2026-03-20 21:10] Task ID: 7 - Configuration System - Status: DONE
  - Created src/config.ts: Zod schema, loadConfig, resolveConfig/getConfig singleton, {env:VAR} substitution
  - Two-layer config merge: home dir (~/.agent-core/config.json) + CWD (./agent-core.json)
  - Priority chain: defaults < home < CWD < AGENT_CORE_* env vars < runtime overrides
  - Replaced .env/dotenv with unified JSON config + {env:VAR} token substitution
  - Integrated into client.ts: ensureClientInitialized() accepts AgentCoreConfig for provider resolution
  - Integrated into runner.ts: config-based model selection, global tool approval policy, tool exclusion, custom instructions
  - chat.ts: removed dotenv import, loads config via resolveConfig() at startup
  - dotenv moved to devDependencies only (jest.config.js, helper scripts)
  - Created agent-core.example.json template
  - 27 unit tests in config.test.ts (all passing), 17 runner tests (all passing)
  - Design reference: OpenCode JSON config + {env:} substitution model

[2026-03-20 21:45] Task ID: 20 - TodoWrite / Plan Tool - Status: DONE
  - Created src/tools/planTool.ts: update_plan tool with Zod schema validation
  - StepStatus type (pending/in_progress/completed), PlanItem and UpdatePlanArgs interfaces
  - Validation: at most one in_progress, non-empty plan, valid status values
  - Session-scoped plan store (Map keyed by session ID) with getPlan/clearPlan/clearAllPlans
  - PLANNING_GUIDELINES constant adapted from Codex system prompt for prompt injection
  - Added plan_update to AgentStreamEventType enum in types.ts
  - Integrated with prompt system: planning_guidelines XML section injected when update_plan tool is present
  - Registered in tools/index.ts (allTools) and exported from index.ts barrel
  - 25 unit tests in planTool.test.ts (all passing), 24 prompt tests (all passing)
  - Design reference: Codex plan_tool.rs PlanHandler + system prompt Planning section

[2026-03-20 21:53] Task ID: 14 - Project-Level Instructions (Max Bytes Budget) - Status: DONE
  - Enhanced discoverProjectInstructions() with optional maxBytes parameter (default: 32768 = 32 KiB)
  - Budget-based truncation: all AGENTS.md files share a single total byte budget
  - Files read in root-to-CWD order, consuming budget sequentially
  - Oversize files truncated at budget boundary with warning log
  - maxBytes=0 disables project doc loading entirely
  - Added projectDocMaxBytes to ConfigSchema in config.ts (optional, integer >= 0)
  - Integrated in runner.ts: reads projectDocMaxBytes from config and passes to discoverProjectInstructions()
  - Exported PROJECT_DOC_MAX_BYTES constant from index.ts
  - 6 new tests + 24 existing tests = 30 total prompt tests (all passing)
  - Design reference: Codex project_doc.rs read_project_docs() budget system

[2026-03-21 01:30] Task ID: 13 - Tool Permission System - Status: DONE
  - Created src/permissions.ts: PermissionRule type, Zod schema, evaluatePermission(), matchesRule()
  - Rule-based permission system with first-match-wins evaluation
  - Three decisions: allow (skip approval), deny (block + error to LLM), ask (trigger approval hook)
  - Wildcard toolName ("*") matches any tool
  - commandPrefix matching for execute_command (string or string[] for OR matching)
  - Updated config.ts: added rules array to tools schema (z.array(PermissionRuleSchema))
  - Updated runner.ts: replaced needsApproval() with rule-aware flow (evaluatePermission -> fallback)
  - Updated agent-core.example.json with rules configuration example
  - Exported from index.ts barrel
  - 35 unit tests in permissions.test.ts (all passing)
  - Design reference: Codex prefix_rule pattern + Gemini CLI PolicyEngine toolName/commandPrefix

[2026-03-21 01:49] Task ID: 6 - Context Window Management - Status: DONE
  - Added session.estimateTokens(): bytes/4 heuristic token estimation, handles string and array content parts
  - Added session.prune(keepRecentTokens): replaces old tool outputs with '[pruned]', protects recent messages and system messages
  - Added session.autoCompact(provider, options): two-stage compaction (prune first, LLM summary if still over threshold)
  - Structured summary template with 7 sections: Primary Goal, Current Instructions, Key Discoveries, Accomplished So Far, Relevant Files, Current State, Errors/Issues
  - LLM failure resilience: summarization errors caught gracefully, prune result preserved (AC-2.7)
  - System prompt protection: system messages never pruned or compacted (AC-2.6)
  - Auto-compact trigger in runner.ts agent loop: fires after each turn when estimateTokens() exceeds contextWindow * compactThreshold
  - Added pruneKeepTokens to config schema (context.pruneKeepTokens)
  - Added 'status' to AgentStreamEventType for compaction status events
  - 14 unit tests in context-management.test.ts (all passing)
  - Design reference: OpenCode two-stage compaction model

[2026-03-21 01:55] Task ID: 9 - MCP Client - Status: DONE
  - Created src/mcp/types.ts: Zod schemas (McpStdioServerSchema, McpHttpServerSchema, McpServerConfigSchema union), resolveTransportType(), tool name utilities (isMcpTool, parseMcpToolName, MCP_TOOL_SEPARATOR)
  - Created src/mcp/client.ts: McpConnectionManager class with stdio + streamable HTTP transport support
  - Parallel server initialization with error isolation (failed servers don't crash others)
  - Tool discovery via client.listTools() with serverName__toolName namespacing
  - Tool call routing: parse qualified name, resolve server, forward to MCP client.callTool()
  - Result extraction: text content concatenation, image placeholder, isError handling
  - Graceful shutdown with per-server close error isolation
  - Created src/mcp/index.ts barrel export
  - Updated src/config.ts: replaced stdio-only mcpServers schema with union schema supporting both transports
  - Updated src/runner.ts: MCP initialization, tool merging with built-in tools, try/finally shutdown guarantee
  - Updated agent-core.example.json with stdio + streamable-http + disabled server examples
  - 51 unit tests in mcpClient.test.ts (all passing)
  - Design reference: OpenCode MCP manager + Codex transport enum + Gemini CLI tool merging

[2026-03-22 15:35] Task ID: 32 - Retry / Error Recovery - Status: DONE
  - Created src/retry.ts: retryWithBackoff(), computeBackoff(), isRetryableError(), sleep(), ToolFailureTracker
  - Exponential backoff with +/-30% jitter, capped at maxDelayMs
  - RateLimitError.retryAfter override: uses server-suggested delay when available
  - AbortSignal integration: checked before each attempt, during sleep
  - onRetry callback for UI progress reporting (streaming status events, onProgress)
  - Pluggable shouldRetry predicate (defaults to LLMError.retryable)
  - ToolFailureTracker: dead-letter handling -- warns LLM after N consecutive tool failures
  - Updated runner.ts: unified retry for both streaming and non-streaming paths via retryWithBackoff()
  - Streaming path now retries on transient errors (previously no retry at all)
  - Dead-letter tracking integrated into both parallel and serial tool execution paths
  - Added retry config section to ConfigSchema in config.ts (maxAttempts, initialDelayMs, maxDelayMs)
  - Exported from index.ts barrel
  - 52 unit tests in retry.test.ts (all passing), 650 total tests passing
  - Design reference: Codex retry.rs + Gemini CLI retry.ts + OpenCode provider error handling

[2026-03-22 15:35] Task ID: 29 - Diff Tracking per Turn - Status: DONE
  - Created src/diffTracker.ts: TurnDiffTracker class with before/after file snapshots
  - SHA-256 content hashing, ZERO_HASH sentinel for non-existent files
  - snapshotBefore() / snapshotAfter() API with idempotent baseline protection
  - getDiff(): returns FileDiff[] with changeType (created/modified/deleted/unchanged)
  - getUnifiedDiff(): produces unified diff text via `diff` npm package (createTwoFilesPatch)
  - getChangedFiles(): filters to actually changed paths only
  - hasChanges() / reset() lifecycle methods
  - extractFilePaths() static helper: extracts paths from write_file/edit_file/delete_file/apply_patch args
  - Binary file detection (null byte scan) with "Binary files differ" fallback
  - Integrated into runner.ts: snapshotBefore/After wrapping tool execution, turn_diff event emission
  - Added AgentStreamEventType.turn_diff to types.ts
  - Exported TurnDiffTracker, ZERO_HASH, FileSnapshot, FileDiff from index.ts
  - Added `diff` + `@types/diff` dependencies
  - 33 unit tests in diffTracker.test.ts (all passing)
  - Design reference: Codex turn_diff_tracker.rs baseline snapshot model

[2026-03-22 15:50] Task ID: 30 - Lint-after-Edit - Status: DONE
  - Created src/lint.ts: LintRunner class, FILE_EDITING_TOOLS set, formatLintErrors()
  - LintRunner executes configurable shell command (child_process.exec) with timeout + error handling
  - FILE_EDITING_TOOLS set: write_file, edit_file, apply_patch
  - formatLintErrors() wraps output in <lint_errors> XML tags with truncation (50 lines / 4KB)
  - Added lint section to ConfigSchema in config.ts (enabled, command, cwd, timeout)
  - Added lint_error to AgentStreamEventType enum in types.ts
  - Integrated into runner.ts executeToolCall(): after file-editing tool success, runs lint if enabled
  - Lint errors appended to tool result for LLM self-correction (OpenCode pattern)
  - Graceful degradation: command not found, timeout, config not loaded -- all handled without crashing
  - Exported from index.ts barrel
  - 23 unit tests in lint.test.ts (all passing), 641 total tests passing (27 suites)
  - Design reference: Aider Linter class + OpenCode LSP diagnostics pattern

[2026-03-22 15:45] Task ID: 34 - Multi-Edit Tool - Status: DONE
  - Created src/tools/multiEditTool.ts: multi_edit_file tool with atomic rollback
  - Accepts array of {old_string, new_string, replace_all} edit operations
  - Sequential application: each edit operates on the result of the previous
  - Atomic rollback: if any edit fails, original file content is preserved
  - File creation support: empty old_string on first edit creates new file with parent dirs
  - Pure applyEditsToContent() function exported for reuse/testing
  - Registered in tools/index.ts (allTools) and exported from index.ts barrel
  - supportsParallel: false (mutating tool)
  - 20 unit tests in multiEditTool.test.ts (all passing)
  - Design reference: OpenCode multiedit tool, Codex apply_patch multi-hunk editing

[2026-03-22 15:50] Task ID: 27 - Token Counting / Usage Tracking - Status: DONE
  - Created src/usage.ts: DetailedUsage, TurnUsageRecord, UsagePricing, UsageSummary types
  - Pure functions: normalizeUsage(), sumUsage(), calculateCost(), createTurnUsageRecord(), emptyUsage()
  - DetailedUsage extends basic LLMUsage with reasoningTokens, cacheReadTokens, cacheWriteTokens
  - Cost calculation: per-million-token pricing model, reasoning tokens charged at output rate
  - Safe value clamping: NaN, Infinity, negative values all clamped to 0
  - Updated session.ts: recordDetailedUsage(), getUsageSummary(), getLastTurnUsage() methods
  - Per-turn usage records stored in session, included in serialize/resume/fork/reset
  - Updated types.ts: added 'usage' to AgentStreamEventType enum
  - Updated runner.ts: emits usage event after each turn with per-turn + cumulative data
  - Exported all types and functions from index.ts barrel
  - 24 unit tests in usage.test.ts (all passing), 641+ total tests passing
  - Design reference: OpenCode Session.getUsage() + Codex TokenUsage/TokenUsageInfo

[2026-03-22 16:55] Task ID: 31 - Web Fetch Tool - Status: DONE
  - Created src/tools/webFetchTool.ts: web_fetch tool with URL fetching and HTML-to-markdown conversion
  - Parameters: url (required), format (markdown/text/html, default markdown), timeout (optional, default 30s, max 120s)
  - HTML-to-markdown via turndown library (strips script/style/meta/link tags)
  - GitHub blob URL auto-normalization to raw.githubusercontent.com
  - Max response size: 5 MB, max content length: 100,000 chars with truncation notice
  - Cloudflare challenge retry with honest User-Agent (OpenCode pattern)
  - Browser-like User-Agent and Accept headers per format
  - requiresApproval: 'always' (network access), supportsParallel: true (read-only)
  - Registered in tools/index.ts (allTools) and exported from index.ts barrel
  - 45 unit tests in webFetchTool.test.ts (all passing), 0 lint errors
  - Design reference: OpenCode webfetch.ts (direct fetch approach)

[2026-03-22 19:30] Task ID: 35 - Structured Tool Results - Status: COMPLETE
  - Added ToolResult interface (llmContent, displayContent, error, metadata) and ToolErrorType enum (6 types) to src/types.ts
  - ToolDefinition.execute now accepts string | ToolResult (backward compatible)
  - Created src/tools/toolResult.ts with helper functions: isToolResult, normalizeToolResult, toolResult, toolError
  - Updated executeToolCall in runner.ts to normalize results and populate structuredResult field on ToolCallRecord
  - Dead-letter tracking (Feature 32) enhanced to use structured error detection alongside string-based fallback
  - Lint-after-edit (Feature 30) now uses structured error check instead of string prefix matching
  - Stream events (tool_result) now carry displayContent and errorType from structuredResult
  - Exported all new types and helpers from tools/index.ts barrel
  - Updated defineTool helper in agent.ts to accept ToolResultInput return type
  - 22 tests (17 unit + 5 integration) in toolResult.test.ts, all 711 unit tests passing, 0 lint errors
  - Design reference: Gemini CLI explicit llmContent/returnDisplay split + OpenCode auto-truncation + Codex structured content

[2026-03-22 19:50] Task ID: 51 - File Ignore (.agentignore) - Status: COMPLETE
  - Created src/ignore.ts: IgnoreManager class, checkIgnored/checkIgnoredGlobal helpers, singleton management
  - Uses `ignore` npm package for battle-tested gitignore-compatible pattern matching
  - Default patterns: 30 ignored directories + 5 file patterns (merged from opencode + agent-core sets)
  - .agentignore file support: comments, negation (!), globs (*, **, ?), directory-only (/), root-anchored (/)
  - Config integration: ignore.enabled, ignore.respectGitignore, ignore.customIgnoreFiles, ignore.extraPatterns
  - Integrated into all file tools: read_file, write_file, edit_file, delete_file, list_dir, file_exists
  - Integrated into search tools: grep_search and search_files (replaces hardcoded IGNORED_DIRS with IgnoreManager)
  - Integrated into patch tools: apply_patch checks each file operation against ignore rules
  - Integrated into multi-edit: multi_edit_file checks before reading file
  - Runner initialization: initIgnoreManager() called at runAgent() start with config-driven options
  - Singleton pattern: getIgnoreManagerSafe() returns null when not initialized (tools gracefully degrade)
  - 32 unit tests in ignore.test.ts, all 783 unit tests passing (31 suites), 0 lint errors
  - Design reference: Gemini CLI IgnoreFileParser + `ignore` npm package, Aider .aiderignore + pathspec

[2026-03-22 19:45] Task ID: 10 - Core-UI Event Protocol - Status: COMPLETE
  - Created src/events.ts: CoreEvent discriminated union (19 event types), CoreSubmission union (4 types)
  - CoreEventEmitter class: typed pub-sub with global and type-filtered subscriptions, once() promise API
  - CoreEventEnvelope: wraps events with seq, timestamp, correlationId metadata
  - createEventBridge(): factory that translates RunHooks + AgentStreamEvent into CoreEvent emissions
  - Replaced AdapterEvent with CoreEvent in adapters/base.ts, adapters/cli.ts, adapters/http.ts
  - AdapterEvent kept as deprecated type alias for backward compatibility
  - Error isolation: throwing handlers do not prevent delivery to other handlers
  - Exported all types and classes from index.ts barrel (19 event types, 4 submission types, emitter, bridge)
  - 40 unit tests in events.test.ts (all passing), 0 lint errors
  - Design reference: Codex protocol.rs SQ/EQ pattern + Gemini CLI ServerGeminiStreamEvent union + OpenCode Event emitter

[2026-03-22 20:45] Task ID: 46 - Multimodal Input (Image) - Status: COMPLETE
  - Scope: text + image only (no PDF/DOCX/video -- those are not multimodal)
  - Fixed Venus provider: extended ChatMessage to support ChatContentPart[], convertMessages now emits image_url content parts instead of discarding them
  - Fixed TIMI provider: extended TIMIInputItem to support TIMIContentPart[], convertMessages now emits input_image content parts for Responses API
  - Created src/fileMedia.ts: isImageFile, getMimeType, fileToDataUrl, fileToImageContentPart, SUPPORTED_IMAGE_EXTENSIONS (no external dependencies)
  - Created src/tools/viewImageTool.ts: view_image tool reads local image, encodes as base64 data URL, returns structured ToolResult with imageMessage metadata for runner injection
  - Extended runner input: runAgent now accepts string | LLMContentPart[], both parallel and serial execution paths inject imageMessage from view_image tool metadata
  - Registered view_image in tools/index.ts allTools array
  - 28 unit tests in multimodal.test.ts (all passing), 0 lint errors, 0 regressions
  - Design reference: Codex view_image tool + inject_response_items pattern, Chat Completions image_url content part spec, Responses API input_image content item spec

[2026-03-22 20:50] Task ID: 11 - CLI Adapter Rewrite - Status: COMPLETE
  - Complete rewrite of src/adapters/cli.ts: CoreEvent-driven REPL replacing old bare-bones readline adapter
  - CoreEventEmitter integration: adapter owns emitter, subscribes for all rendering, passes via bridge to runAgent
  - Streaming rendering: content_delta written to stdout in real-time, content_done adds newline
  - Thinking rendering: thinking_delta displayed with dim/italic visual distinction prefix
  - Tool progress: tool_call_start shows "running..." with args summary, tool_call_done shows duration
  - Tool approval UI: renders tool name + args, prompts y/n for user decision
  - 7 slash commands: /help, /new, /resume [id], /model, /compact, /sessions, /exit
  - Ctrl+C handling: single press during active run interrupts via AbortController, double press at idle exits
  - Plan update rendering: shows [x]/[>]/[ ] checklist from plan_update events
  - Usage rendering: shows token count and cost from usage events
  - Turn diff rendering: lists changed files from turn_diff events
  - Error routing: error + run_error events to stderr, lint_error events to stderr
  - Compaction events: compaction_start/compaction_done rendered with token counts
  - Session integration: auto-save after each turn, /new resets session, /resume loads from disk
  - Testable via injectable writer interfaces (stdout/stderr) -- no real TTY needed
  - No external TUI dependencies -- raw readline + ANSI escape codes only
  - Created docs/specs/11.md requirements document
  - 35 unit tests in cli-adapter.test.ts (all passing), 0 lint errors, 909 total tests passing
  - Design reference: Codex debug-client REPL + Gemini CLI streaming render + OpenCode slash commands

[2026-03-22 20:49] Task ID: 42 - Web Search Grounding - Status: DONE
  - Provider-agnostic SearchProvider interface (name, search()) exported for extensibility
  - TavilySearchProvider: POST https://api.tavily.com/search with api_key in body
  - resolveSearchProvider() factory reads SEARCH_PROVIDER env var (default: tavily)
  - performSearch() core logic: query validation, provider resolution, max_results clamping (1-10), error handling
  - formatSearchResponse() output: numbered results with title/URL/snippet, optional answer summary, metadata footer
  - web_search tool registered in allTools with requiresApproval='always', supportsParallel=true
  - Parameters: query (required), max_results (1-10), search_depth (basic/advanced), topic (general/news)
  - Error handling: missing API key, rate limit (429), unauthorized (401), server error, network failure, empty query
  - Environment config: SEARCH_PROVIDER, TAVILY_API_KEY, SEARXNG_URL (future) in .env.example
  - Created docs/specs/42.md requirements document
  - 40 unit tests in webSearchTool.test.ts (all passing), 0 lint errors, 909 total tests passing

[2026-03-22 20:52] Task ID: 54 - E2E Test Infrastructure (TestRig + InteractiveRun) - Status: DONE
  - Created src/test-utils/test-rig.ts: InteractiveRun class (PTY wrapper) + TestRig class (test lifecycle)
  - InteractiveRun: type(), sendKeys(), sendText(), sendLine(), expectText(), expectExit(), kill(), clearOutput()
  - TestRig: setup(), createFile(), readFile(), fileExists(), runInteractive(), runCommand(), run(), cleanup()
  - Built-in stripAnsi() function (ANSI escape code removal, avoids ESM-only strip-ansi dependency)
  - Built-in poll() utility for polling-based assertions with configurable timeout and interval
  - Uses @lydell/node-pty@1.1.0 for cross-platform PTY allocation (same as Gemini CLI)
  - Temp directory isolation per test with auto-cleanup (respects KEEP_OUTPUT env var)
  - Auto-writes agent-core.json config to temp dir with configurable overrides
  - Added e2e project to jest.config.js (matches __tests__/e2e/**/*.test.ts, 120s timeout)
  - Added test:e2e script to package.json (jest --selectProjects e2e --forceExit)
  - Created src/__tests__/e2e/agent-session.test.ts: placeholder E2E test demonstrating usage pattern
  - Barrel export from src/test-utils/index.ts
  - 27 unit tests in test-rig.test.ts (all passing), 0 lint errors
  - Design reference: Gemini CLI packages/test-utils/src/test-rig.ts InteractiveRun/TestRig pattern

[2026-03-22 21:03] Task ID: 55 - File Format & Modality Classification - Status: REGISTERED
  - Created docs/specs/55.md requirements document
  - Defines Modality type enum (text, image, audio, video, binary, document)
  - Extension-to-modality mapping table and detectModality() classifier
  - Helper functions: isTextFile, isBinaryFile, isDocumentFile, canInjectDirectly
  - Depends on Feature 46 (Multimodal Input)

[2026-03-22 21:09] Task ID: 16 - Custom Prompts / Skills - Status: DONE

[2026-03-22 21:25] Task ID: 12 - HTTP/SSE Adapter Upgrade - Status: DONE
  - Complete rewrite of src/adapters/http.ts: CoreEvent-driven HTTP server with SSE streaming
  - CoreEventEmitter integration: adapter owns emitter, subscribes for SSE broadcast
  - GET /events: SSE stream with Content-Type text/event-stream, CoreEventEnvelope as JSON data lines
  - POST /message: accepts user message, returns requestId, runs agent in background
  - POST /approval: resolves pending tool approval via promise pattern
  - POST /interrupt: aborts current run via AbortController
  - GET /session and POST /session/new: session info and reset
  - Last-Event-ID reconnection: circular event buffer (default 256), replays missed events
  - Multiple SSE clients: Set-based client tracking, broadcast to all, disconnect cleanup
  - CORS headers on all responses, OPTIONS preflight handling
  - No external framework dependency -- Node.js built-in http module only
  - Created docs/specs/12.md requirements document
  - 18 unit tests in http-adapter.test.ts (all passing), 0 lint errors
  - Design reference: Codex SSE responses + Gemini CLI streaming JSON + OpenCode HTTP API
  - New module: src/skills.ts -- skill data model, YAML frontmatter parsing, directory discovery, prompt rendering
  - SKILL.md format with YAML frontmatter (name + description) and markdown body
  - Discovery tiers: extra dirs (config) < user (~/.agent-core/skills/) < project (.agent-core/skills/)
  - Higher-precedence skills override lower-precedence by name
  - Rendered as <available_skills> XML section in system prompt (priority 28)
  - Integration: prompt.ts (PromptContext.skills field + section injection), runner.ts (discovery call), config.ts (skills.enabled + skills.directories)
  - Added js-yaml dependency for robust YAML frontmatter parsing with simple fallback
  - 35 unit tests in skills.test.ts (all passing), 971 total tests passing, 0 lint errors
  - Reference: Codex skills/loader.rs + render.rs, Gemini CLI skillLoader.ts + skillManager.ts + snippets.ts

[2026-03-22 21:21] Task ID: 47 - Collaboration Modes - Status: DONE
  - Three built-in modes: Plan (read-only), Code (standard, default), Execute (full-auto)
  - Dual enforcement: system prompt injection (soft) + permission rule overlay (hard)
  - Plan mode: denies all mutating tools (write_file, edit_file, etc.) via permission overrides, allows read-only tools
  - Execute mode: allows all tools via wildcard override, assumptions-first autonomous execution
  - Code mode: no overrides, falls through to user config rules (backward compatible)
  - New module: src/modes.ts -- CollaborationMode types, 3 presets, getMode(), getModePermissionRules()
  - Integration: prompt.ts (modeInstructions field + <collaboration_mode> XML section at priority 5)
  - Integration: runner.ts (mode resolution from RunOptions > config > default, permission prepend)
  - Integration: config.ts (mode field in schema, AGENT_CORE_MODE env var override)
  - Integration: types.ts (mode field in RunOptions)
  - Created docs/specs/47.md requirements document
  - 49 unit tests in modes.test.ts (all passing), 150 relevant tests passing, 0 lint errors
  - Reference: Codex CollaborationMode + plan.md/execute.md, Gemini CLI plan.toml + ApprovalMode

[2026-03-22 21:25] Task ID: 12 - HTTP/SSE Adapter Upgrade - Status: DONE
  - Complete rewrite of src/adapters/http.ts: CoreEvent-driven HTTP server with SSE streaming
  - CoreEventEmitter integration: adapter owns emitter, subscribes for SSE broadcast
  - GET /events: SSE stream with CoreEventEnvelope as JSON data lines
  - POST /message: accepts user message, returns requestId, runs agent in background
  - POST /approval: resolves pending tool approval via promise pattern
  - POST /interrupt: aborts current run via AbortController
  - GET /session and POST /session/new: session info and reset
  - Last-Event-ID reconnection: circular event buffer (default 256)
  - Multiple SSE clients: Set-based tracking, broadcast to all, disconnect cleanup
  - CORS headers on all responses, OPTIONS preflight handling
  - No external framework dependency -- Node.js built-in http module only
  - 18 unit tests in http-adapter.test.ts (all passing), 0 lint errors

[2026-03-22 21:35] Task ID: 44 - Headless / Non-Interactive Mode - Status: DONE
  - New module: src/headless.ts -- pure-logic headless runner (no process.exit, fully testable)
  - parseHeadlessArgs(): CLI flag parser for --prompt/-p, --output-format/-o, --model/-m, --yolo/-y
  - runHeadless(): executes single prompt with auto-approval, returns structured HeadlessResult
  - Three output formats: text (plain response), json (structured with usage/toolCalls), stream-json (JSONL events)
  - Auto-approval: all tools auto-approved in headless mode (hooks.onToolApproval always returns approved)
  - Exit codes: 0 = success, 1 = agent error
  - Stdin piping support: combinePromptAndStdin() and readStdin() utilities
  - CoreEventEmitter integration for stream-json format event broadcasting
  - Usage tracking integration via session.getUsageSummary()
  - 28 unit tests in headless.test.ts (all passing), 1066 total tests, 0 lint errors
  - Reference: Gemini CLI nonInteractiveCli.ts + headless.md, Codex `codex exec PROMPT`

[2026-03-22 23:21] Task ID: 43 - Hooks / Lifecycle Events - Status: DONE
  - Created docs/specs/43.md with full specification
  - RunHooks interface: onBeforeTurn, onAfterTurn, onBeforeToolExec, onAfterToolExec, onToolApproval, onRunComplete
  - createEventBridge() in src/events.ts bridges hooks to CoreEventEmitter
  - Updated feature_list.json: passes=true, requirements_doc, test_files
  - Reference: Gemini CLI hook system, OpenCode plugin event system

[2026-03-22 23:21] Misc - Terminal Issue Resolved - Status: DONE
  - Removed PowerShell chaining restriction from AGENTS.md
  - PowerShell 7+ now supports `&&` and `||` operators natively
  - Rule "> **PowerShell**: Do NOT chain with `&&` or `||`. Execute one command at a time." removed

[2026-03-22 23:26] Task ID: 53 - Formatter Integration - Status: REGISTERED
  - Created docs/specs/53.md requirements document
  - Auto-run code formatter after file edits, before lint check
  - Built-in formatters: prettier, biome, ruff, gofmt, rustfmt, shfmt, dart, clang-format
  - Configurable formatter commands per file extension
  - Depends on Task 30 (Lint-after-Edit) - already completed

[2026-03-22 23:35] Task ID: 53 - Formatter Integration - Status: COMPLETED
  - Implemented src/formatter.ts with FormatterRunner class
  - 9 built-in formatters with auto-detection via config files and dependencies
  - Custom formatter support via config.formatter.custom
  - Integrated into runner.ts before lint check (Feature 30)
  - Added format_done event type to AgentStreamEventType
  - Added formatter config section to ConfigSchema
  - Unit tests: 20 passed

[2026-03-22 23:30] Task ID: 45 - Custom Commands - Status: DONE
  - New module: src/commands.ts -- command discovery, parsing, and rendering
  - CommandDefinition interface: name, description, prompt, model, autoExecute, sourcePath
  - JSON frontmatter parsing in Markdown files (--- delimited)
  - Discovery tiers: user (~/.agent-core/commands/) < project (.agent-core/commands/)
  - Project commands override user commands by name
  - Template placeholders: $ARGUMENTS, $CWD, $DATE, $USER
  - renderCommandPrompt(): replaces placeholders, appends args if no $ARGUMENTS placeholder
  - getAvailablePlaceholders(): returns list of supported placeholders
  - Integration: cli.ts loads commands at startup, merges with built-in slash commands
  - Name validation: lowercase letters, numbers, hyphens only
  - Graceful error handling: invalid JSON frontmatter returns null, read errors return null
  - 19 unit tests in commands.test.ts (all passing), 0 lint errors
  - Reference: OpenCode .opencode/commands/*.md, Gemini CLI custom commands via extensions

[2026-03-22 23:35] Task ID: 55 - File Format & Modality Classification - Status: DONE
  - Extended src/fileMedia.ts with Modality type enum (text, image, audio, video, binary, document)
  - EXTENSION_MODALITY_MAP: 100+ extensions mapped to modalities
  - KNOWN_TEXT_FILENAMES: extensionless files (Makefile, Dockerfile, LICENSE, README, etc.)
  - detectModality(): core classifier with dotfile support (.gitignore, .env, .editorconfig)
  - Helper functions: isTextFile, isBinaryFile, isDocumentFile, isAudioFile, isVideoFile, canInjectDirectly
  - canInjectDirectly(): returns true for text and image (LLM-native modalities)
  - Backward compatible: existing isImageFile(), SUPPORTED_IMAGE_EXTENSIONS unchanged
  - 89 unit tests in modality.test.ts (all passing), 0 lint errors
  - Reference: Codex modality classification, Gemini CLI file type detection

[2026-03-22 23:40] Task ID: 52 - Session Sharing / Export - Status: DONE
  - New module: src/export.ts -- session export in JSON and Markdown formats
  - exportSessionJSON(): produces structured JSON with session metadata, usage, messages, tool call summary
  - exportSessionMarkdown(): produces human-readable transcript with role headers, tool details, usage summary
  - MarkdownExportOptions: includeToolDetails, includeThinking, maxToolOutputLength, includeUsage
  - writeExportFile(): writes content to file with correct extension (.json/.md)
  - generateExportFilename(): creates default filename from session ID prefix
  - Tool call summary extraction: counts per tool, sorted by frequency
  - Integration: /export slash command in cli.ts with format and filename arguments
  - Usage: /export [json|md] [filename] -- exports to current working directory
  - Empty session handling: informative message, no file created
  - Created docs/specs/52.md requirements document
  - 20 unit tests in export.test.ts (all passing), 0 lint errors
  - Reference: OpenCode export.ts + transcript.ts

[2026-03-22 23:35] Task ID: 50 - Model Fallback - Status: DONE
  - New module: src/fallback/ -- model availability tracking and fallback handling
  - types.ts: ModelHealthStatus, HealthState, FallbackConfig, ModelFallbackEvent
  - modelAvailabilityService.ts: singleton service tracking model health states
    - Health states: healthy, terminal (quota), sticky_retry (network)
    - selectFirstAvailable(): skips unavailable models, returns skipped list
    - Turn-scoped reset for sticky_retry, full reset for terminal states
  - fallbackHandler.ts: FallbackHandler class with error classification
    - shouldTriggerFallback(): classifies errors (rate_limit, network, capacity)
    - handleError(): returns next available model or sticky retry
    - Event emission for user notification
  - Integration in runner.ts:
    - FallbackHandler and ModelAvailabilityService initialization
    - Error handling around provider.call() with fallback logic
    - model_fallback event emission via emit()
  - Config schema update: fallback.enabled, fallback.chain, fallback.notifyUser
  - AgentStreamEventType: added model_fallback event type
  - 36 unit tests in fallback.test.ts (all passing)
  - Reference: Gemini CLI fallback handler, OpenCode provider fallback

[2026-03-22 23:42] Task ID: 38 - Agent Definitions (Declarative) - Status: DONE
  - New module: src/agents.ts -- declarative agent definition system
  - AgentDefinition interface: name, description, model, temperature, systemPrompt, tools, maxTurns, timeoutMinutes, mode, sourcePath
  - AGENT_NAME_REGEX: validates agent names (lowercase letters, numbers, hyphens, underscores)
  - parseAgentMarkdown(): parses YAML frontmatter + markdown body from agent files
  - loadAgentsFromDirectory(): loads all agent definitions from a directory
  - loadAllAgents(): merges agents from multiple locations with priority (user < project < config)
  - getAgent(): retrieves a specific agent by name
  - applyAgentConfig(): applies agent config overrides to base settings (model, temperature, tools, etc.)
  - AgentLoadError: custom error class for agent loading failures
  - Zod schema validation for agent definitions
  - 33 unit tests in agents.test.ts (all passing), 0 lint errors
  - Reference: OpenCode agent config + Gemini CLI agents/*.md format

[2026-03-22 23:55] Task ID: 37 - Checkpointing - Status: DONE
  - New module: src/checkpoint.ts -- CheckpointManager class for session+file snapshots
  - Types: Checkpoint, FileCheckpoint, CheckpointCreateOptions, CheckpointRestoreResult, CheckpointManagerOptions
  - create(): captures file content (UTF-8 or base64 for binary) + session state before tool execution
  - list(): returns checkpoints sorted most-recent-first from disk
  - restore(): writes files back to checkpoint state, returns saved session snapshot
  - delete() / clear(): remove individual or all checkpoints
  - Automatic pruning when maxCheckpoints exceeded (oldest removed)
  - Binary file support (null-byte heuristic detection, base64 storage/restore)
  - Graceful degradation: checkpoint creation errors do not block tool execution (AC-37.17)
  - Descriptive error reporting for corrupt/missing checkpoints (AC-37.18)
  - Storage: ~/.agent-core/checkpoints/<sessionId>/<checkpointId>.json
  - Runner integration: auto-creates checkpoint before file-modifying tools when enabled
  - Config: checkpointing.enabled (boolean, default: false), checkpointing.maxCheckpoints (number, default: 50)
  - Events: CheckpointCreatedEvent, CheckpointRestoredEvent added to CoreEvent union
  - Exported from index.ts: CheckpointManager + all types
  - 23 unit tests in checkpoint.test.ts (all passing), 0 lint errors
  - Reference: Gemini CLI checkpointUtils.ts + restore.ts + gitService.ts

[2026-03-22 23:58] Task ID: 48 - Plugin / Extension System - Status: DONE
  - New module: src/plugins/ -- complete plugin system with manifest and code-based plugins
  - types.ts: PluginManifest, PluginInstance, PluginHooks, PluginContext, AggregatedPluginResults
  - loader.ts: parseManifest(), loadPluginFromPath(), discoverPluginsFromDir(), loadPlugins()
  - aggregator.ts: mergeRunHooks(), aggregatePlugins(), aggregatePluginSkillDirs(), resolvePluginEnv()
  - Manifest-based plugins: agent-plugin.json with name, version, tools, mcpServers, skills, contextFiles, env, excludeTools
  - Code-based plugins: default export function receiving PluginContext, returning PluginHooks
  - 5-tier discovery priority: builtin < global < project < config < user
  - Plugin path substitution: $PLUGIN_DIR resolved at load time
  - Runner integration: plugin loading after MCP init, tool/MCP/skill/context merging
  - Config: plugins.enabled, plugins.directories, plugins.plugins (explicit list)
  - Exported from index.ts: all plugin types and functions
  - 35 unit tests in plugins.test.ts (all passing), 0 lint errors
  - Reference: OpenCode plugin.ts + pluginLoader.ts, Gemini CLI gemini-extension.json

[2026-03-23 10:30] Task ID: 21 - Task System - Status: DONE
  - New module: src/task.ts -- task scheduling and lifecycle management
  - TaskState enum: pending, running, completed, failed, aborted, aborting
  - TaskKind enum: Regular, Compact (for future context compaction tasks)
  - SessionTask interface: kind + run() + optional abort()
  - TaskContext: taskId, session reference, event emitter
  - MutableRunningTask class: internal state + done promise resolver
  - RunningTask interface: public read-only view (cached for identity equality)
  - TaskManager: spawn(), abort(), abortAll(), wait(), getActive(), get(), listAll()
  - Lifecycle events: task_spawned, task_running, task_completed, task_failed, task_aborted
  - Graceful abort: signal first, grace period, then task.abort() callback
  - Static _readState() helper to bypass TS control-flow narrowing across await boundaries
  - CLI adapter integration: _runTurn wraps agent call as SessionTask via TaskManager.spawn()
  - CLI handleInterrupt uses taskManager.abortAll() for Ctrl+C abort
  - Exported from index.ts: TaskManager, TaskKind, and all related types
  - 33 unit tests in task.test.ts (all passing), 0 new lint errors
  - Reference: Codex tasks/mod.rs SessionTask trait, RunningTask, ActiveTurn

[2026-03-23 10:32] Task ID: 39 - Telemetry / Observability - Status: DONE
  - New module: src/telemetry/ -- OpenTelemetry-based observability system
  - config.ts: TelemetryConfig Zod schema, SessionAttributes type
  - metrics.ts: MetricsCollector class with counter/histogram metric collection
  - manager.ts: TelemetryManager class -- central manager for traces and metrics
    - initialize(): production setup with OTLP exporter and batch span processor
    - initializeForTest(): test setup with InMemorySpanExporter and SimpleSpanProcessor
    - startSessionSpan(): root span for conversation sessions
    - startTurnSpan(): child span with explicit parent for agent turns
    - startLLMSpan(): GenAI semantic convention span for LLM requests
    - startToolSpan(): child span for tool call execution
    - withActiveSpan() / startChildSpan(): context-based parent-child span creation
    - recordTokenUsage() / recordToolCall(): metric recording delegates to MetricsCollector
    - shutdown(): clean provider shutdown with global trace state cleanup (trace.disable())
  - index.ts: barrel export for TelemetryManager, getTelemetry(), initTelemetry(), types
  - No-op span pattern: disabled telemetry returns safe no-op spans (no crashes, no data)
  - GenAI semantic conventions: gen_ai.system, gen_ai.operation.name, gen_ai.request.model, gen_ai.usage.*
  - Explicit parent context via trace.setSpan() for reliable parent-child relationships
  - Dependencies: @opentelemetry/api, @opentelemetry/sdk-trace-node, @opentelemetry/sdk-metrics,
    @opentelemetry/exporter-trace-otlp-http, @opentelemetry/resources, @opentelemetry/semantic-conventions,
    @opentelemetry/context-async-hooks
  - 7 unit tests in telemetry.test.ts (all passing): session span, turn span, llm span, tool span,
    token metrics, tool call metrics, disabled telemetry
  - Build: 0 TypeScript errors, 0 lint errors in telemetry module
  - Reference: Codex codex_otel, Gemini CLI telemetry, OpenCode telemetry

[2026-03-23 10:32] Task ID: 56 - Modality Integration - Status: DONE
  - Created src/modalityValidation.ts: ModelCapabilities interface, validateModality(), filterUnsupportedParts()
  - Updated viewImageTool.ts: replaced isImageFile() with detectModality() for modality-based validation
  - Updated fileTools.ts read_file: added binary file warning via isBinaryFile()
  - Added BUILTIN_MODEL_CAPABILITIES registry and getModelCapabilities() to client.ts
  - Integrated filterUnsupportedParts() into runner.ts request preparation
  - Model capabilities defined for all registered models (GPT, Claude, Gemini, Kimi, GLM)
  - Error messages include model name and supported modalities list
  - Unknown models get conservative defaults (text + image)
  - 40 tests in modality-validation.test.ts covering all 7 acceptance criteria
  - Updated multimodal.test.ts to match new error message format
  - Reference: opencode unsupportedParts(), gemini-cli processSingleFileContent()

[2026-03-23 10:35] Task ID: 37 - Checkpointing (Shadow Git Upgrade) - Status: DONE
  - Upgraded checkpoint.ts from pure file-content storage to shadow Git repository
  - New ShadowGitService class: manages shadow .git directory separate from user's repo
  - Uses GIT_DIR + GIT_WORK_TREE environment variables for isolation
  - createSnapshot(): git add . + git commit (incremental, compressed by Git)
  - restoreFromSnapshot(): git reset <hash> + git checkout <hash> -- . + git clean -fd
  - Handles all restore cases: modified files, deleted files, added files
  - Syncs user's .gitignore to shadow repo for consistent exclusions
  - Minimal gitconfig: no gpgsign, no hooks, autocrlf=false, longpaths=true
  - Checkpoint metadata (JSON) no longer stores file content -- only commit hash
  - 32 tests (11 ShadowGitService + 21 CheckpointManager), all passing
  - 0 lint errors, 0 TS compilation errors
  - Reference: Gemini CLI gitService.ts, OpenCode snapshot/index.ts

[2026-03-23 11:38] Task ID: 39 - Telemetry Hooks Integration (Runner Integration) - Status: DONE
  - New file: src/telemetry/hooks.ts -- createTelemetryHooks() factory
    - TelemetryHooksResult: returns RunHooks + getSessionSpan() + getTurnSpan() accessors
    - Session span created eagerly on hooks creation, ended on onRunComplete
    - Turn spans managed via onBeforeTurn/onAfterTurn lifecycle
    - Tool spans tracked with timestamp-keyed Map for parallel tool call support
    - Token metrics recorded in onAfterTurn, tool metrics in onAfterToolExec
    - Error detection: tool result prefix matching (Error:, Tool execution denied/skipped)
    - Dangling span cleanup in onRunComplete (turn + tool + session)
  - Updated src/telemetry/manager.ts: added recordTurnStart(), recordSessionDuration(), recordLLMLatency()
  - Updated src/telemetry/index.ts: exports createTelemetryHooks, TelemetryHookOptions, TelemetryHooksResult
  - Updated src/config.ts: added telemetry section to ConfigSchema
    (enabled, serviceName, otlpEndpoint, otlpProtocol, attributes, exportInterval)
  - Updated src/runner.ts (mixed-mode integration):
    - Config-driven telemetry initialization via initTelemetry()
    - Telemetry hooks created after session, merged with user hooks via mergeRunHooks()
    - LLM span: direct integration wrapping provider.complete()/provider.stream()
    - LLM span parenting via getTurnSpan() || getSessionSpan() accessors
    - LLM latency metric recorded after each LLM call
    - Error span handling: SpanStatusCode.ERROR on LLM failures
    - Telemetry shutdown in finally block alongside MCP shutdown
  - 5 new integration tests in telemetry.test.ts (total: 12 tests):
    - hooks: session and turn spans via lifecycle
    - hooks: tool spans via hooks
    - hooks: metrics recording via hooks
    - hooks: tool span error marking
    - hooks: LLM span with turn span as parent (runner pattern)
  - Build: 0 TypeScript errors, 0 lint errors in all modified files
  - Reference: Mixed-mode approach (hooks for turn/tool, direct for LLM)

[2026-03-23 11:40] Task ID: 57 - Modality-Aware Dispatch - Status: DONE
  - Created src/inputExpansion.ts: parseAtFileReferences(), expandAtFileReferences() for @path user input injection
  - Upgraded src/tools/fileTools.ts read_file: modality-aware dispatch via detectModality() (text/image/binary/audio/video/document routing)
  - read_file now handles images (returns imageMessage metadata like view_image), rejects binary/audio/video/document with clear error messages
  - Updated read_file description to mention automatic file type detection and multi-format support
  - Updated src/adapters/base.ts: runAgentRequest() now accepts string | LLMContentPart[]
  - Updated src/adapters/cli.ts: integrated @path expansion in _runTurn() (text inlined, images as multipart, binary warned)
  - Created src/__tests__/modality-dispatch.test.ts: 27 tests covering all acceptance criteria (AC1-AC8 + edge cases)
  - All 1452 unit tests pass, 0 regressions; E2E tests pass
  - Build: 0 TypeScript errors, 0 lint errors
  - Reference: Gemini CLI processSingleFileContent(), atFileProcessor.ts, readPathFromWorkspace()

[2026-03-23 16:30] Integration Sprint - Orphan Module Wiring - Status: DONE
  - Audited all 44+ completed features for actual integration into main flow
  - Found 3 orphan modules (developed + tested but never wired into runner/adapters)
  - Agent Definitions (Task 38): wired agents.ts into runner.ts and CLI adapter
    - runner.ts: loads agent definitions via loadAllAgents(), applies model/instructions/tool overrides
    - cli.ts: added /agents command to list available declarative agent definitions
    - types.ts: added agentDefinition field to RunOptions
    - index.ts: exported agents.ts public API
  - Checkpoint User Interface (Task 37): wired checkpoint.ts into CLI adapter
    - cli.ts: added /undo command (restore latest checkpoint) and /checkpoints (list all)
    - CheckpointManager lazy-initialized on first /undo or /checkpoints call
  - TaskManager Integration (Task 21): wired task.ts into HTTP adapter and headless mode
    - http.ts: _runAgentAsync now wraps agent call in TaskManager.spawn(), /interrupt uses TaskManager.abortAll()
    - headless.ts: runHeadless wraps agent call in TaskManager, error capture via lifecycle events
    - Fixed headless error propagation: capturedError from task_failed events preserves original error message
  - Also fixed: backgroundTask.ts unused imports (pre-existing lint error)
  - Build: 0 TypeScript errors
  - Lint: 0 errors (was 6, fixed all)
  - Tests: 1515/1519 pass (4 pre-existing failures in modality-validation.test.ts, unrelated)
  - Files modified: src/types.ts, src/runner.ts, src/adapters/cli.ts, src/adapters/http.ts, src/headless.ts, src/index.ts, src/backgroundTask.ts

[2026-03-23 16:30] Task ID: 18 - Multi-Agent / Sub-Agent - Status: DONE
  - New module: src/subAgent.ts -- sub-agent spawning, lifecycle management, and tool factory
  - SubAgentManager class: spawn(), sendInput(), waitForAgents(), close(), closeAll()
  - SubAgentInfo type: tracks state (running/completed/failed/aborted), session, abort controller, result promise
  - Four tool definitions via createSubAgentTools() factory:
    - spawn_agent: creates isolated sub-agent with scoped tools, optional agent_type and custom instructions
    - send_input: delivers follow-up messages to running sub-agents
    - wait: polls sub-agent completion with configurable timeout (1s-300s)
    - close_agent: graceful shutdown with abort signal propagation
  - Depth limiting: configurable maxDepth (default 3), spawn_agent tool auto-removed at max depth - 1
  - Concurrency limiting: configurable maxConcurrent (default 5), rejects spawn beyond limit
  - Isolated ConversationSession per sub-agent (no shared history with parent)
  - Abort propagation: parent AbortSignal listener closes all child sub-agents
  - Event emission: subagent_spawn and subagent_complete events via emit callback
  - Structured error returns: ToolResult with ToolErrorType.EXECUTION_FAILED on failures
  - Added subagent_spawn and subagent_complete to AgentStreamEventType enum in types.ts
  - Exported SubAgentManager, createSubAgentTools, constants, and all types from index.ts
  - 33 unit tests in subAgent.test.ts (all passing), 0 lint errors
  - Reference: Codex spawn_agent tool + AgentRole, Gemini CLI sub-agent tool wrapper, OpenCode Task tool + sub-session

[2026-03-23 17:10] Task ID: 18 - Multi-Agent / Sub-Agent (runner integration) - Status: DONE
  - Integrated SubAgentManager into runner.ts execution loop
  - Added enableSubAgents to RunOptions (opt-in per run)
  - Added subAgents config section to ConfigSchema (enabled, maxDepth, maxConcurrent)
  - SubAgentManager created after background task tools, tools injected into effectiveTools
  - Sub-agent cleanup (closeAll) in finally block alongside MCP/telemetry shutdown
  - Config priority: RunOptions.enableSubAgents > config.subAgents.enabled > false
  - Parent signal, model, emitEvent, runOptions forwarded to SubAgentManager
  - Zero new compilation errors, all 33 sub-agent tests + 33 config tests pass, 0 lint errors

[2026-03-28 16:20] Task ID: 65 - Bootstrap Layer -- Unified Initialization - Status: DONE
  - Created src/bootstrap.ts: single-source initialization (dotenv, config, logger, LLM client, agent)
  - bootstrap() function: 6-step deterministic pipeline
  - DEFAULT_INSTRUCTIONS constant: unified instructions for all entry points
  - createSession(), resumeSession(), resumeLastSession() helpers
  - BootstrapOptions, BootstrapResult types exported
  - Refactored chat.ts: removed 10 direct imports, replaced with bootstrap() + createSession()
  - Refactored start-server.ts: removed 7 direct imports, replaced with single bootstrap() call
  - Both entry points now thin presentation shells (CLI flags + adapter creation only)
  - Added bootstrap public API to index.ts barrel export
  - Fixes: server now has all tool categories, consistent instructions, programmatic dotenv
  - 28 unit tests in bootstrap.test.ts (all passing)

[2026-03-28 16:20] Task ID: 66 - Config Decoupling -- Explicit Parameter Passing - Status: DONE
  - Phase A: Threaded appConfig through runner.ts internal functions
    - needsApprovalFallback() now takes toolsConfig parameter (no getConfig())
    - getPermissionRules() now takes userRules parameter (no getConfig())
    - executeToolCall() takes appConfig parameter, passes to formatter/lint blocks (no getConfig())
  - Phase B: Injected config into adapters via AdapterOptions
    - Added config field to AdapterOptions interface in base.ts
    - BaseAdapter stores config in protected field
    - CLI /undo and /checkpoints use this.config instead of dynamic import getConfig()
    - HTTP GET /config uses this.config instead of require('../config').getConfig()
    - chat.ts and start-server.ts pass config to adapters
  - Phase C: Deprecated getConfig() in config.ts with JSDoc @deprecated notice
  - Tests: 138 adapter/bootstrap/config tests pass, runner 21/23 pass (2 pre-existing Feature 64 failures)
  - TypeScript: 0 compilation errors

[2026-03-23 20:45] Task ID: 22 - Background Tasks - Status: DONE
  - Created src/backgroundTask.ts: BackgroundTaskManager with concurrent task execution
  - BackgroundTaskManager: spawn, list, get, abort, abortAll, waitForCompletion, clearTerminated
  - Auto-Notification Injection (Plan C): getUnnotifiedCompletions(), markNotified(), buildNotificationMessage()
  - Notification output truncated to last 2000 chars (NOTIFICATION_OUTPUT_LIMIT, AC-22.17)
  - Created src/tools/backgroundTaskTools.ts: 3 LLM tools (spawn_background_task, check_background_tasks, get_background_task_result)
  - spawn_background_task: requiresApproval='always', supportsParallel=false
  - get_background_task_result: wait=true support with Codex-style timeout clamping (10s-300s)
  - 5 CoreEvent types in events.ts: background_task_spawned/progress/completed/failed/aborted
  - 5 AgentStreamEventType enum values in types.ts
  - Runner integration: BackgroundTaskManager initialized per run, tools registered, turn-start auto-notification injection
  - CLI integration: [bg] prefix event rendering, /tasks slash command
  - 66 unit tests in backgroundTask.test.ts (all passing)
  - All 18 acceptance criteria (AC-22.1 through AC-22.18) verified
  - Design reference: Codex spawn_task/wait tools, Gemini CLI is_background, Plan C (tools + auto-notification)

[2026-04-01 14:52] Task ID: 69 - Composable Agent (Configuration-Driven Assembly) - Status: DONE
  - Extended AgentDefinition schema with 11 new composable fields: collaborationMode, mcpServers, skills, permissions, plugins, enableSubAgents, enableCheckpointing, repoMap, contextWindow, instructions
  - Extended ConfigSchema with agents record (Record<string, AgentDefinition>) and defaultAgent field
  - Created agentAssembly.ts with pure assembleRuntime() function: 4-layer priority resolution (runtime > agentDef > globalConfig > builtinDefaults)
  - AssembledRuntime interface: mode, model, permissionRules, instructions, mcpServerFilter, skillFilter, pluginFilter, toolRules, toolExclude, features, contextWindow, maxTurns, temperature
  - resolveAgentDefinition(): config.agents > loaded agents lookup
  - getDefaultAgentName(): config.defaultAgent accessor
  - Runner integration: replaced ~100 lines of inline assembly with assembleRuntime() call
  - MCP server filtering: assembled.mcpServerFilter drives selective server connection
  - Skill filtering: assembled.skillFilter drives selective skill injection
  - Plugin filtering: assembled.pluginFilter drives selective plugin loading
  - Permission rules: agent rules prepended before global rules (first-match-wins)
  - CLI: --agent flag in chat.ts, /agent slash command to switch active agent, /agents enriched with composable fields and config-defined agents
  - 42 unit tests in agentAssembly.test.ts (all passing)
  - Backward compatible: all new fields optional, no agentDef = identical behavior
  - Design reference: OpenCode per-agent Permission + tool wildcards, Gemini CLI Extension manifest per-agent bundling, Codex CollaborationMode per role

[2026-04-01 15:49] Task ID: 71 - Configuration Separation (Multi-File Architecture) - Status: DONE
  - Phase 1: MCP config separation -- mcp.json as standalone file
    - Added MCP_CONFIG_FILENAME constant and McpFileSchema (Zod validation)
    - Layer 3.5 in loadConfig(): reads mcp.json, deep-merges mcpServers over agent-core.json
    - {env:VAR} substitution works in mcp.json values
    - Invalid mcp.json warned but does not crash (graceful degradation)
  - Phase 2: Providers separation -- ~/.agent-core/config.json
    - Providers (with apiKey, baseURL, models) moved to home config
    - agent-core.json now only references provider name + model
  - Phase 3: Agent definitions deprecated in config
    - agents field in ConfigSchema marked deprecated (use .agent-core/agents/ markdown files)
    - CLI /agents hint updated to reference .agent-core/agents/ and ~/.agent-core/agents/
  - Phase 4: Plugin config simplified
    - plugins in agent-core.json reduced to { enabled: true } flag only
    - Plugin directories auto-discovered from .agent-core/plugins/
  - Config files created/updated:
    - Created mcp.json (extracted from agent-core.json, gitignored)
    - Created ~/.agent-core/config.json (providers with {env:} references)
    - Slimmed agent-core.json to runtime-only config
    - Updated agent-core.example.json to match new slim format
  - Updated verify-mcp.ts to reference mcp.json as recommended location
  - Updated .gitignore to include mcp.json
  - 7 new tests (AC-71.1 through AC-71.4 + edge cases), 40 total config tests passing
  - Build: 0 TypeScript errors, 0 new lint errors
  - Backward compatible: old fields in agent-core.json still read if present
  - Design reference: Claude Code .claude/settings.json + .mcp.json separation, OpenCode .opencode/ directory structure, Gemini CLI ~/.gemini/settings.json + extensions/, Aider .env + .aider.conf.yml split

[2026-04-01 17:48] Task ID: 23 - Agent Team - Status: DONE
  - Added team runtime modules: `src/team.ts`, `src/teamMailbox.ts`, `src/teamTasks.ts`, `src/tools/teamTools.ts`
  - Extended `spawn_agent` to support named teammate spawning with `team_name` and `name`
  - Integrated team tools and unread mailbox injection into `src/runner.ts`
  - Exported team APIs through `src/index.ts` and `src/tools/index.ts`
  - Added focused coverage in `src/__tests__/team.test.ts`, plus team integration assertions in `src/__tests__/subAgent.test.ts` and `src/__tests__/runner.test.ts`
  - Verification: `npm exec jest src/__tests__/team.test.ts --no-coverage`, `npm exec jest src/__tests__/subAgent.test.ts --no-coverage`, `npm exec jest src/__tests__/runner.test.ts --no-coverage`, `npm run build`, `npm run lint`

[2026-04-01 18:05] Task ID: 73 - Context Runtime Hardening - Status: REGISTERED
  - Added architecture follow-up feature for authoritative context runtime boundaries
  - Scope covers compaction triggers, post-compaction invariants, context state ownership, and adapter-independent lifecycle
  - Requirements document created at `docs/specs/73.md`
  - References: Codex session/task boundary, Gemini CLI core compression, OpenCode session runtime, Aider context-window lessons

[2026-04-01 18:05] Task ID: 74 - Shared Runtime Controller Extraction - Status: REGISTERED
  - Added architecture follow-up feature for shared session/run orchestration across adapters
  - Scope covers submissions, approvals, interrupts, event buffering, session-scoped execution state, and transport decoupling
  - Requirements document created at `docs/specs/74.md`
  - References: Codex SQ/EQ runtime boundary, Gemini CLI core-vs-cli split, OpenCode session/server separation

[2026-04-01 18:20] Task ID: 75 - Core Loop Decomposition - Status: REGISTERED
  - Added architecture follow-up feature for decomposing the mega-runner into runtime assembly, request preparation, turn loop, and tool execution boundaries
  - Scope covers shrinking `src/runner.ts`, explicit turn state, and cleaner integration points for context/runtime hardening
  - Requirements document created at `docs/specs/75.md`
  - References: Claude Code query/tool executor split, Codex turn runtime, Gemini CLI executor layering, OpenCode session loop separation, Aider coder loop lessons

[2026-04-01 18:20] Task ID: 76 - Runtime Fallback and Turn Resilience - Status: REGISTERED
  - Added architecture follow-up feature for runtime-level fallback beyond model degradation
  - Scope covers clean retry boundaries, stream interruption recovery, approval/tool failure handling, rollback rules, and deterministic end-of-run semantics
  - Requirements document created at `docs/specs/76.md`
  - References: Gemini CLI executor resilience, Codex turn/runtime recovery, OpenCode session error handling, Aider retry-and-reask lessons

[2026-04-01 18:20] Task ID: 77 - Tool Surface Hardening - Status: REGISTERED
  - Added architecture follow-up feature for runtime-owned tool surface modeling and budget-aware exposure policy
  - Scope covers tool descriptors, dynamic injection as native surface evolution, compression/budget policy, and adapter-independent tool diagnostics
  - Requirements document created at `docs/specs/77.md`
  - References: Claude Code executor semantics, Codex tool runtime, Gemini CLI registry/scheduler split, OpenCode agent tool config, Aider tool usability lessons

[2026-04-01 18:36] Task ID: 78 - Session Runtime State and Persistence Separation - Status: REGISTERED
  - Added architecture follow-up feature for separating durable session records from live runtime-owned session state
  - Scope covers persistence repository boundaries, resume contracts, active task/approval ownership, and runtime-vs-storage session views
  - Requirements document created at `docs/specs/78.md`
  - References: Codex session/task ownership, Gemini CLI conversation state layering, OpenCode session/runtime separation, Aider session-management lessons

[2026-04-01 18:36] Task ID: 79 - Request Preparation Pipeline Extraction - Status: REGISTERED
  - Added architecture follow-up feature for extracting request construction into an explicit preparation pipeline
  - Scope covers instruction layering, context-source collection, tool payload shaping, modality normalization, and provider-facing request diagnostics
  - Requirements document created at `docs/specs/79.md`
  - References: Claude Code request layering, Codex runtime-to-request boundary, Gemini CLI executor/core split, OpenCode preparation layering, Aider prompt-loop lessons

[2026-04-01 18:36] Task ID: 80 - Provider Runtime and Model Registry Separation - Status: REGISTERED
  - Added architecture follow-up feature for splitting provider lifecycle, model registry, capability lookup, and active runtime selection
  - Scope covers cleaner fallback integration, explicit capability metadata, and less coupling inside `src/client.ts`
  - Requirements document created at `docs/specs/80.md`
  - References: Codex provider layering, Gemini CLI provider/capability separation, OpenCode compositional runtime, Aider provider integration lessons

[2026-04-01 18:36] Task ID: 81 - Runtime Event Protocol Normalization - Status: REGISTERED
  - Added architecture follow-up feature for normalizing runtime lifecycle vocabulary and correlation across submissions, turns, tasks, approvals, and child-agent work
  - Scope covers normalized terminal outcomes, replay/export readiness, and adapter-independent lifecycle semantics
  - Requirements document created at `docs/specs/81.md`
  - References: Codex protocol vocabulary, Gemini CLI stream semantics, OpenCode event layering, Aider lifecycle maintenance lessons

[2026-04-01 18:36] Task ID: 82 - Capability Assembly and Task Runtime Family Convergence - Status: REGISTERED
  - Added architecture follow-up feature for evolving append-style runtime assembly into a capability plan and converging task/runtime families
  - Scope covers scoped child-runtime capabilities, shared task-family lifecycle semantics, and cleaner downstream capability consumption
  - Requirements document created at `docs/specs/82.md`
  - References: Codex task/collaboration ownership, Gemini CLI capability composition, OpenCode agent/tool configuration, Aider execution-family lessons

[2026-04-01 20:42] Task ID: 75 - Core Loop Decomposition - Status: DONE
  - Decomposed the mega-runner into explicit boundaries: `src/requestPreparation.ts`, `src/turnLoop.ts`, and `src/toolExecutionRuntime.ts`
  - Reduced `src/runner.ts` to a thinner orchestration shell around runtime assembly, turn progression, and compatibility behavior
  - Introduced explicit `TurnRuntimeState` lifecycle modeling for clearer completion and recovery semantics
  - Added focused boundary tests in `src/__tests__/requestPreparation.test.ts` and `src/__tests__/turnLoop.test.ts`
  - Verification: `npm run build`, `npx jest src/__tests__/runner.test.ts src/__tests__/turnLoop.test.ts src/__tests__/requestPreparation.test.ts --no-coverage`, `npm run lint`
  - References validated against Codex, Gemini CLI, OpenCode, and Aider runtime/core-loop patterns

[2026-04-09 23:00] Task ID: 73 - Context Runtime Hardening - Status: COMPLETE
  - Created `src/contextRuntime.ts`: ContextRuntime class with pluggable CompactionPolicy, three-tier thresholds (warning/compact/blocking), circuit breaker, post-compaction invariant validation (6 invariants)
  - Created `src/approvalController.ts`: extracted approval/interrupt gating from SharedRuntimeController
  - Deprecated `session.autoCompact()` in favor of `ContextRuntime.evaluateAndCompact()`
  - 34 new unit tests in `src/__tests__/contextRuntime.test.ts`
  - References: Claude Code (explicit budgeting, circuit breaker), OpenCode (2-stage compaction), Codex (session/runtime ownership)

[2026-04-09 23:00] Task ID: 74 - Shared Runtime Controller Extraction - Status: COMPLETE
  - Rewrote `src/runtimeController.ts`: new RuntimeController composing ApprovalController + ContextRuntime with SQ/EQ pattern
  - Migrated CLI adapter and HTTP adapter from SharedRuntimeController to RuntimeController
  - Added `createContextRuntimeConfig()` factory to bootstrap.ts
  - Integrated ContextRuntime into runner.ts with legacy fallback for backward compatibility
  - 12 new tests in `src/__tests__/runtimeController.test.ts`, 9 in `src/__tests__/approvalController.test.ts`
  - All 171 tests pass (94 core + 77 adapter), build and lint clean
  - References: Codex SQ/EQ pattern, Gemini CLI core/cli separation, OpenCode SessionProcessor
[2026-04-09 00:00] Task ID: 76 - Runtime Fallback and Turn Resilience - Status: DONE
  - Created src/runtimeResilience.ts: failure taxonomy, severity classification, evaluateRecovery policy, buildRuntimeFailure helper, deriveCompletionStatus
  - 63 unit tests in runtimeResilience.test.ts
  - References: Claude Code (RecoverableError, 529 counter, tombstones), Codex (TurnStatus, clear_pending, atomic retry), Gemini CLI (FallbackIntent)
[2026-04-09 12:00] Task ID: 77 - Tool Surface Hardening - Status: DONE
  - Created src/toolSurface.ts: RuntimeToolDescriptor, ToolSurface, ToolExposurePolicy types
  - classifyToolDescriptor(): structured semantics (source, capabilityClass, mutating, parallelSafe, approvalRequired)
  - buildToolSurface(): 9-step pipeline (classify -> exclude -> always-expose -> select -> source-limits -> maxTools -> budget -> compress -> deferred)
  - evolveToolSurface(): dynamic injection as native surface transition (AC-77.4)
  - toLLMToolsFromSurface(): bridge to LLMToolDefinition[] for request preparation
  - getToolSurfaceDiagnostics(): adapter-independent inspection (AC-77.7)
  - ToolExposurePolicy: maxTools, tokenBudget, alwaysExpose, exclude, compression, source limits, toolRules
  - tool_surface_changed event added to CoreEvent union
  - Runner integration: diagnostic overlay on existing tool assembly (additive, non-breaking)
  - Backward compatible: tools_injected event still emitted alongside tool_surface_changed
  - 49 unit tests covering surface building, budget, injection, diagnostics, edge cases
  - References: Claude Code (execution semantics), Codex (tool runtime), Gemini CLI (registry/scheduler), OpenCode (agent config)
[2026-04-09 15:00] Task ID: 78 - Session Runtime State and Persistence Separation - Status: DONE
  - Removed contextState from SessionRuntimeState (compaction facts are ContextRuntime's concern)
  - Created src/sessionViews.ts: 4 adapter-neutral views (MessageHistoryView, SessionSummaryView, LiveRuntimeView, UsageView)
  - Added view methods to ConversationSession (getMessageHistoryView, getSessionSummaryView, getLiveRuntimeView, getUsageView)
  - Deprecated static persistence methods (saveToDisk, loadFromDisk, listSessions, getSessionsDir) with @deprecated JSDoc
  - Deprecated compaction methods (prune, compact, compactManual, autoCompact) - ownership is ContextRuntime
  - Documented resume contract: durable state restored, runtime state fresh, ephemeral state lost
  - Backward compatible: all deprecated methods still functional (AC-78.5)
  - 42 tests across sessionRuntime.test.ts, sessionViews.test.ts, session-persistence.test.ts
  - References: Codex session/task ownership, Gemini CLI conversation layering, OpenCode session/runtime separation

[2026-04-09 18:30] Task ID: 79 - Request Preparation Pipeline Extraction - Status: DONE
  - Created src/requestPipeline.ts: explicit pipeline boundary for request preparation
  - collectContextSources(): deterministic context source collection with diagnostics
  - buildInstructionLayers(): explicit instruction layering model with layer tracking
  - shapeToolPayload(): tool payload construction from ToolSurface (Feature 77)
  - buildPipelineDiagnostics(): structured diagnostics for observability
  - prepareFirstTurnContext(): full pipeline orchestrator replacing scattered runner.ts assembly
  - Wired pipeline into runner.ts, removed direct prompt.ts calls from runner
  - Backward compatible: prompt.ts and requestPreparation.ts retained as building blocks (AC-79.9)
  - Unit-testable independently from turn loop (AC-79.10)
  - 23 tests in requestPipeline.test.ts

[2026-04-10 19:00] Task ID: 80 - Provider Runtime and Model Registry Separation - Status: DONE
  - Created src/modelRegistry.ts: model metadata, context windows, capabilities, display helpers
  - Zero dependency on ./llm -- queryable without provider initialization (AC-80.1, AC-80.2)
  - Extracted: ModelEntry, ProviderEnvMapping, ModelDisplayEntry types
  - Extracted: BUILTIN_MODEL_REGISTRY, BUILTIN_MODEL_CAPABILITIES, PROVIDER_ENV_MAP constants
  - Extracted: getModelContextWindow, getModelEntry, getModelCapabilities, getResolvedModels, formatModelDisplay, getModelDisplayList
  - client.ts reduced from 864 to ~370 lines (provider lifecycle only)
  - Backward compatible via re-exports from client.ts (AC-80.7, AC-80.11)
  - 21 new tests in modelRegistry.test.ts, all existing client tests pass

[2026-04-10 23:00] Task ID: 81 - Runtime Event Protocol Normalization - Status: DONE
  - Created src/runtimeProtocol.ts: event families, outcome types, classification helpers
  - Enriched CoreEventEnvelope with runId, turnIndex, taskId, childAgentId
  - Added scope API to CoreEventEmitter (setScope/clearScope/getScope)
  - New events: RunInterruptedEvent, ToolApprovalResolvedEvent, SubagentSpawnedEvent, SubagentCompletedEvent
  - Outcome fields added to existing terminal events (RunComplete, RunError, TurnComplete, BackgroundTask*)
  - Runner wired with runId generation and turnIndex scope per turn
  - RuntimeController emits run_interrupted on abort, outcome fields on run_complete/run_error
  - AgentStreamEvent and AgentStreamEventType marked @deprecated
  - Exported full protocol API from index.ts (families, outcomes, helpers, new events, EventScope)
  - 15 runtimeProtocol tests, 48 events tests, 26 runner tests, 12 runtimeController tests -- all passing
  - Build: 0 TypeScript errors, 0 new lint errors

[2026-04-10 23:30] Task ID: 82 - Capability Assembly and Task Runtime Family Convergence - Status: DONE
  - Created src/taskFamily.ts: shared TaskFamilyKind, TaskFamilyState, TaskFamilyResult types with conversion helpers
  - Created src/capabilityPlan.ts: RuntimeCapabilityPlan, buildCapabilityPlan() pure function, ChildRuntimeScope, CapabilityDiagnostics
  - Deprecated team system: @deprecated on team.ts, teamMailbox.ts, teamTasks.ts, tools/teamTools.ts
  - Runner integration: removed all team wiring (~228 lines), added buildCapabilityPlan() call after assembleRuntime()
  - requestPreparation.ts: removed team mailbox injection
  - subAgent.ts: removed TeamManager dependency, deprecated team-based spawning
  - toolExecutionRuntime.ts: removed create_team handler
  - Exported full capability plan and task family API from index.ts
  - 12 taskFamily tests, 7 capabilityPlan tests, 24 runner tests -- all passing
  - Build: 0 TypeScript errors
  - Phase 12 Architecture series complete (all 10 features: 65, 66, 69, 71, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82)

[2026-04-10 24:00] Task ID: 70 - Agent Daemon Phase 1 (Cron + Interval) - Status: DONE
  - Created src/daemon/ module: types.ts, taskLoader.ts, scheduler.ts, executor.ts, history.ts, daemon.ts
  - TaskScheduler: cron triggers via node-cron, interval triggers with 10s minimum guard
  - TaskExecutor: runHeadless wrapper with timeout (AbortController), retry (configurable), concurrency guard (maxConcurrent)
  - Task loading from config daemon.tasks[] and .agent-core/tasks/*.md (YAML frontmatter + body)
  - Prompt template substitution: {date}, {time}, {datetime}, {cwd}, {task_name}
  - DaemonHistory: JSONL append/read per task
  - AgentDaemon orchestrator: start/stop lifecycle, manual trigger, status reporting
  - CLI entry point: scripts/daemon.ts with --trigger support, SIGINT/SIGTERM graceful shutdown
  - Config schema: daemon section with Zod validation, discriminated union triggers
  - npm run daemon script added
  - 51 tests in daemon.test.ts -- all passing
  - Build: 0 TypeScript errors
  - Phase 2 (file watch + webhook) planned as follow-up
