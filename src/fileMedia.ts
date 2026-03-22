/**
 * File media utilities for multimodal input (Feature 46).
 * Extended with modality classification (Feature 55).
 *
 * Provides helpers to:
 * - Classify files by modality (text, image, audio, video, binary, document)
 * - Detect image files, read them as base64 data URLs
 * - Convert images into LLMContentPart objects for injection
 *
 * No external dependencies -- uses Node.js built-in fs and simple
 * extension-based lookup tables.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { LLMContentPart } from './llm/types';

// ---------------------------------------------------------------------------
// Modality Classification (Feature 55)
// ---------------------------------------------------------------------------

/**
 * Modality represents the LLM's perception channel for a file.
 * - text: Natural language or structured text (directly injectable)
 * - image: Visual/raster/vector graphics (directly injectable)
 * - audio: Sound/speech (requires conversion)
 * - video: Video stream (requires conversion)
 * - binary: Opaque binary, not directly usable
 * - document: Compound document requiring extraction
 */
export type Modality =
  | 'text'
  | 'image'
  | 'audio'
  | 'video'
  | 'binary'
  | 'document';

/**
 * Extension-to-Modality mapping for common file formats.
 * Unknown extensions default to 'binary' (conservative approach).
 */
const EXTENSION_MODALITY_MAP: Record<string, Modality> = {
  // Text formats (~50+ extensions)
  '.txt': 'text',
  '.md': 'text',
  '.mdx': 'text',
  '.json': 'text',
  '.jsonl': 'text',
  '.yaml': 'text',
  '.yml': 'text',
  '.xml': 'text',
  '.html': 'text',
  '.htm': 'text',
  '.css': 'text',
  '.scss': 'text',
  '.sass': 'text',
  '.less': 'text',
  '.js': 'text',
  '.ts': 'text',
  '.tsx': 'text',
  '.jsx': 'text',
  '.mjs': 'text',
  '.cjs': 'text',
  '.py': 'text',
  '.rb': 'text',
  '.go': 'text',
  '.rs': 'text',
  '.java': 'text',
  '.c': 'text',
  '.cpp': 'text',
  '.cc': 'text',
  '.cxx': 'text',
  '.h': 'text',
  '.hpp': 'text',
  '.hxx': 'text',
  '.cs': 'text',
  '.swift': 'text',
  '.kt': 'text',
  '.kts': 'text',
  '.scala': 'text',
  '.sh': 'text',
  '.bash': 'text',
  '.zsh': 'text',
  '.fish': 'text',
  '.ps1': 'text',
  '.bat': 'text',
  '.cmd': 'text',
  '.sql': 'text',
  '.graphql': 'text',
  '.gql': 'text',
  '.proto': 'text',
  '.toml': 'text',
  '.ini': 'text',
  '.cfg': 'text',
  '.conf': 'text',
  '.env': 'text',
  '.log': 'text',
  '.csv': 'text',
  '.tsv': 'text',
  '.diff': 'text',
  '.patch': 'text',
  '.r': 'text',
  '.lua': 'text',
  '.pl': 'text',
  '.pm': 'text',
  '.php': 'text',
  '.vue': 'text',
  '.svelte': 'text',
  '.astro': 'text',
  '.rst': 'text',
  '.tex': 'text',
  '.dockerfile': 'text',
  '.makefile': 'text',
  '.gitignore': 'text',
  '.dockerignore': 'text',
  '.editorconfig': 'text',
  '.eslintrc': 'text',
  '.prettierrc': 'text',
  '.babelrc': 'text',
  '.npmrc': 'text',
  '.nvmrc': 'text',

  // Image formats
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.gif': 'image',
  '.webp': 'image',
  '.svg': 'image',
  '.bmp': 'image',
  '.ico': 'image',

  // Audio formats
  '.mp3': 'audio',
  '.wav': 'audio',
  '.ogg': 'audio',
  '.flac': 'audio',
  '.m4a': 'audio',
  '.aac': 'audio',
  '.wma': 'audio',

  // Video formats
  '.mp4': 'video',
  '.webm': 'video',
  '.avi': 'video',
  '.mov': 'video',
  '.mkv': 'video',
  '.wmv': 'video',
  '.flv': 'video',

  // Document formats
  '.pdf': 'document',
  '.doc': 'document',
  '.docx': 'document',
  '.xls': 'document',
  '.xlsx': 'document',
  '.ppt': 'document',
  '.pptx': 'document',

  // Binary formats
  '.exe': 'binary',
  '.dll': 'binary',
  '.so': 'binary',
  '.dylib': 'binary',
  '.wasm': 'binary',
  '.zip': 'binary',
  '.tar': 'binary',
  '.gz': 'binary',
  '.7z': 'binary',
  '.rar': 'binary',
  '.bin': 'binary',
  '.dat': 'binary',
  '.class': 'binary',
  '.pyc': 'binary',
  '.pyo': 'binary',
  '.o': 'binary',
  '.a': 'binary',
  '.lib': 'binary',
  '.pdb': 'binary',
  '.ilk': 'binary',
  '.obj': 'binary',
};

/**
 * Known extensionless filenames that should be treated as text.
 */
const KNOWN_TEXT_FILENAMES = new Set([
  'makefile',
  'dockerfile',
  'license',
  'readme',
  'changelog',
  'authors',
  'contributors',
  'copying',
  'install',
  'news',
  'todo',
  'version',
  'gemfile',
  'rakefile',
  'procfile',
  'vagrantfile',
  'berksfile',
  'brewfile',
  'podfile',
  'cartfile',
]);

/**
 * Detect the modality of a file based on its path/extension.
 *
 * @param filePath - Path to the file (absolute or relative)
 * @returns The detected Modality (defaults to 'binary' for unknown)
 */
export function detectModality(filePath: string): Modality {
  const ext = path.extname(filePath).toLowerCase();
  const basename = path.basename(filePath).toLowerCase();

  // Check extension in map
  if (ext && EXTENSION_MODALITY_MAP[ext]) {
    return EXTENSION_MODALITY_MAP[ext];
  }

  // Check for dotfiles (basename is the same as extension for files like .gitignore)
  // These are treated as their own "extension" by path.extname
  if (EXTENSION_MODALITY_MAP[basename]) {
    return EXTENSION_MODALITY_MAP[basename];
  }

  // Check for extensionless known filenames
  if (KNOWN_TEXT_FILENAMES.has(basename)) {
    return 'text';
  }

  // Default to binary (conservative -- treat unknown as opaque)
  return 'binary';
}

/**
 * Check if a file is a text file.
 */
export function isTextFile(filePath: string): boolean {
  return detectModality(filePath) === 'text';
}

/**
 * Check if a file is a binary file.
 */
export function isBinaryFile(filePath: string): boolean {
  return detectModality(filePath) === 'binary';
}

/**
 * Check if a file is a document file (PDF, DOCX, etc.).
 */
export function isDocumentFile(filePath: string): boolean {
  return detectModality(filePath) === 'document';
}

/**
 * Check if a file is an audio file.
 */
export function isAudioFile(filePath: string): boolean {
  return detectModality(filePath) === 'audio';
}

/**
 * Check if a file is a video file.
 */
export function isVideoFile(filePath: string): boolean {
  return detectModality(filePath) === 'video';
}

/**
 * Check if a file can be injected directly into an LLM conversation.
 * Returns true for text and image modalities (natively supported by LLMs).
 */
export function canInjectDirectly(filePath: string): boolean {
  const modality = detectModality(filePath);
  return modality === 'text' || modality === 'image';
}

// ---------------------------------------------------------------------------
// Constants (Feature 46 - preserved for backward compatibility)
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
// Detection (Feature 46 - preserved for backward compatibility)
// ---------------------------------------------------------------------------

/**
 * Check whether a file path points to a supported image file.
 * Based on file extension only (no content sniffing).
 *
 * Note: This uses SUPPORTED_IMAGE_EXTENSIONS which is a subset of
 * image modality extensions. For broader image detection, use
 * detectModality() === 'image'.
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
// File reading / encoding (Feature 46)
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
