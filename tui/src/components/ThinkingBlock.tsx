import React from 'react';
import { Box, Text } from 'ink';

export interface ThinkingBlockProps {
  text: string;
  isActive: boolean;
}

export default function ThinkingBlock({ text, isActive }: ThinkingBlockProps) {
  if (!text) return null;

  return (
    <Box flexDirection="column" paddingX={1} marginY={0}>
      <Box>
        <Text color="gray" dimColor italic>
          [thinking]
        </Text>
        <Text> </Text>
        <Text dimColor italic>
          {text}
        </Text>
        {isActive && (
          <Text color="gray" dimColor>
            {' \u2588'}
          </Text>
        )}
      </Box>
    </Box>
  );
}
