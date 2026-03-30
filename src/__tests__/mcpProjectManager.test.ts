/**
 * McpProjectManager Tests -- Feature 63
 *
 * TDD: Tests written BEFORE implementation.
 *
 * Per-Project level MCP connection management:
 *   - Module-level cache keyed by cwd
 *   - Connections persist across sessions (/new doesn't disconnect)
 *   - Process exit triggers cleanup
 *
 * Tests for:
 *   - Project-level persistence across multiple getTools() calls
 *   - Tool caching (no re-initialization)
 *   - Config change detection via fingerprint
 *   - Shared init promise (concurrent callers)
 *   - Replace-on-error pattern
 *   - Shutdown lifecycle
 *   - Plugin MCP server merge via mergeServers()
 *   - Module-level cache (getMcpProjectManager)
 */

import { McpConnectionManager } from '../mcp/client';
import {
  McpProjectManager,
  getMcpProjectManager,
  shutdownAllMcpManagers,
  clearProjectCache,
  computeConfigFingerprint,
} from '../mcp/projectManager';
import type { McpServerConfig } from '../mcp/types';
import type { ToolDefinition } from '../types';

// ============================================================================
// Mock setup
// ============================================================================

// Mock McpConnectionManager
jest.mock('../mcp/client');
const MockMcpConnectionManager = McpConnectionManager as jest.MockedClass<typeof McpConnectionManager>;

// Mock the logger
jest.mock('../logger', () => ({
  getLogger: () => ({
    child: () => ({
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
  }),
}));

// ============================================================================
// Test helpers
// ============================================================================

function createMockTool(name: string): ToolDefinition {
  return {
    name,
    description: `Mock tool: ${name}`,
    parameters: { type: 'object', properties: {} },
    execute: jest.fn().mockResolvedValue('ok'),
  };
}

function createTestServers(): Record<string, McpServerConfig> {
  return {
    'test-server': {
      command: 'node',
      args: ['test-server.js'],
    },
    'remote-server': {
      url: 'https://example.com/mcp',
    },
  } as Record<string, McpServerConfig>;
}

function setupMockManager(tools: ToolDefinition[] = []) {
  // Set up the mock to track instances
  MockMcpConnectionManager.mockImplementation(() => {
    const instance = {
      initialize: jest.fn().mockResolvedValue(undefined),
      shutdown: jest.fn().mockResolvedValue(undefined),
      listAllTools: jest.fn().mockReturnValue(tools),
      isInitialized: jest.fn().mockReturnValue(true),
      getConnectedCount: jest.fn().mockReturnValue(2),
      callTool: jest.fn().mockResolvedValue('result'),
      listAllToolInfo: jest.fn().mockReturnValue([]),
      getStatuses: jest.fn().mockReturnValue({}),
    } as unknown as McpConnectionManager;
    return instance;
  });
}

// ============================================================================
// Tests
// ============================================================================

describe('McpProjectManager', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearProjectCache(); // Clear the module-level cache between tests
    setupMockManager([
      createMockTool('test-server__tool_a'),
      createMockTool('test-server__tool_b'),
    ]);
  });

  afterEach(async () => {
    await shutdownAllMcpManagers();
  });

  // --------------------------------------------------------------------------
  // AC-63.1: Project-level persistence across calls
  // --------------------------------------------------------------------------

  describe('persistence across calls (AC-63.1)', () => {
    it('should reuse the same McpConnectionManager across getTools() calls', async () => {
      const servers = createTestServers();
      const manager = new McpProjectManager({ cwd: '/test/project', servers });

      await manager.getTools();
      await manager.getTools();
      await manager.getTools();

      // McpConnectionManager constructor should only be called once
      expect(MockMcpConnectionManager).toHaveBeenCalledTimes(1);
    });

    it('should call initialize() exactly once across multiple getTools()', async () => {
      const servers = createTestServers();
      const manager = new McpProjectManager({ cwd: '/test/project', servers });

      await manager.getTools();
      await manager.getTools();

      // Get the mock instance
      const mockInstance = MockMcpConnectionManager.mock.results[0].value;
      expect(mockInstance.initialize).toHaveBeenCalledTimes(1);
    });
  });

  // --------------------------------------------------------------------------
  // AC-63.2: Persistence across sessions (via getMcpProjectManager)
  // --------------------------------------------------------------------------

  describe('persistence across sessions (AC-63.2)', () => {
    it('should return same instance for same cwd via getMcpProjectManager()', async () => {
      const servers = createTestServers();

      // Simulate Session 1
      const manager1 = getMcpProjectManager('/test/project', servers);
      await manager1.getTools();

      // Simulate Session 2 (/new command - same cwd)
      const manager2 = getMcpProjectManager('/test/project', servers);
      await manager2.getTools();

      // Should be the exact same instance
      expect(manager1).toBe(manager2);

      // McpConnectionManager should only be created once
      expect(MockMcpConnectionManager).toHaveBeenCalledTimes(1);
    });

    it('should return different instances for different cwds', async () => {
      const servers = createTestServers();

      const manager1 = getMcpProjectManager('/project/a', servers);
      const manager2 = getMcpProjectManager('/project/b', servers);

      expect(manager1).not.toBe(manager2);
    });

    it('should normalize cwd paths', async () => {
      const servers = createTestServers();

      // Different path representations should resolve to same manager
      const manager1 = getMcpProjectManager('/test/project', servers);
      const manager2 = getMcpProjectManager('/test/project/', servers);

      expect(manager1).toBe(manager2);
    });
  });

  // --------------------------------------------------------------------------
  // AC-63.4: Tool caching
  // --------------------------------------------------------------------------

  describe('tool caching (AC-63.4)', () => {
    it('should return cached tools without re-initialization', async () => {
      const tools = [
        createMockTool('server__tool_a'),
        createMockTool('server__tool_b'),
      ];
      setupMockManager(tools);

      const servers = createTestServers();
      const manager = new McpProjectManager({ cwd: '/test/project', servers });

      const result1 = await manager.getTools();
      const result2 = await manager.getTools();

      expect(result1).toEqual(result2);
      expect(result1.length).toBe(2);

      // listAllTools should only be called once (result cached)
      const mockInstance = MockMcpConnectionManager.mock.results[0].value;
      expect(mockInstance.listAllTools).toHaveBeenCalledTimes(1);
    });

    it('should return empty array when no servers configured', async () => {
      const manager = new McpProjectManager({ cwd: '/test/project', servers: {} });

      const tools = await manager.getTools();
      expect(tools).toEqual([]);
      // Should not even create a McpConnectionManager for empty config
      expect(MockMcpConnectionManager).not.toHaveBeenCalled();
    });
  });

  // --------------------------------------------------------------------------
  // AC-63.5: Config change detection
  // --------------------------------------------------------------------------

  describe('config change detection (AC-63.5)', () => {
    it('should re-initialize when config fingerprint changes via updateServersIfChanged()', async () => {
      const servers = createTestServers();
      const manager = new McpProjectManager({ cwd: '/test/project', servers });

      await manager.getTools();
      expect(MockMcpConnectionManager).toHaveBeenCalledTimes(1);

      // Add a new server via updateServersIfChanged
      const newServers: Record<string, McpServerConfig> = {
        ...servers,
        'new-server': {
          command: 'node',
          args: ['new-server.js'],
        },
      } as Record<string, McpServerConfig>;

      manager.updateServersIfChanged(newServers);
      await manager.getTools();

      // Should create a second McpConnectionManager due to config change
      expect(MockMcpConnectionManager).toHaveBeenCalledTimes(2);
    });

    it('should NOT re-initialize when updateServersIfChanged() provides same config', async () => {
      const servers = createTestServers();
      const manager = new McpProjectManager({ cwd: '/test/project', servers });

      await manager.getTools();

      // Update with same servers (no change)
      manager.updateServersIfChanged(servers);
      await manager.getTools();

      // Should still only have one manager
      expect(MockMcpConnectionManager).toHaveBeenCalledTimes(1);
    });
  });

  // --------------------------------------------------------------------------
  // AC-63.7: Plugin merge via mergeServers()
  // --------------------------------------------------------------------------

  describe('plugin merge via mergeServers() (AC-63.7)', () => {
    it('should merge additional servers and return combined tools', async () => {
      const tools = [
        createMockTool('base__tool_a'),
        createMockTool('plugin__tool_b'),
      ];
      setupMockManager(tools);

      const servers = createTestServers();
      const manager = new McpProjectManager({ cwd: '/test/project', servers });

      const additionalServers: Record<string, McpServerConfig> = {
        'plugin-server': {
          command: 'node',
          args: ['plugin-server.js'],
        },
      } as Record<string, McpServerConfig>;

      const result = await manager.mergeServers(additionalServers);
      expect(result.length).toBe(2); // from mock
    });

    it('should re-initialize when mergeServers() changes fingerprint', async () => {
      const servers = createTestServers();
      const manager = new McpProjectManager({ cwd: '/test/project', servers });

      await manager.getTools();
      expect(MockMcpConnectionManager).toHaveBeenCalledTimes(1);

      // Merge additional servers
      const additionalServers: Record<string, McpServerConfig> = {
        'plugin-server': {
          command: 'node',
          args: ['plugin-server.js'],
        },
      } as Record<string, McpServerConfig>;

      await manager.mergeServers(additionalServers);

      // Should create a second McpConnectionManager due to config change
      expect(MockMcpConnectionManager).toHaveBeenCalledTimes(2);
    });

    it('should no-op when mergeServers() provides same config', async () => {
      const servers = createTestServers();
      const manager = new McpProjectManager({ cwd: '/test/project', servers });

      await manager.getTools();

      // Merge with empty additional servers (no change)
      await manager.mergeServers({});

      // Should still only have one manager
      expect(MockMcpConnectionManager).toHaveBeenCalledTimes(1);
    });
  });

  // --------------------------------------------------------------------------
  // AC-63.12: Shared init promise
  // --------------------------------------------------------------------------

  describe('shared init promise (AC-63.12)', () => {
    it('should share initialization promise across concurrent callers', async () => {
      // Use a delayed initialize to simulate real async
      let resolveInit: () => void;
      const initPromise = new Promise<void>((resolve) => { resolveInit = resolve; });

      MockMcpConnectionManager.mockImplementation(() => ({
        initialize: jest.fn().mockReturnValue(initPromise),
        shutdown: jest.fn().mockResolvedValue(undefined),
        listAllTools: jest.fn().mockReturnValue([createMockTool('tool')]),
        isInitialized: jest.fn().mockReturnValue(false),
        getConnectedCount: jest.fn().mockReturnValue(1),
      } as unknown as McpConnectionManager));

      const servers = createTestServers();
      const manager = new McpProjectManager({ cwd: '/test/project', servers });

      // Fire 3 concurrent getTools calls
      const p1 = manager.getTools();
      const p2 = manager.getTools();
      const p3 = manager.getTools();

      // Resolve the init
      resolveInit!();
      await Promise.all([p1, p2, p3]);

      // Only one McpConnectionManager should be created
      expect(MockMcpConnectionManager).toHaveBeenCalledTimes(1);

      // initialize() should only be called once
      const mockInstance = MockMcpConnectionManager.mock.results[0].value;
      expect(mockInstance.initialize).toHaveBeenCalledTimes(1);
    });
  });

  // --------------------------------------------------------------------------
  // AC-63.9: Replace on error
  // --------------------------------------------------------------------------

  describe('replace on error (AC-63.9)', () => {
    it('should replace manager when replace() is called', async () => {
      const servers = createTestServers();
      const manager = new McpProjectManager({ cwd: '/test/project', servers });

      await manager.getTools();
      expect(MockMcpConnectionManager).toHaveBeenCalledTimes(1);

      // Trigger replace
      await manager.replace();

      // Should create a second manager
      expect(MockMcpConnectionManager).toHaveBeenCalledTimes(2);
    });

    it('should fire-and-forget shutdown of old manager during replace', async () => {
      const servers = createTestServers();
      const manager = new McpProjectManager({ cwd: '/test/project', servers });

      await manager.getTools();
      const oldMockInstance = MockMcpConnectionManager.mock.results[0].value;

      await manager.replace();

      // Old manager's shutdown should be called (fire-and-forget)
      expect(oldMockInstance.shutdown).toHaveBeenCalledTimes(1);
    });

    it('should clear cached tools after replace', async () => {
      const tools1 = [createMockTool('old_tool')];
      const tools2 = [createMockTool('new_tool')];

      let callCount = 0;
      MockMcpConnectionManager.mockImplementation(() => {
        callCount++;
        const tools = callCount === 1 ? tools1 : tools2;
        return {
          initialize: jest.fn().mockResolvedValue(undefined),
          shutdown: jest.fn().mockResolvedValue(undefined),
          listAllTools: jest.fn().mockReturnValue(tools),
          isInitialized: jest.fn().mockReturnValue(true),
          getConnectedCount: jest.fn().mockReturnValue(1),
        } as unknown as McpConnectionManager;
      });

      const servers = createTestServers();
      const manager = new McpProjectManager({ cwd: '/test/project', servers });

      const result1 = await manager.getTools();
      expect(result1[0].name).toBe('old_tool');

      await manager.replace();
      const result2 = await manager.getTools();
      expect(result2[0].name).toBe('new_tool');
    });
  });

  // --------------------------------------------------------------------------
  // AC-63.11: Shutdown
  // --------------------------------------------------------------------------

  describe('shutdown (AC-63.11)', () => {
    it('should shut down the underlying manager cleanly', async () => {
      const servers = createTestServers();
      const manager = new McpProjectManager({ cwd: '/test/project', servers });

      await manager.getTools();
      await manager.shutdown();

      const mockInstance = MockMcpConnectionManager.mock.results[0].value;
      expect(mockInstance.shutdown).toHaveBeenCalledTimes(1);
    });

    it('should be safe to call shutdown() multiple times', async () => {
      const servers = createTestServers();
      const manager = new McpProjectManager({ cwd: '/test/project', servers });

      await manager.getTools();

      await manager.shutdown();
      await manager.shutdown();
      await manager.shutdown();

      // No errors should be thrown
      const mockInstance = MockMcpConnectionManager.mock.results[0].value;
      expect(mockInstance.shutdown).toHaveBeenCalledTimes(1);
    });

    it('should be safe to call shutdown() without initialization', async () => {
      const servers = createTestServers();
      const manager = new McpProjectManager({ cwd: '/test/project', servers });

      // Shutdown without ever calling getTools()
      await expect(manager.shutdown()).resolves.toBeUndefined();
    });

    it('should shut down all managers via shutdownAllMcpManagers()', async () => {
      const servers = createTestServers();

      // Create managers for multiple projects
      const manager1 = getMcpProjectManager('/project/a', servers);
      const manager2 = getMcpProjectManager('/project/b', servers);

      await manager1.getTools();
      await manager2.getTools();

      expect(MockMcpConnectionManager).toHaveBeenCalledTimes(2);

      // Shutdown all
      await shutdownAllMcpManagers();

      // Both should have shutdown called
      const mockInstance1 = MockMcpConnectionManager.mock.results[0].value;
      const mockInstance2 = MockMcpConnectionManager.mock.results[1].value;
      expect(mockInstance1.shutdown).toHaveBeenCalledTimes(1);
      expect(mockInstance2.shutdown).toHaveBeenCalledTimes(1);
    });
  });

  // --------------------------------------------------------------------------
  // isReady()
  // --------------------------------------------------------------------------

  describe('isReady()', () => {
    it('should return false before initialization', () => {
      const servers = createTestServers();
      const manager = new McpProjectManager({ cwd: '/test/project', servers });

      expect(manager.isReady()).toBe(false);
    });

    it('should return true after successful initialization', async () => {
      const servers = createTestServers();
      const manager = new McpProjectManager({ cwd: '/test/project', servers });

      await manager.getTools();
      expect(manager.isReady()).toBe(true);
    });

    it('should return false after shutdown', async () => {
      const servers = createTestServers();
      const manager = new McpProjectManager({ cwd: '/test/project', servers });

      await manager.getTools();
      await manager.shutdown();
      expect(manager.isReady()).toBe(false);
    });
  });
});

// ============================================================================
// getMcpProjectManager() cache tests
// ============================================================================

describe('getMcpProjectManager()', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearProjectCache();
    setupMockManager([createMockTool('test_tool')]);
  });

  afterEach(async () => {
    await shutdownAllMcpManagers();
  });

  it('should return same instance for same cwd', () => {
    const servers = createTestServers();

    const manager1 = getMcpProjectManager('/test/project', servers);
    const manager2 = getMcpProjectManager('/test/project', servers);

    expect(manager1).toBe(manager2);
  });

  it('should return different instances for different cwds', () => {
    const servers = createTestServers();

    const manager1 = getMcpProjectManager('/project/a', servers);
    const manager2 = getMcpProjectManager('/project/b', servers);

    expect(manager1).not.toBe(manager2);
  });

  it('should detect config changes via updateServersIfChanged()', async () => {
    const servers1 = createTestServers();

    const manager1 = getMcpProjectManager('/test/project', servers1);
    await manager1.getTools();
    expect(MockMcpConnectionManager).toHaveBeenCalledTimes(1);

    // Get same manager but with different servers config
    const servers2: Record<string, McpServerConfig> = {
      ...servers1,
      'new-server': { command: 'node', args: ['new.js'] },
    } as Record<string, McpServerConfig>;

    const manager2 = getMcpProjectManager('/test/project', servers2);
    expect(manager2).toBe(manager1); // Same instance

    // But after getTools(), should re-initialize due to config change
    await manager2.getTools();
    expect(MockMcpConnectionManager).toHaveBeenCalledTimes(2);
  });
});

// ============================================================================
// computeConfigFingerprint tests
// ============================================================================

describe('computeConfigFingerprint', () => {
  it('should produce consistent fingerprints for same config', () => {
    const servers: Record<string, McpServerConfig> = {
      'a': { command: 'node', args: ['a.js'] },
      'b': { url: 'https://example.com' },
    } as Record<string, McpServerConfig>;

    const fp1 = computeConfigFingerprint(servers);
    const fp2 = computeConfigFingerprint(servers);
    expect(fp1).toBe(fp2);
  });

  it('should produce different fingerprints for different configs', () => {
    const servers1: Record<string, McpServerConfig> = {
      'a': { command: 'node', args: ['a.js'] },
    } as Record<string, McpServerConfig>;

    const servers2: Record<string, McpServerConfig> = {
      'a': { command: 'node', args: ['b.js'] },
    } as Record<string, McpServerConfig>;

    expect(computeConfigFingerprint(servers1)).not.toBe(computeConfigFingerprint(servers2));
  });

  it('should be order-independent (sorted keys)', () => {
    const servers1: Record<string, McpServerConfig> = {
      'b': { url: 'https://b.com' },
      'a': { command: 'node', args: ['a.js'] },
    } as Record<string, McpServerConfig>;

    const servers2: Record<string, McpServerConfig> = {
      'a': { command: 'node', args: ['a.js'] },
      'b': { url: 'https://b.com' },
    } as Record<string, McpServerConfig>;

    expect(computeConfigFingerprint(servers1)).toBe(computeConfigFingerprint(servers2));
  });

  it('should return empty string for empty config', () => {
    expect(computeConfigFingerprint({})).toBe('');
  });

  it('should include disabled server info', () => {
    const servers: Record<string, McpServerConfig> = {
      'a': { command: 'node', args: ['a.js'], disabled: true },
    } as Record<string, McpServerConfig>;

    const fp = computeConfigFingerprint(servers);
    expect(fp).toBeTruthy();
  });
});
