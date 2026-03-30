/**
 * Tests for Dynamic Tool Selection (Feature 64)
 */
import {
  ToolCategory,
  detectIntent,
  selectTools,
  applyToolSelection,
  ToolSelectorState,
  createToolDiscoveryTool,
  getToolCategory,
} from '../toolSelector';
import type { ToolDefinition } from '../types';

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

// Helper to create mock tools
function createMockTool(name: string, description?: string): ToolDefinition {
  return {
    name,
    description: description || `Mock tool: ${name}`,
    parameters: { type: 'object', properties: {} },
    execute: jest.fn().mockResolvedValue('success'),
  };
}

describe('detectIntent', () => {
  it('should detect file-related intent', () => {
    const result = detectIntent('read the config file');
    expect(result.categories).toContain(ToolCategory.FILE_CORE);
    expect(result.matchedKeywords).toContain('file');
    expect(result.matchedKeywords).toContain('read');
  });

  it('should detect edit-related intent', () => {
    const result = detectIntent('write a new function to the file');
    expect(result.categories).toContain(ToolCategory.FILE_EDIT);
    expect(result.matchedKeywords).toContain('write');
  });

  it('should detect web-related intent', () => {
    const result = detectIntent('fetch the content from https://example.com');
    expect(result.categories).toContain(ToolCategory.WEB);
    expect(result.matchedKeywords.some(k => k.includes('http') || k.includes('fetch'))).toBe(true);
  });

  it('should detect shell-related intent', () => {
    const result = detectIntent('run npm install and build the project');
    expect(result.categories).toContain(ToolCategory.SHELL);
    expect(result.matchedKeywords.some(k => k === 'run' || k === 'npm' || k === 'build')).toBe(true);
  });

  it('should detect search-related intent', () => {
    const result = detectIntent('find all functions that use the API');
    expect(result.categories).toContain(ToolCategory.SEARCH);
    expect(result.matchedKeywords).toContain('find');
  });

  it('should detect Chinese keywords', () => {
    const result = detectIntent('读取配置文件并修改');
    expect(result.categories).toContain(ToolCategory.FILE_CORE);
    expect(result.categories).toContain(ToolCategory.FILE_EDIT);
  });

  it('should include default categories when no specific intent', () => {
    const result = detectIntent('hello');
    // Should at least have FILE_CORE (always included)
    expect(result.categories).toContain(ToolCategory.FILE_CORE);
    // Should have defaults since no specific intent detected
    expect(result.categories.length).toBeGreaterThan(1);
  });

  it('should return confidence based on keyword matches', () => {
    const highConfidence = detectIntent('read file, search for code, run tests, and edit');
    const lowConfidence = detectIntent('hi');
    
    expect(highConfidence.confidence).toBeGreaterThan(lowConfidence.confidence);
  });
});

describe('selectTools', () => {
  const mockTools: ToolDefinition[] = [
    createMockTool('read_file'),
    createMockTool('write_file'),
    createMockTool('list_dir'),
    createMockTool('grep_search'),
    createMockTool('execute_command'),
    createMockTool('web_fetch'),
    createMockTool('web_search'),
    createMockTool('mcp_server__some_tool'),  // MCP tool
    createMockTool('mcp_server__another_tool'),
  ];

  it('should select tools based on input intent', () => {
    const result = selectTools(mockTools, 'read the config.json file');
    
    expect(result.tools).toBeDefined();
    expect(result.includedCategories).toContain(ToolCategory.FILE_CORE);
    expect(result.tools.some(t => t.name === 'read_file')).toBe(true);
  });

  it('should include MCP tools by default', () => {
    const result = selectTools(mockTools, 'use the external tool', { includeMcp: true });
    
    expect(result.tools.some(t => t.name.includes('mcp_server'))).toBe(true);
  });

  it('should exclude MCP tools when disabled', () => {
    const result = selectTools(mockTools, 'use the external tool', { includeMcp: false });
    
    expect(result.tools.some(t => t.name.includes('mcp_server'))).toBe(false);
  });

  it('should respect maxTools limit', () => {
    const manyTools = Array.from({ length: 200 }, (_, i) => createMockTool(`tool_${i}`));
    const result = selectTools(manyTools, 'do something', { maxTools: 50 });
    
    expect(result.tools.length).toBeLessThanOrEqual(50);
    expect(result.truncated).toBe(true);
    expect(result.excludedTools.length).toBeGreaterThan(0);
  });

  it('should respect alwaysIncludeTools', () => {
    const result = selectTools(mockTools, 'something unrelated', {
      alwaysIncludeTools: ['web_fetch'],
    });
    
    expect(result.tools.some(t => t.name === 'web_fetch')).toBe(true);
  });

  it('should respect excludeTools', () => {
    const result = selectTools(mockTools, 'read files and execute commands', {
      excludeTools: ['execute_command'],
    });
    
    expect(result.tools.some(t => t.name === 'execute_command')).toBe(false);
  });
});

describe('applyToolSelection', () => {
  const mockTools: ToolDefinition[] = [
    createMockTool('read_file'),
    createMockTool('write_file'),
    createMockTool('execute_command'),
  ];

  it('should return all tools when disabled', () => {
    const result = applyToolSelection(mockTools, 'anything', { enabled: false });
    
    expect(result.tools.length).toBe(mockTools.length);
    expect(result.excludedTools.length).toBe(0);
  });

  it('should apply selection when enabled', () => {
    const result = applyToolSelection(mockTools, 'read file', {
      enabled: true,
      maxToolsPerRequest: 100,
    });
    
    expect(result.tools.length).toBeGreaterThan(0);
    expect(result.intent.categories.length).toBeGreaterThan(0);
  });
});

describe('ToolSelectorState', () => {
  const mockTools: ToolDefinition[] = [
    createMockTool('read_file'),
    createMockTool('write_file'),
    createMockTool('grep_search'),
    createMockTool('web_fetch'),
  ];

  it('should track loaded tools', () => {
    const state = new ToolSelectorState(mockTools);
    
    state.markLoaded([mockTools[0], mockTools[1]]);
    
    const unloaded = state.listUnloadedTools();
    expect(unloaded).toContain('grep_search');
    expect(unloaded).toContain('web_fetch');
    expect(unloaded).not.toContain('read_file');
    expect(unloaded).not.toContain('write_file');
  });

  it('should return unloaded tools by category', () => {
    const state = new ToolSelectorState(mockTools);
    
    // Mark file tools as loaded
    state.markLoaded([mockTools[0], mockTools[1]]);
    
    const searchTools = state.getUnloadedByCategory(ToolCategory.SEARCH);
    expect(searchTools.some(t => t.name === 'grep_search')).toBe(true);
  });

  it('should get unloaded tool by name', () => {
    const state = new ToolSelectorState(mockTools);
    
    const tool = state.getUnloadedByName('web_fetch');
    expect(tool).toBeDefined();
    expect(tool?.name).toBe('web_fetch');
    
    state.markLoaded([mockTools[3]]);
    
    const loadedTool = state.getUnloadedByName('web_fetch');
    expect(loadedTool).toBeUndefined();
  });

  it('should list all available tools', () => {
    const state = new ToolSelectorState(mockTools);
    
    const all = state.listAvailableTools();
    expect(all.length).toBe(mockTools.length);
    expect(all).toContain('read_file');
    expect(all).toContain('web_fetch');
  });
});

describe('createToolDiscoveryTool', () => {
  const mockTools: ToolDefinition[] = [
    createMockTool('read_file'),
    createMockTool('web_fetch'),
    createMockTool('grep_search'),
  ];

  it('should create a valid tool definition', () => {
    const state = new ToolSelectorState(mockTools);
    const onRequested = jest.fn();
    
    const discoveryTool = createToolDiscoveryTool(state, onRequested);
    
    expect(discoveryTool.name).toBe('request_tools');
    expect(discoveryTool.description).toContain('Request additional tools');
    expect(discoveryTool.execute).toBeDefined();
  });

  it('should list available tools', async () => {
    const state = new ToolSelectorState(mockTools);
    state.markLoaded([mockTools[0]]); // Mark read_file as loaded
    const onRequested = jest.fn();
    
    const discoveryTool = createToolDiscoveryTool(state, onRequested);
    const result = await discoveryTool.execute({ list_available: true });
    
    const parsed = JSON.parse(result as string);
    expect(parsed.unloadedTools).toContain('web_fetch');
    expect(parsed.unloadedTools).toContain('grep_search');
    expect(parsed.unloadedTools).not.toContain('read_file');
  });

  it('should load tools by category', async () => {
    const state = new ToolSelectorState(mockTools);
    const onRequested = jest.fn();
    
    const discoveryTool = createToolDiscoveryTool(state, onRequested);
    const result = await discoveryTool.execute({ category: 'search' });
    
    const parsed = JSON.parse(result as string);
    expect(parsed.loadedTools).toBeDefined();
    expect(onRequested).toHaveBeenCalled();
  });

  it('should load specific tools by name', async () => {
    const state = new ToolSelectorState(mockTools);
    const onRequested = jest.fn();
    
    const discoveryTool = createToolDiscoveryTool(state, onRequested);
    const result = await discoveryTool.execute({ tool_names: ['web_fetch'] });
    
    const parsed = JSON.parse(result as string);
    expect(parsed.loadedTools.some((t: { name: string }) => t.name === 'web_fetch')).toBe(true);
    expect(onRequested).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ name: 'web_fetch' })])
    );
  });

  it('should handle no tools to load', async () => {
    const state = new ToolSelectorState(mockTools);
    state.markLoaded(mockTools); // All loaded
    const onRequested = jest.fn();
    
    const discoveryTool = createToolDiscoveryTool(state, onRequested);
    const result = await discoveryTool.execute({ category: 'file_core' });
    
    const parsed = JSON.parse(result as string);
    expect(parsed.message).toContain('No new tools to load');
    expect(onRequested).not.toHaveBeenCalled();
  });

  // --- Feature 67 Phase A tests ---

  it('should include available_next_turn in response (AC-67.5)', async () => {
    const state = new ToolSelectorState(mockTools);
    const onRequested = jest.fn();
    
    const discoveryTool = createToolDiscoveryTool(state, onRequested);
    const result = await discoveryTool.execute({ category: 'web' });
    
    const parsed = JSON.parse(result as string);
    expect(parsed.available_next_turn).toBe(true);
    expect(parsed.message).toContain('next turn');
  });

  it('should call onToolsRequested callback with tools by category (AC-67.1)', async () => {
    const state = new ToolSelectorState(mockTools);
    const onRequested = jest.fn();
    
    const discoveryTool = createToolDiscoveryTool(state, onRequested);
    await discoveryTool.execute({ category: 'web' });
    
    expect(onRequested).toHaveBeenCalledTimes(1);
    const requestedTools = onRequested.mock.calls[0][0];
    expect(requestedTools.some((t: { name: string }) => t.name === 'web_fetch')).toBe(true);
  });

  it('should call onToolsRequested with specific tool names (AC-67.2)', async () => {
    const state = new ToolSelectorState(mockTools);
    const onRequested = jest.fn();
    
    const discoveryTool = createToolDiscoveryTool(state, onRequested);
    await discoveryTool.execute({ tool_names: ['grep_search'] });
    
    expect(onRequested).toHaveBeenCalledTimes(1);
    const requestedTools = onRequested.mock.calls[0][0];
    expect(requestedTools).toHaveLength(1);
    expect(requestedTools[0].name).toBe('grep_search');
  });

  it('should not include already-loaded tools in callback (AC-67.4)', async () => {
    const state = new ToolSelectorState(mockTools);
    state.markLoaded([mockTools[0]]); // read_file already loaded
    const onRequested = jest.fn();
    
    const discoveryTool = createToolDiscoveryTool(state, onRequested);
    await discoveryTool.execute({ tool_names: ['read_file', 'web_fetch'] });
    
    expect(onRequested).toHaveBeenCalledTimes(1);
    const requestedTools = onRequested.mock.calls[0][0];
    // Should only contain web_fetch, not read_file (already loaded)
    expect(requestedTools).toHaveLength(1);
    expect(requestedTools[0].name).toBe('web_fetch');
  });
});

// --- MCP Semantic Categorization Tests ---

describe('getToolCategory (MCP semantic classification)', () => {
  it('should classify built-in tools from hardcoded table', () => {
    const tool = createMockTool('read_file');
    expect(getToolCategory(tool)).toEqual([ToolCategory.FILE_CORE]);
  });

  it('should classify MCP tools by description keywords', () => {
    const tool = createMockTool(
      'codebuddy-mem__search',
      'Search memory observations by query. Returns matching results from stored memories.',
    );
    const categories = getToolCategory(tool);
    expect(categories).toContain(ToolCategory.MCP);
    expect(categories).toContain(ToolCategory.SEARCH);
    expect(categories).toContain(ToolCategory.MEMORY);
  });

  it('should use config-driven _serverCategories over description matching', () => {
    const tool = createMockTool(
      'tapd__get_stories',
      'Get all stories in a project iteration',
    ) as ToolDefinition & { _serverCategories?: string[] };
    tool._serverCategories = ['planning'];

    const categories = getToolCategory(tool);
    expect(categories).toContain(ToolCategory.MCP);
    expect(categories).toContain(ToolCategory.PLANNING);
    // Should NOT have categories from description matching since config overrides
    expect(categories).toHaveLength(2);
  });

  it('should return MCP-only when description has no matching keywords', () => {
    const tool = createMockTool(
      'random-server__do_something',
      'A very specialized tool with no matching keywords whatsoever',
    );
    const categories = getToolCategory(tool);
    expect(categories).toEqual([ToolCategory.MCP]);
  });

  it('should detect web-related MCP tools from description', () => {
    const tool = createMockTool(
      'playwright__navigate',
      'Navigate to a URL in the browser and fetch the page content',
    );
    const categories = getToolCategory(tool);
    expect(categories).toContain(ToolCategory.MCP);
    expect(categories).toContain(ToolCategory.WEB);
  });

  it('should detect shell-related MCP tools from description', () => {
    const tool = createMockTool(
      'terminal__run_command',
      'Execute a shell command in a terminal session and return the output',
    );
    const categories = getToolCategory(tool);
    expect(categories).toContain(ToolCategory.MCP);
    expect(categories).toContain(ToolCategory.SHELL);
  });
});

describe('selectTools (MCP intent-based filtering)', () => {
  const mixedTools: ToolDefinition[] = [
    createMockTool('read_file'),
    createMockTool('write_file'),
    createMockTool('grep_search'),
    createMockTool('execute_command'),
    // MCP tools with semantic descriptions
    createMockTool('mem__search', 'Search through saved memories and context'),
    createMockTool('mem__save', 'Save a memory observation for later recall'),
    createMockTool('tapd__get_bugs', 'Retrieve bugs and track progress on sprint tasks'),
    createMockTool('tapd__create_story', 'Create a new task for planning and tracking work'),
    createMockTool('git__create_mr', 'Create a merge request in the git repository'),
    createMockTool('figma__get_design', 'Fetch a design component image from Figma'),
  ];

  it('should include MCP tools that match user intent by description', () => {
    const result = selectTools(mixedTools, 'search my memory for the last decision', {
      maxTools: 100,
    });

    // mem__search should be included (description matches SEARCH + MEMORY)
    expect(result.tools.some(t => t.name === 'mem__search')).toBe(true);
    // tapd tools should be excluded (no match for search/memory intent)
    expect(result.tools.some(t => t.name === 'tapd__get_bugs')).toBe(false);
  });

  it('should include MCP tools matching planning intent', () => {
    const result = selectTools(mixedTools, 'create a task to track the bug fix progress', {
      maxTools: 100,
    });

    // tapd tools should match (description has "task", "sprint", "bugs")
    expect(result.tools.some(t => t.name === 'tapd__get_bugs')).toBe(true);
    expect(result.tools.some(t => t.name === 'tapd__create_story')).toBe(true);
  });

  it('should fall back to including all MCP tools when none match semantically', () => {
    const result = selectTools(mixedTools, 'hello there', {
      maxTools: 100,
      maxMcpTools: 50,
    });

    // "hello" doesn't match any specific intent → defaults applied
    // MCP tools have no semantic match → fallback: include up to maxMcpTools
    const mcpToolCount = result.tools.filter(t => t.name.includes('__')).length;
    expect(mcpToolCount).toBeGreaterThan(0);
  });

  it('should respect maxMcpTools even for semantically matched tools', () => {
    const result = selectTools(mixedTools, 'search memories and find bugs in sprint', {
      maxTools: 100,
      maxMcpTools: 2,
    });

    const mcpToolCount = result.tools.filter(t => t.name.includes('__')).length;
    expect(mcpToolCount).toBeLessThanOrEqual(2);
  });

  it('should use config-driven categories for MCP tool selection', () => {
    // Create tools with _serverCategories attached
    const toolsWithConfig = [
      createMockTool('read_file'),
      createMockTool('write_file'),
      Object.assign(createMockTool('custom__tool_a', 'No matching keywords'), {
        _serverCategories: ['web'],
      }),
      Object.assign(createMockTool('custom__tool_b', 'No matching keywords either'), {
        _serverCategories: ['planning'],
      }),
    ];

    const result = selectTools(toolsWithConfig, 'fetch the website content', {
      maxTools: 100,
    });

    // tool_a has config category 'web', should match web intent
    expect(result.tools.some(t => t.name === 'custom__tool_a')).toBe(true);
    // tool_b has config category 'planning', should not match web intent
    expect(result.tools.some(t => t.name === 'custom__tool_b')).toBe(false);
  });
});
