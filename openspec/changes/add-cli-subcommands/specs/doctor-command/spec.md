## ADDED Requirements

### Requirement: Run system diagnostics
The system SHALL provide `agent-core doctor` that checks system health and reports issues.

#### Scenario: All checks pass
- **WHEN** user runs `agent-core doctor` and all checks pass
- **THEN** the system prints a green checkmark for each check and exits with code 0

#### Scenario: Some checks fail
- **WHEN** user runs `agent-core doctor` and some checks fail
- **THEN** the system prints a red X for failed checks with remediation hints and exits with code 1

### Requirement: Environment check
The doctor command SHALL verify the runtime environment.

#### Scenario: Check Node.js version
- **WHEN** doctor runs the environment check
- **THEN** it verifies Node.js version meets minimum requirements (>=18)

#### Scenario: Check required env vars
- **WHEN** doctor runs the environment check
- **THEN** it verifies that provider API keys are configured (via env vars or config)

### Requirement: Provider connectivity check
The doctor command SHALL test connectivity to the configured LLM provider.

#### Scenario: Provider reachable
- **WHEN** doctor tests the active provider and it responds
- **THEN** it displays a success message with the provider name and model

#### Scenario: Provider unreachable
- **WHEN** doctor tests the active provider and it fails to connect
- **THEN** it displays the error and suggests checking API key and network

### Requirement: Configuration validation
The doctor command SHALL validate all configuration files against their Zod schemas.

#### Scenario: Valid config
- **WHEN** doctor validates config files and they pass schema validation
- **THEN** it displays a success message

#### Scenario: Invalid config
- **WHEN** doctor validates config files and finds schema errors
- **THEN** it displays the specific validation errors with file paths

### Requirement: Tool availability check
The doctor command SHALL verify that registered tools are functional.

#### Scenario: Tools available
- **WHEN** doctor checks tool availability
- **THEN** it displays the count of registered tools and any that failed to initialize

### Requirement: MCP server check
The doctor command SHALL test connectivity to configured MCP servers.

#### Scenario: MCP servers healthy
- **WHEN** doctor checks MCP servers and they respond
- **THEN** it displays a success message for each server with tool count

#### Scenario: MCP server unreachable
- **WHEN** doctor checks an MCP server that fails to connect
- **THEN** it displays the error with the server name and transport type
