/**
 * Custom Prompts / Skills -- Feature 16
 *
 * Discoverable reusable prompt templates stored as SKILL.md files with YAML
 * frontmatter. Skills are discovered from project and user directories,
 * parsed for metadata (name + description), and injected into the system
 * prompt as an <available_skills> XML section.
 *
 * Reference implementations:
 *   - Codex: skills/loader.rs + skills/render.rs + custom_prompts.rs
 *   - Gemini CLI: skillLoader.ts + skillManager.ts + snippets.renderAgentSkills
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import yaml from 'js-yaml';
import { getLogger } from './logger';

function log() { return getLogger().child('Skills'); }

// ============================================================================
// Types
// ============================================================================

/**
 * Represents a discovered skill with its metadata and content.
 */
export interface SkillDefinition {
  /** Unique skill name from frontmatter */
  name: string;
  /** Description from frontmatter */
  description: string;
  /** Absolute path to the SKILL.md file */
  location: string;
  /** Body content (markdown after frontmatter) */
  body: string;
}

// ============================================================================
// Constants
// ============================================================================

/** Filename that identifies a skill */
const SKILL_FILENAME = 'SKILL.md';

/** Regex to extract YAML frontmatter and body from a SKILL.md file */
export const FRONTMATTER_REGEX =
  /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*))?/;

/** Directory name for agent-core configuration */
const AGENT_CORE_DIR = '.agent-core';

/** Subdirectory for skills */
const SKILLS_DIR = 'skills';

// ============================================================================
// Parsing
// ============================================================================

/**
 * Parse YAML frontmatter content into name and description.
 * Uses js-yaml with a fallback to simple key-value parsing for edge cases
 * (e.g., colons in description values).
 */
export function parseFrontmatter(
  content: string,
): { name: string; description: string } | null {
  // Try YAML parsing first
  try {
    const parsed = yaml.load(content);
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      if (typeof obj.name === 'string' && typeof obj.description === 'string') {
        return { name: obj.name, description: obj.description };
      }
    }
  } catch {
    log().debug('YAML frontmatter parsing failed, falling back to simple parser');
  }

  // Fallback: simple line-based extraction
  return parseSimpleFrontmatter(content);
}

/**
 * Simple frontmatter parser that extracts name and description fields
 * line-by-line. Handles cases where values contain colons that break YAML.
 */
function parseSimpleFrontmatter(
  content: string,
): { name: string; description: string } | null {
  const lines = content.split(/\r?\n/);
  let name: string | undefined;
  let description: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const nameMatch = line.match(/^\s*name:\s*(.*)$/);
    if (nameMatch) {
      name = nameMatch[1].trim();
      continue;
    }

    const descMatch = line.match(/^\s*description:\s*(.*)$/);
    if (descMatch) {
      const descLines = [descMatch[1].trim()];

      // Check for multi-line description (indented continuation lines)
      while (i + 1 < lines.length) {
        const nextLine = lines[i + 1];
        if (nextLine.match(/^[ \t]+\S/)) {
          descLines.push(nextLine.trim());
          i++;
        } else {
          break;
        }
      }

      description = descLines.filter(Boolean).join(' ');
      continue;
    }
  }

  if (name !== undefined && description !== undefined) {
    return { name, description };
  }
  return null;
}

// ============================================================================
// Skill file parsing
// ============================================================================

/**
 * Parse a SKILL.md file content into a SkillDefinition.
 * Returns null if frontmatter is missing or invalid.
 */
export function parseSkillFile(
  content: string,
  filePath: string,
): SkillDefinition | null {
  const match = content.match(FRONTMATTER_REGEX);
  if (!match) {
    return null;
  }

  const frontmatter = parseFrontmatter(match[1]);
  if (!frontmatter) {
    return null;
  }

  return {
    name: frontmatter.name,
    description: frontmatter.description,
    location: filePath,
    body: match[2]?.trim() ?? '',
  };
}

// ============================================================================
// Discovery
// ============================================================================

/**
 * Discover skills from a single directory.
 * Looks for SKILL.md in the directory root and in immediate subdirectories.
 *
 * Pattern: dir/SKILL.md and dir/{subdir}/SKILL.md
 */
export async function discoverSkillsFromDir(
  dir: string,
): Promise<SkillDefinition[]> {
  const skills: SkillDefinition[] = [];

  try {
    const absoluteDir = path.resolve(dir);

    // Check if directory exists
    if (!fs.existsSync(absoluteDir)) {
      return skills;
    }

    const stat = fs.statSync(absoluteDir);
    if (!stat.isDirectory()) {
      return skills;
    }

    // Check for SKILL.md in the root of the directory
    const rootSkillPath = path.join(absoluteDir, SKILL_FILENAME);
    if (fs.existsSync(rootSkillPath)) {
      const content = fs.readFileSync(rootSkillPath, 'utf-8');
      const skill = parseSkillFile(content, rootSkillPath);
      if (skill) {
        skills.push(skill);
      }
    }

    // Check for SKILL.md in immediate subdirectories
    const entries = fs.readdirSync(absoluteDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;

      const subSkillPath = path.join(absoluteDir, entry.name, SKILL_FILENAME);
      if (fs.existsSync(subSkillPath)) {
        try {
          const content = fs.readFileSync(subSkillPath, 'utf-8');
          const skill = parseSkillFile(content, subSkillPath);
          if (skill) {
            skills.push(skill);
          }
        } catch (err) {
          log().warn(`Failed to read skill file: ${subSkillPath}`, {
            error: String(err),
          });
        }
      }
    }
  } catch (err) {
    log().warn(`Error discovering skills in ${dir}`, { error: String(err) });
  }

  // Sort by name for deterministic ordering
  skills.sort((a, b) => a.name.localeCompare(b.name));
  return skills;
}

/**
 * Discover skills from all configured tiers, applying precedence.
 *
 * Discovery tiers (lowest to highest precedence):
 *   1. Extra directories from config (if any)
 *   2. User skills (~/.agent-core/skills/)
 *   3. Project skills (.agent-core/skills/ in CWD)
 *
 * Higher-precedence skills override lower-precedence skills with the same name.
 */
export async function discoverSkills(
  cwd?: string,
  extraDirs?: string[],
  homeDir?: string,
): Promise<SkillDefinition[]> {
  const effectiveCwd = cwd ?? process.cwd();
  const effectiveHome = homeDir ?? os.homedir();
  const skillMap = new Map<string, SkillDefinition>();

  // Tier 0: Extra directories from config (lowest precedence)
  if (extraDirs) {
    for (const dir of extraDirs) {
      const dirSkills = await discoverSkillsFromDir(dir);
      for (const skill of dirSkills) {
        skillMap.set(skill.name, skill);
      }
    }
  }

  // Tier 1: User skills (~/.agent-core/skills/)
  const userSkillsDir = path.join(effectiveHome, AGENT_CORE_DIR, SKILLS_DIR);
  const userSkills = await discoverSkillsFromDir(userSkillsDir);
  for (const skill of userSkills) {
    skillMap.set(skill.name, skill);
  }

  // Tier 2: Project skills (.agent-core/skills/ in CWD) -- highest precedence
  const projectSkillsDir = path.join(effectiveCwd, AGENT_CORE_DIR, SKILLS_DIR);
  const projectSkills = await discoverSkillsFromDir(projectSkillsDir);
  for (const skill of projectSkills) {
    skillMap.set(skill.name, skill);
  }

  // Convert to sorted array
  const result = Array.from(skillMap.values());
  result.sort((a, b) => a.name.localeCompare(b.name));
  return result;
}

// ============================================================================
// Rendering
// ============================================================================

/** Usage guidelines injected after the skills list */
const SKILLS_USAGE_RULES = `- The list above shows available skills (name + description + file path).
- If the user names a skill or the task clearly matches a skill's description, use that skill.
- To use a skill, read its SKILL.md file for detailed instructions.
- When SKILL.md references relative paths, resolve them relative to the skill directory.
- If multiple skills apply, use the minimal set that covers the request.
- Announce which skill(s) you are using and why.
- If a named skill is not in the list, say so and continue with the best fallback.`;

/**
 * Render skills metadata as a prompt section string.
 * Returns empty string when no skills are available.
 *
 * Format follows a hybrid of Codex (markdown list) and Gemini CLI (XML tags):
 * - Header with explanation
 * - XML <skill> entries with name, description, and location
 * - Usage guidelines
 */
export function renderSkillsSection(skills: SkillDefinition[]): string {
  if (skills.length === 0) {
    return '';
  }

  const skillEntries = skills
    .map(
      (s) =>
        `<skill>\n  <name>${s.name}</name>\n  <description>${s.description}</description>\n  <location>${s.location.replace(/\\/g, '/')}</location>\n</skill>`,
    )
    .join('\n');

  return `## Available Skills

Skills are reusable prompt templates stored in SKILL.md files. Each skill
provides specialized instructions for specific tasks.

### Skills List
<skills>
${skillEntries}
</skills>

### How to Use Skills
${SKILLS_USAGE_RULES}`;
}

// ============================================================================
// Skill body retrieval
// ============================================================================

/**
 * Get a skill's full body by name.
 * Returns null if the skill is not found.
 */
export function getSkillBody(
  skills: SkillDefinition[],
  name: string,
): string | null {
  const skill = skills.find((s) => s.name === name);
  return skill ? skill.body : null;
}
