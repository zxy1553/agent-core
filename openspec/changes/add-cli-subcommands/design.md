## Context

agent-core currently uses npm scripts as entry points (`npm run chat`, `npm run serve`, `npm run tui`) with manual `process.argv` parsing. There is no `bin` entry in package.json and no unified CLI dispatcher. The codebase already has rich internal APIs for config (`src/config.ts`), MCP (`src/mcp/`), plugins (`src/plugins/`), hooks (`src/hooks/`), sessions (`src/session.ts`), and agents (`src/agents.ts`) -- but none of these are exposed as CLI subcommands. No external CLI framework (commander, yargs) is currently used.

## Goals / Non-Goals

**Goals:**
- Provide a unified `agent-core` CLI binary with subcommand dispatch (`agent-core config list`, `agent-core mcp add`, etc.)
- Cover the same surface area as Claude Code's CLI: config, mcp, model, hook, plugin, skill, session, agent, doctor
- Support `--json` output on all commands for scripting/CI
- Support `--help` on every command and subcommand
- Keep the existing npm scripts and slash commands working unchanged
- Stay consistent with the codebase's minimal-dependency philosophy

**Non-Goals:**
- Auth/login subcommands (no auth system exists yet)
- Remote control or cloud session management
- Replacing the interactive REPL slash commands
- Adding a GUI or TUI-specific subcommands

## Decisions

### Decision 1: No external CLI framework -- keep manual dispatch

**Rationale:** The codebase consistently uses manual `process.argv` parsing with no external dependencies. Adding commander/yargs would be a style break. The subcommand structure is simple enough (2 levels max: `agent-core <group> <action>`) to handle with a lightweight custom dispatcher.

**Alternatives considered:**
- `commander`: Popular, but adds a dependency the project avoids
- `yargs`: More complex than needed for 2-level dispatch

**Implementation:** A `CommandRegistry` class that maps `[group, action]` tuples to handler functions. Each command module self-registers.

### Decision 2: One file per command group

**Rationale:** Keeps the codebase organized and allows independent testing. Each command group (`config`, `mcp`, `model`, etc.) lives in its own file under `src/cli/commands/`.

**File structure:**
```
src/cli/
  index.ts              # Entry point, dispatcher
  types.ts              # Command interfaces
  registry.ts           # CommandRegistry class
  formatter.ts          # Output formatting (table, json, plain)
  commands/
    config.ts           # config list|get|set|reset
    mcp.ts              # mcp list|add|remove|enable|disable
    model.ts            # model list|get|set
    hook.ts             # hook list|add|remove|enable|disable
    plugin.ts           # plugin list|install|uninstall|enable|disable
    skill.ts            # skill list|show
    session.ts          # session list|show|delete|export
    agent.ts            # agent list|show
    doctor.ts           # doctor (standalone)
    chat.ts             # default interactive mode (delegates to existing chat.ts)
```

### Decision 3: Command interface design

Each command implements a simple interface:

```typescript
interface CLICommand {
  /** Group name (e.g., "config", "mcp"). Empty string for root commands. */
  group: string;
  /** Action name (e.g., "list", "add"). Empty string for group-level commands like "doctor". */
  action: string;
  /** One-line description for help text */
  description: string;
  /** Named options this command accepts */
  options?: CLIOption[];
  /** Positional arguments this command accepts */
  positionals?: CLIPositional[];
  /** Handler function */
  execute(args: ParsedArgs): Promise<CLIResult>;
}

interface CLIOption {
  name: string;        // e.g., "scope"
  alias?: string;      // e.g., "s"
  description: string;
  type: 'string' | 'boolean' | 'number';
  required?: boolean;
  default?: unknown;
}

interface CLIPositional {
  name: string;
  description: string;
  required?: boolean;
}

interface CLIResult {
  exitCode: number;
  /** Structured data for --json output */
  data?: unknown;
  /** Human-readable output (ignored when --json) */
  text?: string;
}
```

### Decision 4: Each command group delegates to existing internal APIs

Commands do NOT reimplement business logic. They call existing functions:
- `config` commands -> `resolveConfig()`, `saveConfig()` from `src/config.ts`
- `mcp` commands -> `McpConnectionManager` from `src/mcp/`
- `plugin` commands -> `PluginManager` from `src/plugins/`
- `hook` commands -> read/write hooks config sections
- `session` commands -> session file listing/reading from `src/session.ts`
- `doctor` -> probes provider connectivity, checks tool availability, validates config

### Decision 5: bin entry and global install

Add to `package.json`:
```json
{
  "bin": {
    "agent-core": "./dist/cli/index.js"
  }
}
```

The entry point file starts with `#!/usr/bin/env node` and bootstraps minimally (config + logger only, no LLM client) unless the command requires it (e.g., `doctor` needs provider connectivity check).

### Decision 6: Lazy bootstrap -- only init what's needed

Most subcommands only need config and filesystem access. Full `bootstrap()` (which inits the LLM client) is expensive and unnecessary for `config list` or `session list`. Commands declare their bootstrap requirements:

```typescript
interface CLICommand {
  // ...
  /** What level of initialization this command needs */
  requires?: 'none' | 'config' | 'full';
}
```

- `none`: No initialization (help, version)
- `config`: Load config + logger only (most commands)
- `full`: Full bootstrap including LLM client (doctor, chat)

## Architecture

```
                          agent-core <group> <action> [args] [--flags]
                                          |
                                    src/cli/index.ts
                                          |
                                   CommandRegistry
                                   /      |       \
                          parseArgs   findCommand   formatOutput
                                          |
                         ┌────────────────┼────────────────┐
                         |                |                |
                    config.ts         mcp.ts          doctor.ts  ...
                         |                |                |
                    resolveConfig   McpConnMgr      probeProvider
                    saveConfig      loadMcpConfig   validateConfig
                    (src/config.ts) (src/mcp/)      checkTools
```

## Risks / Trade-offs

- **[Risk] Config mutation from CLI may conflict with running server** -> Mitigation: CLI commands that write config warn if a server process is detected; changes take effect on next restart.
- **[Risk] Custom arg parser may have edge cases** -> Mitigation: Comprehensive test suite; keep parsing simple (no complex flag combinations).
- **[Risk] MCP add/remove requires careful JSON serialization** -> Mitigation: Use existing `McpConnectionManager` APIs; validate with Zod before writing.
- **[Trade-off] No external CLI framework means manual help generation** -> Acceptable: help formatting is simple enough; avoids dependency.
- **[Trade-off] Lazy bootstrap adds complexity** -> Acceptable: Startup time matters for CLI UX; worth the branching.

## Open Questions

- Should `agent-core chat` replace `npm run chat` as the primary interactive entry point, or remain a thin wrapper?
- Should we support command aliases (e.g., `agent-core c` for `config`)?
- Exact binary name: `agent-core` vs `ac` vs configurable?
