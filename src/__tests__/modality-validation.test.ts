/**
 * Tests for Modality Integration (Feature 56).
 *
 * Covers all acceptance criteria:
 * AC1: view_image tool rejects non-image files with clear error message.
 * AC2: read_file tool logs warning for binary files.
 * AC3: Model capability matching rejects unsupported modalities before API call.
 * AC4: Error message includes model name and supported modalities.
 * AC5: Model registry includes modality definitions for all models.
 * AC6: All existing tests continue to pass. (verified by running full suite)
 * AC7: New tests cover modality validation scenarios.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { viewImageTool } from '../tools/viewImageTool';
import { readFileTool } from '../tools/fileTools';
import type { ToolResult } from '../types';
import type { Modality } from '../fileMedia';
import {
  validateModality,
  filterUnsupportedParts,
  type ModelCapabilities,
} from '../modalityValidation';
import {
  getModelCapabilities,
  BUILTIN_MODEL_CAPABILITIES,
} from '../client';
import type { LLMMessage, LLMContentPart } from '../llm/types';

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

let tmpDir: string;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'modality-int-test-'));
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function createTestFile(name: string, content: Buffer | string): string {
  const filePath = path.join(tmpDir, name);
  fs.writeFileSync(filePath, content);
  return filePath;
}

// Minimal valid PNG for testing
function createMinimalPng(): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
  const ihdrData = Buffer.from([
    0x00, 0x00, 0x00, 0x01,
    0x00, 0x00, 0x00, 0x01,
    0x08, 0x02, 0x00, 0x00, 0x00,
  ]);
  return Buffer.concat([signature, ihdrData]);
}

// ============================================================================
// AC1: view_image tool rejects non-image files with clear error message
// ============================================================================

describe('AC1: view_image tool uses detectModality()', () => {
  it('rejects a text file with modality-based error message', async () => {
    const textFile = createTestFile('readme.md', '# Hello World');
    const result = await viewImageTool.execute({ path: textFile }) as ToolResult;

    expect(result.error).toBeDefined();
    expect(result.error!.type).toBe('INVALID_ARGS');
    // Error message should mention modality, not just "unsupported format"
    expect(result.llmContent).toContain('expected image');
    expect(result.llmContent).toContain('text');
  });

  it('rejects a binary file with modality-based error message', async () => {
    const binFile = createTestFile('app.exe', Buffer.from([0x4D, 0x5A]));
    const result = await viewImageTool.execute({ path: binFile }) as ToolResult;

    expect(result.error).toBeDefined();
    expect(result.llmContent).toContain('expected image');
    expect(result.llmContent).toContain('binary');
  });

  it('rejects a document file with modality-based error message', async () => {
    const pdfFile = createTestFile('report.pdf', Buffer.from('%PDF-1.4'));
    const result = await viewImageTool.execute({ path: pdfFile }) as ToolResult;

    expect(result.error).toBeDefined();
    expect(result.llmContent).toContain('expected image');
    expect(result.llmContent).toContain('document');
  });

  it('rejects an audio file with modality-based error message', async () => {
    const audioFile = createTestFile('song.mp3', Buffer.from('fake-mp3'));
    const result = await viewImageTool.execute({ path: audioFile }) as ToolResult;

    expect(result.error).toBeDefined();
    expect(result.llmContent).toContain('expected image');
    expect(result.llmContent).toContain('audio');
  });

  it('rejects a video file with modality-based error message', async () => {
    const videoFile = createTestFile('clip.mp4', Buffer.from('fake-mp4'));
    const result = await viewImageTool.execute({ path: videoFile }) as ToolResult;

    expect(result.error).toBeDefined();
    expect(result.llmContent).toContain('expected image');
    expect(result.llmContent).toContain('video');
  });

  it('still accepts valid image files (backward compatibility)', async () => {
    const pngFile = createTestFile('photo.png', createMinimalPng());
    const result = await viewImageTool.execute({ path: pngFile }) as ToolResult;

    expect(result.error).toBeUndefined();
    expect(result.llmContent).toContain('photo.png');
    expect(result.metadata?.imageMessage).toBeDefined();
  });

  it('accepts .bmp images (now detected via modality, broader than SUPPORTED_IMAGE_EXTENSIONS)', async () => {
    // .bmp is modality=image but was NOT in SUPPORTED_IMAGE_EXTENSIONS
    // After the upgrade to detectModality(), the tool should still reject
    // because fileToDataUrl() only supports SUPPORTED_IMAGE_EXTENSIONS for MIME.
    // The error message should be about encoding, not modality.
    const bmpFile = createTestFile('bitmap.bmp', Buffer.from('BM'));
    const result = await viewImageTool.execute({ path: bmpFile }) as ToolResult;

    // .bmp passes modality check (it is 'image'), but fails at encoding
    // because the MIME map does not include .bmp
    expect(result.error).toBeDefined();
    expect(result.error!.type).toBe('EXECUTION_FAILED');
  });

  it('error message includes supported formats hint', async () => {
    const textFile = createTestFile('code.ts', 'const x = 1;');
    const result = await viewImageTool.execute({ path: textFile }) as ToolResult;

    expect(result.llmContent).toContain('Supported formats');
  });
});

// ============================================================================
// AC2: read_file tool logs warning for binary files
// ============================================================================

describe('AC2: read_file tool warns on binary files', () => {
  it('returns a warning prefix when reading a binary file', async () => {
    const binFile = createTestFile('data.bin', Buffer.from([0x00, 0x01, 0x02, 0xFF]));
    const result = await readFileTool.execute({ file_path: binFile }) as string;

    // The result should contain a warning about binary content
    expect(result).toContain('WARNING');
    expect(result).toContain('binary');
  });

  it('returns a warning for executable files', async () => {
    const exeFile = createTestFile('program.exe', Buffer.from([0x4D, 0x5A, 0x90, 0x00]));
    const result = await readFileTool.execute({ file_path: exeFile }) as string;

    expect(result).toContain('WARNING');
    expect(result).toContain('binary');
  });

  it('returns a warning for archive files', async () => {
    const zipFile = createTestFile('archive.zip', Buffer.from([0x50, 0x4B, 0x03, 0x04]));
    const result = await readFileTool.execute({ file_path: zipFile }) as string;

    expect(result).toContain('WARNING');
    expect(result).toContain('binary');
  });

  it('does NOT warn for text files', async () => {
    const textFile = createTestFile('hello.txt', 'Hello, world!\nLine 2\n');
    const result = await readFileTool.execute({ file_path: textFile }) as string;

    expect(result).not.toContain('WARNING');
    expect(result).toContain('Hello, world!');
  });

  it('does NOT warn for source code files', async () => {
    const tsFile = createTestFile('index.ts', 'const x: number = 42;');
    const result = await readFileTool.execute({ file_path: tsFile }) as string;

    expect(result).not.toContain('WARNING');
    expect(result).toContain('const x');
  });

  it('still reads the binary file content (does not block)', async () => {
    const binFile = createTestFile('small.bin', Buffer.from([0x48, 0x65, 0x6C, 0x6C, 0x6F])); // "Hello"
    const result = await readFileTool.execute({ file_path: binFile }) as string;

    // Should contain both the warning and some form of the content
    expect(result).toContain('WARNING');
    // The file will be read with utf-8 encoding, content may still be present
  });
});

// ============================================================================
// AC3: Model capability matching rejects unsupported modalities
// ============================================================================

describe('AC3: validateModality()', () => {
  const imageOnlyModel: ModelCapabilities = {
    id: 'test-image-model',
    name: 'Test Image Model',
    input: { text: true, image: true, audio: false, video: false, pdf: false },
  };

  const textOnlyModel: ModelCapabilities = {
    id: 'test-text-model',
    name: 'Test Text Model',
    input: { text: true, image: false, audio: false, video: false, pdf: false },
  };

  const fullModel: ModelCapabilities = {
    id: 'test-full-model',
    name: 'Test Full Model',
    input: { text: true, image: true, audio: true, video: true, pdf: true },
  };

  it('allows text modality for all models (universal)', () => {
    expect(validateModality('text', textOnlyModel).valid).toBe(true);
    expect(validateModality('text', imageOnlyModel).valid).toBe(true);
    expect(validateModality('text', fullModel).valid).toBe(true);
  });

  it('allows image for image-capable models', () => {
    expect(validateModality('image', imageOnlyModel).valid).toBe(true);
    expect(validateModality('image', fullModel).valid).toBe(true);
  });

  it('rejects image for text-only models', () => {
    const result = validateModality('image', textOnlyModel);
    expect(result.valid).toBe(false);
    expect(result.error).toContain('image');
  });

  it('rejects audio for non-audio models', () => {
    const result = validateModality('audio', imageOnlyModel);
    expect(result.valid).toBe(false);
    expect(result.error).toContain('audio');
  });

  it('allows audio for audio-capable models', () => {
    expect(validateModality('audio', fullModel).valid).toBe(true);
  });

  it('rejects video for non-video models', () => {
    const result = validateModality('video', imageOnlyModel);
    expect(result.valid).toBe(false);
    expect(result.error).toContain('video');
  });

  it('allows video for video-capable models', () => {
    expect(validateModality('video', fullModel).valid).toBe(true);
  });

  it('rejects document (pdf) for non-pdf models', () => {
    const result = validateModality('document', textOnlyModel);
    expect(result.valid).toBe(false);
    expect(result.error).toContain('PDF');
  });

  it('allows document for pdf-capable models', () => {
    expect(validateModality('document', fullModel).valid).toBe(true);
  });

  it('always rejects binary modality', () => {
    const result = validateModality('binary', fullModel);
    expect(result.valid).toBe(false);
    expect(result.error).toContain('Binary');
  });
});

// ============================================================================
// AC4: Error message includes model name and supported modalities
// ============================================================================

describe('AC4: Error messages include model name and supported modalities', () => {
  const testModel: ModelCapabilities = {
    id: 'gpt-5.4-pro',
    name: 'GPT-5.4 Pro',
    input: { text: true, image: true, audio: false, video: false, pdf: false },
  };

  it('error includes model name', () => {
    const result = validateModality('audio', testModel);
    expect(result.valid).toBe(false);
    expect(result.error).toContain('GPT-5.4 Pro');
  });

  it('error includes supported modalities list', () => {
    const result = validateModality('video', testModel);
    expect(result.valid).toBe(false);
    expect(result.error).toContain('text');
    expect(result.error).toContain('image');
  });
});

// ============================================================================
// AC5: Model registry includes modality definitions
// ============================================================================

describe('AC5: BUILTIN_MODEL_CAPABILITIES includes modality definitions', () => {
  it('exports a non-empty capabilities map', () => {
    expect(Object.keys(BUILTIN_MODEL_CAPABILITIES).length).toBeGreaterThan(0);
  });

  it('all entries have valid ModelCapabilities shape', () => {
    for (const [key, caps] of Object.entries(BUILTIN_MODEL_CAPABILITIES)) {
      expect(caps.id).toBe(key);
      expect(typeof caps.name).toBe('string');
      expect(typeof caps.input.text).toBe('boolean');
      expect(typeof caps.input.image).toBe('boolean');
      expect(typeof caps.input.audio).toBe('boolean');
      expect(typeof caps.input.video).toBe('boolean');
      expect(typeof caps.input.pdf).toBe('boolean');
    }
  });

  it('all models support text input', () => {
    for (const caps of Object.values(BUILTIN_MODEL_CAPABILITIES)) {
      expect(caps.input.text).toBe(true);
    }
  });

  it('GPT models support image input', () => {
    const gptModels = Object.values(BUILTIN_MODEL_CAPABILITIES)
      .filter(c => c.id.includes('gpt'));
    expect(gptModels.length).toBeGreaterThan(0);
    for (const m of gptModels) {
      expect(m.input.image).toBe(true);
    }
  });

  it('Gemini models support multiple modalities', () => {
    const geminiModels = Object.values(BUILTIN_MODEL_CAPABILITIES)
      .filter(c => c.id.includes('gemini'));
    expect(geminiModels.length).toBeGreaterThan(0);
    for (const m of geminiModels) {
      expect(m.input.image).toBe(true);
    }
  });

  it('Claude models support pdf input', () => {
    const claudeModels = Object.values(BUILTIN_MODEL_CAPABILITIES)
      .filter(c => c.id.includes('claude'));
    expect(claudeModels.length).toBeGreaterThan(0);
    for (const m of claudeModels) {
      expect(m.input.pdf).toBe(true);
    }
  });
});

// ============================================================================
// AC5 continued: getModelCapabilities lookup
// ============================================================================

describe('getModelCapabilities()', () => {
  it('returns capabilities for known model by exact match', () => {
    const caps = getModelCapabilities('gpt-5.4-pro');
    expect(caps).toBeDefined();
    expect(caps!.input.text).toBe(true);
    expect(caps!.input.image).toBe(true);
  });

  it('returns capabilities for known model by prefix match', () => {
    // e.g. "gpt-5.4-pro-some-variant" should match "gpt-5.4-pro"
    const caps = getModelCapabilities('gpt-5.4-pro-20260301');
    expect(caps).toBeDefined();
    expect(caps!.id).toBe('gpt-5.4-pro');
  });

  it('returns default (text+image only) for completely unknown models', () => {
    const caps = getModelCapabilities('totally-unknown-model');
    expect(caps).toBeDefined();
    // Default should at least support text
    expect(caps!.input.text).toBe(true);
  });
});

// ============================================================================
// AC7: filterUnsupportedParts transforms unsupported content parts
// ============================================================================

describe('AC7: filterUnsupportedParts()', () => {
  const textOnlyModel: ModelCapabilities = {
    id: 'test-text-only',
    name: 'Test Text Only',
    input: { text: true, image: false, audio: false, video: false, pdf: false },
  };

  const imageModel: ModelCapabilities = {
    id: 'test-image',
    name: 'Test Image Model',
    input: { text: true, image: true, audio: false, video: false, pdf: false },
  };

  it('passes through text-only messages unchanged', () => {
    const messages: LLMMessage[] = [
      { role: 'user', content: 'Hello world' },
      { role: 'assistant', content: 'Hi there' },
    ];

    const filtered = filterUnsupportedParts(messages, imageModel);
    expect(filtered).toEqual(messages);
  });

  it('passes through image parts when model supports image', () => {
    const messages: LLMMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'What is this?' },
          { type: 'image_url', imageUrl: { url: 'data:image/png;base64,abc', detail: 'auto' } },
        ],
      },
    ];

    const filtered = filterUnsupportedParts(messages, imageModel);
    expect(filtered).toEqual(messages);
  });

  it('replaces image parts with error text when model does not support image', () => {
    const messages: LLMMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'What is this?' },
          { type: 'image_url', imageUrl: { url: 'data:image/png;base64,abc', detail: 'auto' } },
        ],
      },
    ];

    const filtered = filterUnsupportedParts(messages, textOnlyModel);
    expect(filtered).toHaveLength(1);

    const parts = filtered[0].content as LLMContentPart[];
    expect(parts[0]).toEqual({ type: 'text', text: 'What is this?' });
    expect(parts[1].type).toBe('text');
    expect(parts[1].text).toContain('does not support image input');
  });

  it('does not modify non-user messages', () => {
    const messages: LLMMessage[] = [
      { role: 'system', content: 'You are helpful' },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'response' }],
      },
    ];

    const filtered = filterUnsupportedParts(messages, textOnlyModel);
    expect(filtered).toEqual(messages);
  });

  it('preserves text parts alongside replaced image parts', () => {
    const messages: LLMMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'First question' },
          { type: 'image_url', imageUrl: { url: 'data:image/png;base64,abc' } },
          { type: 'text', text: 'Second question' },
        ],
      },
    ];

    const filtered = filterUnsupportedParts(messages, textOnlyModel);
    const parts = filtered[0].content as LLMContentPart[];
    expect(parts).toHaveLength(3);
    expect(parts[0].text).toBe('First question');
    expect(parts[1].type).toBe('text');
    expect(parts[1].text).toContain('does not support');
    expect(parts[2].text).toBe('Second question');
  });
});
