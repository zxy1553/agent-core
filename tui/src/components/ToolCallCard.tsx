/**
 * ToolCallCard -- compact single-line tool execution indicator.
 */

import React from 'react';
import { Box, Text } from 'ink';
import Spinner from 'ink-spinner';

interface ToolCallCardProps {
  toolName: string;
  args: Record<string, unknown>;
  status: 'running' | 'done' | 'error';
  duration?: number;
}

function summarizeArgs(args: Record<string, unknown>): string {
  const entries = Object.entries(args);
  if (entries.length === 0) return '';
  const parts: string[] = [];
  for (const [key, value] of entries.slice(0, 2)) {
    if (typeof value === 'string') {
      const short = value.length > 40 ? value.slice(0, 37) + '...' : value;
      parts.push(`${key}="${short}"`);
    } else {
      parts.push(`${key}=${JSON.stringify(value)}`);
    }
  }
  if (entries.length > 2) parts.push(`+${entries.length - 2} more`);
  return `(${parts.join(', ')})`;
}

export default function ToolCallCard({ toolName, args, status, duration }: ToolCallCardProps) {
  const durationStr = duration != null ? `${(duration / 1000).toFixed(1)}s` : '';
  const argStr = summarizeArgs(args);

  if (status === 'running') {
    return (
      <Box>
        <Text color="cyan">
          <Spinner type="dots" />
        </Text>
        <Text> </Text>
        <Text bold>{toolName}</Text>
        {argStr ? <Text dimColor> {argStr}</Text> : null}
        <Text dimColor> running...</Text>
      </Box>
    );
  }

  if (status === 'error') {
    return (
      <Box>
        <Text color="red">x</Text>
        <Text> </Text>
        <Text bold>{toolName}</Text>
        <Text color="red"> failed</Text>
        {durationStr ? <Text dimColor> ({durationStr})</Text> : null}
      </Box>
    );
  }

  // done
  return (
    <Box>
      <Text color="green">v</Text>
      <Text> </Text>
      <Text bold>{toolName}</Text>
      <Text color="green"> done</Text>
      {durationStr ? <Text dimColor> ({durationStr})</Text> : null}
    </Box>
  );
}
