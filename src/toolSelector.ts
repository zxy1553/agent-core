/**
 * Dynamic Tool Selector (Feature 64)
 * 
 * Implements intelligent tool selection to work within API tool limits (128).
 * 
 * Strategy:
 * 1. Classify tools into categories with tags
 * 2. Detect user intent from input
 * 3. Select relevant tool subset based on intent
 * 4. Provide meta-tools for LLM to request additional tools dynamically
 * 
 * This allows supporting 200+ tools total while only sending ~50-80 to the API
 * per request, staying well under the 128 limit.
 */

import type { ToolDefinition } from './types';
import { getLogger } from './logger';

/**
 * Extended ToolDefinition with optional metadata attached by runner during MCP init.
 * _serverCategories is set from mcpServers.*.categories config.
 */
interface ToolDefinitionWithMeta extends ToolDefinition {
  _serverCategories?: string[];
}

const log = () => getLogger().child('ToolSelector');

// ============================================================================
// Tool Categories & Tags
// ============================================================================

/**
 * Tool category definitions with associated keywords for intent detection.
 */
export enum ToolCategory {
  /** Core file operations - always included */
  FILE_CORE = 'file_core',
  /** File editing and modification */
  FILE_EDIT = 'file_edit',
  /** Search and discovery */
  SEARCH = 'search',
  /** Shell/command execution */
  SHELL = 'shell',
  /** Web operations (fetch, search) */
  WEB = 'web',
  /** Planning and task management */
  PLANNING = 'planning',
  /** Memory and context */
  MEMORY = 'memory',
  /** Image and media */
  MEDIA = 'media',
  /** Background tasks */
  BACKGROUND = 'background',
  /** Sub-agent orchestration */
  AGENT = 'agent',
  /** MCP external tools */
  MCP = 'mcp',
  /** Plugin-provided tools */
  PLUGIN = 'plugin',
}

/**
 * Intent keywords that map to tool categories.
 * Used for detecting what tools the user might need.
 */
const INTENT_KEYWORDS: Record<ToolCategory, string[]> = {
  [ToolCategory.FILE_CORE]: [
    'file', 'read', 'open', 'show', 'display', 'content', 'list', 'directory',
    'folder', 'exists', 'check', '文件', '读取', '打开', '显示', '目录', '文件夹',
  ],
  [ToolCategory.FILE_EDIT]: [
    'write', 'edit', 'modify', 'change', 'update', 'create', 'delete', 'remove',
    'replace', 'add', 'insert', 'fix', 'patch', 'refactor',
    '写入', '编辑', '修改', '更改', '创建', '删除', '移除', '替换', '添加', '修复',
  ],
  [ToolCategory.SEARCH]: [
    'search', 'find', 'grep', 'look for', 'where', 'locate', 'which',
    '搜索', '查找', '找到', '哪里', '定位',
  ],
  [ToolCategory.SHELL]: [
    'run', 'execute', 'command', 'terminal', 'shell', 'bash', 'npm', 'node',
    'git', 'install', 'build', 'test', 'compile',
    '运行', '执行', '命令', '终端', '安装', '构建', '测试', '编译',
  ],
  [ToolCategory.WEB]: [
    'url', 'http', 'https', 'website', 'web', 'fetch', 'download', 'api',
    'internet', 'online', 'link', 'github', 'google',
    '网址', '网站', '网页', '下载', '链接',
  ],
  [ToolCategory.PLANNING]: [
    'plan', 'task', 'step', 'todo', 'checklist', 'progress', 'track',
    '计划', '任务', '步骤', '待办', '进度', '跟踪',
  ],
  [ToolCategory.MEMORY]: [
    'remember', 'memory', 'save', 'store', 'recall', 'note', 'context',
    '记住', '记忆', '保存', '存储', '回忆', '笔记', '上下文',
  ],
  [ToolCategory.MEDIA]: [
    'image', 'picture', 'photo', 'screenshot', 'view', 'visual', 'png', 'jpg',
    '图片', '图像', '照片', '截图', '查看',
  ],
  [ToolCategory.BACKGROUND]: [
    'background', 'async', 'parallel', 'long running', 'spawn',
    '后台', '异步', '并行', '长时间',
  ],
  [ToolCategory.AGENT]: [
    'agent', 'sub-agent', 'delegate', 'spawn agent', 'multi-agent',
    '代理', '子代理', '委托', '多代理',
  ],
  [ToolCategory.MCP]: [
    'mcp', 'external', 'server', 'protocol', 'integration',
  ],
  [ToolCategory.PLUGIN]: [
    'plugin', 'extension', 'addon',
    '插件', '扩展',
  ],
};

/**
 * Built-in tool name to category mapping.
 */
const TOOL_CATEGORIES: Record<string, ToolCategory[]> = {
  // File core (always available)
  read_file: [ToolCategory.FILE_CORE],
  list_dir: [ToolCategory.FILE_CORE],
  file_exists: [ToolCategory.FILE_CORE],
  
  // File edit
  write_file: [ToolCategory.FILE_EDIT],
  edit_file: [ToolCategory.FILE_EDIT],
  delete_file: [ToolCategory.FILE_EDIT],
  multi_edit_file: [ToolCategory.FILE_EDIT],
  apply_patch: [ToolCategory.FILE_EDIT],
  
  // Search
  grep_search: [ToolCategory.SEARCH],
  search_files: [ToolCategory.SEARCH],
  
  // Shell
  execute_command: [ToolCategory.SHELL],
  
  // Web
  web_fetch: [ToolCategory.WEB],
  web_search: [ToolCategory.WEB],
  
  // Planning
  update_plan: [ToolCategory.PLANNING],
  
  // Memory
  save_memory: [ToolCategory.MEMORY],
  
  // Media
  view_image: [ToolCategory.MEDIA],
  
  // Background
  spawn_background_task: [ToolCategory.BACKGROUND],
  check_background_tasks: [ToolCategory.BACKGROUND],
  get_background_task_result: [ToolCategory.BACKGROUND],
  
  // Sub-agent
  spawn_agent: [ToolCategory.AGENT],
  send_input: [ToolCategory.AGENT],
  wait_agent: [ToolCategory.AGENT],
  close_agent: [ToolCategory.AGENT],
};

/**
 * Categories that are always included regardless of intent detection.
 * These are essential tools that should always be available.
 */
const ALWAYS_INCLUDE_CATEGORIES: ToolCategory[] = [
  ToolCategory.FILE_CORE,
];

/**
 * Default categories to include when no specific intent is detected.
 */
const DEFAULT_CATEGORIES: ToolCategory[] = [
  ToolCategory.FILE_CORE,
  ToolCategory.FILE_EDIT,
  ToolCategory.SEARCH,
  ToolCategory.SHELL,
];

// ============================================================================
// Intent Detection
// ============================================================================

export interface IntentResult {
  /** Detected categories */
  categories: ToolCategory[];
  /** Confidence score 0-1 */
  confidence: number;
  /** Keywords that triggered detection */
  matchedKeywords: string[];
  /** Original input */
  input: string;
}

/**
 * Detect user intent from input text.
 * Returns relevant tool categories based on keyword matching.
 */
export function detectIntent(input: string): IntentResult {
  const normalizedInput = input.toLowerCase();
  const detectedCategories = new Set<ToolCategory>();
  const matchedKeywords: string[] = [];
  
  // Check each category's keywords
  for (const [category, keywords] of Object.entries(INTENT_KEYWORDS)) {
    for (const keyword of keywords) {
      if (normalizedInput.includes(keyword.toLowerCase())) {
        detectedCategories.add(category as ToolCategory);
        matchedKeywords.push(keyword);
      }
    }
  }
  
  // Always include essential categories
  for (const cat of ALWAYS_INCLUDE_CATEGORIES) {
    detectedCategories.add(cat);
  }
  
  // If no specific intent detected, use defaults
  if (detectedCategories.size <= ALWAYS_INCLUDE_CATEGORIES.length) {
    for (const cat of DEFAULT_CATEGORIES) {
      detectedCategories.add(cat);
    }
  }
  
  // Calculate confidence based on keyword matches
  const confidence = Math.min(1, matchedKeywords.length / 5);
  
  return {
    categories: Array.from(detectedCategories),
    confidence,
    matchedKeywords,
    input,
  };
}

// ============================================================================
// Tool Selection
// ============================================================================

export interface ToolSelectionConfig {
  /** Maximum number of tools to select (default: 100, leaving room for meta-tools) */
  maxTools?: number;
  /** Categories to always include */
  alwaysInclude?: ToolCategory[];
  /** Categories to never include */
  exclude?: ToolCategory[];
  /** Tool names to always include */
  alwaysIncludeTools?: string[];
  /** Tool names to never include */
  excludeTools?: string[];
  /** Whether to include MCP tools (default: true) */
  includeMcp?: boolean;
  /** Whether to include plugin tools (default: true) */
  includePlugins?: boolean;
  /** Maximum MCP tools (default: 50) */
  maxMcpTools?: number;
  /** Maximum plugin tools (default: 30) */
  maxPluginTools?: number;
}

export interface ToolSelectionResult {
  /** Selected tools */
  tools: ToolDefinition[];
  /** Excluded tools (available for dynamic loading) */
  excludedTools: ToolDefinition[];
  /** Categories that were included */
  includedCategories: ToolCategory[];
  /** Intent detection result */
  intent: IntentResult;
  /** Whether tool limit was hit */
  truncated: boolean;
  /** Total tools before selection */
  totalAvailable: number;
}

/**
 * Get the category for a tool by name.
 *
 * For built-in tools: hardcoded category table.
 * For MCP tools: config-driven categories (if set) > description-based keyword matching > MCP-only.
 * For plugin tools: detected by metadata.
 *
 * MCP tools always retain the MCP category tag in addition to any semantic categories.
 */
export function getToolCategory(tool: ToolDefinition): ToolCategory[] {
  // Check if it's a known built-in tool
  if (TOOL_CATEGORIES[tool.name]) {
    return TOOL_CATEGORIES[tool.name];
  }
  
  // MCP tools contain '__' in their name (e.g., 'serverName__toolName')
  if (tool.name.includes('__')) {
    const matched: ToolCategory[] = [ToolCategory.MCP];

    // 1. Config-driven categories (highest priority, set via mcpServers.*.categories)
    //    Attached to tool as _serverCategories by runner during MCP init.
    const configCats = (tool as ToolDefinitionWithMeta)._serverCategories;
    if (configCats && configCats.length > 0) {
      for (const cat of configCats) {
        if (Object.values(ToolCategory).includes(cat as ToolCategory)) {
          matched.push(cat as ToolCategory);
        }
      }
      return matched;
    }

    // 2. Description-based keyword matching (automatic fallback)
    const desc = (tool.description || '').toLowerCase();
    for (const [category, keywords] of Object.entries(INTENT_KEYWORDS)) {
      const cat = category as ToolCategory;
      if (cat === ToolCategory.MCP || cat === ToolCategory.PLUGIN) continue; // skip meta-categories
      if (keywords.some(kw => desc.includes(kw.toLowerCase()))) {
        matched.push(cat);
      }
    }

    return matched;
  }
  
  // Check for plugin marker in metadata (extensible tools may have this property)
  if ('pluginSource' in tool && tool.pluginSource) {
    return [ToolCategory.PLUGIN];
  }
  
  // Default: treat as file edit (most common for unknown tools)
  return [ToolCategory.FILE_EDIT];
}

/**
 * Select tools based on detected intent and configuration.
 */
export function selectTools(
  allTools: ToolDefinition[],
  input: string,
  config?: ToolSelectionConfig,
): ToolSelectionResult {
  const {
    maxTools = 100,
    alwaysInclude = [],
    exclude = [],
    alwaysIncludeTools = [],
    excludeTools = [],
    includeMcp = true,
    includePlugins = true,
    maxMcpTools = 50,
    maxPluginTools = 30,
  } = config || {};
  
  // Detect intent
  const intent = detectIntent(input);
  
  // Merge always-include categories
  const targetCategories = new Set([
    ...intent.categories,
    ...alwaysInclude,
  ]);
  
  // Remove excluded categories
  for (const cat of exclude) {
    targetCategories.delete(cat);
  }
  
  // Separate tools by type
  const builtInTools: ToolDefinition[] = [];
  const mcpTools: ToolDefinition[] = [];
  const pluginTools: ToolDefinition[] = [];
  
  for (const tool of allTools) {
    // Skip explicitly excluded tools
    if (excludeTools.includes(tool.name)) continue;
    
    const categories = getToolCategory(tool);
    
    if (categories.includes(ToolCategory.MCP)) {
      if (includeMcp) mcpTools.push(tool);
    } else if (categories.includes(ToolCategory.PLUGIN)) {
      if (includePlugins) pluginTools.push(tool);
    } else {
      builtInTools.push(tool);
    }
  }
  
  // Select built-in tools based on categories
  const selectedBuiltIn: ToolDefinition[] = [];
  const excludedBuiltIn: ToolDefinition[] = [];
  
  for (const tool of builtInTools) {
    const categories = getToolCategory(tool);
    const shouldInclude = 
      alwaysIncludeTools.includes(tool.name) ||
      categories.some(cat => targetCategories.has(cat));
    
    if (shouldInclude) {
      selectedBuiltIn.push(tool);
    } else {
      excludedBuiltIn.push(tool);
    }
  }
  
  // Select MCP tools based on semantic categories (not just quantity truncation)
  // MCP tools with semantic categories participate in intent-based filtering.
  // MCP tools with only the MCP tag (no semantic match) are included as fallback
  // up to maxMcpTools limit.
  const selectedMcp: ToolDefinition[] = [];
  const excludedMcp: ToolDefinition[] = [];

  for (const tool of mcpTools) {
    const categories = getToolCategory(tool);
    const hasSemanticMatch = categories.some(
      cat => cat !== ToolCategory.MCP && targetCategories.has(cat),
    );
    const isAlwaysInclude = alwaysIncludeTools.includes(tool.name);

    if (isAlwaysInclude || hasSemanticMatch) {
      selectedMcp.push(tool);
    } else {
      excludedMcp.push(tool);
    }
  }

  // If no MCP tools matched by semantics, include up to maxMcpTools as fallback
  // (preserves backward compatibility when no categories are configured/detected)
  if (selectedMcp.length === 0 && excludedMcp.length > 0) {
    const fallbackCount = Math.min(excludedMcp.length, maxMcpTools);
    selectedMcp.push(...excludedMcp.splice(0, fallbackCount));
    log().debug('MCP fallback: no semantic match, including first N tools', {
      fallbackCount,
      totalMcp: mcpTools.length,
    });
  }

  // Apply maxMcpTools cap even for semantically matched tools
  if (selectedMcp.length > maxMcpTools) {
    const overflow = selectedMcp.splice(maxMcpTools);
    excludedMcp.push(...overflow);
  }
  
  const selectedPlugins = pluginTools.slice(0, maxPluginTools);
  const excludedPlugins = pluginTools.slice(maxPluginTools);
  
  // Combine selected tools
  let selectedTools = [
    ...selectedBuiltIn,
    ...selectedMcp,
    ...selectedPlugins,
  ];
  
  // Check if we need to truncate
  let truncated = false;
  const excludedTools = [...excludedBuiltIn, ...excludedMcp, ...excludedPlugins];
  
  if (selectedTools.length > maxTools) {
    truncated = true;
    // Prioritize built-in tools, then MCP, then plugins
    const overflow = selectedTools.slice(maxTools);
    selectedTools = selectedTools.slice(0, maxTools);
    excludedTools.push(...overflow);
    
    log().warn(`Tool selection truncated: ${selectedTools.length} selected, ${excludedTools.length} excluded`);
  }
  
  log().info('Tool selection complete', {
    input: input.substring(0, 100),
    categories: Array.from(targetCategories),
    selected: selectedTools.length,
    excluded: excludedTools.length,
    truncated,
  });
  
  return {
    tools: selectedTools,
    excludedTools,
    includedCategories: Array.from(targetCategories),
    intent,
    truncated,
    totalAvailable: allTools.length,
  };
}

// ============================================================================
// Meta-Tool: Request Additional Tools
// ============================================================================

/**
 * State for tracking dynamically loaded tools during a session.
 */
export class ToolSelectorState {
  private loadedCategories: Set<ToolCategory> = new Set();
  private loadedToolNames: Set<string> = new Set();
  private availableTools: Map<string, ToolDefinition> = new Map();
  
  constructor(allTools: ToolDefinition[]) {
    for (const tool of allTools) {
      this.availableTools.set(tool.name, tool);
    }
  }
  
  /**
   * Mark tools as loaded.
   */
  markLoaded(tools: ToolDefinition[]): void {
    for (const tool of tools) {
      this.loadedToolNames.add(tool.name);
      const categories = getToolCategory(tool);
      for (const cat of categories) {
        this.loadedCategories.add(cat);
      }
    }
  }
  
  /**
   * Get tools by category that haven't been loaded yet.
   */
  getUnloadedByCategory(category: ToolCategory): ToolDefinition[] {
    const result: ToolDefinition[] = [];
    for (const [name, tool] of this.availableTools) {
      if (this.loadedToolNames.has(name)) continue;
      const categories = getToolCategory(tool);
      if (categories.includes(category)) {
        result.push(tool);
      }
    }
    return result;
  }
  
  /**
   * Get a specific unloaded tool by name.
   */
  getUnloadedByName(name: string): ToolDefinition | undefined {
    if (this.loadedToolNames.has(name)) return undefined;
    return this.availableTools.get(name);
  }
  
  /**
   * List all available tool names (for LLM to discover).
   */
  listAvailableTools(): string[] {
    return Array.from(this.availableTools.keys());
  }
  
  /**
   * List unloaded tool names.
   */
  listUnloadedTools(): string[] {
    return Array.from(this.availableTools.keys())
      .filter(name => !this.loadedToolNames.has(name));
  }
}

/**
 * Create the meta-tool for requesting additional tools.
 * This tool allows the LLM to discover and load more tools dynamically.
 */
export function createToolDiscoveryTool(
  state: ToolSelectorState,
  onToolsRequested: (tools: ToolDefinition[]) => void,
): ToolDefinition {
  return {
    name: 'request_tools',
    description: `Request additional tools to be loaded. Use this when you need capabilities not available in the current tool set.

Available categories: ${Object.values(ToolCategory).join(', ')}

You can request tools by:
1. Category name (e.g., "web" for web-related tools)
2. Specific tool name if you know it
3. Capability description (e.g., "image processing")

The system will load relevant tools and inform you what's now available.`,
    parameters: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          description: 'Tool category to load (e.g., "web", "search", "shell")',
        },
        tool_names: {
          type: 'array',
          items: { type: 'string' },
          description: 'Specific tool names to load',
        },
        capability: {
          type: 'string',
          description: 'Describe the capability you need (e.g., "fetch web pages")',
        },
        list_available: {
          type: 'boolean',
          description: 'Set to true to list all available tools',
        },
      },
    },
    execute: async (args: Record<string, unknown>): Promise<string> => {
      const { category, tool_names, capability, list_available } = args as {
        category?: string;
        tool_names?: string[];
        capability?: string;
        list_available?: boolean;
      };
      
      // List available tools
      if (list_available) {
        const unloaded = state.listUnloadedTools();
        return JSON.stringify({
          message: 'Available tools that can be loaded',
          unloadedTools: unloaded,
          count: unloaded.length,
        }, null, 2);
      }
      
      const toolsToLoad: ToolDefinition[] = [];
      
      // Load by category
      if (category) {
        const cat = category.toLowerCase() as ToolCategory;
        if (Object.values(ToolCategory).includes(cat)) {
          const catTools = state.getUnloadedByCategory(cat);
          toolsToLoad.push(...catTools);
        }
      }
      
      // Load specific tools by name
      if (tool_names && Array.isArray(tool_names)) {
        for (const name of tool_names) {
          const tool = state.getUnloadedByName(name);
          if (tool && !toolsToLoad.find(t => t.name === name)) {
            toolsToLoad.push(tool);
          }
        }
      }
      
      // Load by capability (intent detection)
      if (capability) {
        const intent = detectIntent(capability);
        for (const cat of intent.categories) {
          const catTools = state.getUnloadedByCategory(cat);
          for (const tool of catTools) {
            if (!toolsToLoad.find(t => t.name === tool.name)) {
              toolsToLoad.push(tool);
            }
          }
        }
      }
      
      if (toolsToLoad.length === 0) {
        return JSON.stringify({
          message: 'No new tools to load. The requested tools may already be loaded or not available.',
          suggestion: 'Use list_available=true to see available tools.',
        }, null, 2);
      }
      
      // Notify the runner to add these tools
      state.markLoaded(toolsToLoad);
      onToolsRequested(toolsToLoad);
      
      return JSON.stringify({
        message: `Loaded ${toolsToLoad.length} additional tool(s). They will be available in your next turn.`,
        available_next_turn: true,
        loadedTools: toolsToLoad.map(t => ({
          name: t.name,
          description: t.description?.substring(0, 100),
        })),
      }, null, 2);
    },
  };
}

// ============================================================================
// Configuration from agent-core.json
// ============================================================================

export interface ToolSelectorConfig {
  /** Enable dynamic tool selection (default: false for backward compatibility) */
  enabled?: boolean;
  /** Maximum tools to send to API per request */
  maxToolsPerRequest?: number;
  /** Categories to always include */
  alwaysIncludeCategories?: string[];
  /** Categories to exclude */
  excludeCategories?: string[];
  /** Tool names to always include */
  alwaysIncludeTools?: string[];
  /** Tool names to exclude */
  excludeTools?: string[];
  /** Maximum MCP tools */
  maxMcpTools?: number;
  /** Maximum plugin tools */
  maxPluginTools?: number;
  /** Enable meta-tool for dynamic loading */
  enableMetaTool?: boolean;
}

/**
 * Apply tool selection with config.
 */
export function applyToolSelection(
  allTools: ToolDefinition[],
  input: string,
  config?: ToolSelectorConfig,
): ToolSelectionResult {
  if (!config?.enabled) {
    // Disabled: return all tools (original behavior)
    return {
      tools: allTools,
      excludedTools: [],
      includedCategories: Object.values(ToolCategory),
      intent: {
        categories: Object.values(ToolCategory),
        confidence: 1,
        matchedKeywords: [],
        input,
      },
      truncated: false,
      totalAvailable: allTools.length,
    };
  }
  
  return selectTools(allTools, input, {
    maxTools: config.maxToolsPerRequest ?? 100,
    alwaysInclude: config.alwaysIncludeCategories?.map(c => c as ToolCategory),
    exclude: config.excludeCategories?.map(c => c as ToolCategory),
    alwaysIncludeTools: config.alwaysIncludeTools,
    excludeTools: config.excludeTools,
    maxMcpTools: config.maxMcpTools,
    maxPluginTools: config.maxPluginTools,
  });
}
