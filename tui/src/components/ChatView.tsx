/**
 * ChatView -- main scrollable message area.
 * Uses Ink's <Static> for completed messages (critical perf optimization).
 * Integrates tui-render components: MessageBubble, MarkdownText, ThinkingBlock.
 */

import React from 'react';
import { Box, Static } from 'ink';
import type { Message, ToolCall, PendingApproval } from '../lib/types.js';
import MessageBubble from './MessageBubble.js';
import MarkdownText from './MarkdownText.js';
import ThinkingBlock from './ThinkingBlock.js';
import ToolCallCard from './ToolCallCard.js';
import ApprovalPrompt from './ApprovalPrompt.js';

interface ChatViewProps {
  messages: Message[];
  currentStreamingText: string;
  currentThinkingText: string;
  toolCalls: ToolCall[];
  pendingApproval: PendingApproval | null;
  onApprove: (requestId: string, approved: boolean) => void;
}

export default function ChatView({
  messages,
  currentStreamingText,
  currentThinkingText,
  toolCalls,
  pendingApproval,
  onApprove,
}: ChatViewProps) {
  return (
    <Box flexDirection="column" flexGrow={1} paddingX={1}>
      {/* Completed messages -- Static ensures no re-render */}
      <Static items={messages.map((m, i) => ({ ...m, key: `msg-${i}` }))}>
        {(item) => (
          <Box key={item.key} flexDirection="column" marginBottom={1}>
            <MessageBubble
              role={item.role}
              content={item.content}
              markdownRenderer={
                item.role === 'assistant'
                  ? <MarkdownText id={item.key}>{item.content}</MarkdownText>
                  : undefined
              }
            />
          </Box>
        )}
      </Static>

      {/* Tool calls */}
      {toolCalls.map((tc) => (
        <ToolCallCard
          key={tc.callId || tc.toolName + tc.startTime}
          toolName={tc.toolName}
          args={tc.args}
          status={tc.status}
          duration={tc.duration}
        />
      ))}

      {/* Thinking indicator (tui-render component) */}
      <ThinkingBlock
        text={currentThinkingText}
        isActive={Boolean(currentThinkingText)}
      />

      {/* Current streaming content */}
      {currentStreamingText ? (
        <MessageBubble
          role="assistant"
          content={currentStreamingText}
          isStreaming={true}
          markdownRenderer={
            <MarkdownText>{currentStreamingText}</MarkdownText>
          }
        />
      ) : null}

      {/* Approval prompt */}
      {pendingApproval ? (
        <ApprovalPrompt
          toolName={pendingApproval.toolName}
          args={pendingApproval.args}
          requestId={pendingApproval.requestId}
          onApprove={onApprove}
        />
      ) : null}
    </Box>
  );
}
