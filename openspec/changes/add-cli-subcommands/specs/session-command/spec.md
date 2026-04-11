## ADDED Requirements

### Requirement: List sessions
The system SHALL provide `agent-core session list` that displays saved conversation sessions.

#### Scenario: List sessions
- **WHEN** user runs `agent-core session list`
- **THEN** the system displays sessions with ID, creation date, message count, and model used

### Requirement: Show session details
The system SHALL provide `agent-core session show <id>` that displays details of a specific session.

#### Scenario: Show session
- **WHEN** user runs `agent-core session show abc123`
- **THEN** the system displays the session's metadata, message count, token usage, and last activity

### Requirement: Delete session
The system SHALL provide `agent-core session delete <id>` that removes a saved session.

#### Scenario: Delete session
- **WHEN** user runs `agent-core session delete abc123`
- **THEN** the system removes the session file and confirms deletion

#### Scenario: Delete with confirmation
- **WHEN** user runs `agent-core session delete abc123` without `--yes`
- **THEN** the system prompts for confirmation before deleting

### Requirement: Export session
The system SHALL provide `agent-core session export <id>` that exports a session to JSON or Markdown.

#### Scenario: Export as JSON
- **WHEN** user runs `agent-core session export abc123 --format json`
- **THEN** the system writes the session as JSON to stdout or to a file if `--output` is specified

#### Scenario: Export as Markdown
- **WHEN** user runs `agent-core session export abc123 --format md`
- **THEN** the system writes the session as formatted Markdown
