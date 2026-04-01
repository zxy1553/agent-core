import React from 'react';
import { Box, Text } from 'ink';

export interface PlanStep {
  title: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export interface PlanPanelProps {
  steps: PlanStep[];
}

function StepLine({ step }: { step: PlanStep }) {
  switch (step.status) {
    case 'completed':
      return (
        <Box>
          <Text color="green">[x] </Text>
          <Text dimColor strikethrough>
            {step.title}
          </Text>
        </Box>
      );
    case 'in_progress':
      return (
        <Box>
          <Text color="yellow">[&gt;] </Text>
          <Text bold>{step.title}</Text>
        </Box>
      );
    case 'pending':
    default:
      return (
        <Box>
          <Text color="gray">[ ] </Text>
          <Text>{step.title}</Text>
        </Box>
      );
  }
}

export default function PlanPanel({ steps }: PlanPanelProps) {
  if (!steps || steps.length === 0) return null;

  return (
    <Box
      flexDirection="column"
      borderStyle="single"
      borderColor="gray"
      paddingX={1}
      marginY={0}
    >
      <Text bold dimColor>
        [Plan]
      </Text>
      {steps.map((step, i) => (
        <StepLine key={i} step={step} />
      ))}
    </Box>
  );
}
