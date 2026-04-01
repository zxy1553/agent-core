#!/usr/bin/env python3
"""
Utility functions for skill-creator scripts.

Common utilities shared across the skill-creator evaluation and benchmarking tools.
"""

import json
import os
import re
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

import yaml


def load_skill_frontmatter(skill_path: str | Path) -> dict[str, Any]:
    """
    Load and parse SKILL.md frontmatter.
    
    Args:
        skill_path: Path to skill directory
        
    Returns:
        Dictionary containing frontmatter fields
        
    Raises:
        FileNotFoundError: If SKILL.md doesn't exist
        ValueError: If frontmatter is invalid
    """
    skill_md = Path(skill_path) / 'SKILL.md'
    
    if not skill_md.exists():
        raise FileNotFoundError(f"SKILL.md not found in {skill_path}")
    
    content = skill_md.read_text(encoding='utf-8')
    
    # Extract frontmatter
    match = re.match(r'^---\r?\n([\s\S]*?)\r?\n---', content)
    if not match:
        raise ValueError("Invalid SKILL.md: no frontmatter found")
    
    try:
        frontmatter = yaml.safe_load(match.group(1))
    except yaml.YAMLError as e:
        raise ValueError(f"Invalid YAML frontmatter: {e}")
    
    if not isinstance(frontmatter, dict):
        raise ValueError("Frontmatter must be a YAML mapping")
    
    return frontmatter


def load_skill_body(skill_path: str | Path) -> str:
    """
    Load the body content of SKILL.md (after frontmatter).
    
    Args:
        skill_path: Path to skill directory
        
    Returns:
        Markdown content after frontmatter
    """
    skill_md = Path(skill_path) / 'SKILL.md'
    
    if not skill_md.exists():
        raise FileNotFoundError(f"SKILL.md not found in {skill_path}")
    
    content = skill_md.read_text(encoding='utf-8')
    
    # Find end of frontmatter
    match = re.match(r'^---\r?\n[\s\S]*?\r?\n---\r?\n?', content)
    if not match:
        return content  # No frontmatter, return all
    
    return content[match.end():].strip()


def load_json_file(path: str | Path) -> Any:
    """Load and parse a JSON file."""
    with open(path, 'r', encoding='utf-8') as f:
        return json.load(f)


def save_json_file(path: str | Path, data: Any, indent: int = 2) -> None:
    """Save data to a JSON file."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(data, f, indent=indent, ensure_ascii=False)


def timestamp() -> str:
    """Get current ISO timestamp."""
    return datetime.now().isoformat()


def safe_filename(name: str, max_length: int = 64) -> str:
    """
    Convert a string to a safe filename.
    
    Args:
        name: Original string
        max_length: Maximum length of result
        
    Returns:
        Safe filename string
    """
    # Replace spaces with hyphens
    name = name.replace(' ', '-')
    
    # Remove invalid characters
    name = re.sub(r'[^\w\-.]', '', name)
    
    # Remove consecutive hyphens
    name = re.sub(r'-+', '-', name)
    
    # Truncate
    if len(name) > max_length:
        name = name[:max_length]
    
    # Remove trailing hyphens/periods
    name = name.strip('-.')
    
    return name.lower()


def find_project_root(start_path: Optional[str | Path] = None) -> Optional[Path]:
    """
    Find the project root by looking for .agent-core directory.
    
    Args:
        start_path: Starting directory (default: cwd)
        
    Returns:
        Path to project root, or None if not found
    """
    current = Path(start_path or os.getcwd()).resolve()
    
    while current != current.parent:
        if (current / '.agent-core').is_dir():
            return current
        current = current.parent
    
    return None


def format_duration(seconds: float) -> str:
    """Format duration in human-readable format."""
    if seconds < 60:
        return f"{seconds:.1f}s"
    elif seconds < 3600:
        minutes = seconds / 60
        return f"{minutes:.1f}m"
    else:
        hours = seconds / 3600
        return f"{hours:.1f}h"


def format_pass_rate(passed: int, total: int) -> str:
    """Format pass rate as percentage string."""
    if total == 0:
        return "N/A"
    rate = passed / total
    return f"{rate:.1%}"


class SkillInfo:
    """Container for skill information."""
    
    def __init__(self, skill_path: str | Path):
        self.path = Path(skill_path).resolve()
        self.frontmatter = load_skill_frontmatter(self.path)
        
    @property
    def name(self) -> str:
        return self.frontmatter.get('name', 'unknown')
    
    @property
    def description(self) -> str:
        return self.frontmatter.get('description', '')
    
    @property
    def license(self) -> Optional[str]:
        return self.frontmatter.get('license')
    
    @property
    def allowed_tools(self) -> list[str]:
        return self.frontmatter.get('allowed-tools', [])
    
    def to_dict(self) -> dict:
        return {
            'name': self.name,
            'description': self.description,
            'path': str(self.path),
            'license': self.license,
            'allowed_tools': self.allowed_tools,
        }


class EvalResult:
    """Container for evaluation result."""
    
    def __init__(
        self,
        eval_id: int,
        passed: int,
        total: int,
        duration: float,
        tokens: int = 0,
        errors: int = 0,
    ):
        self.eval_id = eval_id
        self.passed = passed
        self.total = total
        self.duration = duration
        self.tokens = tokens
        self.errors = errors
    
    @property
    def pass_rate(self) -> float:
        if self.total == 0:
            return 0.0
        return self.passed / self.total
    
    def to_dict(self) -> dict:
        return {
            'eval_id': self.eval_id,
            'passed': self.passed,
            'total': self.total,
            'pass_rate': self.pass_rate,
            'duration': self.duration,
            'tokens': self.tokens,
            'errors': self.errors,
        }


def print_progress_bar(
    current: int,
    total: int,
    width: int = 40,
    prefix: str = '',
    suffix: str = '',
) -> None:
    """Print a progress bar to stdout."""
    if total == 0:
        pct = 100
    else:
        pct = int(100 * current / total)
    
    filled = int(width * current / total) if total > 0 else width
    bar = '█' * filled + '░' * (width - filled)
    
    print(f'\r{prefix}|{bar}| {pct}% {suffix}', end='', flush=True)
    
    if current >= total:
        print()  # Newline when complete
