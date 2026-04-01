import { describe, expect, it, jest } from '@jest/globals';
import { prepareTurnRequest } from '../requestPreparation';
import { ConversationSession } from '../session';
import type { LLMToolDefinition } from '../llm';

function makeTool(name: string): LLMToolDefinition {
  return {
    type: 'function',
    function: {
      name,
      description: `${name} description`,
      parameters: { type: 'object', properties: {} },
    },
  };
}

describe('requestPreparation', () => {
  it('injects unread team messages before building the request', async () => {
    const session = new ConversationSession();
    session.addMessage({ role: 'user', content: 'hello' });

    const result = await prepareTurnRequest({
      session,
      currentModel: 'gpt-5.4-pro',
      instructions: 'test instructions',
      llmTools: [makeTool('read_file')],
      stream: false,
      activeTeamName: 'team-a',
      currentTeamAgentName: 'lead',
      teamManager: {
        readUnreadInbox: jest.fn().mockResolvedValue([
          { from: 'reviewer', text: 'Please inspect runner.ts' },
        ]),
      },
      backgroundTaskManager: {
        getUnnotifiedCompletions: jest.fn().mockReturnValue([]),
        markNotified: jest.fn(),
      },
      buildNotificationMessage: () => 'unused',
    });

    expect(result.injectedTeamMessages).toBe(1);
    expect(result.request.messages.some((m) =>
      typeof m.content === 'string' && m.content.includes('[Team message from reviewer] Please inspect runner.ts')),
    ).toBe(true);
    expect(result.request.tools).toHaveLength(1);
    expect(result.request.toolChoice).toBe('auto');
  });

  it('injects background task notifications and rebuilds request messages', async () => {
    const session = new ConversationSession();
    session.addMessage({ role: 'user', content: 'hello' });
    const markNotified = jest.fn();

    const result = await prepareTurnRequest({
      session,
      currentModel: 'gpt-5.4-pro',
      instructions: 'test instructions',
      llmTools: [],
      stream: true,
      currentTeamAgentName: 'lead',
      backgroundTaskManager: {
        getUnnotifiedCompletions: jest.fn().mockReturnValue([
          { taskId: 'bg-1', label: 'build', state: 'completed' },
        ]),
        markNotified,
      },
      buildNotificationMessage: (task) => `Background ${task.label} ${task.state}`,
    });

    expect(result.injectedBackgroundNotifications).toBe(1);
    expect(markNotified).toHaveBeenCalledWith(['bg-1']);
    expect(result.request.messages.some((m) =>
      typeof m.content === 'string' && m.content.includes('Background build completed')),
    ).toBe(true);
    expect(result.request.tools).toBeUndefined();
    expect(result.request.toolChoice).toBeUndefined();
  });
});
