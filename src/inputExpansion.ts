/**
 * Input Expansion -- @path file reference parsing and expansion (Feature 57).
 *
 * Parses user input for @path references and expands them into inline content
 * (text) or multipart content parts (images). This allows users to inject file
 * content directly into their message without a tool call round-trip.
 *
 * Pattern: @/absolute/path or @./relative/path or @C:\Windows\path
 * Not matched: @username (no path separator), user@email.com (preceded by non-space)
 *
 * Ref: gemini-cli atFileProcessor.ts, readPathFromWorkspace()
 */

import * as fs from 'fs';
import * as path from 'path';
import { detectModality } from './fileMedia';
import { fileToDataUrl } from './fileMedia';
import type { LLMContentPart } from './llm/types';
import { getLogger } from './logger';

function log() { return getLogger().child('InputExpansion'); }

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** A parsed @path reference found in user input. */
export interface AtFileReference {
  /** The file path extracted from the reference. */
  path: string;
  /** Start index of the @path reference in the original string. */
  startIndex: number;
  /** End index (exclusive) of the @path reference in the original string. */
  endIndex: number;
}

/** Result of expanding @path references in user input. */
export interface ExpandedInput {
  /** The text with @path references replaced (text files inlined, others replaced with labels). */
  expandedText: string;
  /** Additional content parts (e.g. image_url) that should be added to the message. */
  contentParts: LLMContentPart[];
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/**
 * Regex for matching @path references in user input.
 *
 * Matches:
 * - @/absolute/path/file.ext (Unix absolute)
 * - @./relative/path (relative with dot)
 * - @../parent/path (relative with double dot)
 * - @C:\Windows\path (Windows absolute with drive letter)
 * - @~/home/path (home directory shorthand)
 *
 * Does NOT match:
 * - @username (no path separator -- this is a mention)
 * - user@email.com (@ preceded by non-whitespace -- this is an email)
 */
const AT_FILE_REGEX = /(?:^|(?<=\s))@((?:[A-Za-z]:\\|[./~])[^\s]*)/g;

/**
 * Parse @path references from user input text.
 *
 * @param input - The raw user input string.
 * @returns Array of parsed references with path and position info.
 */
export function parseAtFileReferences(input: string): AtFileReference[] {
  const refs: AtFileReference[] = [];
  const regex = new RegExp(AT_FILE_REGEX.source, AT_FILE_REGEX.flags);

  let match: RegExpExecArray | null;
  while ((match = regex.exec(input)) !== null) {
    const fullMatch = match[0];
    const filePath = match[1];
    // The fullMatch may start with the @ or with whitespace+@
    const atIndex = fullMatch.indexOf('@');
    const startIndex = match.index + atIndex;

    refs.push({
      path: filePath,
      startIndex,
      endIndex: startIndex + 1 + filePath.length, // +1 for the @ character
    });
  }

  return refs;
}

// ---------------------------------------------------------------------------
// Expansion
// ---------------------------------------------------------------------------

/**
 * Expand @path references in user input.
 *
 * - Text files: content is inlined into the text
 * - Image files: a placeholder is inserted in text, and an image_url content part is added
 * - Binary/unsupported: a warning message replaces the reference
 * - Non-existent files: an error message replaces the reference
 *
 * @param input - The raw user input string.
 * @returns Expanded input with text and optional content parts.
 */
export async function expandAtFileReferences(input: string): Promise<ExpandedInput> {
  const refs = parseAtFileReferences(input);
  if (refs.length === 0) {
    return { expandedText: input, contentParts: [] };
  }

  const contentParts: LLMContentPart[] = [];
  let expandedText = '';
  let lastIndex = 0;

  for (const ref of refs) {
    // Add text before this reference
    expandedText += input.substring(lastIndex, ref.startIndex);

    const resolvedPath = path.resolve(ref.path);

    // Check file existence
    if (!fs.existsSync(resolvedPath)) {
      expandedText += `[File not found: ${ref.path}]`;
      log().warn('At-file reference not found', { path: ref.path });
      lastIndex = ref.endIndex;
      continue;
    }

    // Detect modality
    const modality = detectModality(resolvedPath);
    const fileName = path.basename(resolvedPath);

    switch (modality) {
      case 'text': {
        try {
          const content = fs.readFileSync(resolvedPath, 'utf-8');
          // Inline the content with a file header
          expandedText += `\n--- ${fileName} ---\n${content}\n--- end ${fileName} ---\n`;
          log().info('Injected text file', { path: resolvedPath, bytes: content.length });
        } catch (err) {
          expandedText += `[Error reading ${fileName}: ${err instanceof Error ? err.message : String(err)}]`;
          log().warn('Failed to read at-file reference', { path: resolvedPath, error: String(err) });
        }
        break;
      }

      case 'image': {
        try {
          const dataUrl = fileToDataUrl(resolvedPath);
          contentParts.push({
            type: 'image_url',
            imageUrl: { url: dataUrl, detail: 'auto' },
          });
          expandedText += `[Image: ${fileName}]`;
          log().info('Injected image file', { path: resolvedPath });
        } catch (err) {
          expandedText += `[Error reading image ${fileName}: ${err instanceof Error ? err.message : String(err)}]`;
          log().warn('Failed to read image at-file reference', { path: resolvedPath, error: String(err) });
        }
        break;
      }

      case 'binary':
        expandedText += `[Cannot inject binary file: ${fileName}]`;
        log().info('Skipped binary file injection', { path: resolvedPath });
        break;

      case 'audio':
        expandedText += `[Cannot inject audio file: ${fileName} -- audio files are not supported for direct injection]`;
        break;

      case 'video':
        expandedText += `[Cannot inject video file: ${fileName} -- video files are not supported for direct injection]`;
        break;

      case 'document':
        expandedText += `[Cannot inject document file: ${fileName} -- PDF/document extraction is not yet supported]`;
        break;

      default:
        expandedText += `[Unsupported file type: ${fileName}]`;
        break;
    }

    lastIndex = ref.endIndex;
  }

  // Add remaining text after last reference
  expandedText += input.substring(lastIndex);

  return { expandedText, contentParts };
}
