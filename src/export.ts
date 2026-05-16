/**
 * Session Export Module (Feature #52)
 *
 * Provides session export functionality in JSON and Markdown formats.
 * Exported sessions can be shared, archived, or re-imported.
 *
 * Design reference:
 * - OpenCode: packages/opencode/src/cli/cmd/export.ts
 * - OpenCode: packages/opencode/src/cli/cmd/tui/util/transcript.ts
 */

import * as fs from 'fs';
import * as path from 'path';
import type { LLMMessage } from './llm';
import type { ConversationSession } from './session';
import { getLogger } from './logger';

function log() {
  return getLogger().child('Export');
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Summary of tool calls made during a session.
 */
export interface ToolCallSummary {
  /** Tool name */
  tool: string;
  /** Number of times called */
  count: number;
  /** Input arguments from each call (truncated if large) */
  inputs: unknown[];
}

/**
 * Summary of file changes made during a session.
 */
export interface DiffSummary {
  /** File path */
  path: string;
  /** Lines added */
  additions: number;
  /** Lines deleted */
  deletions: number;
}

/**
 * Session metadata for export.
 */
export interface SessionExportMeta {
  id: string;
  createdAt: number;
  updatedAt: number;
  model?: string;
  turnCount: number;
}

/**
 * Usage summary for export.
 */
export interface SessionExportUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalCost: number;
}

/**
 * Complete session export data structure.
 */
export interface SessionExportData {
  /** Export format version */
  version: 1;
  /** Session metadata */
  session: SessionExportMeta;
  /** Token usage summary */
  usage: SessionExportUsage;
  /** Full message history */
  messages: LLMMessage[];
  /** Tool call summary */
  toolCalls: ToolCallSummary[];
  /** Diff summary (if available) */
  diffs?: DiffSummary[];
  /** Export timestamp */
  exportedAt: number;
}

/**
 * Options for markdown export.
 */
export interface MarkdownExportOptions {
  /** Include tool call details (default: true) */
  includeToolDetails?: boolean;
  /** Include thinking/reasoning content (default: false) */
  includeThinking?: boolean;
  /** Maximum length for tool outputs before truncation (default: 500) */
  maxToolOutputLength?: number;
  /** Include token usage in header (default: true) */
  includeUsage?: boolean;
}

// ---------------------------------------------------------------------------
// JSON Export
// ---------------------------------------------------------------------------

/**
 * Export a session as a JSON string.
 *
 * @param session - The conversation session to export
 * @returns JSON string of the export data
 */
export function exportSessionJSON(session: ConversationSession): string {
  const data = buildExportData(session);
  return JSON.stringify(data, null, 2);
}

/**
 * Build the complete export data structure from a session.
 */
function buildExportData(session: ConversationSession): SessionExportData {
  const snapshot = session.serialize();
  const usageSummary = session.getUsageSummary();
  const messages = session.getHistory();

  // Build session metadata
  const updatedAt = (snapshot as unknown as Record<string, unknown>).updatedAt as number | undefined;
  const sessionMeta: SessionExportMeta = {
    id: snapshot.id,
    createdAt: snapshot.createdAt,
    updatedAt: updatedAt ?? snapshot.createdAt,
    model: snapshot.config.model,
    turnCount: snapshot.turnCount,
  };

  // Build usage summary
  const usage: SessionExportUsage = {
    inputTokens: usageSummary.totalUsage.inputTokens,
    outputTokens: usageSummary.totalUsage.outputTokens,
    totalTokens: usageSummary.totalUsage.totalTokens,
    reasoningTokens: usageSummary.totalUsage.reasoningTokens,
    cacheReadTokens: usageSummary.totalUsage.cacheReadTokens,
    cacheWriteTokens: usageSummary.totalUsage.cacheWriteTokens,
    totalCost: usageSummary.totalCost,
  };

  // Extract tool call summaries
  const toolCalls = extractToolCallSummaries(messages);

  return {
    version: 1,
    session: sessionMeta,
    usage,
    messages: messages.map((m) => ({ ...m })),
    toolCalls,
    exportedAt: Date.now(),
  };
}

// ---------------------------------------------------------------------------
// Markdown Export
// ---------------------------------------------------------------------------

/**
 * Export a session as a Markdown string.
 *
 * @param session - The conversation session to export
 * @param options - Markdown formatting options
 * @returns Markdown string of the transcript
 */
export function exportSessionMarkdown(
  session: ConversationSession,
  options: MarkdownExportOptions = {},
): string {
  const {
    includeToolDetails = true,
    includeThinking = false,
    maxToolOutputLength = 500,
    includeUsage = true,
  } = options;

  const snapshot = session.serialize();
  const usageSummary = session.getUsageSummary();
  const messages = session.getHistory();

  const lines: string[] = [];

  // Header
  lines.push(`# Session: ${snapshot.id}`);
  lines.push('');
  lines.push(`**Created:** ${formatTimestamp(snapshot.createdAt)}`);
  // updatedAt is from PersistedSnapshot, may not be present in serialize()
  const updatedAt = (snapshot as unknown as Record<string, unknown>).updatedAt as number | undefined;
  if (updatedAt) {
    lines.push(`**Updated:** ${formatTimestamp(updatedAt)}`);
  }
  if (snapshot.config.model) {
    lines.push(`**Model:** ${snapshot.config.model}`);
  }
  lines.push(`**Turns:** ${snapshot.turnCount}`);
  if (includeUsage) {
    lines.push(`**Tokens:** ${usageSummary.totalUsage.totalTokens} (input: ${usageSummary.totalUsage.inputTokens}, output: ${usageSummary.totalUsage.outputTokens})`);
    if (usageSummary.totalCost > 0) {
      lines.push(`**Cost:** $${usageSummary.totalCost.toFixed(4)}`);
    }
  }
  lines.push('');
  lines.push('---');
  lines.push('');

  // Messages
  for (const msg of messages) {
    const formatted = formatMessage(msg, {
      includeToolDetails,
      includeThinking,
      maxToolOutputLength,
    });
    if (formatted) {
      lines.push(formatted);
      lines.push('---');
      lines.push('');
    }
  }

  // Tool call summary
  const toolCallSummaries = extractToolCallSummaries(messages);
  if (toolCallSummaries.length > 0) {
    lines.push('## Tool Calls Summary');
    lines.push('');
    for (const tc of toolCallSummaries) {
      lines.push(`- **${tc.tool}**: ${tc.count} call(s)`);
    }
    lines.push('');
    lines.push('---');
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Format a single message for markdown output.
 */
function formatMessage(
  msg: LLMMessage,
  options: {
    includeToolDetails: boolean;
    includeThinking: boolean;
    maxToolOutputLength: number;
  },
): string {
  const { includeToolDetails, maxToolOutputLength } = options;
  const lines: string[] = [];

  // Role header
  if (msg.role === 'user') {
    lines.push('## User');
    lines.push('');
  } else if (msg.role === 'assistant') {
    lines.push('## Assistant');
    lines.push('');
  } else if (msg.role === 'system') {
    lines.push('## System');
    lines.push('');
  } else if (msg.role === 'tool') {
    lines.push(`## Tool Result (${msg.toolCallId ?? 'unknown'})`);
    lines.push('');
  }

  // Content
  const content = extractTextContent(msg);
  if (content) {
    // Truncate very long content
    const truncated = truncateText(content, 2000);
    lines.push(truncated);
    lines.push('');
  }

  // Tool calls (assistant messages)
  if (msg.role === 'assistant' && msg.toolCalls?.length && includeToolDetails) {
    for (const tc of msg.toolCalls) {
      lines.push(`**Tool: ${tc.function.name}**`);
      try {
        const args = JSON.parse(tc.function.arguments);
        const argsStr = JSON.stringify(args, null, 2);
        lines.push(`- Input:`);
        lines.push('```json');
        lines.push(truncateText(argsStr, maxToolOutputLength));
        lines.push('```');
      } catch {
        lines.push(`- Input: ${tc.function.arguments}`);
      }
      lines.push('');
    }
  }

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// File Writing
// ---------------------------------------------------------------------------

/**
 * Write export content to a file.
 *
 * @param content - The content to write
 * @param filename - Base filename (without extension)
 * @param format - Export format (determines extension)
 * @param directory - Target directory (default: current working directory)
 * @returns Full path to the written file
 */
export async function writeExportFile(
  content: string,
  filename: string,
  format: 'json' | 'md',
  directory?: string,
): Promise<string> {
  const targetDir = directory ?? process.cwd();
  const ext = format === 'json' ? 'json' : 'md';
  const filePath = path.join(targetDir, `${filename}.${ext}`);

  await fs.promises.writeFile(filePath, content, 'utf8');

  log().info('Session exported', { path: filePath, format });

  return filePath;
}

/**
 * Generate a default export filename from a session.
 */
export function generateExportFilename(session: ConversationSession): string {
  const id = session.id;
  const prefix = id.length > 12 ? id.slice(0, 12) : id;
  return `session-${prefix}`;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Extract tool call summaries from messages.
 */
function extractToolCallSummaries(messages: readonly LLMMessage[]): ToolCallSummary[] {
  const toolCallMap = new Map<string, { count: number; inputs: unknown[] }>();

  for (const msg of messages) {
    if (msg.role === 'assistant' && msg.toolCalls) {
      for (const tc of msg.toolCalls) {
        const name = tc.function.name;
        const existing = toolCallMap.get(name) ?? { count: 0, inputs: [] };
        existing.count++;
        try {
          existing.inputs.push(JSON.parse(tc.function.arguments));
        } catch {
          existing.inputs.push({ raw: tc.function.arguments });
        }
        toolCallMap.set(name, existing);
      }
    }
  }

  const summaries: ToolCallSummary[] = [];
  for (const [tool, data] of toolCallMap) {
    summaries.push({
      tool,
      count: data.count,
      inputs: data.inputs,
    });
  }

  // Sort by count descending
  summaries.sort((a, b) => b.count - a.count);

  return summaries;
}

/**
 * Extract text content from a message.
 */
function extractTextContent(msg: LLMMessage): string {
  if (typeof msg.content === 'string') {
    return msg.content;
  }
  if (Array.isArray(msg.content)) {
    return msg.content
      .filter((part) => part.type === 'text' && part.text)
      .map((part) => part.text)
      .join('\n');
  }
  return '';
}

/**
 * Format a timestamp as a locale string.
 */
function formatTimestamp(epoch: number): string {
  return new Date(epoch).toLocaleString();
}

/**
 * Truncate text with ellipsis if it exceeds max length.
 */
function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return text.slice(0, maxLength) + '\n... [truncated]';
}
