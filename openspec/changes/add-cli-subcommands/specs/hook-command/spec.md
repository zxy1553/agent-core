## ADDED Requirements

### Requirement: List hooks
The system SHALL provide `agent-core hook list` that displays all configured hooks.

#### Scenario: List hooks
- **WHEN** user runs `agent-core hook list`
- **THEN** the system displays all hooks with their event type, command, and enabled status

### Requirement: Add hook
The system SHALL provide `agent-core hook add <event> <command>` that adds a new hook.

#### Scenario: Add hook
- **WHEN** user runs `agent-core hook add onAfterToolExec "npm run lint"`
- **THEN** the system adds the hook to the config and confirms

#### Scenario: Add hook with matcher
- **WHEN** user runs `agent-core hook add onAfterToolExec "npm run lint" --match "write_file"`
- **THEN** the system adds the hook with a tool name matcher

### Requirement: Remove hook
The system SHALL provide `agent-core hook remove <index>` that removes a hook by its index in the list.

#### Scenario: Remove hook
- **WHEN** user runs `agent-core hook remove 0`
- **THEN** the system removes the first hook from the config

### Requirement: Enable/Disable hook
The system SHALL provide `agent-core hook enable <index>` and `agent-core hook disable <index>`.

#### Scenario: Disable hook
- **WHEN** user runs `agent-core hook disable 0`
- **THEN** the system sets the hook's enabled flag to false

#### Scenario: Enable hook
- **WHEN** user runs `agent-core hook enable 0`
- **THEN** the system sets the hook's enabled flag to true
