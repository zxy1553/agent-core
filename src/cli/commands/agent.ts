/**
 * CLI Command: agent
 *
 * Discover and inspect agent definitions.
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

interface AgentInfo {
  name: string;
  description: string;
  model: string;
  source: string;
  filePath: string;
}

function discoverAgents(cwd: string): AgentInfo[] {
  const agents: AgentInfo[] = [];
  const dirs = [
    { source: 'project', dir: path.join(cwd, '.agent-core', 'agents') },
    { source: 'user', dir: path.join(os.homedir(), '.agent-core', 'agents') },
  ];

  for (const { source, dir } of dirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md') || f.endsWith('.json'));
      for (const file of files) {
        const filePath = path.join(dir, file);
        const content = fs.readFileSync(filePath, 'utf-8');
        const parsed = parseAgentFrontmatter(content);
        agents.push({
          name: parsed.name ?? file.replace(/\.(md|json)$/, ''),
          description: parsed.description ?? '',
          model: parsed.model ?? '-',
          source,
          filePath,
        });
      }
    } catch { /* skip unreadable dirs */ }
  }

  return agents;
}

function parseAgentFrontmatter(content: string): {
  name?: string;
  description?: string;
  model?: string;
  tools?: string[];
  instructions?: string;
} {
  // Try YAML frontmatter
  const yamlMatch = content.match(/^---\s*\n([\s\S]*?)\n---/);
  if (yamlMatch) {
    const block = yamlMatch[1];
    return {
      name: block.match(/^name:\s*(.+)$/m)?.[1]?.trim(),
      description: block.match(/^description:\s*(.+)$/m)?.[1]?.trim(),
      model: block.match(/^model:\s*(.+)$/m)?.[1]?.trim(),
    };
  }
  // Try JSON
  try {
    const json = JSON.parse(content);
    return { name: json.name, description: json.description, model: json.model };
  } catch { /* not JSON */ }
  return {};
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const agentList: CLICommand = {
  group: 'agent',
  action: 'list',
  description: 'List all discovered agent definitions',
  execute: async (_args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const agents = discoverAgents(ctx.cwd);
    if (agents.length === 0) {
      return { exitCode: 0, data: [], text: 'No agent definitions found.' };
    }
    const rows = agents.map((a) => ({
      name: a.name,
      model: a.model,
      source: a.source,
      description: a.description.slice(0, 50) + (a.description.length > 50 ? '...' : ''),
    }));
    return { exitCode: 0, data: agents, text: formatTable(rows, ['name', 'model', 'source', 'description']) };
  },
};

const agentShow: CLICommand = {
  group: 'agent',
  action: 'show',
  description: 'Show details of an agent definition',
  positionals: [{ name: 'name', description: 'Agent name', required: true }],
  execute: async (args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const name = args.positionals[0];
    if (!name) return { exitCode: 1, text: 'Usage: agent-core agent show <name>' };

    const agents = discoverAgents(ctx.cwd);
    const agent = agents.find((a) => a.name === name);
    if (!agent) {
      const available = agents.map((a) => a.name).join(', ') || '(none)';
      return { exitCode: 1, data: { error: `Agent '${name}' not found` }, text: `Agent '${name}' not found. Available: ${available}` };
    }

    const content = fs.readFileSync(agent.filePath, 'utf-8');
    return {
      exitCode: 0,
      data: { ...agent, content },
      text: [
        `Name:        ${agent.name}`,
        `Model:       ${agent.model}`,
        `Source:      ${agent.source}`,
        `File:        ${agent.filePath}`,
        `Description: ${agent.description}`,
        '',
        '--- Definition ---',
        content,
      ].join('\n'),
    };
  },
};

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerAgentCommands(registry: CommandRegistry): void {
  registry.register([agentList, agentShow]);
}
