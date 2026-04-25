/**
 * App -- root component wiring hooks and layout together.
 * Integrates tui-render components: Header, PlanPanel.
 */

import React, { useCallback } from 'react';
import { Box, Text, useInput, useApp } from 'ink';
import { useSession } from './hooks/useSession.js';
import Header from './components/Header.js';
import ChatView from './components/ChatView.js';
import PlanPanel from './components/PlanPanel.js';
import InputArea from './components/InputArea.js';
import * as api from './lib/api.js';

// ---------------------------------------------------------------------------
// Slash command definitions
// ---------------------------------------------------------------------------

const SLASH_COMMANDS: Array<{ name: string; description: string }> = [
  { name: '/help', description: 'Show available commands' },
  { name: '/new', description: 'Start a new session' },
  { name: '/model', description: 'Show current model info' },
  { name: '/sessions', description: 'List saved sessions' },
  { name: '/agents', description: 'List available agent definitions' },
  { name: '/config', description: 'Show current configuration' },
  { name: '/compact', description: 'Trigger context compaction' },
  { name: '/tasks', description: 'List background tasks' },
  { name: '/exit', description: 'Exit the TUI' },
];

export default function App() {
  const session = useSession();
  const { exit } = useApp();

  // Ctrl+C handling
  const ctrlCRef = React.useRef<number>(0);
  useInput((_input, key) => {
    if (key.ctrl && _input === 'c') {
      if (session.isRunning) {
        session.interrupt();
        return;
      }
      const now = Date.now();
      if (now - ctrlCRef.current < 1000) {
        exit();
        return;
      }
      ctrlCRef.current = now;
    }
  });

  /** Add a system message to the chat (for command output). */
  const systemMsg = useCallback((text: string) => {
    session.addSystemMessage(text);
  }, [session.addSystemMessage]);

  const handleSubmit = useCallback(async (text: string) => {
    if (!text.startsWith('/')) {
      session.sendMessage(text);
      return;
    }

    const parts = text.split(/\s+/);
    const cmd = parts[0].toLowerCase();

    switch (cmd) {
      case '/exit':
      case '/quit':
        exit();
        return;

      case '/new':
        session.newSession();
        systemMsg('Started new session.');
        return;

      case '/help': {
        const lines = SLASH_COMMANDS.map(
          (c) => `  ${c.name.padEnd(14)}${c.description}`,
        );
        systemMsg('Available commands:\n' + lines.join('\n') + '\n\n  Alt+V         Paste image from clipboard');
        return;
      }

      case '/model':
        systemMsg(`Model: ${session.model || '(not set)'}`);
        return;

      case '/sessions': {
        try {
          const data = await api.getSessions();
          if (data.sessions.length === 0) {
            systemMsg('No sessions.');
          } else {
            const lines = data.sessions.map(
              (s) => `  ${s.sessionId.slice(0, 12)}  msgs:${s.messageCount}  turns:${s.turnCount}  ${s.isRunning ? '(running)' : ''}${s.isDefault ? ' (default)' : ''}`,
            );
            systemMsg('Sessions:\n' + lines.join('\n'));
          }
        } catch (err) {
          systemMsg(`Failed to list sessions: ${err instanceof Error ? err.message : String(err)}`);
        }
        return;
      }

      case '/agents': {
        try {
          const data = await api.getAgents();
          if (data.agents.length === 0) {
            systemMsg('No agent definitions found.');
          } else {
            const lines = data.agents.map(
              (a) => `  ${(a.name || '').padEnd(20)}${a.model || '-'}  ${a.description || ''}`,
            );
            systemMsg('Agents:\n' + lines.join('\n'));
          }
        } catch (err) {
          systemMsg(`Failed to list agents: ${err instanceof Error ? err.message : String(err)}`);
        }
        return;
      }

      case '/config': {
        try {
          const data = await api.getConfigInfo();
          const provider = (data as Record<string, unknown>).provider ?? '(not set)';
          const model = (data as Record<string, unknown>).model ?? '(not set)';
          systemMsg(`Provider: ${provider}\nModel: ${model}`);
        } catch (err) {
          systemMsg(`Failed to get config: ${err instanceof Error ? err.message : String(err)}`);
        }
        return;
      }

      case '/compact':
        systemMsg('Requesting context compaction...');
        session.sendMessage('/compact');
        return;

      case '/tasks':
        systemMsg('Requesting task list...');
        session.sendMessage('/tasks');
        return;

      default:
        // Unknown slash command -- send as regular message (let agent handle it)
        session.sendMessage(text);
        return;
    }
  }, [session.sendMessage, session.newSession, session.model, exit, systemMsg]);

  const handleApprove = useCallback((requestId: string, approved: boolean) => {
    session.approve(requestId, approved);
  }, [session.approve]);

  const handleInterrupt = useCallback(() => {
    if (session.isRunning) {
      session.interrupt();
    }
  }, [session.isRunning, session.interrupt]);

  const prompt = session.model
    ? `You [${session.model}]> `
    : 'You> ';

  // Map PlanItem -> PlanStep for tui-render's PlanPanel
  const planSteps = session.plan.map((item) => ({
    title: item.step,
    status: item.status,
  }));

  return (
    <Box flexDirection="column" height="100%">
      {/* Header (tui-render component) */}
      <Header
        model={session.model || 'connecting...'}
        mode="code"
        tokens={session.usage.totalTokens}
        cost={session.usage.totalCost}
        connected={session.connected}
        isRunning={session.isRunning}
      />

      {/* Error display */}
      {session.error ? (
        <Box paddingX={1}>
          <Text color="red">[error] {session.error}</Text>
        </Box>
      ) : null}

      {/* SSE error */}
      {session.sseError ? (
        <Box paddingX={1}>
          <Text color="yellow">{session.sseError}</Text>
        </Box>
      ) : null}

      {/* Chat view */}
      <ChatView
        messages={session.messages}
        currentStreamingText={session.currentStreamingText}
        currentThinkingText={session.currentThinkingText}
        toolCalls={session.toolCalls}
        pendingApproval={session.pendingApproval}
        onApprove={handleApprove}
      />

      {/* Plan panel (tui-render component) */}
      <PlanPanel steps={planSteps} />

      {/* Input area */}
      <InputArea
        onSubmit={handleSubmit}
        disabled={session.isRunning || session.pendingApproval != null}
        onInterrupt={handleInterrupt}
        prompt={prompt}
      />
    </Box>
  );
}
