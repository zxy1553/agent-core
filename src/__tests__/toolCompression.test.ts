/**
 * Tests for Tool Description Compression (Feature 67, Phase B)
 */
import {
  compressToolDescription,
  compressToolDescriptions,
  pruneParameterDescriptions,
  isSelfExplanatoryParam,
  isBuiltinTool,
  estimateToolTokens,
  estimateTotalToolTokens,
  DEFAULT_MAX_DESC_CHARS,
} from '../toolCompression';
import type { LLMToolDefinition } from '../llm';

// Mock logger
jest.mock('../logger', () => ({
  getLogger: () => ({
    child: () => ({
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
  }),
}));

// Helper to create a mock LLM tool definition
function createLLMTool(
  name: string,
  description: string,
  parameters?: Record<string, unknown>,
): LLMToolDefinition {
  return {
    type: 'function',
    function: {
      name,
      description,
      parameters: parameters || {
        type: 'object',
        properties: {
          input: { type: 'string', description: 'The input value' },
        },
      },
    },
  };
}

describe('isSelfExplanatoryParam', () => {
  it('should detect self-explanatory file_path descriptions', () => {
    expect(isSelfExplanatoryParam('file_path', 'The file path')).toBe(true);
    expect(isSelfExplanatoryParam('filePath', 'The file path')).toBe(true);
    expect(isSelfExplanatoryParam('file_path', 'Path to the file')).toBe(true);
  });

  it('should detect generic "The <name>" pattern', () => {
    expect(isSelfExplanatoryParam('timeout', 'The timeout')).toBe(true);
    expect(isSelfExplanatoryParam('max_results', 'The max results')).toBe(true);
  });

  it('should NOT prune informative descriptions', () => {
    expect(isSelfExplanatoryParam('file_path', 'Absolute path to the target file including extension')).toBe(false);
    expect(isSelfExplanatoryParam('timeout', 'Maximum wait time in milliseconds before giving up')).toBe(false);
  });

  it('should handle empty descriptions', () => {
    expect(isSelfExplanatoryParam('name', '')).toBe(false);
  });
});

describe('pruneParameterDescriptions', () => {
  it('should prune self-explanatory parameter descriptions', () => {
    const params = {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'The file path' },
        content: { type: 'string', description: 'Complex content with multiple sections to process' },
      },
    };

    const result = pruneParameterDescriptions(params);

    const props = result.properties as Record<string, Record<string, unknown>>;
    expect(props.file_path.description).toBeUndefined();
    expect(props.content.description).toBe('Complex content with multiple sections to process');
  });

  it('should return original object when no pruning needed', () => {
    const params = {
      type: 'object',
      properties: {
        complex_param: { type: 'string', description: 'A highly specific non-obvious description' },
      },
    };

    const result = pruneParameterDescriptions(params);
    expect(result).toBe(params); // Same reference -- no copy made
  });

  it('should handle params without properties', () => {
    const params = { type: 'object' };
    const result = pruneParameterDescriptions(params);
    expect(result).toBe(params);
  });
});

describe('compressToolDescription', () => {
  it('should truncate long descriptions', () => {
    const longDesc = 'A'.repeat(500);
    const tool = createLLMTool('mcp_server__my_tool', longDesc);

    const result = compressToolDescription(tool, 200);

    expect(result.function.description!.length).toBeLessThanOrEqual(203); // 200 + "..."
    expect(result.function.description!.endsWith('...')).toBe(true);
  });

  it('should NOT truncate short descriptions', () => {
    const tool = createLLMTool('mcp_server__my_tool', 'Short description', {
      type: 'object',
      properties: {
        complex_param: { type: 'string', description: 'A highly specific non-obvious value' },
      },
    });
    const result = compressToolDescription(tool, 200);
    expect(result).toBe(tool); // Same reference when no change
  });

  it('should prune self-explanatory params AND truncate', () => {
    const tool = createLLMTool('mcp_server__my_tool', 'A'.repeat(500), {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'The file path' },
        custom: { type: 'string', description: 'Custom value with specific meaning' },
      },
    });

    const result = compressToolDescription(tool, 200);

    expect(result.function.description!.length).toBeLessThanOrEqual(203);
    const props = result.function.parameters!.properties as Record<string, Record<string, unknown>>;
    expect(props.file_path.description).toBeUndefined();
    expect(props.custom.description).toBe('Custom value with specific meaning');
  });

  it('should use DEFAULT_MAX_DESC_CHARS when no maxChars provided', () => {
    const longDesc = 'A'.repeat(500);
    const tool = createLLMTool('mcp_tool', longDesc);

    const result = compressToolDescription(tool);

    expect(result.function.description!.length).toBeLessThanOrEqual(DEFAULT_MAX_DESC_CHARS + 3);
  });
});

describe('isBuiltinTool', () => {
  it('should identify built-in tools', () => {
    expect(isBuiltinTool('read_file')).toBe(true);
    expect(isBuiltinTool('write_file')).toBe(true);
    expect(isBuiltinTool('execute_command')).toBe(true);
    expect(isBuiltinTool('request_tools')).toBe(true);
  });

  it('should NOT identify MCP/plugin tools as built-in', () => {
    expect(isBuiltinTool('mcp_server__my_tool')).toBe(false);
    expect(isBuiltinTool('custom_plugin_tool')).toBe(false);
  });
});

describe('compressToolDescriptions', () => {
  it('should compress MCP tool descriptions but NOT built-in tools (AC-67.12)', () => {
    const tools: LLMToolDefinition[] = [
      createLLMTool('read_file', 'Read a file from disk. This is a detailed built-in description that should NOT be compressed even if it is very long. '.repeat(5)),
      createLLMTool('mcp_server__tool_a', 'A'.repeat(1000)),
      createLLMTool('mcp_server__tool_b', 'Short MCP desc'),
    ];

    const result = compressToolDescriptions(tools, 200);

    // Built-in: unchanged
    expect(result[0].function.description).toBe(tools[0].function.description);
    // MCP with long desc: compressed
    expect(result[1].function.description!.length).toBeLessThanOrEqual(203);
    // MCP with short desc: unchanged
    expect(result[2].function.description).toBe(tools[2].function.description);
  });

  it('should reduce total token estimate by >30% for 100+ tool sets (AC-67.10)', () => {
    // Create 100+ MCP tools with long descriptions
    const tools: LLMToolDefinition[] = [];
    for (let i = 0; i < 80; i++) {
      tools.push(createLLMTool(
        `mcp_server__tool_${i}`,
        `This is a very detailed description for tool ${i}. `.repeat(20), // ~1000 chars each
        {
          type: 'object',
          properties: {
            file_path: { type: 'string', description: 'The file path' },
            query: { type: 'string', description: 'The query' },
            timeout: { type: 'number', description: 'The timeout' },
          },
        },
      ));
    }
    // Add some built-in tools
    for (const name of ['read_file', 'write_file', 'grep_search', 'execute_command']) {
      tools.push(createLLMTool(name, 'Built-in description'));
    }

    const tokensBefore = estimateTotalToolTokens(tools);
    const result = compressToolDescriptions(tools, 200);
    const tokensAfter = estimateTotalToolTokens(result);

    const reductionPercent = (tokensBefore - tokensAfter) / tokensBefore * 100;
    expect(reductionPercent).toBeGreaterThan(30);
  });

  it('should be configurable via maxDescChars (AC-67.11)', () => {
    const tools = [createLLMTool('mcp_server__tool', 'A'.repeat(500))];

    const compressed100 = compressToolDescriptions(tools, 100);
    const compressed300 = compressToolDescriptions(tools, 300);

    expect(compressed100[0].function.description!.length).toBeLessThanOrEqual(103);
    expect(compressed300[0].function.description!.length).toBeLessThanOrEqual(303);
  });
});

describe('estimateToolTokens', () => {
  it('should estimate tokens for a tool', () => {
    const tool = createLLMTool('my_tool', 'Description');
    const tokens = estimateToolTokens(tool);
    expect(tokens).toBeGreaterThan(0);
    // Rough heuristic: JSON length / 4
    const jsonLen = JSON.stringify(tool).length;
    expect(tokens).toBe(Math.ceil(jsonLen / 4));
  });

  it('should compute total for multiple tools', () => {
    const tools = [
      createLLMTool('tool_a', 'Desc A'),
      createLLMTool('tool_b', 'Desc B'),
    ];
    const total = estimateTotalToolTokens(tools);
    expect(total).toBe(estimateToolTokens(tools[0]) + estimateToolTokens(tools[1]));
  });
});
