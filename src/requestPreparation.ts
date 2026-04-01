import type { LLMRequest, LLMToolDefinition } from './llm';
import type { ConversationSession } from './session';
import type { BackgroundTaskInfo } from './backgroundTask';
import { getLogger } from './logger';
import { filterUnsupportedParts } from './modalityValidation';
import { getModelCapabilities } from './client';

interface TeamMailboxMessage {
  from: string;
  text: string;
}

interface TeamMailboxReader {
  readUnreadInbox(teamName: string, agentName: string): Promise<TeamMailboxMessage[]>;
}

interface BackgroundTaskNotifier {
  getUnnotifiedCompletions(): BackgroundTaskInfo[];
  markNotified(ids: string[]): void;
}

export interface PrepareTurnRequestParams {
  session: ConversationSession;
  currentModel: string;
  instructions: string;
  llmTools: LLMToolDefinition[];
  stream: boolean;
  signal?: AbortSignal;
  activeTeamName?: string;
  currentTeamAgentName: string;
  teamManager?: TeamMailboxReader;
  backgroundTaskManager: BackgroundTaskNotifier;
  buildNotificationMessage: (task: BackgroundTaskInfo) => string;
}

export interface PreparedTurnRequestResult {
  request: LLMRequest;
  injectedTeamMessages: number;
  injectedBackgroundNotifications: number;
}

function log() { return getLogger().child('RequestPreparation'); }

export async function prepareTurnRequest(
  params: PrepareTurnRequestParams,
): Promise<PreparedTurnRequestResult> {
  const {
    session,
    currentModel,
    instructions,
    llmTools,
    stream,
    signal,
    activeTeamName,
    currentTeamAgentName,
    teamManager,
    backgroundTaskManager,
    buildNotificationMessage,
  } = params;

  let injectedTeamMessages = 0;
  if (activeTeamName && teamManager) {
    try {
      const unreadMessages = await teamManager.readUnreadInbox(
        activeTeamName,
        currentTeamAgentName,
      );
      for (const teamMessage of unreadMessages) {
        session.addMessage({
          role: 'system',
          content: `[Team message from ${teamMessage.from}] ${teamMessage.text}`,
        });
        injectedTeamMessages += 1;
      }
    } catch (err) {
      log().warn('Failed to inject unread team mailbox messages', {
        teamName: activeTeamName,
        agentName: currentTeamAgentName,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  let request: LLMRequest = {
    model: currentModel,
    instructions,
    messages: session.getMessagesForRequest(),
    tools: llmTools.length > 0 ? llmTools : undefined,
    toolChoice: llmTools.length > 0 ? 'auto' : undefined,
    stream,
    signal,
  };

  const modelCaps = getModelCapabilities(currentModel);
  request.messages = filterUnsupportedParts(request.messages, modelCaps);

  const bgCompletions = backgroundTaskManager.getUnnotifiedCompletions();
  if (bgCompletions.length > 0) {
    const notifiedIds: string[] = [];
    for (const bgTask of bgCompletions) {
      const notificationMsg = buildNotificationMessage(bgTask);
      session.addMessage({ role: 'user', content: notificationMsg });
      notifiedIds.push(bgTask.taskId);
      log().info('Injected background task notification', {
        taskId: bgTask.taskId,
        label: bgTask.label,
        state: bgTask.state,
      });
    }

    backgroundTaskManager.markNotified(notifiedIds);
    request = {
      ...request,
      messages: filterUnsupportedParts(session.getMessagesForRequest(), modelCaps),
    };

    log().info(`Injected ${bgCompletions.length} background task notification(s)`);
  }

  return {
    request,
    injectedTeamMessages,
    injectedBackgroundNotifications: bgCompletions.length,
  };
}
