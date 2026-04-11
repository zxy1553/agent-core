## 1. CLI Command Framework

- [x] 1.1 Create `src/cli/types.ts` with CLICommand, CLIOption, CLIPositional, CLIResult, ParsedArgs interfaces (test: `src/__tests__/cli-types.test.ts`)
- [x] 1.2 Create `src/cli/registry.ts` with CommandRegistry class -- register, find, list commands (test: `src/__tests__/cli-registry.test.ts`)
- [x] 1.3 Create `src/cli/parser.ts` with argument parser -- extract group, action, positionals, flags from argv (test: `src/__tests__/cli-parser.test.ts`)
- [x] 1.4 Create `src/cli/formatter.ts` with output formatting -- table, json, plain text, help generation (test: `src/__tests__/cli-formatter.test.ts`)
- [x] 1.5 Create `src/cli/index.ts` entry point with `#!/usr/bin/env node`, lazy bootstrap, dispatch loop (test: `src/__tests__/cli-entry.test.ts`)
- [x] 1.6 Add `bin` field to package.json pointing to `dist/cli/index.js`
- [x] 1.7 Wire `--help`, `-h`, `--version`, `-v` global flags

## 2. Config Command

- [x] 2.1 Create `src/cli/commands/config.ts` with `config list` action (test: `src/__tests__/cli-config.test.ts`)
- [x] 2.2 Add `config get <key>` action with dotted key path support
- [x] 2.3 Add `config set <key> <value>` action with `--scope user|project`
- [x] 2.4 Add `config reset` action with `--scope` and `--yes` flags

## 3. MCP Command

- [x] 3.1 Create `src/cli/commands/mcp.ts` with `mcp list` action (test: `src/__tests__/cli-mcp.test.ts`)
- [x] 3.2 Add `mcp add <name> <command_or_url>` action with `--scope` flag and transport auto-detection
- [x] 3.3 Add `mcp remove <name>` action
- [x] 3.4 Add `mcp enable <name>` and `mcp disable <name>` actions

## 4. Model Command

- [x] 4.1 Create `src/cli/commands/model.ts` with `model list` action (test: `src/__tests__/cli-model.test.ts`)
- [x] 4.2 Add `model get` action showing current provider and model
- [x] 4.3 Add `model set <model>` action with `--provider` flag

## 5. Hook Command

- [x] 5.1 Create `src/cli/commands/hook.ts` with `hook list` action (test: `src/__tests__/cli-hook.test.ts`)
- [x] 5.2 Add `hook add <event> <command>` action with `--match` flag
- [x] 5.3 Add `hook remove <index>` action
- [x] 5.4 Add `hook enable <index>` and `hook disable <index>` actions

## 6. Plugin Command

- [x] 6.1 Create `src/cli/commands/plugin.ts` with `plugin list` action (test: `src/__tests__/cli-plugin.test.ts`)
- [x] 6.2 Add `plugin install <name>` action with `--scope` flag
- [x] 6.3 Add `plugin uninstall <name>` action
- [x] 6.4 Add `plugin enable <name>` and `plugin disable <name>` actions

## 7. Session Command

- [x] 7.1 Create `src/cli/commands/session.ts` with `session list` action (test: `src/__tests__/cli-session.test.ts`)
- [x] 7.2 Add `session show <id>` action
- [x] 7.3 Add `session delete <id>` action with `--yes` flag
- [x] 7.4 Add `session export <id>` action with `--format json|md` and `--output` flags

## 8. Skill & Agent Commands

- [x] 8.1 Create `src/cli/commands/skill.ts` with `skill list` and `skill show <name>` actions (test: `src/__tests__/cli-skill.test.ts`)
- [x] 8.2 Create `src/cli/commands/agent.ts` with `agent list` and `agent show <name>` actions (test: `src/__tests__/cli-agent.test.ts`)

## 9. Doctor Command

- [x] 9.1 Create `src/cli/commands/doctor.ts` with environment check (Node version, env vars) (test: `src/__tests__/cli-doctor.test.ts`)
- [x] 9.2 Add provider connectivity check (LLM provider ping)
- [x] 9.3 Add config validation check (Zod schema validation of all config files)
- [x] 9.4 Add tool availability check and MCP server connectivity check

## 10. Integration & Polish

- [x] 10.1 Add `npm run cli` script to package.json for development convenience
- [x] 10.2 Run `npm run build` and verify all commands compile
- [x] 10.3 Run `npm run lint` and fix any issues
- [x] 10.4 Manual smoke test: `agent-core --help`, `agent-core config list`, `agent-core doctor`
