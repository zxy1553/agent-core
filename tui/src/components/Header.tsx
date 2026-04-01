import React from 'react';
import { Box, Text } from 'ink';

export interface HeaderProps {
  model: string;
  mode: string;
  tokens: number;
  cost: number;
  connected: boolean;
  isRunning: boolean;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function formatCost(n: number): string {
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

export default function Header({
  model,
  mode,
  tokens,
  cost,
  connected,
  isRunning,
}: HeaderProps) {
  return (
    <Box
      borderStyle="single"
      borderBottom
      borderTop={false}
      borderLeft={false}
      borderRight={false}
      paddingX={1}
      justifyContent="space-between"
    >
      {/* Left: project name + connection indicator */}
      <Box>
        <Text bold color="blue">
          agent-core
        </Text>
        <Text> </Text>
        {connected ? (
          <Text color="green">{'\u25CF'}</Text>
        ) : (
          <Text color="red">{'\u25CB'}</Text>
        )}
        {isRunning && (
          <>
            <Text> </Text>
            <Text color="yellow" dimColor>
              Running...
            </Text>
          </>
        )}
      </Box>

      {/* Center: model + mode */}
      <Box>
        <Text>{model}</Text>
        <Text dimColor> | </Text>
        <Text color="cyan" bold>
          {mode}
        </Text>
      </Box>

      {/* Right: tokens + cost */}
      <Box>
        <Text dimColor>
          {formatTokens(tokens)} tokens
        </Text>
        <Text> </Text>
        <Text color="green">{formatCost(cost)}</Text>
      </Box>
    </Box>
  );
}
