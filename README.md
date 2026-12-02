# Agent Core

Agent Core is a TypeScript runtime for building local AI agents. It provides a provider-backed agent loop, tool execution, session management, MCP integration, plugin loading, and lightweight CLI/HTTP/Web entry points.

This public snapshot is configured around DeepSeek's OpenAI-compatible Chat API and keeps local workflow state, tests, private docs, and internal tooling out of the repository.

## Features

- DeepSeek-backed LLM provider with streaming and non-streaming support
- Agent runner with tool calls, approvals, retries, fallback handling, and run hooks
- Built-in tools for files, shell commands, search, patching, web fetch/search, planning, teams, and worktrees
- Conversation sessions, persistence records, context budgeting, and compaction support
- MCP client support for connecting external tool servers
- Plugin system for adding tools, hooks, skills, and prompt sections
- CLI, HTTP adapter, daemon scripts, and a simple Web dashboard
- Repository map utilities based on tree-sitter parsing and ranking

## Quick Start

```bash
git clone https://github.com/zxy1553/agent-core.git
cd agent-core
npm install
cp .env.example .env
```

Edit `.env` and set your DeepSeek API key:

```bash
DEEPSEEK_API_KEY=your_deepseek_api_key_here
DEEPSEEK_BASE_URL=https://api.deepseek.com
```

Build the project:

```bash
npm run build
```

Run the CLI in development mode:

```bash
npm run cli -- --help
```

Start the Web dashboard:

```bash
npm run serve
```

The dashboard is served from `web/` and defaults to `http://localhost:3456`.

## Configuration

Agent Core reads configuration from environment variables and optional local config files. The repository includes `agent-core.example.json` as a safe starting point.

Minimal environment setup:

```bash
LLM_PROVIDER=deepseek
DEEPSEEK_API_KEY=your_deepseek_api_key_here
DEEPSEEK_BASE_URL=https://api.deepseek.com
DEEPSEEK_MODEL=deepseek-v4-flash
```

Local files such as `.env`, `agent-core.json`, and `mcp.json` are intentionally ignored because they can contain credentials, machine-specific paths, or private server settings.

## Common Commands

```bash
npm run build              # Compile TypeScript
npm run dev                # Watch-mode TypeScript build
npm run lint               # Run ESLint on src/
npm run cli -- --help      # Show CLI commands
npm run serve              # Start the Web dashboard
npm run server             # Start the HTTP server entry point
npm run daemon             # Start the daemon entry point
node verify-models.js      # Check configured DeepSeek model access
```

## Project Layout

```text
src/
  adapters/        Presentation adapters such as HTTP
  cli/             Command-line dispatcher and command groups
  daemon/          Background task daemon
  fallback/        Model availability and fallback handling
  hooks/           Runtime hook configuration and execution
  http/            HTTP transport and SSE parsing
  llm/             Provider abstraction and DeepSeek provider
  mcp/             Model Context Protocol client
  plugins/         Plugin discovery and loading
  repoMap/         Repository parsing, graphing, and ranking
  tools/           Built-in tool definitions
  worktree/        Git worktree isolation support
web/               Lightweight Web dashboard
scripts/           Development entry points and utility scripts
```

## Using Agent Core as a Library

```ts
import { bootstrap, runAgent } from 'agent-core';

const { agent } = await bootstrap();
const result = await runAgent(
  agent,
  'Inspect this repository and summarize the architecture.',
);

console.log(result);
```

## Public Snapshot Notes

This repository is a sanitized public release. The following are intentionally not included:

- test files
- private/local documentation
- local agent state
- internal workflow metadata
- machine-specific MCP configuration
- secrets, API keys, and local runtime files

If you use this project as a base, create your own `.env`, `agent-core.json`, and `mcp.json` locally.

## License

MIT
