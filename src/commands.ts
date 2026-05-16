/**
 * Custom Commands -- Feature #45
 *
 * User-defined reusable prompt templates as slash commands.
 * Commands are discovered from .agent-core/commands/*.md files with JSON
 * frontmatter. Supports $ARGUMENTS templating for dynamic prompt generation.
 *
 * Reference implementations:
 *   - OpenCode: .opencode/commands/*.md with YAML frontmatter
 *   - Gemini CLI: .gemini/commands/*.toml with TOML format
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { getLogger } from './logger';

function log() {
  return getLogger().child('Commands');
}

// ============================================================================
// Constants
// ============================================================================

const AGENT_CORE_DIR = '.agent-core';
const COMMANDS_DIR = 'commands';

// ============================================================================
// Types
// ============================================================================

/**
 * Frontmatter schema for command files.
 */
export interface CommandFrontmatter {
  /** Command name (used as /<name>). Defaults to filename without .md */
  name?: string;

  /** Description shown in /help */
  description?: string;

  /** Override model for this command */
  model?: string;

  /** Override agent for this command */
  agent?: string;

  /** Whether to auto-execute without confirmation */
  autoExecute?: boolean;
}

/**
 * Represents a discovered custom command.
 */
export interface CommandDefinition {
  /** Command name (without leading /) */
  name: string;

  /** Description for /help */
  description: string;

  /** Raw prompt template */
  prompt: string;

  /** Optional model override */
  model?: string;

  /** Optional agent override */
  agent?: string;

  /** Auto-execute flag */
  autoExecute?: boolean;

  /** Source file path */
  sourcePath: string;
}

/**
 * Context for rendering command prompts.
 */
export interface CommandRenderContext {
  /** Current working directory */
  cwd?: string;

  /** Current username */
  user?: string;
}

// ============================================================================
// Discovery
// ============================================================================

/**
 * Discover custom commands from project and user directories.
 *
 * Priority order (later overrides earlier):
 * 1. User commands: ~/.agent-core/commands/*.md
 * 2. Project commands: <project>/.agent-core/commands/*.md
 *
 * @param cwd Current working directory (defaults to process.cwd())
 * @param homeDir Home directory (defaults to os.homedir())
 * @returns Array of discovered commands, sorted by name
 */
export async function discoverCommands(
  cwd?: string,
  homeDir?: string,
): Promise<CommandDefinition[]> {
  const effectiveCwd = cwd ?? process.cwd();
  const effectiveHome = homeDir ?? os.homedir();
  const commandMap = new Map<string, CommandDefinition>();

  // Tier 1: User commands (~/.agent-core/commands/)
  const userCommandsDir = path.join(effectiveHome, AGENT_CORE_DIR, COMMANDS_DIR);
  const userCommands = await discoverCommandsFromDir(userCommandsDir);
  for (const cmd of userCommands) {
    commandMap.set(cmd.name, cmd);
  }

  // Tier 2: Project commands (.agent-core/commands/ in CWD) -- highest precedence
  const projectCommandsDir = path.join(effectiveCwd, AGENT_CORE_DIR, COMMANDS_DIR);
  const projectCommands = await discoverCommandsFromDir(projectCommandsDir);
  for (const cmd of projectCommands) {
    commandMap.set(cmd.name, cmd);
  }

  // Convert to sorted array
  const result = Array.from(commandMap.values());
  result.sort((a, b) => a.name.localeCompare(b.name));
  return result;
}

/**
 * Discover commands from a single directory.
 */
async function discoverCommandsFromDir(
  dir: string,
): Promise<CommandDefinition[]> {
  const commands: CommandDefinition[] = [];

  // Check if directory exists
  try {
    await fs.promises.access(dir);
  } catch {
    return commands;
  }

  // Read directory contents
  let files: string[];
  try {
    files = await fs.promises.readdir(dir);
  } catch (err) {
    log().warn('Failed to read commands directory', {
      dir,
      error: err instanceof Error ? err.message : String(err),
    });
    return commands;
  }

  // Process each .md file
  for (const file of files) {
    if (!file.endsWith('.md')) continue;

    const filePath = path.join(dir, file);
    const cmd = await parseCommandFile(filePath);

    if (cmd) {
      commands.push(cmd);
    }
  }

  return commands;
}

// ============================================================================
// Parsing
// ============================================================================

/**
 * Parse a command file and extract its definition.
 *
 * @param filePath Path to the .md file
 * @returns CommandDefinition or null if parsing fails
 */
export async function parseCommandFile(
  filePath: string,
): Promise<CommandDefinition | null> {
  let content: string;
  try {
    content = await fs.promises.readFile(filePath, 'utf-8');
  } catch (err) {
    log().warn('Failed to read command file', {
      path: filePath,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }

  // Parse frontmatter and prompt
  const parsed = parseFrontmatter(content, filePath);
  if (!parsed) return null;

  const { frontmatter, prompt } = parsed;

  // Derive name from filename if not specified
  const fileName = path.basename(filePath, '.md');
  const name = frontmatter.name || fileName;

  // Validate name (alphanumeric, dash, underscore only)
  if (!isValidCommandName(name)) {
    log().warn('Invalid command name', {
      path: filePath,
      name,
    });
    return null;
  }

  return {
    name,
    description: frontmatter.description || `Custom command: ${name}`,
    prompt,
    model: frontmatter.model,
    agent: frontmatter.agent,
    autoExecute: frontmatter.autoExecute,
    sourcePath: filePath,
  };
}

/**
 * Parse JSON frontmatter from markdown content.
 *
 * Expects format:
 * ```
 * ---
 * { "name": "cmd", "description": "..." }
 * ---
 * Prompt content here...
 * ```
 */
function parseFrontmatter(
  content: string,
  filePath: string,
): { frontmatter: CommandFrontmatter; prompt: string } | null {
  // Check for frontmatter delimiters
  if (!content.startsWith('---')) {
    // No frontmatter -- entire content is the prompt
    return {
      frontmatter: {},
      prompt: content.trim(),
    };
  }

  // Find closing delimiter
  const closeIdx = content.indexOf('---', 3);
  if (closeIdx === -1) {
    log().warn('Unclosed frontmatter in command file', { path: filePath });
    return null;
  }

  // Extract frontmatter JSON
  const frontmatterStr = content.slice(3, closeIdx).trim();
  const prompt = content.slice(closeIdx + 3).trim();

  // Parse JSON
  let frontmatter: CommandFrontmatter;
  try {
    frontmatter = JSON.parse(frontmatterStr) as CommandFrontmatter;
  } catch (err) {
    log().warn('Failed to parse frontmatter JSON', {
      path: filePath,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }

  return { frontmatter, prompt };
}

/**
 * Validate command name (alphanumeric, dash, underscore only).
 */
function isValidCommandName(name: string): boolean {
  return /^[a-zA-Z0-9_-]+$/.test(name);
}

// ============================================================================
// Rendering
// ============================================================================

/**
 * Placeholder patterns for template substitution.
 */
const PLACEHOLDERS = {
  ARGUMENTS: /\$ARGUMENTS/g,
  CWD: /\$CWD/g,
  DATE: /\$DATE/g,
  USER: /\$USER/g,
} as const;

/**
 * Render a command prompt with argument substitution.
 *
 * @param cmd Command definition
 * @param args User-provided arguments
 * @param context Rendering context (cwd, user)
 * @returns Rendered prompt string
 */
export function renderCommandPrompt(
  cmd: CommandDefinition,
  args: string,
  context: CommandRenderContext = {},
): string {
  let prompt = cmd.prompt;

  // Replace $ARGUMENTS
  if (prompt.includes('$ARGUMENTS')) {
    prompt = prompt.replace(PLACEHOLDERS.ARGUMENTS, args);
  } else {
    // If no $ARGUMENTS placeholder, append args to the end
    if (args) {
      prompt = `${prompt}\n\n${args}`;
    }
  }

  // Replace $CWD
  prompt = prompt.replace(
    PLACEHOLDERS.CWD,
    context.cwd ?? process.cwd(),
  );

  // Replace $DATE
  prompt = prompt.replace(
    PLACEHOLDERS.DATE,
    new Date().toISOString().split('T')[0],
  );

  // Replace $USER
  prompt = prompt.replace(
    PLACEHOLDERS.USER,
    context.user ?? os.userInfo().username,
  );

  return prompt.trim();
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Get the list of available placeholders for documentation.
 */
export function getAvailablePlaceholders(): string[] {
  return Object.keys(PLACEHOLDERS);
}
