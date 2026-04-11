## ADDED Requirements

### Requirement: List plugins
The system SHALL provide `agent-core plugin list` that displays all discovered plugins.

#### Scenario: List plugins
- **WHEN** user runs `agent-core plugin list`
- **THEN** the system displays plugins with name, version, source (builtin/local/npm), and enabled status

### Requirement: Install plugin
The system SHALL provide `agent-core plugin install <name>` that installs a plugin.

#### Scenario: Install npm plugin
- **WHEN** user runs `agent-core plugin install @agent-core/plugin-git`
- **THEN** the system runs npm install and registers the plugin

#### Scenario: Install with scope
- **WHEN** user runs `agent-core plugin install @agent-core/plugin-git --scope user`
- **THEN** the system installs the plugin to user-level directory

### Requirement: Uninstall plugin
The system SHALL provide `agent-core plugin uninstall <name>` that removes a plugin.

#### Scenario: Uninstall plugin
- **WHEN** user runs `agent-core plugin uninstall @agent-core/plugin-git`
- **THEN** the system removes the plugin and its config entry

### Requirement: Enable/Disable plugin
The system SHALL provide `agent-core plugin enable <name>` and `agent-core plugin disable <name>`.

#### Scenario: Disable plugin
- **WHEN** user runs `agent-core plugin disable @agent-core/plugin-git`
- **THEN** the system sets the plugin's enabled flag to false without uninstalling

#### Scenario: Enable plugin
- **WHEN** user runs `agent-core plugin enable @agent-core/plugin-git`
- **THEN** the system sets the plugin's enabled flag to true
