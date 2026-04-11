## ADDED Requirements

### Requirement: List MCP servers
The system SHALL provide `agent-core mcp list` that displays all configured MCP servers.

#### Scenario: List servers
- **WHEN** user runs `agent-core mcp list`
- **THEN** the system displays a table of MCP servers with name, transport type, and enabled status

#### Scenario: List servers JSON
- **WHEN** user runs `agent-core mcp list --json`
- **THEN** the system outputs the MCP server configurations as a JSON array

### Requirement: Add MCP server
The system SHALL provide `agent-core mcp add <name> <command_or_url>` that adds a new MCP server configuration.

#### Scenario: Add stdio server
- **WHEN** user runs `agent-core mcp add myserver npx some-mcp-server`
- **THEN** the system adds a stdio-transport MCP server entry to the config file

#### Scenario: Add HTTP server
- **WHEN** user runs `agent-core mcp add myserver https://example.com/mcp`
- **THEN** the system adds an HTTP-transport MCP server entry to the config file

#### Scenario: Add with scope
- **WHEN** user runs `agent-core mcp add myserver npx some-server --scope user`
- **THEN** the system writes the MCP server to `~/.agent-core/mcp.json`

#### Scenario: Add duplicate name
- **WHEN** user runs `agent-core mcp add existing-name npx server` and `existing-name` already exists
- **THEN** the system prints an error and exits with code 1

### Requirement: Remove MCP server
The system SHALL provide `agent-core mcp remove <name>` that removes an MCP server.

#### Scenario: Remove existing server
- **WHEN** user runs `agent-core mcp remove myserver`
- **THEN** the system removes the server from the config file

#### Scenario: Remove non-existent server
- **WHEN** user runs `agent-core mcp remove nonexistent`
- **THEN** the system prints an error and exits with code 1

### Requirement: Enable/Disable MCP server
The system SHALL provide `agent-core mcp enable <name>` and `agent-core mcp disable <name>`.

#### Scenario: Disable server
- **WHEN** user runs `agent-core mcp disable myserver`
- **THEN** the system sets the server's enabled flag to false without removing it

#### Scenario: Enable server
- **WHEN** user runs `agent-core mcp enable myserver`
- **THEN** the system sets the server's enabled flag to true
