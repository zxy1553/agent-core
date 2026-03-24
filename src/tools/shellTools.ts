/**
 * Shell Tools Module
 * @description Shell command execution tools for AI agents with security controls
 */
import type { ToolDefinition } from '../types';
import { exec, ExecException } from 'child_process';
import { getLogger } from '../logger';

function log() { return getLogger().child('Tool:Shell'); }

// ============================================================================
// Constants
// ============================================================================

const MAX_OUTPUT_SIZE = 50 * 1024; // 50KB
const DEFAULT_TIMEOUT = 30_000; // 30 seconds

// ============================================================================
// Security: Command Whitelist (DISABLED - all commands allowed)
// ============================================================================

// Whitelist disabled per user request - all commands are now allowed
export const COMMAND_WHITELIST: string[] = [];

// Flag to enable/disable whitelist checking
export const WHITELIST_ENABLED = false;

// ============================================================================
// Security: Command Blacklist (Minimal - only catastrophic operations)
// ============================================================================

// Only block truly catastrophic system operations
// User explicitly requested: delete, permission changes, etc. all allowed
export const COMMAND_BLACKLIST: RegExp[] = [
  /\bformat\s+[a-z]:/i,        // Format disk drives (Windows)
  /Format-Volume/i,            // Format disk (PowerShell)
  /\bshutdown\b/i,             // System shutdown
  /\breboot\b/i,               // System reboot
  /Stop-Computer/i,            // Shutdown (PowerShell)
  /Restart-Computer/i,         // Reboot (PowerShell)
];

// ============================================================================
// Security Validation
// ============================================================================

export function isCommandWhitelisted(command: string): boolean {
  // Whitelist disabled - all commands allowed
  if (!WHITELIST_ENABLED) return true;
  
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
    'Execute a shell command in a controlled environment. Most commands are allowed including file operations, git, npm, scripts, etc. Only catastrophic system operations (format disk, shutdown) are blocked. 30-second timeout.',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'The shell command to execute' },
      cwd: { type: 'string', description: 'Working directory for the command. Use empty string for default.' },
    },
    required: ['command'],
  },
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
