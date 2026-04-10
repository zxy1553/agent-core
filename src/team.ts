/**
 * Team System (Feature #23)
 *
 * @deprecated Feature 82 deprecates the team system. Sub-agents (Feature 18)
 * provide equivalent capabilities. Team tools are no longer injected into
 * the runner. This module is retained for backward compatibility.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Agent } from './agent';
import type { ToolDefinition, RunOptions, AgentStreamEvent } from './types';
import { AgentStreamEventType } from './types';
import { SubAgentManager } from './subAgent';
import {
  type TeamMessage,
  readUnreadMessages,
  markMessagesRead,
  writeMailboxMessage,
} from './teamMailbox';
import {
  type SharedTask,
  type SharedTaskListFilter,
  createSharedTask,
  listSharedTasks,
  updateSharedTask,
} from './teamTasks';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface TeamMember {
  agentId: string;
  name: string;
  agentType?: string;
  model?: string;
  prompt?: string;
  joinedAt: number;
  cwd: string;
  isActive?: boolean;
  subAgentId?: string;
}

export interface TeamFile {
  name: string;
  description?: string;
  createdAt: number;
  leadAgentId: string;
  members: TeamMember[];
}

export interface TeamState {
  name: string;
  teamDir: string;
  subAgentManager: SubAgentManager;
  agentNameToSubAgentId: Map<string, string>;
}

export interface TeamManagerConfig {
  parentAgent: Agent;
  parentTools: ToolDefinition[];
  emitEvent?: (event: AgentStreamEvent) => void;
  parentSignal?: AbortSignal;
  model?: string;
  runOptions?: Partial<RunOptions>;
  dataDir?: string;
  maxDepth?: number;
  maxConcurrent?: number;
}

export interface SpawnTeammateOptions {
  teamName: string;
  name: string;
  prompt: string;
  agentType?: string;
  model?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function normalizeTeamFile(raw: string): TeamFile {
  const parsed = JSON.parse(raw) as TeamFile;
  return {
    name: parsed.name,
    description: parsed.description,
    createdAt: parsed.createdAt,
    leadAgentId: parsed.leadAgentId,
    members: Array.isArray(parsed.members) ? parsed.members.map((member) => ({ ...member })) : [],
  };
}

export function sanitizeAgentName(name: string): string {
  return name.trim().replace(/@/g, '-').replace(/\s+/g, '-');
}

export function formatAgentId(name: string, teamName: string): string {
  return `${sanitizeAgentName(name)}@${teamName}`;
}

export function getDefaultTeamDataDir(): string {
  return path.join(process.cwd(), '.agent-core');
}

export function getGlobalTeamDataDir(): string {
  return path.join(os.homedir(), '.agent-core');
}

export function getEffectiveTeamDataDir(dataDir?: string): string {
  return dataDir ?? getDefaultTeamDataDir();
}

export function readTeamFile(teamDir: string): TeamFile {
  const filePath = path.join(teamDir, 'config.json');
  return normalizeTeamFile(fs.readFileSync(filePath, 'utf8'));
}

export function writeTeamFile(teamDir: string, teamFile: TeamFile): void {
  fs.mkdirSync(teamDir, { recursive: true });
  fs.writeFileSync(path.join(teamDir, 'config.json'), JSON.stringify(teamFile, null, 2), 'utf8');
}

function createTeamState(
  teamDir: string,
  teamFile: TeamFile,
  config: TeamManagerConfig,
): TeamState {
  const subAgentManager = new SubAgentManager({
    parentAgent: config.parentAgent,
    parentTools: config.parentTools,
    emitEvent: config.emitEvent,
    parentSignal: config.parentSignal,
    model: config.model,
    runOptions: config.runOptions,
    maxDepth: config.maxDepth,
    maxConcurrent: config.maxConcurrent,
  });

  const agentNameToSubAgentId = new Map<string, string>();
  for (const member of teamFile.members) {
    if (member.subAgentId) {
      agentNameToSubAgentId.set(member.name, member.subAgentId);
    }
  }

  return {
    name: teamFile.name,
    teamDir,
    subAgentManager,
    agentNameToSubAgentId,
  };
}

function uniqueMemberName(existingNames: string[], requestedName: string): string {
  const baseName = sanitizeAgentName(requestedName);
  if (!existingNames.includes(baseName)) {
    return baseName;
  }

  let suffix = 2;
  let candidate = `${baseName}-${suffix}`;
  while (existingNames.includes(candidate)) {
    suffix += 1;
    candidate = `${baseName}-${suffix}`;
  }
  return candidate;
}

// ---------------------------------------------------------------------------
// TeamManager
// ---------------------------------------------------------------------------

export class TeamManager {
  private readonly config: TeamManagerConfig;
  private readonly states = new Map<string, TeamState>();
  private leadTeamName: string | null = null;

  constructor(config: TeamManagerConfig) {
    this.config = config;
  }

  getDataDir(): string {
    return getEffectiveTeamDataDir(this.config.dataDir);
  }

  getTeamsDir(): string {
    return path.join(this.getDataDir(), 'teams');
  }

  getTeamDir(teamName: string): string {
    return path.join(this.getTeamsDir(), teamName);
  }

  createTeam(name: string, description?: string): TeamState {
    if (this.leadTeamName) {
      throw new Error(`Already leading team "${this.leadTeamName}".`);
    }

    const teamName = sanitizeAgentName(name);
    const teamDir = this.getTeamDir(teamName);
    if (fs.existsSync(path.join(teamDir, 'config.json'))) {
      throw new Error(`Team "${teamName}" already exists.`);
    }

    fs.mkdirSync(path.join(teamDir, 'inboxes'), { recursive: true });
    fs.mkdirSync(path.join(teamDir, 'tasks'), { recursive: true });

    const leadName = 'team-lead';
    const teamFile: TeamFile = {
      name: teamName,
      description,
      createdAt: Date.now(),
      leadAgentId: formatAgentId(leadName, teamName),
      members: [
        {
          agentId: formatAgentId(leadName, teamName),
          name: leadName,
          joinedAt: Date.now(),
          cwd: process.cwd(),
          isActive: true,
        },
      ],
    };

    writeTeamFile(teamDir, teamFile);
    const state = createTeamState(teamDir, teamFile, this.config);
    this.states.set(teamName, state);
    this.leadTeamName = teamName;

    return state;
  }

  async deleteTeam(name: string): Promise<void> {
    const state = this.getTeam(name);
    if (!state) {
      return;
    }

    await state.subAgentManager.closeAll('team_deleted');
    fs.rmSync(state.teamDir, { recursive: true, force: true });
    this.states.delete(state.name);
    if (this.leadTeamName === state.name) {
      this.leadTeamName = null;
    }
  }

  getTeam(name: string): TeamState | null {
    const teamName = sanitizeAgentName(name);
    const existing = this.states.get(teamName);
    if (existing) {
      return existing;
    }

    const teamDir = this.getTeamDir(teamName);
    const configPath = path.join(teamDir, 'config.json');
    if (!fs.existsSync(configPath)) {
      return null;
    }

    const teamFile = readTeamFile(teamDir);
    const state = createTeamState(teamDir, teamFile, this.config);
    this.states.set(teamName, state);
    return state;
  }

  getCurrentTeam(): TeamState | null {
    if (!this.leadTeamName) return null;
    return this.getTeam(this.leadTeamName);
  }

  async spawnTeammate(options: SpawnTeammateOptions): Promise<string> {
    const state = this.getTeam(options.teamName);
    if (!state) {
      throw new Error(`Team "${options.teamName}" not found.`);
    }

    const teamFile = readTeamFile(state.teamDir);
    const memberName = uniqueMemberName(teamFile.members.map((member) => member.name), options.name);
    const agentId = formatAgentId(memberName, teamFile.name);

    const subAgentId = await state.subAgentManager.spawn(options.prompt, options.agentType);

    const member: TeamMember = {
      agentId,
      name: memberName,
      agentType: options.agentType,
      model: options.model,
      prompt: options.prompt,
      joinedAt: Date.now(),
      cwd: process.cwd(),
      isActive: true,
      subAgentId,
    };

    teamFile.members.push(member);
    writeTeamFile(state.teamDir, teamFile);
    state.agentNameToSubAgentId.set(member.name, subAgentId);

    await writeMailboxMessage(state.teamDir, member.name, {
      from: 'team-lead',
      text: options.prompt,
      timestamp: new Date().toISOString(),
      read: false,
      summary: 'Initial task',
    });

    this.emitEvent({
      type: AgentStreamEventType.subagent_spawn,
      message: `Team member spawned: ${agentId}`,
      data: {
        agentId,
        subAgentId,
        teamName: teamFile.name,
        memberName: member.name,
        agentType: member.agentType,
      },
    });

    return agentId;
  }

  async removeTeammate(teamName: string, agentName: string): Promise<void> {
    const state = this.getTeam(teamName);
    if (!state) {
      throw new Error(`Team "${teamName}" not found.`);
    }

    const teamFile = readTeamFile(state.teamDir);
    const member = teamFile.members.find((item) => item.name === agentName);
    if (!member) {
      throw new Error(`Teammate "${agentName}" not found.`);
    }

    if (member.subAgentId) {
      await state.subAgentManager.close(member.subAgentId);
      state.agentNameToSubAgentId.delete(member.name);
    }

    teamFile.members = teamFile.members.filter((item) => item.name !== agentName);
    writeTeamFile(state.teamDir, teamFile);
  }

  async cleanupAll(): Promise<void> {
    const teamNames = Array.from(this.states.keys());
    for (const teamName of teamNames) {
      await this.deleteTeam(teamName);
    }
  }

  async sendMessage(
    teamName: string,
    from: string,
    to: string,
    message: string,
    summary?: string,
  ): Promise<{ success: true; recipients: string[] }> {
    const state = this.getTeam(teamName);
    if (!state) {
      throw new Error(`Team "${teamName}" not found.`);
    }

    const teamFile = readTeamFile(state.teamDir);
    const recipients = to === '*'
      ? teamFile.members.map((member) => member.name).filter((name) => name !== from)
      : [to];

    for (const recipient of recipients) {
      await writeMailboxMessage(state.teamDir, recipient, {
        from,
        text: message,
        timestamp: new Date().toISOString(),
        read: false,
        summary,
      });
    }

    return { success: true, recipients };
  }

  async readUnreadInbox(teamName: string, agentName: string): Promise<TeamMessage[]> {
    const state = this.getTeam(teamName);
    if (!state) {
      throw new Error(`Team "${teamName}" not found.`);
    }

    const unread = readUnreadMessages(state.teamDir, agentName);
    if (unread.length > 0) {
      await markMessagesRead(state.teamDir, agentName, unread.map((message) => message.timestamp));
    }
    return unread;
  }

  async createTask(teamName: string, input: { title: string; description?: string; assignee?: string; createdBy: string }): Promise<SharedTask> {
    const state = this.getTeam(teamName);
    if (!state) {
      throw new Error(`Team "${teamName}" not found.`);
    }
    return await createSharedTask(state.teamDir, input);
  }

  listTasks(teamName: string, filter?: SharedTaskListFilter): SharedTask[] {
    const state = this.getTeam(teamName);
    if (!state) {
      throw new Error(`Team "${teamName}" not found.`);
    }
    return listSharedTasks(state.teamDir, filter);
  }

  async updateTask(teamName: string, taskId: number, updates: { status?: SharedTask['status']; assignee?: string; result?: string }): Promise<SharedTask> {
    const state = this.getTeam(teamName);
    if (!state) {
      throw new Error(`Team "${teamName}" not found.`);
    }
    return await updateSharedTask(state.teamDir, taskId, updates);
  }

  async setMemberActive(teamName: string, agentName: string, isActive: boolean): Promise<void> {
    const state = this.getTeam(teamName);
    if (!state) {
      throw new Error(`Team "${teamName}" not found.`);
    }

    const teamFile = readTeamFile(state.teamDir);
    const member = teamFile.members.find((item) => item.name === agentName);
    if (!member) {
      throw new Error(`Teammate "${agentName}" not found.`);
    }

    member.isActive = isActive;
    writeTeamFile(state.teamDir, teamFile);
  }

  private emitEvent(event: AgentStreamEvent): void {
    if (!this.config.emitEvent) return;
    this.config.emitEvent(event);
  }
}
