/**
 * ApprovalPrompt -- bordered interactive y/n prompt for tool approval.
 * Captures keyboard via useInput, blocks other input until decision.
 */

import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';

interface ApprovalPromptProps {
  toolName: string;
  args: Record<string, unknown>;
  requestId: string;
  onApprove: (requestId: string, approved: boolean) => void;
}

export default function ApprovalPrompt({
  toolName,
  args,
  requestId,
  onApprove,
}: ApprovalPromptProps) {
  const [decided, setDecided] = useState(false);

  useInput((input, _key) => {
    if (decided) return;
    const ch = input.toLowerCase();
    if (ch === 'y') {
      setDecided(true);
      onApprove(requestId, true);
    } else if (ch === 'n') {
      setDecided(true);
      onApprove(requestId, false);
    }
  });

  if (decided) {
    return null;
  }

  const entries = Object.entries(args).slice(0, 5);

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="yellow"
      paddingX={1}
      marginTop={1}
    >
      <Text bold color="yellow">Approval Required</Text>
      <Text bold> {toolName}</Text>
      {entries.map(([key, value]) => {
        const valStr =
          typeof value === 'string'
            ? value.length > 100
              ? value.slice(0, 97) + '...'
              : value
            : JSON.stringify(value);
        return (
          <Text key={key} dimColor>
            {'  '}{key}: {valStr}
          </Text>
        );
      })}
      {Object.keys(args).length > 5 && (
        <Text dimColor>  ... and {Object.keys(args).length - 5} more</Text>
      )}
      <Box marginTop={1}>
        <Text color="green">[Y] Allow</Text>
        <Text>  </Text>
        <Text color="red">[n] Deny</Text>
      </Box>
    </Box>
  );
}
