/**
 * Modality Validation -- model capability matching for Feature 56.
 *
 * Validates whether a model supports a given file modality before sending
 * content to the LLM. Rejects unsupported modalities with clear error messages
 * that include the model name and its supported input modalities.
 *
 * Ref: opencode unsupportedParts() in transform.ts
 */

import type { Modality } from './fileMedia';
import type { LLMMessage, LLMContentPart } from './llm/types';
import { getLogger } from './logger';

function log() { return getLogger().child('ModalityValidation'); }

// ---------------------------------------------------------------------------
// Model Capabilities
// ---------------------------------------------------------------------------

/**
 * Describes a model's input modality support.
 * Used for pre-flight validation before sending content to the LLM.
 */
export interface ModelCapabilities {
  /** Model identifier */
  id: string;
  /** Human-readable model name */
  name: string;
  /** Which input modalities the model supports */
  input: {
    text: boolean;
    image: boolean;
    audio: boolean;
    video: boolean;
    pdf: boolean;
  };
}

// ---------------------------------------------------------------------------
// Validation result
// ---------------------------------------------------------------------------

export interface ModalityValidationResult {
  valid: boolean;
  error?: string;
}

// ---------------------------------------------------------------------------
// Core validation
// ---------------------------------------------------------------------------

/**
 * Validate whether a model supports a given modality.
 *
 * @param modality - The file modality to check.
 * @param model - The model's capability descriptor.
 * @returns Validation result with optional error message.
 */
export function validateModality(
  modality: Modality,
  model: ModelCapabilities,
): ModalityValidationResult {
  // Text is universally supported
  if (modality === 'text') {
    return { valid: true };
  }

  // Binary files are never directly processable
  if (modality === 'binary') {
    return {
      valid: false,
      error: `Binary files cannot be processed directly by ${model.name}. ` +
             `Supported input: ${formatSupportedModalities(model)}.`,
    };
  }

  // Map our Modality type to the model capability keys
  const modalityToCapKey: Record<string, keyof ModelCapabilities['input']> = {
    image: 'image',
    audio: 'audio',
    video: 'video',
    document: 'pdf',
  };

  const capKey = modalityToCapKey[modality];
  if (capKey && !model.input[capKey]) {
    const displayModality = modality === 'document' ? 'PDF/document' : modality;
    return {
      valid: false,
      error: `${model.name} does not support ${displayModality} input. ` +
             `Supported input: ${formatSupportedModalities(model)}.`,
    };
  }

  return { valid: true };
}

/**
 * Format a human-readable list of supported input modalities.
 */
function formatSupportedModalities(model: ModelCapabilities): string {
  const supported: string[] = [];
  if (model.input.text) supported.push('text');
  if (model.input.image) supported.push('image');
  if (model.input.audio) supported.push('audio');
  if (model.input.video) supported.push('video');
  if (model.input.pdf) supported.push('pdf');
  return supported.join(', ');
}

// ---------------------------------------------------------------------------
// Message transformation
// ---------------------------------------------------------------------------

/**
 * Filter messages, replacing unsupported modality parts with error text.
 *
 * Following opencode's unsupportedParts() pattern: iterate over user messages
 * with array content, check each image_url part against model capabilities,
 * and replace unsupported parts with a text error message.
 *
 * @param messages - The conversation messages to filter.
 * @param model - The model's capability descriptor.
 * @returns A new message array with unsupported parts replaced.
 */
export function filterUnsupportedParts(
  messages: LLMMessage[],
  model: ModelCapabilities,
): LLMMessage[] {
  return messages.map((msg) => {
    // Only process user messages with array content
    if (msg.role !== 'user' || !Array.isArray(msg.content)) {
      return msg;
    }

    const filtered = (msg.content as LLMContentPart[]).map((part) => {
      // Text parts always pass through
      if (part.type === 'text') return part;

      // Image URL parts -- check if model supports image
      if (part.type === 'image_url') {
        if (!model.input.image) {
          log().warn('Filtering unsupported image part', {
            model: model.id,
            reason: 'model does not support image input',
          });
          return {
            type: 'text' as const,
            text: `ERROR: This image cannot be displayed -- ${model.name} does not support image input. ` +
                  `Supported input: ${formatSupportedModalities(model)}.`,
          };
        }
        return part;
      }

      // Unknown part type -- pass through
      return part;
    });

    return { ...msg, content: filtered };
  });
}
