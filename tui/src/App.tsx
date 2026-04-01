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

  const handleSubmit = useCallback((text: string) => {
    if (text.startsWith('/')) {
      if (text === '/exit' || text === '/quit') {
        exit();
        return;
      }
      if (text === '/new') {
        session.newSession();
        return;
      }
    }
    session.sendMessage(text);
  }, [session.sendMessage, session.newSession, exit]);

  const handleApprove = useCallback((requestId: string, approved: boolean) => {
    session.approve(requestId, approved);
  }, [session.approve]);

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
        prompt={prompt}
      />
    </Box>
  );
}
