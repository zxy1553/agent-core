#!/usr/bin/env python3
"""
Quick Validate - Validates a skill directory structure and SKILL.md format.

Usage:
    python quick_validate.py <skill_directory>

Exit codes:
    0 - Skill is valid
    1 - Validation failed
"""

import sys
import os
import re
import yaml
from pathlib import Path


# Allowed frontmatter keys
ALLOWED_KEYS = {
    'name',
    'description',
    'license',
    'allowed-tools',
    'metadata',
    'compatibility',
}

# Name validation pattern (kebab-case)
NAME_PATTERN = re.compile(r'^[a-z][a-z0-9]*(-[a-z0-9]+)*$')


def validate_skill(skill_dir: str) -> tuple[bool, list[str]]:
    """
    Validate a skill directory.
    
    Returns:
        Tuple of (is_valid, list of error messages)
    """
    errors = []
    skill_path = Path(skill_dir)
    
    # Check directory exists
    if not skill_path.exists():
        return False, [f"Directory does not exist: {skill_dir}"]
    
    if not skill_path.is_dir():
        return False, [f"Path is not a directory: {skill_dir}"]
    
    # Check SKILL.md exists
    skill_md_path = skill_path / 'SKILL.md'
    if not skill_md_path.exists():
        return False, [f"SKILL.md not found in {skill_dir}"]
    
    # Read SKILL.md
    try:
        content = skill_md_path.read_text(encoding='utf-8')
    except Exception as e:
        return False, [f"Failed to read SKILL.md: {e}"]
    
    # Check frontmatter exists
    if not content.startswith('---'):
        errors.append("SKILL.md must start with YAML frontmatter (---)")
        return False, errors
    
    # Extract frontmatter
    frontmatter_match = re.match(r'^---\r?\n([\s\S]*?)\r?\n---', content)
    if not frontmatter_match:
        errors.append("Invalid frontmatter format. Must be enclosed in --- delimiters")
        return False, errors
    
    frontmatter_text = frontmatter_match.group(1)
    
    # Parse YAML
    try:
        frontmatter = yaml.safe_load(frontmatter_text)
    except yaml.YAMLError as e:
        errors.append(f"Invalid YAML in frontmatter: {e}")
        return False, errors
    
    if not isinstance(frontmatter, dict):
        errors.append("Frontmatter must be a YAML mapping (key: value pairs)")
        return False, errors
    
    # Check for unknown keys
    unknown_keys = set(frontmatter.keys()) - ALLOWED_KEYS
    if unknown_keys:
        errors.append(f"Unknown frontmatter keys: {', '.join(sorted(unknown_keys))}")
        errors.append(f"Allowed keys: {', '.join(sorted(ALLOWED_KEYS))}")
    
    # Validate 'name' field
    if 'name' not in frontmatter:
        errors.append("Missing required field: name")
    else:
        name = frontmatter['name']
        if not isinstance(name, str):
            errors.append("Field 'name' must be a string")
        else:
            # Check kebab-case format
            if not NAME_PATTERN.match(name):
                errors.append(
                    f"Invalid name '{name}'. Must be kebab-case: "
                    "lowercase letters, numbers, and hyphens only. "
                    "Cannot start/end with hyphen or have consecutive hyphens."
                )
            # Check length
            if len(name) > 64:
                errors.append(f"Name too long ({len(name)} chars). Maximum is 64 characters.")
    
    # Validate 'description' field
    if 'description' not in frontmatter:
        errors.append("Missing required field: description")
    else:
        description = frontmatter['description']
        if not isinstance(description, str):
            errors.append("Field 'description' must be a string")
        else:
            # Check for angle brackets
            if '<' in description or '>' in description:
                errors.append("Description cannot contain angle brackets (< or >)")
            # Check length
            if len(description) > 1024:
                errors.append(
                    f"Description too long ({len(description)} chars). "
                    "Maximum is 1024 characters."
                )
    
    # Validate optional 'compatibility' field
    if 'compatibility' in frontmatter:
        compat = frontmatter['compatibility']
        if not isinstance(compat, str):
            errors.append("Field 'compatibility' must be a string")
        elif len(compat) > 500:
            errors.append(
                f"Compatibility too long ({len(compat)} chars). "
                "Maximum is 500 characters."
            )
    
    # Validate optional 'license' field
    if 'license' in frontmatter:
        license_val = frontmatter['license']
        if not isinstance(license_val, str):
            errors.append("Field 'license' must be a string")
    
    # Validate optional 'allowed-tools' field
    if 'allowed-tools' in frontmatter:
        tools = frontmatter['allowed-tools']
        if not isinstance(tools, list):
            errors.append("Field 'allowed-tools' must be a list")
        elif not all(isinstance(t, str) for t in tools):
            errors.append("All items in 'allowed-tools' must be strings")
    
    # Check that body content exists after frontmatter
    body_start = frontmatter_match.end()
    body = content[body_start:].strip()
    if not body:
        errors.append("SKILL.md has no content after frontmatter")
    
    return len(errors) == 0, errors


def main():
    if len(sys.argv) != 2:
        print("Usage: python quick_validate.py <skill_directory>")
        print()
        print("Validates a skill directory structure and SKILL.md format.")
        sys.exit(1)
    
    skill_dir = sys.argv[1]
    
    print(f"Validating skill: {skill_dir}")
    print("-" * 50)
    
    is_valid, errors = validate_skill(skill_dir)
    
    if is_valid:
        print("[OK] Skill is valid!")
        sys.exit(0)
    else:
        print("[ERROR] Validation failed:")
        for error in errors:
            print(f"  - {error}")
        sys.exit(1)


if __name__ == '__main__':
    main()
