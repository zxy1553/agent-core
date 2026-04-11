## ADDED Requirements

### Requirement: List skills
The system SHALL provide `agent-core skill list` that displays all discovered skills from plugins and local directories.

#### Scenario: List skills
- **WHEN** user runs `agent-core skill list`
- **THEN** the system displays skills with name, source (plugin name or local), and description

### Requirement: Show skill details
The system SHALL provide `agent-core skill show <name>` that displays the full content and metadata of a skill.

#### Scenario: Show existing skill
- **WHEN** user runs `agent-core skill show my-skill`
- **THEN** the system displays the skill's name, description, trigger conditions, and content

#### Scenario: Show non-existent skill
- **WHEN** user runs `agent-core skill show nonexistent`
- **THEN** the system prints an error and exits with code 1
