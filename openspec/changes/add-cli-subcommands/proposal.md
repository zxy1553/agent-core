## Why

agent-core currently has no CLI subcommand system. All entry points are npm scripts (`npm run chat`, `npm run serve`) with manual `--flag` parsing. Users cannot run structured commands like `agent config list`, `agent mcp add`, or `agent doctor` from the terminal. This limits discoverability, composability, and parity with mature agent CLIs (Claude Code, Codex, aider). Adding a proper subcommand framework enables power-user workflows, scripting, CI integration, and a professional CLI experience.

## What Changes

- Add a **CLI subcommand dispatcher** with nested command routing (e.g., `agent config set key value`)
- Add **`config` subcommand group**: `list`, `set`, `get`, `reset` -- manage layered configuration from the terminal
- Add **`mcp` subcommand group**: `list`, `add`, `remove`, `enable`, `disable` -- manage MCP server connections
- Add **`model` subcommand group**: `list`, `get`, `set` -- view and switch LLM providers/models
- Add **`hook` subcommand group**: `list`, `add`, `remove`, `enable`, `disable` -- manage declarative hooks
- Add **`plugin` subcommand group**: `list`, `install`, `uninstall`, `enable`, `disable` -- manage plugins
- Add **`skill` subcommand group**: `list`, `show` -- discover and inspect available skills
- Add **`session` subcommand group**: `list`, `show`, `delete`, `export` -- manage saved sessions
- Add **`doctor` subcommand**: system diagnostics (env check, provider connectivity, tool availability, config validation)
- Add **`agent` subcommand group**: `list`, `show` -- discover and inspect agent definitions
- Add a **`bin` entry** in package.json for a global `agent-core` (or configurable) binary
- Ensure all subcommands support `--json` output for scripting and `--help` for discoverability

## Capabilities

### New Capabilities
- `cli-command-framework`: Core subcommand dispatcher with nested routing, help generation, `--json` output, and `bin` entry point
- `config-command`: `config list|get|set|reset` subcommands for managing layered JSON configuration
- `mcp-command`: `mcp list|add|remove|enable|disable` subcommands for MCP server management
- `model-command`: `model list|get|set` subcommands for LLM provider/model management
- `hook-command`: `hook list|add|remove|enable|disable` subcommands for declarative hook management
- `plugin-command`: `plugin list|install|uninstall|enable|disable` subcommands for plugin lifecycle
- `skill-command`: `skill list|show` subcommands for skill discovery and inspection
- `session-command`: `session list|show|delete|export` subcommands for session management
- `doctor-command`: System diagnostics subcommand (env, providers, tools, config validation)
- `agent-command`: `agent list|show` subcommands for agent definition discovery

### Modified Capabilities
<!-- No existing spec-level requirements are changing. The existing CLI adapter, config system, MCP manager, plugin system, and hook system remain unchanged -- we are adding a new surface (CLI subcommands) that reads from and writes to their existing APIs. -->

## Impact

- **New files**: `src/cli/` directory with command framework + individual command modules
- **package.json**: Add `bin` field pointing to new entry point
- **Existing systems read (not modified)**: Config (`src/config.ts`), MCP (`src/mcp/`), Plugins (`src/plugins/`), Hooks (`src/hooks/`), Sessions (`src/session.ts`), Agent definitions, Skill discovery
- **Dependencies**: May add a lightweight CLI framework (e.g., `commander`, `yargs`) or keep manual parsing consistent with existing codebase style
- **No breaking changes**: All existing npm scripts and slash commands remain untouched

### Non-goals
- Replacing existing slash commands inside the interactive REPL
- Replacing existing npm scripts (they remain as convenience aliases)
- Adding authentication/login subcommands (out of scope for now)
- Remote control or cloud session management
