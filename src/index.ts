// Core types
export * from './types';

// Structured errors
export {
  LLMError,
  ContextWindowExceededError,
  RateLimitError,
  ModelNotFoundError,
  ToolExecutionError,
  AbortError,
  MaxTurnsExceededError,
  NetworkError,
  ContentFilterError,
  ToolApprovalDeniedError,
  classifyError,
} from './errors';

// Session management
export {
  ConversationSession,
} from './session';
export type {
  SessionConfig,
  SessionSnapshot,
  TokenBudget,
} from './session';
export {
  SessionRepository,
} from './sessionRepository';
export type {
  SessionListItem,
} from './sessionRepository';
export type {
  SessionRecord,
  SessionRecordConfig,
  SessionRecordTokenUsage,
  PersistedSessionSnapshot,
} from './sessionRecord';
export {
  SessionRuntimeState,
} from './sessionRuntimeState';
export type {
  SessionRuntimeStateSnapshot,
  SessionRunStatus,
} from './sessionRuntimeState';

// Client / provider initialization
export {
  initializeClient,
  getProvider,
  getProviderConfig,
  isClientInitialized,
  cleanupClient,
  ensureClientInitialized,
  switchProvider,
  getAvailableProviders,
  getProviderEnvConfig,
  getAllProviderEnvConfigs,
  getProviderStatus,
  getActiveProviderName,
  formatModelDisplay,
  getActiveModelDisplay,
  getModelDisplayList,
  DEFAULT_MODEL,
  DEFAULT_PROVIDER,
  DEFAULT_CONTEXT_WINDOW,
  API_TIMEOUT,
  getModelContextWindow,
  getModelEntry,
  updateCachedConfig,
} from './client';
export type { ProviderEnvMapping, ModelDisplayEntry, ModelEntry } from './client';

// Model Registry (Feature #80) -- direct access without provider initialization
export {
  getResolvedModels,
  findBestMatch,
  updateModelRegistryConfig,
  resetModelRegistryConfig,
  getModelPricing,
  BUILTIN_MODEL_REGISTRY,
  BUILTIN_MODEL_CAPABILITIES,
} from './modelRegistry';

// Agent creation
export type { Agent } from './agent';
export {
  createAgent,
  defineTool,
  getAgent,
  hasAgent,
  unregisterAgent,
  clearAgents,
} from './agent';

// Runner (agent loop)
export {
  runAgent,
  createRunOptions,
  DEFAULT_RUN_OPTIONS,
} from './runner';

// Tools
export {
  // File tools
  readFileTool,
  writeFileTool,
  editFileTool,
  deleteFileTool,
  listDirTool,
  fileExistsTool,
  fileTools,
  // Shell tools
  executeCommandTool,
  shellTools,
  // All tools
  allTools,
  // Plan tools
  updatePlanTool,
  getPlan,
  clearPlan,
  clearAllPlans,
  planTools,
  PLANNING_GUIDELINES,
  // Multi-edit tools
  multiEditFileTool,
  applyEditsToContent,
  multiEditTools,
  // Web fetch tools
  webFetchTool,
  webFetchTools,
  fetchUrlContent,
  validateUrl,
  normalizeGitHubUrl,
  convertHtmlToMarkdown,
  extractTextFromHtml,
  MAX_RESPONSE_SIZE,
  MAX_CONTENT_LENGTH,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  // Security helpers
  COMMAND_WHITELIST,
  COMMAND_BLACKLIST,
  isCommandWhitelisted,
  validateCommand,
  // Truncation utilities
  truncateOutput,
  truncateHead,
  truncateTail,
  wouldTruncate,
  DEFAULT_MAX_LINES,
  DEFAULT_MAX_BYTES,
  MAX_LINE_WIDTH,
} from './tools';
export type { TruncationOptions, TruncationResult } from './tools';
export type { PlanItem, StepStatus, UpdatePlanArgs } from './tools';
export type { EditOperation } from './tools';
export type { WebFetchFormat, WebFetchParams } from './tools';

// LLM provider layer
export type {
  LLMProvider,
  LLMProviderConfig,
  LLMRequest,
  LLMResponse,
  LLMStreamEvent,
  LLMMessage,
  LLMToolDefinition,
  LLMToolCall,
  LLMUsage,
  FinishReason,
} from './llm';
export { createProvider, registerProvider, listProviders, DeepSeekProvider } from './llm';

// Logger
export {
  Logger,
  getLogger,
  configureLogger,
} from './logger';
export type { LogLevel, LogEntry, LoggerOptions } from './logger';

// Utilities
export {
  cleanApiResponse,
  cleanResponseDelta,
  safeJsonParse,
  formatError,
  debounce,
  isPlainObject,
  deepClone,
} from './utils';

// Prompt builder
export {
  buildEnvironmentContext,
  buildToolDescriptions,
  discoverProjectInstructions,
  assemblePromptMessages,
  createPromptContext,
  PROJECT_DOC_MAX_BYTES,
} from './prompt';
export type { PromptContext, PromptSection } from './prompt';

// Configuration system
export {
  loadConfig,
  resolveConfig,
  getConfig,
  resetConfig,
  substituteEnvVars,
  ConfigSchema,
  DEFAULT_CONFIG,
} from './config';
export type { AgentCoreConfig, ModelConfig, LoadConfigOptions } from './config';

// Permission system
export {
  evaluatePermission,
  matchesRule,
  PermissionRuleSchema,
} from './permissions';
export type { PermissionRule, PermissionDecision } from './permissions';

// Lint-after-edit (Feature 30)
export {
  LintRunner,
  FILE_EDITING_TOOLS,
  isFileEditingTool,
  formatLintErrors,
  DEFAULT_LINT_COMMAND,
  DEFAULT_LINT_TIMEOUT,
  MAX_LINT_OUTPUT_LINES,
  MAX_LINT_OUTPUT_BYTES,
} from './lint';
export type { LintConfig, LintResult } from './lint';

// MCP Client
export {
  McpConnectionManager,
  resolveTransportType,
  isMcpTool,
  parseMcpToolName,
  McpStdioServerSchema,
  McpHttpServerSchema,
  McpServerConfigSchema,
  MCP_TOOL_SEPARATOR,
  MCP_DEFAULT_TIMEOUT,
} from './mcp';
export type { McpServerConfig, McpServerStatusInfo, McpToolInfo } from './mcp';

// Diff Tracking (Feature 29)
export {
  TurnDiffTracker,
  ZERO_HASH,
} from './diffTracker';
export type { FileSnapshot, FileDiff } from './diffTracker';

// Checkpointing (Feature 37) -- Shadow Git implementation
export {
  CheckpointManager,
  ShadowGitService,
} from './checkpoint';
export type {
  Checkpoint,
  FileCheckpoint,
  CheckpointCreateOptions,
  CheckpointRestoreResult,
  CheckpointManagerOptions,
} from './checkpoint';

// Worktree Isolation (Feature 26)
export {
  WorktreeService,
  getCurrentWorktreeSession,
  setCurrentWorktreeSession,
  isInWorktree,
} from './worktree';
export type {
  WorktreeInfo,
  WorktreeChanges,
  WorktreeSessionState,
} from './worktree';
export { createWorktreeTools } from './tools/worktreeTools';

// File Ignore System (Feature 51)
export {
  IgnoreManager,
  checkIgnored,
  checkIgnoredGlobal,
  initIgnoreManager,
  getIgnoreManager,
  getIgnoreManagerSafe,
  resetIgnoreManager,
  AGENTIGNORE_FILENAME,
} from './ignore';
export type { IgnoreManagerOptions } from './ignore';

// Retry / Error Recovery
export {
  retryWithBackoff,
  computeBackoff,
  isRetryableError,
  sleep,
  ToolFailureTracker,
  DEFAULT_RETRY_OPTIONS,
} from './retry';
export type { RetryOptions } from './retry';

// Models.dev external model metadata
export {
  initModelsDev,
  refreshModelsDev,
  stopModelsDevRefresh,
  resetModelsDev,
  getModelsDevData,
  getModelsDevContextWindow,
  getModelsDevOutputLimit,
  getModelsDevModel,
} from './models-dev';
export type {
  ModelsDevModel,
  ModelsDevProvider,
  ModelsDevData,
} from './models-dev';

// Usage tracking (Feature #27)
export {
  normalizeUsage,
  sumUsage,
  calculateCost,
  createTurnUsageRecord,
  emptyUsage,
} from './usage';
export type {
  DetailedUsage,
  TurnUsageRecord,
  UsagePricing,
  UsageSummary,
} from './usage';

// Core-UI Event Protocol (Feature #10)
export {
  CoreEventEmitter,
  createEventBridge,
} from './events';
export type {
  CoreEvent,
  CoreEventEnvelope,
  CoreEventHandler,
  TypedCoreEventHandler,
  CoreSubmission,
  EventBridge,
  // Individual event types
  TurnStartEvent,
  TurnCompleteEvent,
  ContentDeltaEvent,
  ContentDoneEvent,
  ThinkingDeltaEvent,
  ToolCallStartEvent,
  ToolCallDoneEvent,
  ToolApprovalRequestEvent,
  PlanUpdateEvent,
  CompactionStartEvent,
  CompactionDoneEvent,
  UsageEvent,
  TurnDiffEvent,
  LintErrorEvent,
  RunStartEvent,
  RunCompleteEvent,
  RunErrorEvent,
  StatusEvent,
  ErrorEvent,
  // Submission types
  UserMessageSubmission,
  ApprovalResponseSubmission,
  InterruptSubmission,
  SessionConfigureSubmission,
  // Feature 81: new event interfaces
  RunInterruptedEvent,
  ToolApprovalResolvedEvent,
  SubagentSpawnedEvent,
  SubagentCompletedEvent,
  EventScope,
} from './events';

// Agent Harness
export {
  createHarnessRunOptions,
} from './harness';
export type {
  CreateHarnessRunOptionsInput,
  HarnessApprovalHandler,
} from './harness';

// Runtime Protocol (Feature #81)
export {
  getEventFamily,
  getEventOutcome,
  isRunEvent,
  isTurnEvent,
  isContentEvent,
  isToolEvent,
  isTaskEvent,
  isAgentEvent,
  isDiagnosticEvent,
  isTerminalEvent,
  ALL_EVENT_TYPES,
} from './runtimeProtocol';
export type {
  EventFamily,
  RunOutcome,
  TurnOutcome,
  TaskOutcome,
  ApprovalOutcome,
  RunLifecycleEvent,
  TurnLifecycleEvent,
  ContentStreamEvent,
  ToolLifecycleEvent,
  TaskLifecycleEvent as ProtocolTaskLifecycleEvent,
  AgentLifecycleEvent,
  DiagnosticEvent,
} from './runtimeProtocol';

// Task Family (Feature 82)
export {
  toTaskFamilyState,
  toTaskFamilyResult,
  isTerminalTaskState,
  TASK_FAMILY_KINDS,
  TASK_FAMILY_TERMINAL_STATES,
} from './taskFamily';
export type {
  TaskFamilyKind,
  TaskFamilyState,
  TaskFamilyResult,
} from './taskFamily';

// Capability Plan (Feature 82)
export {
  buildCapabilityPlan,
} from './capabilityPlan';
export type {
  RuntimeCapabilityPlan,
  ChildRuntimeScope,
  CapabilityDiagnostics,
  CapabilitySource,
} from './capabilityPlan';

// Daemon (Feature 70)
export { AgentDaemon, type AgentDaemonOptions } from './daemon';
export { TaskScheduler } from './daemon';
export { TaskExecutor, type TaskExecutorDeps } from './daemon';
export { DaemonHistory } from './daemon';
export {
  loadTasksFromConfig,
  loadTaskFromMarkdown,
  loadAllTasks,
  substitutePromptVars,
  buildPromptVars,
} from './daemon';
export type {
  ScheduledTask,
  TaskTrigger,
  CronTrigger,
  IntervalTrigger,
  TaskRunRecord,
  DaemonStatus,
  DaemonTaskStatus,
  PromptTemplateVars,
} from './daemon';

// Task System (Feature #21)
export {
  TaskManager,
  TaskKind,
} from './task';
export type {
  TaskState,
  TaskResult,
  TaskContext,
  SessionTask,
  SpawnOptions,
  RunningTask,
  TaskLifecycleEvent,
  TaskLifecycleEventType,
  TaskLifecycleHandler,
} from './task';

// Sub-Agent System (Feature #18)
export {
  SubAgentManager,
  createSubAgentTools,
  resetSubAgentIdCounter,
  DEFAULT_MAX_DEPTH,
  DEFAULT_MAX_CONCURRENT,
  DEFAULT_WAIT_TIMEOUT_MS,
  MIN_WAIT_TIMEOUT_MS,
  MAX_WAIT_TIMEOUT_MS,
} from './subAgent';
export type {
  SubAgentState,
  SubAgentManagerConfig,
  SubAgentInfo,
  SubAgentWaitResult,
  SpawnSubAgentOptions,
  CreateSubAgentToolsOptions,
} from './subAgent';

// Team System (Feature #23)
export {
  TeamManager,
  sanitizeAgentName,
  formatAgentId,
  getDefaultTeamDataDir,
  getGlobalTeamDataDir,
  getEffectiveTeamDataDir,
  readTeamFile,
  writeTeamFile,
} from './team';
export type {
  TeamFile,
  TeamMember,
  TeamState,
  TeamManagerConfig,
  SpawnTeammateOptions,
} from './team';
export {
  createTeamTools,
} from './tools/teamTools';
export type { CreateTeamToolsOptions } from './tools/teamTools';
export type {
  TeamMessage,
  StructuredMessage,
} from './teamMailbox';
export type {
  SharedTask,
  SharedTaskStatus,
} from './teamTasks';

// Agent Definitions (Feature #38)
export {
  parseAgentMarkdown,
  loadAgentsFromDirectory,
  loadAllAgents,
  getAgent as getAgentDefinition,
  applyAgentConfig,
  AgentLoadError,
  AGENT_NAME_REGEX,
} from './agents';
export type {
  AgentDefinition,
  AgentLoadResult,
  LoadAllAgentsOptions,
  GetAgentOptions,
  ApplyAgentConfigOptions,
  AppliedAgentConfig,
} from './agents';

// Bootstrap (unified initialization -- Feature #65)
export {
  bootstrap,
  createSession,
  resumeSession,
  resumeLastSession,
  DEFAULT_AGENT_NAME,
  DEFAULT_INSTRUCTIONS,
} from './bootstrap';
export type { BootstrapResult, BootstrapOptions } from './bootstrap';

// Tool Compression (Feature #67, Phase B)
export {
  compressToolDescription,
  compressToolDescriptions,
  pruneParameterDescriptions,
  isSelfExplanatoryParam,
  isBuiltinTool,
  estimateToolTokens,
  estimateTotalToolTokens,
  DEFAULT_MAX_DESC_CHARS,
} from './toolCompression';

// Repository Map (Feature #17)
export {
  RepoMapGenerator,
  TreeSitterParser,
  TagCache,
  buildGraph,
  getDefinitionsMap,
  pageRank,
  rankFiles,
  renderMap,
  estimateTokens as estimateMapTokens,
  buildMerkleTree,
  diffMerkleTree,
  hashContent,
  hashFile,
  hashDirectory,
} from './repoMap';
export type {
  Tag,
  FileParseResult,
  MerkleNode,
  MerkleTree as RepoMerkleTree,
  MerkleDiff,
  GraphNode,
  GraphEdge,
  DependencyGraph,
  RankOptions,
  RenderOptions,
  RepoMapConfig,
  RepoMapResult,
  RankedFileEntry,
} from './repoMap';

// Runtime Resilience (Feature #76)
export {
  classifyFailureSeverity,
  evaluateRecovery,
  buildRuntimeFailure,
  deriveCompletionStatus,
  createEmptyPartialTurnState,
  DEFAULT_RECOVERY_OPTIONS,
} from './runtimeResilience';
export type {
  FailureSeverity,
  TurnPhase,
  RuntimeFailureKind,
  ToolAbortReason,
  PartialTurnState,
  RuntimeFailure,
  RecoveryDisposition,
  RuntimeRecoveryResult,
  RecoveryPolicyOptions,
  RunCompletionStatus,
  BuildFailureContext,
} from './runtimeResilience';

// Tool Surface Hardening (Feature #77)
export {
  classifyToolDescriptor,
  buildToolSurface,
  evolveToolSurface,
  toLLMToolsFromSurface,
  getToolSurfaceDiagnostics,
  createEmptyToolSurface,
  DEFAULT_EXPOSURE_POLICY,
} from './toolSurface';
export type {
  ToolSource,
  ToolCapabilityClass,
  ToolExposureLevel,
  RuntimeToolDescriptor,
  ToolSurface,
  ToolExposurePolicy,
  SurfaceTransitionKind,
  SurfaceTransition,
  ToolSurfaceDiagnostics,
  EvolveSurfaceRequest,
} from './toolSurface';

// Session Views (Feature #78)
export {
  buildMessageHistoryView,
  buildSessionSummaryView,
  buildLiveRuntimeView,
  buildUsageView,
} from './sessionViews';
export type {
  MessageHistoryView,
  SessionSummaryView,
  LiveRuntimeView,
  UsageView,
} from './sessionViews';

// Request Preparation Pipeline (Feature #79)
export {
  collectContextSources,
  buildInstructionLayers,
  shapeToolPayload,
  buildPipelineDiagnostics,
  prepareFirstTurnContext,
} from './requestPipeline';
export type {
  ContextSourceKind,
  ContextSource,
  ContextSourceInput,
  ContextSourceCollection,
  InstructionLayerName,
  InstructionLayerInput,
  InstructionLayers,
  ToolPayloadResult,
  PipelineDiagnostics,
  PipelineDiagnosticsInput,
  FirstTurnPipelineInput,
  FirstTurnPipelineResult,
} from './requestPipeline';