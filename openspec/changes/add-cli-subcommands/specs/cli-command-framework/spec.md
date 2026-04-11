## ADDED Requirements

### Requirement: CLI entry point with subcommand dispatch
The system SHALL provide a `agent-core` binary entry point that dispatches to subcommands based on the first positional argument. When no subcommand is given, it SHALL start the interactive chat session.

#### Scenario: Run with subcommand
- **WHEN** user runs `agent-core config list`
- **THEN** the dispatcher routes to the `config` command group's `list` action

#### Scenario: Run with no arguments
- **WHEN** user runs `agent-core` with no arguments
- **THEN** the system starts the interactive chat session (same as `npm run chat`)

#### Scenario: Run with unknown subcommand
- **WHEN** user runs `agent-core foobar`
- **THEN** the system prints an error message listing available subcommands and exits with code 1

### Requirement: Global help flag
The system SHALL support `--help` (and `-h`) at every level: root, group, and action.

#### Scenario: Root help
- **WHEN** user runs `agent-core --help`
- **THEN** the system prints a list of all command groups with descriptions and exits with code 0

#### Scenario: Group help
- **WHEN** user runs `agent-core config --help`
- **THEN** the system prints all actions available under `config` with descriptions

#### Scenario: Action help
- **WHEN** user runs `agent-core config set --help`
- **THEN** the system prints usage, positional arguments, and options for `config set`

### Requirement: JSON output mode
All subcommands SHALL support a `--json` flag that outputs structured JSON to stdout instead of human-readable text.

#### Scenario: JSON output
- **WHEN** user runs `agent-core config list --json`
- **THEN** the system outputs a valid JSON object to stdout and exits with code 0

#### Scenario: JSON output on error
- **WHEN** user runs a command with `--json` that fails
- **THEN** the system outputs `{"error": "<message>"}` to stdout and exits with a non-zero code

### Requirement: Version flag
The system SHALL support `--version` (and `-v`) that prints the package version.

#### Scenario: Version output
- **WHEN** user runs `agent-core --version`
- **THEN** the system prints the version from package.json and exits with code 0

### Requirement: Command auto-registration
Command modules SHALL self-register with the `CommandRegistry`. The registry SHALL discover all commands at startup.

#### Scenario: Command registration
- **WHEN** a new command file is added to `src/cli/commands/`
- **THEN** the command is available via the CLI after rebuild without modifying the dispatcher

### Requirement: Lazy bootstrap
Commands SHALL declare their initialization requirements. The CLI entry point SHALL only initialize what the command needs.

#### Scenario: Config-only command
- **WHEN** user runs `agent-core config list`
- **THEN** the system loads config and logger but does NOT initialize the LLM client

#### Scenario: Full bootstrap command
- **WHEN** user runs `agent-core doctor`
- **THEN** the system performs full bootstrap including LLM client initialization
