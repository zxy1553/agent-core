/**
 * Shell Tools Module
 * @description Shell command execution tools for AI agents with security controls
 */
import type { ToolDefinition } from '../types';
import { exec, ExecException } from 'child_process';
import { z } from 'zod';
import { getLogger } from '../logger';

function log() { return getLogger().child('Tool:Shell'); }

// ============================================================================
// Constants
// ============================================================================

const MAX_OUTPUT_SIZE = 50 * 1024; // 50KB
const DEFAULT_TIMEOUT = 30_000; // 30 seconds

// ============================================================================
// Security: Command Whitelist
// ============================================================================

export const COMMAND_WHITELIST: string[] = [
  // Build & test
  'npm test',
  'npm run',
  'npx',
  'node',
  'tsx',
  // Read-only git operations
  'git status',
  'git diff',
  'git log',
  'git branch',
  'git show',
  // Basic file viewing (cross-platform)
  'ls',
  'dir',
  'cat',
  'type',
  'echo',
  'pwd',
  'find',
  'grep',
  // TypeScript compiler (check only)
  'tsc',
];

// ============================================================================
// Security: Command Blacklist
// ============================================================================

export const COMMAND_BLACKLIST: RegExp[] = [
  /rm\s+-rf/i,
  /rm\s+-r\s/i,
  /del\s+\/s\s+\/q/i,
  /rmdir\s+\/s\s+\/q/i,
  /\bformat\s+[a-z]:/i,
  /\bshutdown\b/i,
  /\breboot\b/i,
  />\s*\/dev\/null/,
  /\|\s*\/dev\/null/,
  /\benv\b/i,
  /\bprintenv\b/i,
  /\bcurl\b/i,
  /\bwget\b/i,
  /Remove-Item\s.*-Recurse/i,
  /Format-Volume/i,
  /Stop-Computer/i,
  /Restart-Computer/i,
];

// ============================================================================
// Security Validation
// ============================================================================

export function isCommandWhitelisted(command: string): boolean {
  const trimmed = command.trim().toLowerCase();
  return COMMAND_WHITELIST.some(prefix => trimmed.startsWith(prefix.toLowerCase()));
}

export function findBlacklistMatch(command: string): string | null {
  for (const pattern of COMMAND_BLACKLIST) {
    if (pattern.test(command)) return pattern.source;
  }
  return null;
}

export function checkCommandChaining(command: string): string | null {
  const parts = command.split(/\s*(?:&&|\|\||[;|])\s*/);
  if (parts.length <= 1) return null;

  for (let i = 1; i < parts.length; i++) {
    const subCommand = parts[i].trim();
    if (subCommand && !isCommandWhitelisted(subCommand)) {
      return `Chained command not in whitelist: "${subCommand}"`;
    }
  }
  return null;
}

export function validateCommand(command: string): string | null {
  if (!isCommandWhitelisted(command)) {
    return `Error: Command not allowed. Only whitelisted commands are permitted: ${COMMAND_WHITELIST.join(', ')}`;
  }

  const blacklistMatch = findBlacklistMatch(command);
  if (blacklistMatch) {
    return `Error: Command contains dangerous pattern: ${blacklistMatch}`;
  }

  const chainingError = checkCommandChaining(command);
  if (chainingError) return `Error: ${chainingError}`;

  return null;
}

function truncateOutput(output: string): string {
  if (output.length > MAX_OUTPUT_SIZE) {
    return output.substring(0, MAX_OUTPUT_SIZE) + `\n... (Output truncated. Total length: ${output.length} characters)`;
  }
  return output;
}

// ============================================================================
// Tool: execute_command
// ============================================================================

export const executeCommandTool: ToolDefinition = {
  name: 'execute_command',
  description:
    'Execute a shell command in a controlled environment. Only whitelisted commands are allowed (npm, node, git read-only, basic file viewing). Dangerous patterns are blocked. 30-second timeout.',
  parameters: z.object({
    command: z.string().describe('The shell command to execute'),
    cwd: z.string().describe('Working directory for the command. Use empty string for default.').default(''),
  }),
  supportsParallel: false,
  execute: async (args) => {
    const { command, cwd } = args as { command: string; cwd?: string };
    const workDir = cwd || process.cwd();
    const timeout = DEFAULT_TIMEOUT;

log().debug(`execute_command command="${command}", cwd="${workDir}"`);

    const validationError = validateCommand(command);
    if (validationError) {
log().warn(`Security validation failed: ${validationError}`);
      return validationError;
    }

    return new Promise<string>((resolve) => {
      exec(command, {
        cwd: workDir,
        timeout,
        maxBuffer: MAX_OUTPUT_SIZE * 2,
        env: { ...process.env },
      }, (error: ExecException | null, stdout: string, stderr: string) => {
        let output = '';
        if (stdout) output += stdout;
        if (stderr) output += (output ? '\n' : '') + stderr;

        if (error && error.killed) {
          resolve(`Error: Command timed out after ${timeout}ms`);
          return;
        }

        if (error && error.code !== undefined) {
          output = output || error.message;
          output += `\n[Exit code: ${error.code}]`;
        }

        output = truncateOutput(output || '(no output)');
        resolve(output);
      });
    });
  },
};

// ============================================================================
// Export
// ============================================================================

export const shellTools: ToolDefinition[] = [executeCommandTool];

export default shellTools;
