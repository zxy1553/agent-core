## ADDED Requirements

### Requirement: List agent definitions
The system SHALL provide `agent-core agent list` that displays all discovered agent definitions.

#### Scenario: List agents
- **WHEN** user runs `agent-core agent list`
- **THEN** the system displays agents with name, source (user/project/builtin), model, and description

### Requirement: Show agent details
The system SHALL provide `agent-core agent show <name>` that displays the full configuration of an agent definition.

#### Scenario: Show existing agent
- **WHEN** user runs `agent-core agent show code-reviewer`
- **THEN** the system displays the agent's name, model, instructions, tools, and source file path

#### Scenario: Show non-existent agent
- **WHEN** user runs `agent-core agent show nonexistent`
- **THEN** the system prints an error listing available agents and exits with code 1
