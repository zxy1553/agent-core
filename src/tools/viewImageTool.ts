/**
 * view_image tool -- view a local image file (Feature 46).
 *
 * Allows the LLM to view a local image by reading it from the filesystem,
 * encoding it as a base64 data URL, and returning structured metadata that
 * the runner uses to inject an image message into the conversation.
 *
 * Following codex's pattern: the tool returns confirmation text to the LLM,
 * and the image content is carried in metadata.imageMessage for the runner
 * to inject as a separate user message.
 *
 * Ref: codex view_image tool (codex-rs/core/src/tools/handlers/view_image.rs)
 */

import * as path from 'path';
import * as fs from 'fs';
import type { ToolDefinition, ToolResultInput } from '../types';
import type { LLMMessage, LLMContentPart } from '../llm/types';
import { fileToDataUrl, detectModality, SUPPORTED_IMAGE_EXTENSIONS } from '../fileMedia';
import { toolResult, toolError } from './toolResult';
import { ToolErrorType } from '../types';

// ---------------------------------------------------------------------------
// Tool definition
// ---------------------------------------------------------------------------

export const viewImageTool: ToolDefinition = {
  name: 'view_image',
  description:
    'View a local image file from the filesystem. ' +
    'Reads the image and makes it visible in the conversation context. ' +
    'Only use if given a file path to an image by the user, or if you need to inspect an image file. ' +
    `Supported formats: ${[...SUPPORTED_IMAGE_EXTENSIONS].join(', ')}.`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Absolute or relative path to the image file' },
    },
    required: ['path'],
  },
  requiresApproval: 'never',
  supportsParallel: true,

  execute: async (args: Record<string, unknown>): Promise<ToolResultInput> => {
    const filePath = String(args.path ?? '');
    if (!filePath) {
      return toolError('Missing required parameter: path', ToolErrorType.INVALID_ARGS);
    }

    const resolvedPath = path.resolve(filePath);

    // Check file existence
    if (!fs.existsSync(resolvedPath)) {
      return toolError(
        `Image file not found: ${resolvedPath}`,
        ToolErrorType.NOT_FOUND,
      );
    }

    // Check it's a file
    const stats = fs.statSync(resolvedPath);
    if (!stats.isFile()) {
      return toolError(
        `Path is not a file: ${resolvedPath}`,
        ToolErrorType.INVALID_ARGS,
      );
    }

    // Check it's an image via modality classification (Feature 56)
    const modality = detectModality(resolvedPath);
    if (modality !== 'image') {
      return toolError(
        `Cannot view file: expected image, got ${modality}. ` +
        `Supported formats: ${[...SUPPORTED_IMAGE_EXTENSIONS].join(', ')}.`,
        ToolErrorType.INVALID_ARGS,
      );
    }

    // Read and encode the image
    let dataUrl: string;
    try {
      dataUrl = fileToDataUrl(resolvedPath);
    } catch (err) {
      return toolError(
        `Failed to read image: ${err instanceof Error ? err.message : String(err)}`,
        ToolErrorType.EXECUTION_FAILED,
      );
    }

    // Build the image message for injection
    const imageContentParts: LLMContentPart[] = [
      { type: 'image_url', imageUrl: { url: dataUrl, detail: 'auto' } },
    ];

    const imageMessage: LLMMessage = {
      role: 'user',
      content: imageContentParts,
    };

    const fileName = path.basename(resolvedPath);
    const sizeMB = (stats.size / (1024 * 1024)).toFixed(2);

    return toolResult(
      `Image "${fileName}" (${sizeMB}MB) has been attached to the conversation. You can now see and analyze it.`,
      `Attached image: ${fileName} (${sizeMB}MB)`,
      { imageMessage },
    );
  },
};

/**
 * All view image tools as an array (for easy registration).
 */
export const viewImageTools: ToolDefinition[] = [viewImageTool];
