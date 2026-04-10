/**
 * Tools Module - barrel export
 * @description All built-in tools for agent-core
 */

// Re-export ToolDefinition for convenience
export type { ToolDefinition, ToolResult, ToolResultInput } from '../types';
export { ToolErrorType } from '../types';

// Tool result helpers (Feature 35)
export {
  isToolResult,
  normalizeToolResult,
  toolResult,
  toolError,
} from './toolResult';

// File tools
export {
  readFileTool,
  writeFileTool,
  editFileTool,
  deleteFileTool,
  listDirTool,
  fileExistsTool,
  fileTools,
} from './fileTools';

// Shell tools
export {
  executeCommandTool,
  shellTools,
  COMMAND_WHITELIST,
  COMMAND_BLACKLIST,
  isCommandWhitelisted,
  validateCommand,
} from './shellTools';

// Search tools
export {
  grepSearchTool,
  searchFilesTool,
  searchTools,
} from './searchTools';

// Patch tools
export {
  applyPatchTool,
  patchTools,
} from './patchTools';

// Plan tools
export {
  updatePlanTool,
  getPlan,
  clearPlan,
  clearAllPlans,
  planTools,
  PLANNING_GUIDELINES,
} from './planTool';
export type { PlanItem, StepStatus, UpdatePlanArgs } from './planTool';

// Multi-edit tools
export {
  multiEditFileTool,
  applyEditsToContent,
  multiEditTools,
} from './multiEditTool';
export type { EditOperation } from './multiEditTool';

// View image tools
export {
  viewImageTool,
  viewImageTools,
} from './viewImageTool';

// Web fetch tools
export {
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
} from './webFetchTool';
export type { WebFetchFormat, WebFetchParams } from './webFetchTool';

// Web search tools
export {
  webSearchTool,
  webSearchTools,
  performSearch,
  formatSearchResponse,
  resolveSearchProvider,
  TavilySearchProvider,
  DEFAULT_MAX_RESULTS,
  MAX_MAX_RESULTS,
} from './webSearchTool';
export type {
  SearchResult,
  SearchResponse,
  SearchOptions,
  SearchProvider,
} from './webSearchTool';

// Memory tools
export {
  saveMemoryTool,
  memoryTools,
  readUserMemory,
  getUserMemoryFilePath,
  getProjectMemoryFilePath,
  readMemoryFile,
  writeMemoryEntry,
  computeNewContent,
  MEMORY_GUIDELINES,
  MEMORY_SECTION_HEADER,
  USER_MEMORY_MAX_BYTES,
} from './memoryTool';

// Team tools
export {
  createTeamTools,
} from './teamTools';
export type { CreateTeamToolsOptions } from './teamTools';

// Worktree tools (Feature 26)
export {
  createWorktreeTools,
} from './worktreeTools';

// Truncation utilities
export {
  truncateOutput,
  truncateHead,
  truncateTail,
  wouldTruncate,
  DEFAULT_MAX_LINES,
  DEFAULT_MAX_BYTES,
  MAX_LINE_WIDTH,
} from './truncation';
export type { TruncationOptions, TruncationResult } from './truncation';

// All tools combined
import { fileTools } from './fileTools';
import { shellTools } from './shellTools';
import { searchTools } from './searchTools';
import { patchTools } from './patchTools';
import { planTools } from './planTool';
import { multiEditTools } from './multiEditTool';
import { webFetchTools } from './webFetchTool';
import { viewImageTools } from './viewImageTool';
import { webSearchTools } from './webSearchTool';
import { memoryTools } from './memoryTool';

/**
 * All built-in tools combined
 */
export const allTools = [...fileTools, ...shellTools, ...searchTools, ...patchTools, ...planTools, ...multiEditTools, ...webFetchTools, ...viewImageTools, ...webSearchTools, ...memoryTools];
