/**
 * Team Tools
 *
 * @deprecated Part of the deprecated team system (Feature 82).
 * Team tools are no longer injected into the runner.
 * Sub-agents (Feature 18) should be used directly instead.
 */

import type { ToolDefinition } from '../types';
import { ToolErrorType } from '../types';
import type { SharedTaskStatus } from '../teamTasks';
import type { TeamManager } from '../team';

export interface CreateTeamToolsOptions {
  currentAgentName: string;
  getTeamName: () => string | undefined;
  includeCreateTeam?: boolean;
  includeCollaborationTools?: boolean;
}

function buildExecutionError(prefix: string, error: unknown) {
  const errMsg = error instanceof Error ? error.message : String(error);
  return {
    llmContent: `${prefix}: ${errMsg}`,
    error: {
      message: errMsg,
      type: ToolErrorType.EXECUTION_FAILED,
    },
  };
}

export function createTeamTools(
  manager: TeamManager,
  options: CreateTeamToolsOptions,
): ToolDefinition[] {
  const tools: ToolDefinition[] = [];

  if (options.includeCreateTeam !== false) {
    tools.push({
      name: 'create_team',
      description: 'Create a new agent team for multi-agent coordination. You become the team lead.',
      parameters: {
        type: 'object',
        properties: {
          team_name: { type: 'string', description: 'Name for the team.' },
          description: { type: 'string', description: 'Optional team description or purpose.' },
        },
        required: ['team_name'],
      },
      requiresApproval: 'auto',
      supportsParallel: false,
      execute: async (args: Record<string, unknown>) => {
        try {
          const state = manager.createTeam(args.team_name as string, args.description as string | undefined);
          return JSON.stringify({
            team_name: state.name,
            lead_agent_id: `team-lead@${state.name}`,
            team_dir: state.teamDir,
          });
        } catch (error) {
          return buildExecutionError('Failed to create team', error);
        }
      },
    });
  }

  if (options.includeCollaborationTools === false) {
    return tools;
  }

  const getRequiredTeamName = (): string => {
    const teamName = options.getTeamName();
    if (!teamName) {
      throw new Error('No active team context. Create or join a team first.');
    }
    return teamName;
  };

  tools.push({
    name: 'send_message',
    description: 'Send a message to a teammate or broadcast to all teammates.',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient agent name, or "*" for broadcast.' },
        message: { type: 'string', description: 'Message content.' },
        summary: { type: 'string', description: 'Optional short summary for preview.' },
      },
      required: ['to', 'message'],
    },
    requiresApproval: 'never',
    supportsParallel: false,
    execute: async (args: Record<string, unknown>) => {
      try {
        const result = await manager.sendMessage(
          getRequiredTeamName(),
          options.currentAgentName,
          args.to as string,
          args.message as string,
          args.summary as string | undefined,
        );
        return JSON.stringify({ success: true, message: 'Message delivered.', recipients: result.recipients });
      } catch (error) {
        return buildExecutionError('Failed to send message', error);
      }
    },
  });

  tools.push({
    name: 'team_create_task',
    description: 'Create a task in the shared team task list.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Task title.' },
        description: { type: 'string', description: 'Detailed task description.' },
        assignee: { type: 'string', description: 'Agent name to assign.' },
      },
      required: ['title'],
    },
    requiresApproval: 'never',
    supportsParallel: false,
    execute: async (args: Record<string, unknown>) => {
      try {
        const task = await manager.createTask(getRequiredTeamName(), {
          title: args.title as string,
          description: args.description as string | undefined,
          assignee: args.assignee as string | undefined,
          createdBy: options.currentAgentName,
        });
        return JSON.stringify({
          id: task.id,
          title: task.title,
          status: task.status,
          assignee: task.assignee,
          created_by: task.createdBy,
        });
      } catch (error) {
        return buildExecutionError('Failed to create team task', error);
      }
    },
  });

  tools.push({
    name: 'team_list_tasks',
    description: 'List tasks from the shared team task list.',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', description: 'Filter by status: pending, in_progress, completed, failed.' },
        assignee: { type: 'string', description: 'Filter by assignee agent name.' },
      },
    },
    requiresApproval: 'never',
    supportsParallel: true,
    execute: async (args: Record<string, unknown>) => {
      try {
        const tasks = manager.listTasks(getRequiredTeamName(), {
          status: args.status as SharedTaskStatus | undefined,
          assignee: args.assignee as string | undefined,
        });
        return JSON.stringify(tasks, null, 2);
      } catch (error) {
        return buildExecutionError('Failed to list team tasks', error);
      }
    },
  });

  tools.push({
    name: 'team_update_task',
    description: 'Update a task in the shared team task list.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'Task ID to update.' },
        status: { type: 'string', description: 'New status: pending, in_progress, completed, failed.' },
        assignee: { type: 'string', description: 'New assignee agent name.' },
        result: { type: 'string', description: 'Completion result or failure reason.' },
      },
      required: ['id'],
    },
    requiresApproval: 'never',
    supportsParallel: false,
    execute: async (args: Record<string, unknown>) => {
      try {
        const task = await manager.updateTask(getRequiredTeamName(), args.id as number, {
          status: args.status as SharedTaskStatus | undefined,
          assignee: args.assignee as string | undefined,
          result: args.result as string | undefined,
        });
        return JSON.stringify(task, null, 2);
      } catch (error) {
        return buildExecutionError('Failed to update team task', error);
      }
    },
  });

  return tools;
}
