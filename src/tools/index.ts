/**
 * Tools Module - barrel export
 * @description All built-in tools for agent-core
 */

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

// All tools combined
import { fileTools } from './fileTools';
import { shellTools } from './shellTools';

/**
 * All built-in tools combined
 */
export const allTools = [...fileTools, ...shellTools];
