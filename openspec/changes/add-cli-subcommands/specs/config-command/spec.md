## ADDED Requirements

### Requirement: List all configuration
The system SHALL provide `agent-core config list` that displays all resolved configuration values with their sources.

#### Scenario: List config
- **WHEN** user runs `agent-core config list`
- **THEN** the system displays each config key, its current value, and which source it came from (default, user, project, env, runtime)

#### Scenario: List config with JSON output
- **WHEN** user runs `agent-core config list --json`
- **THEN** the system outputs the full resolved config as a JSON object

### Requirement: Get a specific config value
The system SHALL provide `agent-core config get <key>` that retrieves a single config value by dotted key path.

#### Scenario: Get existing key
- **WHEN** user runs `agent-core config get provider`
- **THEN** the system prints the current value of the `provider` config key

#### Scenario: Get nested key
- **WHEN** user runs `agent-core config get providers.venus.baseURL`
- **THEN** the system prints the value at that nested path

#### Scenario: Get non-existent key
- **WHEN** user runs `agent-core config get nonexistent.key`
- **THEN** the system prints an error and exits with code 1

### Requirement: Set a config value
The system SHALL provide `agent-core config set <key> <value>` that writes a config value to either user or project config.

#### Scenario: Set value to project config
- **WHEN** user runs `agent-core config set model claude-sonnet-4-6`
- **THEN** the system writes the value to `./agent-core.json` (project-level config)

#### Scenario: Set value to user config
- **WHEN** user runs `agent-core config set model claude-sonnet-4-6 --scope user`
- **THEN** the system writes the value to `~/.agent-core/config.json` (user-level config)

### Requirement: Reset config to defaults
The system SHALL provide `agent-core config reset` that removes all overrides from a specified scope.

#### Scenario: Reset project config
- **WHEN** user runs `agent-core config reset --scope project`
- **THEN** the system removes `./agent-core.json` or resets it to defaults

#### Scenario: Reset with confirmation
- **WHEN** user runs `agent-core config reset` without `--yes`
- **THEN** the system prompts for confirmation before resetting
