/**
 * InputArea -- bottom text input with submit handler.
 * Disabled when agent is running or approval is pending.
 */

import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';

interface InputAreaProps {
  onSubmit: (text: string) => void;
  disabled: boolean;
  prompt: string;
}

export default function InputArea({ onSubmit, disabled, prompt }: InputAreaProps) {
  const [value, setValue] = useState('');

  useInput((input, key) => {
    if (disabled) return;

    if (key.return) {
      const trimmed = value.trim();
      if (trimmed) {
        onSubmit(trimmed);
        setValue('');
      }
      return;
    }

    if (key.backspace || key.delete) {
      setValue((prev) => prev.slice(0, -1));
      return;
    }

    // Ignore control keys
    if (key.ctrl || key.meta) return;
    if (key.escape) return;
    if (key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) return;
    if (key.tab) return;

    if (input) {
      setValue((prev) => prev + input);
    }
  });

  return (
    <Box borderStyle="single" borderColor={disabled ? 'gray' : 'blue'} paddingX={1}>
      {disabled ? (
        <Text dimColor>{prompt} (waiting...)</Text>
      ) : (
        <Text>
          <Text bold color="blue">{prompt}</Text>
          <Text>{value}</Text>
          <Text color="blue">{'_'}</Text>
        </Text>
      )}
    </Box>
  );
}
