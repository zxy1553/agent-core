/**
 * InputArea -- bottom text input with cursor movement and command history.
 * Disabled when agent is running or approval is pending.
 */

import React, { useState, useCallback } from 'react';
import { Box, Text, useInput } from 'ink';
import { pasteImageFromClipboard } from '../lib/clipboard.js';

interface InputAreaProps {
  onSubmit: (text: string) => void;
  disabled: boolean;
  prompt: string;
}

const MAX_HISTORY = 100;

export default function InputArea({ onSubmit, disabled, prompt }: InputAreaProps) {
  const [value, setValue] = useState('');
  const [cursor, setCursor] = useState(0);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [draft, setDraft] = useState('');
  const [pasteStatus, setPasteStatus] = useState('');

  // Clear paste status after a delay
  const showPasteStatus = useCallback((msg: string) => {
    setPasteStatus(msg);
    setTimeout(() => setPasteStatus(''), 3000);
  }, []);

  const submit = useCallback(() => {
    const trimmed = value.trim();
    if (!trimmed) return;
    onSubmit(trimmed);
    setHistory((prev) => {
      const next = [trimmed, ...prev];
      return next.length > MAX_HISTORY ? next.slice(0, MAX_HISTORY) : next;
    });
    setValue('');
    setCursor(0);
    setHistoryIndex(-1);
    setDraft('');
  }, [value, onSubmit]);

  useInput((input, key) => {
    if (disabled) return;

    // Submit
    if (key.return) {
      submit();
      return;
    }

    // Backspace -- delete char before cursor
    if (key.backspace || key.delete) {
      if (cursor > 0) {
        setValue((prev) => prev.slice(0, cursor - 1) + prev.slice(cursor));
        setCursor((prev) => prev - 1);
      }
      return;
    }

    // Arrow keys -- cursor movement and history
    if (key.leftArrow) {
      setCursor((prev) => Math.max(0, prev - 1));
      return;
    }
    if (key.rightArrow) {
      setCursor((prev) => Math.min(value.length, prev + 1));
      return;
    }
    if (key.upArrow) {
      // Browse history backward
      if (history.length === 0) return;
      if (historyIndex === -1) {
        // Save current input as draft before browsing
        setDraft(value);
      }
      const nextIdx = Math.min(historyIndex + 1, history.length - 1);
      setHistoryIndex(nextIdx);
      const histValue = history[nextIdx];
      setValue(histValue);
      setCursor(histValue.length);
      return;
    }
    if (key.downArrow) {
      // Browse history forward
      if (historyIndex <= 0) {
        // Return to draft
        setHistoryIndex(-1);
        setValue(draft);
        setCursor(draft.length);
        return;
      }
      const nextIdx = historyIndex - 1;
      setHistoryIndex(nextIdx);
      const histValue = history[nextIdx];
      setValue(histValue);
      setCursor(histValue.length);
      return;
    }

    // Home / End (Ctrl+A / Ctrl+E)
    if (key.ctrl && input === 'a') {
      setCursor(0);
      return;
    }
    if (key.ctrl && input === 'e') {
      setCursor(value.length);
      return;
    }

    // Alt+V -- paste image from clipboard
    if (key.meta && input === 'v') {
      const imagePath = pasteImageFromClipboard();
      if (imagePath) {
        const ref = `@${imagePath} `;
        setValue((prev) => prev.slice(0, cursor) + ref + prev.slice(cursor));
        setCursor((prev) => prev + ref.length);
        showPasteStatus(`Pasted image: ${imagePath}`);
      } else {
        showPasteStatus('No image found in clipboard');
      }
      return;
    }

    // Ignore other control keys
    if (key.ctrl || key.meta) return;
    if (key.escape) return;
    if (key.tab) return;

    // Insert character at cursor position
    if (input) {
      setValue((prev) => prev.slice(0, cursor) + input + prev.slice(cursor));
      setCursor((prev) => prev + input.length);
      // Reset history browsing when user types
      if (historyIndex !== -1) {
        setHistoryIndex(-1);
        setDraft('');
      }
    }
  });

  // Render text with cursor indicator
  const before = value.slice(0, cursor);
  const cursorChar = value[cursor] ?? ' ';
  const after = value.slice(cursor + 1);

  return (
    <Box flexDirection="column">
      {pasteStatus ? (
        <Box paddingX={1}>
          <Text dimColor italic>{pasteStatus}</Text>
        </Box>
      ) : null}
      <Box borderStyle="single" borderColor={disabled ? 'gray' : 'blue'} paddingX={1}>
        {disabled ? (
          <Text dimColor>{prompt} (waiting...)</Text>
        ) : (
          <Text>
            <Text bold color="blue">{prompt}</Text>
            <Text>{before}</Text>
            <Text backgroundColor="blue" color="white">{cursorChar}</Text>
            <Text>{after}</Text>
          </Text>
        )}
      </Box>
    </Box>
  );
}
