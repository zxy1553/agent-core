/**
 * CLI Command: skill
 *
 * Discover and inspect available skills.
 * Actions: list, show
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { CommandRegistry } from '../registry';
import type { CLICommand, ParsedArgs, CLIResult, CommandContext } from '../types';
import { formatTable } from '../formatter';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface SkillInfo {
  name: string;
  description: string;
  source: string;
  filePath: string;
}

function discoverSkills(cwd: string): SkillInfo[] {
  const skills: SkillInfo[] = [];
  const dirs = [
    { source: 'project', dir: path.join(cwd, '.agent-core', 'skills') },
    { source: 'user', dir: path.join(os.homedir(), '.agent-core', 'skills') },
  ];

  for (const { source, dir } of dirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
      for (const file of files) {
        const filePath = path.join(dir, file);
        const content = fs.readFileSync(filePath, 'utf-8');
        const parsed = parseSkillFrontmatter(content);
        skills.push({
          name: parsed.name ?? file.replace(/\.md$/, ''),
          description: parsed.description ?? '',
          source,
          filePath,
        });
      }
    } catch { /* skip unreadable dirs */ }
  }

  return skills;
}

function parseSkillFrontmatter(content: string): { name?: string; description?: string } {
  const match = content.match(/^---\s*\n([\s\S]*?)\n---/);
  if (!match) return {};
  const block = match[1];
  const name = block.match(/^name:\s*(.+)$/m)?.[1]?.trim();
  const description = block.match(/^description:\s*(.+)$/m)?.[1]?.trim();
  return { name, description };
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const skillList: CLICommand = {
  group: 'skill',
  action: 'list',
  description: 'List all discovered skills',
  execute: async (_args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const skills = discoverSkills(ctx.cwd);
    if (skills.length === 0) {
      return { exitCode: 0, data: [], text: 'No skills found.' };
    }
    const rows = skills.map((s) => ({
      name: s.name,
      source: s.source,
      description: s.description.slice(0, 60) + (s.description.length > 60 ? '...' : ''),
    }));
    return { exitCode: 0, data: skills, text: formatTable(rows, ['name', 'source', 'description']) };
  },
};

const skillShow: CLICommand = {
  group: 'skill',
  action: 'show',
  description: 'Show details of a specific skill',
  positionals: [{ name: 'name', description: 'Skill name', required: true }],
  execute: async (args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const name = args.positionals[0];
    if (!name) return { exitCode: 1, text: 'Usage: agent-core skill show <name>' };

    const skills = discoverSkills(ctx.cwd);
    const skill = skills.find((s) => s.name === name);
    if (!skill) {
      const available = skills.map((s) => s.name).join(', ') || '(none)';
      return { exitCode: 1, data: { error: `Skill '${name}' not found` }, text: `Skill '${name}' not found. Available: ${available}` };
    }

    const content = fs.readFileSync(skill.filePath, 'utf-8');
    return {
      exitCode: 0,
      data: { ...skill, content },
      text: [
        `Name: ${skill.name}`,
        `Source: ${skill.source}`,
        `File: ${skill.filePath}`,
        `Description: ${skill.description}`,
        '',
        '--- Content ---',
        content,
      ].join('\n'),
    };
  },
};

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerSkillCommands(registry: CommandRegistry): void {
  registry.register([skillList, skillShow]);
}
