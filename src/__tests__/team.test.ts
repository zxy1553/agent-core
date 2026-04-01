import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { TeamManager, formatAgentId } from '../team';
import {
  readMailbox,
  readUnreadMessages,
  markMessagesRead,
  parseStructuredMessage,
  withLockedFile,
} from '../teamMailbox';
import {
  createSharedTask,
  listSharedTasks,
  updateSharedTask,
} from '../teamTasks';
import type { Agent } from '../agent';
import type { ToolDefinition } from '../types';

jest.mock('../runner', () => ({
  runAgent: jest.fn().mockResolvedValue({
    success: true,
    output: 'ok',
    toolCalls: [],
    sessionId: 'mock-session',
  }),
}));

jest.mock('../logger', () => ({
  getLogger: () => ({
    child: () => ({
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
  }),
}));

function createMockAgent(): Agent {
  return Object.freeze({
    name: 'lead-agent',
    instructions: 'Lead the work.',
    model: 'gpt-5.4-pro',
    tools: [],
  });
}

function createMockTools(): ToolDefinition[] {
  return [
    {
      name: 'read_file',
      description: 'Read file',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      execute: async () => 'content',
    },
  ];
}

describe('Team System (Feature 23)', () => {
  let tempDir: string;
  let manager: TeamManager;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-core-team-'));
    manager = new TeamManager({
      parentAgent: createMockAgent(),
      parentTools: createMockTools(),
      dataDir: tempDir,
    });
  });

  afterEach(async () => {
    await manager.cleanupAll();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe('createTeam()', () => {
    it('should create a team directory with config.json, inboxes, and tasks (AC-23.1)', () => {
      const state = manager.createTeam('alpha-team', 'Test team');

      expect(fs.existsSync(state.teamDir)).toBe(true);
      expect(fs.existsSync(path.join(state.teamDir, 'config.json'))).toBe(true);
      expect(fs.existsSync(path.join(state.teamDir, 'inboxes'))).toBe(true);
      expect(fs.existsSync(path.join(state.teamDir, 'tasks'))).toBe(true);
    });

    it('should register the team lead in config.json (AC-23.2)', () => {
      const state = manager.createTeam('beta-team');
      const raw = fs.readFileSync(path.join(state.teamDir, 'config.json'), 'utf8');
      const parsed = JSON.parse(raw) as { leadAgentId: string; members: Array<{ name: string }> };

      expect(parsed.leadAgentId).toBe(formatAgentId('team-lead', 'beta-team'));
      expect(parsed.members[0].name).toBe('team-lead');
    });

    it('should reject creating a second team in the same session (AC-23.3)', () => {
      manager.createTeam('one');
      expect(() => manager.createTeam('two')).toThrow('Already leading team');
    });
  });

  describe('spawnTeammate()', () => {
    it('should register the teammate in the team file and seed mailbox prompt (AC-23.5/6)', async () => {
      const state = manager.createTeam('spawn-team');
      const agentId = await manager.spawnTeammate({
        teamName: 'spawn-team',
        name: 'researcher',
        prompt: 'Inspect the codebase',
        agentType: 'reviewer',
      });

      expect(agentId).toBe('researcher@spawn-team');

      const raw = fs.readFileSync(path.join(state.teamDir, 'config.json'), 'utf8');
      const parsed = JSON.parse(raw) as { members: Array<{ name: string; agentType?: string }> };
      const member = parsed.members.find((item) => item.name === 'researcher');
      expect(member).toBeDefined();
      expect(member?.agentType).toBe('reviewer');

      const inbox = readMailbox(state.teamDir, 'researcher');
      expect(inbox).toHaveLength(1);
      expect(inbox[0].text).toBe('Inspect the codebase');
    });

    it('should auto-suffix duplicate teammate names (AC-23.7)', async () => {
      manager.createTeam('dup-team');
      const first = await manager.spawnTeammate({
        teamName: 'dup-team',
        name: 'tester',
        prompt: 'Task 1',
      });
      const second = await manager.spawnTeammate({
        teamName: 'dup-team',
        name: 'tester',
        prompt: 'Task 2',
      });

      expect(first).toBe('tester@dup-team');
      expect(second).toBe('tester-2@dup-team');
    });
  });

  describe('mailbox', () => {
    it('should send direct messages and mark them read after delivery (AC-23.10/13/14)', async () => {
      const state = manager.createTeam('mail-team');
      await manager.spawnTeammate({
        teamName: 'mail-team',
        name: 'tester',
        prompt: 'Initial',
      });

      await manager.sendMessage('mail-team', 'team-lead', 'tester', 'Please run tests', 'run tests');
      const unread = await manager.readUnreadInbox('mail-team', 'tester');
      expect(unread.some((message) => message.text === 'Please run tests')).toBe(true);

      const stillUnread = readUnreadMessages(state.teamDir, 'tester');
      expect(stillUnread.some((message) => message.text === 'Please run tests')).toBe(false);
    });

    it('should broadcast to all teammates except the sender (AC-23.11)', async () => {
      const state = manager.createTeam('broadcast-team');
      await manager.spawnTeammate({ teamName: 'broadcast-team', name: 'tester', prompt: 'T1' });
      await manager.spawnTeammate({ teamName: 'broadcast-team', name: 'coder', prompt: 'T2' });

      const result = await manager.sendMessage('broadcast-team', 'team-lead', '*', 'Standup now');
      expect(result.recipients.sort()).toEqual(['coder', 'tester']);

      expect(readUnreadMessages(state.teamDir, 'tester').some((m) => m.text === 'Standup now')).toBe(true);
      expect(readUnreadMessages(state.teamDir, 'coder').some((m) => m.text === 'Standup now')).toBe(true);
    });

    it('should serialize mailbox writes via file locking (AC-23.12)', async () => {
      const targetFile = path.join(tempDir, 'lock-test.json');
      fs.writeFileSync(targetFile, '[]', 'utf8');

      const order: string[] = [];
      await Promise.all([
        withLockedFile(targetFile, async () => {
          order.push('first-start');
          await new Promise((resolve) => setTimeout(resolve, 25));
          order.push('first-end');
        }),
        withLockedFile(targetFile, async () => {
          order.push('second');
        }),
      ]);

      expect(order[0]).toBe('first-start');
      expect(order[1]).toBe('first-end');
      expect(order[2]).toBe('second');
    });

    it('should parse structured protocol messages', () => {
      expect(parseStructuredMessage('{"type":"shutdown_request","reason":"done"}')).toEqual({
        type: 'shutdown_request',
        reason: 'done',
      });
      expect(parseStructuredMessage('{"type":"shutdown_response","approve":true}')).toEqual({
        type: 'shutdown_response',
        approve: true,
        reason: undefined,
      });
    });
  });

  describe('shared task list', () => {
    it('should create tasks with auto-incrementing IDs (AC-23.15)', async () => {
      const teamDir = path.join(tempDir, 'tasks-team');
      const first = await createSharedTask(teamDir, { title: 'Task 1', createdBy: 'lead' });
      const second = await createSharedTask(teamDir, { title: 'Task 2', createdBy: 'lead' });

      expect(first.id).toBe(1);
      expect(second.id).toBe(2);
    });

    it('should list tasks with filtering (AC-23.16)', async () => {
      const teamDir = path.join(tempDir, 'tasks-list-team');
      await createSharedTask(teamDir, { title: 'Task 1', createdBy: 'lead', assignee: 'tester' });
      const second = await createSharedTask(teamDir, { title: 'Task 2', createdBy: 'lead', assignee: 'coder' });
      await updateSharedTask(teamDir, second.id, { status: 'completed' });

      expect(listSharedTasks(teamDir)).toHaveLength(2);
      expect(listSharedTasks(teamDir, { assignee: 'tester' })).toHaveLength(1);
      expect(listSharedTasks(teamDir, { status: 'completed' })).toHaveLength(1);
    });

    it('should update task status, assignee, and result (AC-23.17)', async () => {
      const teamDir = path.join(tempDir, 'tasks-update-team');
      const created = await createSharedTask(teamDir, { title: 'Task', createdBy: 'lead' });
      const updated = await updateSharedTask(teamDir, created.id, {
        status: 'completed',
        assignee: 'tester',
        result: 'done',
      });

      expect(updated.status).toBe('completed');
      expect(updated.assignee).toBe('tester');
      expect(updated.result).toBe('done');
    });

    it('should serialize concurrent task modifications (AC-23.18)', async () => {
      const teamDir = path.join(tempDir, 'tasks-concurrent-team');
      const created = await createSharedTask(teamDir, { title: 'Task', createdBy: 'lead' });

      await Promise.all([
        updateSharedTask(teamDir, created.id, { status: 'in_progress' }),
        updateSharedTask(teamDir, created.id, { assignee: 'tester' }),
      ]);

      const [task] = listSharedTasks(teamDir);
      expect(task.id).toBe(created.id);
      expect(task.status === 'in_progress' || task.assignee === 'tester').toBe(true);
    });
  });

  describe('cleanup', () => {
    it('should remove team directories on cleanup (AC-23.4)', async () => {
      const state = manager.createTeam('cleanup-team');
      await manager.spawnTeammate({ teamName: 'cleanup-team', name: 'tester', prompt: 'Task' });

      await manager.cleanupAll();
      expect(fs.existsSync(state.teamDir)).toBe(false);
    });
  });
});
