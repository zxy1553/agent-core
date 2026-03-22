/**
 * File media utilities for multimodal input (Feature 46).
 *
 * Provides helpers to detect image files, read them as base64 data URLs,
 * and convert them into LLMContentPart objects for injection into
 * conversations.
 *
 * No external dependencies -- uses Node.js built-in fs and a simple
 * extension-to-MIME lookup table.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { LLMContentPart } from './llm/types';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Default maximum file size for image uploads (20MB). */
export const MAX_IMAGE_SIZE_BYTES = 20 * 1024 * 1024;

/** Supported image file extensions (lowercase, with leading dot). */
export const SUPPORTED_IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
]);

/**
 * Extension-to-MIME type mapping for supported image formats.
 * No external dependency needed for this small set.
 */
const EXTENSION_MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

/**
 * Check whether a file path points to a supported image file.
 * Based on file extension only (no content sniffing).
 */
export function isImageFile(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return SUPPORTED_IMAGE_EXTENSIONS.has(ext);
}

/**
 * Get the MIME type for a file based on its extension.
 * Returns undefined for unsupported extensions.
 */
export function getMimeType(filePath: string): string | undefined {
  const ext = path.extname(filePath).toLowerCase();
  return EXTENSION_MIME_MAP[ext];
}

// ---------------------------------------------------------------------------
// File reading / encoding
// ---------------------------------------------------------------------------

/**
 * Read a local file and encode it as a base64 data URL.
 *
 * @param filePath - Absolute or relative path to the file.
 * @param maxSizeBytes - Maximum allowed file size (default: 20MB).
 * @returns Data URL string: `data:<mime>;base64,<encoded>`
 * @throws Error if file does not exist, is too large, or has unsupported type.
 */
export function fileToDataUrl(
  filePath: string,
  maxSizeBytes: number = MAX_IMAGE_SIZE_BYTES,
): string {
  const resolvedPath = path.resolve(filePath);

  // Check existence
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`File not found: ${resolvedPath}`);
  }

  // Check that it's a file (not directory)
  const stats = fs.statSync(resolvedPath);
  if (!stats.isFile()) {
    throw new Error(`Not a file: ${resolvedPath}`);
  }

  // Check size
  if (stats.size > maxSizeBytes) {
    const sizeMB = (stats.size / (1024 * 1024)).toFixed(1);
    const maxMB = (maxSizeBytes / (1024 * 1024)).toFixed(0);
    throw new Error(
      `File size ${sizeMB}MB exceeds maximum ${maxMB}MB: ${resolvedPath}`,
    );
  }

  // Determine MIME type
  const mimeType = getMimeType(resolvedPath);
  if (!mimeType) {
    const ext = path.extname(resolvedPath);
    throw new Error(
      `Unsupported image format "${ext}". Supported: ${[...SUPPORTED_IMAGE_EXTENSIONS].join(', ')}`,
    );
  }

  // Read and encode
  const buffer = fs.readFileSync(resolvedPath);
  const base64 = buffer.toString('base64');
  return `data:${mimeType};base64,${base64}`;
}

/**
 * Convert a local image file to an LLMContentPart of type 'image_url'.
 *
 * @param filePath - Path to the image file.
 * @param detail - Image detail level hint for the LLM (default: 'auto').
 * @returns An LLMContentPart ready for inclusion in a message.
 */
export function fileToImageContentPart(
  filePath: string,
  detail: 'auto' | 'low' | 'high' = 'auto',
): LLMContentPart {
  const dataUrl = fileToDataUrl(filePath);
  return {
    type: 'image_url',
    imageUrl: {
      url: dataUrl,
      detail,
    },
  };
}
