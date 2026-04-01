---
name: skill-creator
description: |
  Create new skills, improve existing skills, and measure skill performance.
  Use when users want to create a skill from scratch, update or optimize an
  existing skill, run evals to test a skill, or benchmark skill performance
  with variance analysis.
---

# Skill Creator

This skill helps you create, improve, and evaluate skills for the agent-core
system. Skills are reusable prompt templates that extend agent capabilities
with specialized knowledge and workflows.

## Overview

Skills consist of:
- A `SKILL.md` file with YAML frontmatter (required)
- Optional bundled resources (scripts, references, assets)
- Optional evaluation definitions

## Skill Structure

```
skill-name/
├── SKILL.md           # Required: Main skill definition
├── agents/            # Optional: Sub-agent definitions
│   └── *.md
├── scripts/           # Optional: Executable scripts
│   └── *.py / *.ts
├── references/        # Optional: Reference documentation
│   └── *.md
└── assets/            # Optional: Templates, data files
    └── *
```

## SKILL.md Format

Every skill must have a `SKILL.md` file with YAML frontmatter:

```markdown
---
name: my-skill-name
description: |
  Brief description of what this skill does and when to use it.
  Keep under 1024 characters. Avoid angle brackets.
---

# Skill Title

[Detailed instructions for the agent when this skill is invoked]
```

### Frontmatter Fields

| Field | Required | Description |
|-------|----------|-------------|
| `name` | Yes | Unique identifier in kebab-case (e.g., `my-skill`). Max 64 chars. |
| `description` | Yes | When to use this skill. Used for skill matching. Max 1024 chars. |
| `license` | No | License identifier (e.g., `MIT`, `Apache-2.0`) |
| `allowed-tools` | No | List of tools this skill may use |
| `metadata` | No | Custom key-value pairs |
| `compatibility` | No | Environment requirements. Max 500 chars. |

### Name Conventions

- Use kebab-case: `pdf-processor`, `code-reviewer`
- Only lowercase letters, numbers, and hyphens
- Cannot start or end with hyphen
- No consecutive hyphens
- Maximum 64 characters

## Workflow: Creating a New Skill

### Step 1: Determine Intent

Before writing anything, clarify:
1. **What** should this skill help accomplish?
2. **When** should it be triggered?
3. **How** will it guide the agent?

Ask the user questions if the requirements are unclear.

### Step 2: Draft the Skill

Create the skill directory and files:

```bash
# Location options (in order of precedence):
# 1. Project-local: .agent-core/skills/skill-name/
# 2. User global:   ~/.agent-core/skills/skill-name/
mkdir -p .agent-core/skills/<skill-name>
```

Write `SKILL.md` with:
- Clear, specific instructions
- Examples of expected behavior
- Edge cases and error handling
- References to bundled resources (if any)

### Step 3: Validate the Skill

Run the validation script to check format:

```bash
python scripts/quick_validate.py .agent-core/skills/<skill-name>
```

Validation checks:
- SKILL.md exists and is readable
- Frontmatter is valid YAML
- Required fields (name, description) present
- Name follows conventions
- No disallowed characters in description

### Step 4: Test the Skill

Create test cases to verify the skill works:

1. Create an `evals/` directory with test definitions
2. Run the skill against test prompts
3. Evaluate results against expectations

See the [Evaluation Guide](#evaluation-guide) below.

### Step 5: Iterate and Improve

Based on test results:
- Refine instructions for clarity
- Add missing edge cases
- Improve examples
- Optimize description for better triggering

## Workflow: Improving an Existing Skill

### Step 1: Analyze Current Performance

1. Review existing test results (if any)
2. Identify failure patterns
3. Read user feedback

### Step 2: Identify Improvement Areas

Common improvement areas:
- **Instructions**: Unclear or ambiguous guidance
- **Examples**: Missing or inadequate examples
- **Edge cases**: Unhandled scenarios
- **Tools**: Wrong or missing tool usage
- **Structure**: Poor organization

### Step 3: Make Changes

Apply targeted improvements:
- Keep changes focused and testable
- Preserve what works
- Document the rationale

### Step 4: Re-evaluate

Run the full evaluation suite to compare:
- Before vs after performance
- Regression in other areas
- Overall improvement

## Evaluation Guide

### Eval Definition Format

Create `evals/evals.json` in your skill directory:

```json
{
  "skill_name": "my-skill",
  "evals": [
    {
      "id": 1,
      "prompt": "Task description for the agent",
      "expected_output": "Human-readable success criteria",
      "files": ["optional/input/files.txt"],
      "expectations": [
        "Specific verifiable assertion 1",
        "Specific verifiable assertion 2"
      ]
    }
  ]
}
```

### Writing Good Expectations

Expectations should be:
- **Specific**: "Output file contains 3 sections" not "Output is well-organized"
- **Verifiable**: Can be checked by reading output files
- **Independent**: Each expectation tests one thing
- **Meaningful**: Tests actual task completion, not surface compliance

Bad: "The output is correct"
Good: "Output file exists and contains valid JSON with 'name' and 'email' fields"

### Running Evaluations

```bash
# Run all evals
python scripts/run_eval.py \
  --skill-path .agent-core/skills/<skill-name> \
  --eval-set evals/evals.json

# Run with specific options
python scripts/run_eval.py \
  --skill-path .agent-core/skills/<skill-name> \
  --eval-set evals/evals.json \
  --runs-per-query 3 \
  --timeout 60
```

### Grading Results

The grader evaluates each expectation:
- **PASS**: Clear evidence the expectation is met
- **FAIL**: No evidence, contradictory evidence, or surface-only compliance

Results are saved to `grading.json` with:
- Per-expectation pass/fail with evidence
- Summary statistics
- Execution metrics (time, tokens, tool calls)
- Claims extracted from output

## Description Optimization

The skill description is critical for triggering. Optimize by:

1. **Be Specific**: Mention exact use cases
2. **Use Keywords**: Include terms users might use
3. **Avoid Overlap**: Differentiate from similar skills
4. **Test Triggering**: Run trigger evals to verify

```bash
python scripts/run_eval.py \
  --skill-path .agent-core/skills/<skill-name> \
  --eval-set trigger-evals.json \
  --runs-per-query 5 \
  --trigger-threshold 0.8
```

## Best Practices

### Writing Clear Instructions

1. **Start with context**: What is this skill for?
2. **List steps clearly**: Numbered steps work well
3. **Provide examples**: Show expected input/output
4. **Handle errors**: What to do when things go wrong
5. **Reference resources**: Point to bundled docs/scripts

### Bundling Resources

Use bundled resources for:
- **Scripts**: Automation, validation, data processing
- **References**: API docs, specs, examples
- **Assets**: Templates, sample data, config files

Reference them with relative paths:
```markdown
Run the validation script at `scripts/validate.py`
See the API reference at `references/api.md`
```

### Communication Style

Adjust terminology based on user expertise:
- Technical users: Use precise terms directly
- Non-technical users: Explain concepts briefly
- When uncertain: Provide brief explanations

## Troubleshooting

### Skill Not Triggering

1. Check description matches user intent
2. Verify name is unique
3. Ensure SKILL.md is valid
4. Check skill location is discoverable

### Skill Behaving Incorrectly

1. Review instructions for ambiguity
2. Add more specific examples
3. Include explicit constraints
4. Handle edge cases

### Validation Errors

| Error | Solution |
|-------|----------|
| Missing frontmatter | Add `---` delimiters and required fields |
| Invalid name | Use kebab-case, only a-z, 0-9, hyphen |
| Description too long | Keep under 1024 characters |
| Unknown field | Remove or rename to allowed fields |

## Files in This Skill

- `SKILL.md` - This file, main instructions
- `agents/grader.md` - Evaluation grading sub-agent
- `agents/analyzer.md` - Post-hoc analysis sub-agent
- `references/schemas.md` - JSON schema definitions
- `scripts/quick_validate.py` - Skill validation script
- `scripts/run_eval.py` - Evaluation runner

## Quick Reference

```bash
# Create a new skill
mkdir -p .agent-core/skills/my-skill
# Write SKILL.md with frontmatter and instructions

# Validate
python scripts/quick_validate.py .agent-core/skills/my-skill

# Test
python scripts/run_eval.py --skill-path .agent-core/skills/my-skill --eval-set evals.json

# Iterate based on results
```
