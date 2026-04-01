import React from 'react';
import { Box, Text } from 'ink';

export interface MessageBubbleProps {
  role: 'user' | 'assistant' | 'system' | 'error';
  content: string;
  isStreaming?: boolean;
  /** Optional: a custom markdown renderer element to use for assistant content */
  markdownRenderer?: React.ReactNode;
}

export default function MessageBubble({
  role,
  content,
  isStreaming = false,
  markdownRenderer,
}: MessageBubbleProps) {
  switch (role) {
    case 'user':
      return (
        <Box paddingX={1} marginY={0} flexDirection="row">
          <Text bold color="white">
            You&gt;{' '}
          </Text>
          <Text>{content}</Text>
        </Box>
      );

    case 'assistant':
      return (
        <Box paddingX={1} marginY={0} flexDirection="column">
          <Text bold color="cyan">
            Agent&gt;
          </Text>
          <Box marginLeft={2}>
            {markdownRenderer ?? <Text>{content}</Text>}
            {isStreaming && (
              <Text color="cyan" dimColor>
                {' \u2588'}
              </Text>
            )}
          </Box>
        </Box>
      );

    case 'system':
      return (
        <Box paddingX={1} marginY={0} justifyContent="center">
          <Text color="gray" italic>
            {content}
          </Text>
        </Box>
      );

    case 'error':
      return (
        <Box paddingX={1} marginY={0} flexDirection="row">
          <Text bold color="red">
            Error:{' '}
          </Text>
          <Text color="red">{content}</Text>
        </Box>
      );

    default:
      return (
        <Box paddingX={1}>
          <Text>{content}</Text>
        </Box>
      );
  }
}
