## ADDED Requirements

### Requirement: List available models
The system SHALL provide `agent-core model list` that displays all available models across configured providers.

#### Scenario: List models
- **WHEN** user runs `agent-core model list`
- **THEN** the system displays a table of models with provider name, model slug, display name, and context window

### Requirement: Get current model
The system SHALL provide `agent-core model get` that shows the currently active model and provider.

#### Scenario: Get current model
- **WHEN** user runs `agent-core model get`
- **THEN** the system prints the active provider, model slug, and display name

### Requirement: Set active model
The system SHALL provide `agent-core model set <model>` that changes the active model.

#### Scenario: Set model
- **WHEN** user runs `agent-core model set claude-sonnet-4-6`
- **THEN** the system updates the model in config and confirms the change

#### Scenario: Set model with provider
- **WHEN** user runs `agent-core model set claude-sonnet-4-6 --provider venus`
- **THEN** the system updates both the provider and model in config

#### Scenario: Set invalid model
- **WHEN** user runs `agent-core model set nonexistent-model`
- **THEN** the system prints a warning that the model is not in known models list but still sets it
