/**
 * CLI Command Framework -- Types
 *
 * Core interfaces for the subcommand system: command definitions,
 * argument parsing, option declarations, and output formatting.
 */

// ---------------------------------------------------------------------------
// Parsed arguments from argv
// ---------------------------------------------------------------------------

/** Result of parsing process.argv */
export interface ParsedArgs {
  /** Command group (e.g., "config", "mcp"). Empty string for root. */
  group: string;
  /** Action within the group (e.g., "list", "add"). Empty string for group-level. */
  action: string;
  /** Positional arguments after group and action */
  positionals: string[];
  /** Named flags (--key value or --flag) */
  flags: Record<string, string | boolean>;
}

// ---------------------------------------------------------------------------
// Command definition
// ---------------------------------------------------------------------------

/** Bootstrap level required by a command */
export type BootstrapLevel = 'none' | 'config' | 'full';

/** Declares a named option for a command */
export interface CLIOption {
  /** Long name without dashes (e.g., "scope") */
  name: string;
  /** Single-char alias without dash (e.g., "s") */
  alias?: string;
  /** Help text */
  description: string;
  /** Value type */
  type: 'string' | 'boolean' | 'number';
  /** Whether the option is mandatory */
  required?: boolean;
  /** Default value when not provided */
  default?: string | boolean | number;
}

/** Declares a positional argument */
export interface CLIPositional {
  /** Name shown in usage (e.g., "<key>") */
  name: string;
  /** Help text */
  description: string;
  /** Whether the positional is mandatory */
  required?: boolean;
}

/** Structured result returned by command handlers */
export interface CLIResult {
  /** Process exit code (0 = success) */
  exitCode: number;
  /** Structured data for --json output */
  data?: unknown;
  /** Human-readable output (ignored when --json is active) */
  text?: string;
}

/** A single CLI subcommand definition */
export interface CLICommand {
  /** Group name (e.g., "config", "mcp"). Empty string for root commands like "doctor". */
  group: string;
  /** Action name (e.g., "list", "add"). Empty string for group-level commands. */
  action: string;
  /** One-line description for help text */
  description: string;
  /** Named options this command accepts */
  options?: CLIOption[];
  /** Positional arguments this command accepts */
  positionals?: CLIPositional[];
  /** What level of initialization this command needs. Default: 'config' */
  requires?: BootstrapLevel;
  /** Handler function */
  execute(args: ParsedArgs, ctx: CommandContext): Promise<CLIResult>;
}

// ---------------------------------------------------------------------------
// Command context (injected into handlers)
// ---------------------------------------------------------------------------

/** Runtime context passed to every command handler */
export interface CommandContext {
  /** Current working directory */
  cwd: string;
  /** Whether --json flag is active */
  json: boolean;
  /** Resolved config (available when requires >= 'config') */
  config?: unknown;
}
