# Documentation Structure

This directory contains all project documentation organized by purpose.

## Directory Structure

```
docs/
├── specs/              # Requirements & Specifications
│   └── <feature-id>.md
│
├── knowledge/          # Reference Documentation & Best Practices
│   └── <topic>.md
│
└── README.md           # This file
```

## Document Categories

### 1. Specifications (specs/)
**Purpose**: Feature requirements and design specifications.

**When to use**:
- Creating new feature requirements
- Documenting acceptance criteria
- Planning feature implementation

**File naming**: `<feature-id>.md` or `<feature-id>-<short-name>.md`

### 2. Knowledge Base (knowledge/)
**Purpose**: Reference documentation, best practices, debugging guides, and how-to articles accumulated during development.

**When to use**:
- Recording lessons learned from debugging sessions
- Documenting integration patterns and API quirks
- Writing how-to guides for common development tasks

**File naming**: `<topic-name>.md`

## Quick Reference

- **Starting a new feature?** -- Check `specs/` for existing requirements, then create a new spec.
- **Debugging an issue?** -- Check `knowledge/` for past debugging methodology and known issues.
- **Adding a new provider?** -- Check `knowledge/` for integration best practices.

## Maintenance Guidelines

1. Keep documents focused: each document should cover one topic.
2. Update regularly: keep documentation in sync with code changes.
3. Use clear naming: file names should clearly indicate content.
4. Cross-reference: link related documents together.
