/**
 * MarkdownText - Terminal markdown rendering component.
 *
 * Primary strategy: use ink-markdown-es for high-quality block-level cached rendering.
 * Fallback strategy: if ink-markdown-es is not available, use a lightweight
 * custom renderer based on marked tokens -> Ink primitives.
 */
import React, { useMemo } from 'react';
import { Box, Text } from 'ink';

// ---------- Types ----------

export interface MarkdownTextProps {
  /** Markdown string to render */
  children: string;
  /** Optional unique id for memo optimization (e.g. message id) */
  id?: string;
}

// ---------- Fallback: lightweight marked-based renderer ----------

interface MarkedToken {
  type: string;
  text?: string;
  raw?: string;
  depth?: number;
  tokens?: MarkedToken[];
  items?: MarkedToken[];
  lang?: string;
  ordered?: boolean;
  href?: string;
}

/**
 * Attempt to import `marked` for fallback parsing.
 * marked is a dependency of ink-markdown-es, so it should be available
 * if that package is installed.
 */
let markedLexer: ((src: string) => MarkedToken[]) | null = null;
try {
  const marked = await import('marked');
  if (typeof marked.lexer === 'function') {
    markedLexer = marked.lexer as unknown as (src: string) => MarkedToken[];
  }
} catch {
  // marked not available, will use plain text fallback
}

function renderInlineText(raw: string): React.ReactNode {
  // Handle **bold**, *italic*, `code`, [link](url)
  const parts: React.ReactNode[] = [];
  let remaining = raw;
  let key = 0;

  const patterns: Array<{
    regex: RegExp;
    render: (match: RegExpMatchArray) => React.ReactNode;
  }> = [
    {
      regex: /\*\*(.+?)\*\*/,
      render: (m) => <Text key={key++} bold>{m[1]}</Text>,
    },
    {
      regex: /\*(.+?)\*/,
      render: (m) => <Text key={key++} italic>{m[1]}</Text>,
    },
    {
      regex: /`([^`]+)`/,
      render: (m) => <Text key={key++} color="cyan">{m[1]}</Text>,
    },
    {
      regex: /\[([^\]]+)\]\(([^)]+)\)/,
      render: (m) => (
        <Text key={key++} color="blue" underline>
          {m[1]}
        </Text>
      ),
    },
  ];

  while (remaining.length > 0) {
    let earliest: { index: number; match: RegExpMatchArray; patternIdx: number } | null = null;

    for (let i = 0; i < patterns.length; i++) {
      const m = remaining.match(patterns[i].regex);
      if (m && m.index !== undefined) {
        if (!earliest || m.index < earliest.index) {
          earliest = { index: m.index, match: m, patternIdx: i };
        }
      }
    }

    if (!earliest) {
      parts.push(<Text key={key++}>{remaining}</Text>);
      break;
    }

    if (earliest.index > 0) {
      parts.push(<Text key={key++}>{remaining.slice(0, earliest.index)}</Text>);
    }

    parts.push(patterns[earliest.patternIdx].render(earliest.match));
    remaining = remaining.slice(earliest.index + earliest.match[0].length);
  }

  return <>{parts}</>;
}

function renderToken(token: MarkedToken, idx: number): React.ReactNode {
  switch (token.type) {
    case 'heading':
      return (
        <Box key={idx} marginY={0}>
          <Text bold color="white">
            {'#'.repeat(token.depth ?? 1)} {token.text}
          </Text>
        </Box>
      );

    case 'paragraph':
      return (
        <Box key={idx} marginY={0}>
          {renderInlineText(token.text ?? token.raw ?? '')}
        </Box>
      );

    case 'code':
      return (
        <Box
          key={idx}
          flexDirection="column"
          borderStyle="round"
          borderColor="gray"
          paddingX={1}
          marginY={0}
        >
          {token.lang && (
            <Text dimColor>{token.lang}</Text>
          )}
          <Text color="cyan">{token.text ?? token.raw ?? ''}</Text>
        </Box>
      );

    case 'list': {
      const items = token.items ?? [];
      return (
        <Box key={idx} flexDirection="column" marginY={0} marginLeft={1}>
          {items.map((item, i) => (
            <Box key={i}>
              <Text color="gray">
                {token.ordered ? `${i + 1}. ` : '  - '}
              </Text>
              {renderInlineText(item.text ?? item.raw ?? '')}
            </Box>
          ))}
        </Box>
      );
    }

    case 'blockquote':
      return (
        <Box key={idx} marginLeft={2} marginY={0}>
          <Text color="gray" dimColor>
            {'| '}
          </Text>
          <Text italic dimColor>
            {token.text ?? token.raw ?? ''}
          </Text>
        </Box>
      );

    case 'hr':
      return (
        <Box key={idx} marginY={0}>
          <Text dimColor>{'─'.repeat(40)}</Text>
        </Box>
      );

    case 'space':
      return <Box key={idx} marginY={0} />;

    default:
      // Fallback: render raw text
      if (token.raw) {
        return (
          <Box key={idx}>
            <Text>{token.raw}</Text>
          </Box>
        );
      }
      return null;
  }
}

function FallbackMarkdown({ children }: { children: string }) {
  const tokens = useMemo(() => {
    if (markedLexer) {
      try {
        return markedLexer(children);
      } catch {
        return null;
      }
    }
    return null;
  }, [children]);

  if (!tokens) {
    // Ultimate fallback: plain text
    return <Text>{children}</Text>;
  }

  return (
    <Box flexDirection="column">
      {tokens.map((token, i) => renderToken(token, i))}
    </Box>
  );
}

// ---------- Primary: ink-markdown-es ----------

let InkMarkdownES: React.ComponentType<{
  children: string;
  id?: string;
  showSharp?: boolean;
}> | null = null;

try {
  const mod = await import('ink-markdown-es');
  InkMarkdownES = (mod.default ?? mod) as unknown as typeof InkMarkdownES;
} catch {
  // ink-markdown-es not available, use fallback
}

// ---------- Exported Component ----------

export default function MarkdownText({ children, id }: MarkdownTextProps) {
  if (!children) return null;

  if (InkMarkdownES) {
    return (
      <InkMarkdownES id={id} showSharp={false}>
        {children}
      </InkMarkdownES>
    );
  }

  return <FallbackMarkdown>{children}</FallbackMarkdown>;
}
