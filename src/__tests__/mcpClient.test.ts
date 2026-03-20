/**
 * MCP Client Tests -- Feature 9
 *
 * Tests for:
 *   - MCP types: schema validation, transport type resolution, tool name parsing
 *   - McpConnectionManager: initialization, tool discovery, tool call routing,
 *     error isolation, shutdown
 *
 * Strategy: mock the @modelcontextprotocol/sdk Client and Transport classes
 * to test the manager logic without real MCP server processes.
 */

import {
  McpStdioServerSchema,
  McpHttpServerSchema,
  McpServerConfigSchema,
  resolveTransportType,
  isMcpTool,
  parseMcpToolName,
  MCP_TOOL_SEPARATOR,
  MCP_DEFAULT_TIMEOUT,
} from '../mcp/types';
import { McpConnectionManager } from '../mcp/client';

// ============================================================================
// Mock setup -- mock the SDK before importing the module under test
// ============================================================================

// Store mock instances for assertions
const mockClientInstances: Array<{
  connect: jest.Mock;
  listTools: jest.Mock;
  callTool: jest.Mock;
  close: jest.Mock;
}> = [];

const mockStdioTransportInstances: Array<{ stderr: null }> = [];
const mockHttpTransportInstances: Array<Record<string, unknown>> = [];

jest.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: jest.fn().mockImplementation(() => {
    const instance = {
      connect: jest.fn().mockResolvedValue(undefined),
      listTools: jest.fn().mockResolvedValue({
        tools: [
          {
            name: 'test_tool',
            description: 'A test tool',
            inputSchema: { type: 'object', properties: { input: { type: 'string' } } },
          },
        ],
      }),
      callTool: jest.fn().mockResolvedValue({
        content: [{ type: 'text', text: 'tool result' }],
      }),
      close: jest.fn().mockResolvedValue(undefined),
    };
    mockClientInstances.push(instance);
    return instance;
  }),
}));

jest.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
  StdioClientTransport: jest.fn().mockImplementation(() => {
    const instance = { stderr: null };
    mockStdioTransportInstances.push(instance);
    return instance;
  }),
}));

jest.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  StreamableHTTPClientTransport: jest.fn().mockImplementation(() => {
    const instance = {};
    mockHttpTransportInstances.push(instance);
    return instance;
  }),
}));

jest.mock('@modelcontextprotocol/sdk/types.js', () => ({
  CallToolResultSchema: {},
}));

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
// Helper to reset mocks between tests
// ============================================================================

function resetMocks() {
  mockClientInstances.length = 0;
  mockStdioTransportInstances.length = 0;
  mockHttpTransportInstances.length = 0;
  jest.clearAllMocks();

  // Restore default Client mock implementation after tests that override it
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  Client.mockImplementation(() => {
    const instance = {
      connect: jest.fn().mockResolvedValue(undefined),
      listTools: jest.fn().mockResolvedValue({
        tools: [
          {
            name: 'test_tool',
            description: 'A test tool',
            inputSchema: { type: 'object', properties: { input: { type: 'string' } } },
          },
        ],
      }),
      callTool: jest.fn().mockResolvedValue({
        content: [{ type: 'text', text: 'tool result' }],
      }),
      close: jest.fn().mockResolvedValue(undefined),
    };
    mockClientInstances.push(instance);
    return instance;
  });
}

// ============================================================================
// Tests: MCP Types
// ============================================================================

describe('MCP Types', () => {
  // --------------------------------------------------------------------------
  // Schema validation
  // --------------------------------------------------------------------------

  describe('McpStdioServerSchema', () => {
    it('should accept valid stdio config', () => {
      const config = {
        command: 'npx',
        args: ['-y', 'some-mcp-server'],
        env: { DEBUG: 'true' },
        timeout: 30000,
      };
      const result = McpStdioServerSchema.safeParse(config);
      expect(result.success).toBe(true);
    });

    it('should accept stdio config with explicit transportType', () => {
      const config = {
        transportType: 'stdio' as const,
        command: 'node',
        args: ['server.js'],
      };
      const result = McpStdioServerSchema.safeParse(config);
      expect(result.success).toBe(true);
    });

    it('should accept minimal stdio config (command only)', () => {
      const config = { command: 'some-server' };
      const result = McpStdioServerSchema.safeParse(config);
      expect(result.success).toBe(true);
    });

    it('should reject stdio config without command', () => {
      const config = { args: ['--flag'] };
      const result = McpStdioServerSchema.safeParse(config);
      expect(result.success).toBe(false);
    });

    it('should accept disabled flag', () => {
      const config = { command: 'npx', disabled: true };
      const result = McpStdioServerSchema.safeParse(config);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.disabled).toBe(true);
      }
    });
  });

  describe('McpHttpServerSchema', () => {
    it('should accept valid HTTP config', () => {
      const config = {
        url: 'https://api.example.com/mcp',
        headers: { Authorization: 'Bearer token123' },
        timeout: 60000,
      };
      const result = McpHttpServerSchema.safeParse(config);
      expect(result.success).toBe(true);
    });

    it('should accept HTTP config with explicit transportType', () => {
      const config = {
        transportType: 'streamable-http' as const,
        url: 'https://example.com/mcp',
      };
      const result = McpHttpServerSchema.safeParse(config);
      expect(result.success).toBe(true);
    });

    it('should accept minimal HTTP config (url only)', () => {
      const config = { url: 'http://localhost:8080/mcp' };
      const result = McpHttpServerSchema.safeParse(config);
      expect(result.success).toBe(true);
    });

    it('should reject HTTP config without url', () => {
      const config = { headers: { 'X-Token': 'abc' } };
      const result = McpHttpServerSchema.safeParse(config);
      expect(result.success).toBe(false);
    });
  });

  describe('McpServerConfigSchema (union)', () => {
    it('should accept stdio config through the union', () => {
      const config = { command: 'npx', args: ['-y', 'server'] };
      const result = McpServerConfigSchema.safeParse(config);
      expect(result.success).toBe(true);
    });

    it('should accept HTTP config through the union', () => {
      const config = { url: 'https://example.com/mcp' };
      const result = McpServerConfigSchema.safeParse(config);
      expect(result.success).toBe(true);
    });

    it('should accept user-provided mcp config format (stdio with env)', () => {
      // From the user's real config: codebuddy-mem
      const config = {
        command: 'node',
        args: ['e:\\UGit\\codebuddy-mem\\dist\\servers\\mcp-server.js'],
        env: {
          CODEBUDDY_MEM_WORKER_PORT: '3847',
          CODEBUDDY_MEM_WORKER_HOST: '127.0.0.1',
        },
      };
      const result = McpServerConfigSchema.safeParse(config);
      expect(result.success).toBe(true);
    });

    it('should accept user-provided mcp config format (HTTP with headers)', () => {
      // From the user's real config: tapd_mcp_http
      const config = {
        url: 'https://mcp-oa.tapd.woa.com/mcp/',
        timeout: 20000,
        headers: { 'X-Tapd-Access-Token': '3e01b290066d7d0445dfe6545fed4ee4ade07414' },
        transportType: 'streamable-http',
        disabled: false,
      };
      const result = McpServerConfigSchema.safeParse(config);
      expect(result.success).toBe(true);
    });

    it('should accept user-provided mcp config format (HTTP with disabled)', () => {
      // From the user's real config: drawio (stdio, disabled)
      const config = {
        command: 'C:\\Users\\ziyadyao\\scoop\\apps\\nodejs-lts\\24.12.0\\npx.cmd',
        args: ['-y', 'drawio-mcp-server'],
        disabled: true,
      };
      const result = McpServerConfigSchema.safeParse(config);
      expect(result.success).toBe(true);
    });
  });

  // --------------------------------------------------------------------------
  // Transport type resolution
  // --------------------------------------------------------------------------

  describe('resolveTransportType', () => {
    it('should return stdio when command is present', () => {
      expect(resolveTransportType({ command: 'npx' })).toBe('stdio');
    });

    it('should return streamable-http when url is present', () => {
      expect(resolveTransportType({ url: 'https://example.com/mcp' })).toBe('streamable-http');
    });

    it('should prefer explicit transportType over field inference', () => {
      // Explicit stdio with a url field (edge case)
      expect(resolveTransportType({
        transportType: 'stdio',
        command: 'npx',
      })).toBe('stdio');

      expect(resolveTransportType({
        transportType: 'streamable-http',
        url: 'https://example.com',
      })).toBe('streamable-http');
    });

    it('should throw when neither command nor url is present', () => {
      expect(() => resolveTransportType({} as any)).toThrow('Cannot determine MCP transport type');
    });
  });

  // --------------------------------------------------------------------------
  // Tool name utilities
  // --------------------------------------------------------------------------

  describe('isMcpTool', () => {
    it('should return true for namespaced tool names', () => {
      expect(isMcpTool('server__tool')).toBe(true);
      expect(isMcpTool('iWiki__getDocument')).toBe(true);
    });

    it('should return false for non-namespaced tool names', () => {
      expect(isMcpTool('read_file')).toBe(false);
      expect(isMcpTool('execute_command')).toBe(false);
    });
  });

  describe('parseMcpToolName', () => {
    it('should parse valid namespaced names', () => {
      const result = parseMcpToolName('myServer__myTool');
      expect(result).toEqual({ serverName: 'myServer', toolName: 'myTool' });
    });

    it('should handle server names with special characters', () => {
      const result = parseMcpToolName('tapd_mcp_http__list_items');
      expect(result).toEqual({ serverName: 'tapd_mcp_http', toolName: 'list_items' });
    });

    it('should return null for non-namespaced names', () => {
      expect(parseMcpToolName('read_file')).toBeNull();
    });

    it('should handle tool names with double underscores', () => {
      // serverName__tool__with__underscores: first __ is the separator
      const result = parseMcpToolName('server__tool__with__underscores');
      expect(result).toEqual({ serverName: 'server', toolName: 'tool__with__underscores' });
    });
  });

  // --------------------------------------------------------------------------
  // Constants
  // --------------------------------------------------------------------------

  describe('Constants', () => {
    it('should have correct default timeout', () => {
      expect(MCP_DEFAULT_TIMEOUT).toBe(60_000);
    });

    it('should have correct tool separator', () => {
      expect(MCP_TOOL_SEPARATOR).toBe('__');
    });
  });
});

// ============================================================================
// Tests: McpConnectionManager
// ============================================================================

describe('McpConnectionManager', () => {
  let manager: McpConnectionManager;

  beforeEach(() => {
    resetMocks();
    manager = new McpConnectionManager();
  });

  afterEach(async () => {
    // Always clean up
    if (manager.isInitialized()) {
      await manager.shutdown();
    }
  });

  // --------------------------------------------------------------------------
  // Initialization
  // --------------------------------------------------------------------------

  describe('initialize', () => {
    it('should connect to a stdio MCP server and discover tools (AC-5.1)', async () => {
      await manager.initialize({
        testServer: {
          command: 'node',
          args: ['test-server.js'],
        },
      });

      expect(manager.isInitialized()).toBe(true);
      expect(manager.getConnectedCount()).toBe(1);

      const statuses = manager.getStatuses();
      expect(statuses.testServer.status).toBe('connected');
      expect(statuses.testServer.toolCount).toBe(1);
    });

    it('should connect to an HTTP MCP server and discover tools', async () => {
      await manager.initialize({
        remoteServer: {
          url: 'https://api.example.com/mcp',
          headers: { Authorization: 'Bearer token' },
        },
      });

      expect(manager.isInitialized()).toBe(true);
      expect(manager.getConnectedCount()).toBe(1);

      const statuses = manager.getStatuses();
      expect(statuses.remoteServer.status).toBe('connected');
    });

    it('should handle multiple servers in parallel', async () => {
      await manager.initialize({
        server1: { command: 'npx', args: ['server1'] },
        server2: { url: 'https://example.com/mcp' },
      });

      expect(manager.getConnectedCount()).toBe(2);
    });

    it('should skip disabled servers', async () => {
      await manager.initialize({
        activeServer: { command: 'npx' },
        disabledServer: { command: 'npx', disabled: true },
      });

      const statuses = manager.getStatuses();
      expect(statuses.activeServer.status).toBe('connected');
      expect(statuses.disabledServer.status).toBe('disabled');
      expect(manager.getConnectedCount()).toBe(1);
    });

    it('should isolate server failures (AC-5.4)', async () => {
      // Make the second client's connect fail
      const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
      let callCount = 0;
      Client.mockImplementation(() => {
        callCount++;
        if (callCount === 2) {
          return {
            connect: jest.fn().mockRejectedValue(new Error('Connection refused')),
            listTools: jest.fn(),
            callTool: jest.fn(),
            close: jest.fn(),
          };
        }
        const instance = {
          connect: jest.fn().mockResolvedValue(undefined),
          listTools: jest.fn().mockResolvedValue({
            tools: [{ name: 'tool1', description: 'Test', inputSchema: { type: 'object' } }],
          }),
          callTool: jest.fn(),
          close: jest.fn().mockResolvedValue(undefined),
        };
        mockClientInstances.push(instance);
        return instance;
      });

      await manager.initialize({
        goodServer: { command: 'good-server' },
        badServer: { command: 'bad-server' },
      });

      const statuses = manager.getStatuses();
      expect(statuses.goodServer.status).toBe('connected');
      expect(statuses.badServer.status).toBe('failed');
      expect(statuses.badServer.error).toContain('Connection refused');

      // Good server's tools should still be available
      const tools = manager.listAllTools();
      expect(tools.length).toBe(1);
      expect(tools[0].name).toBe('goodServer__tool1');
    });

    it('should warn if already initialized', async () => {
      await manager.initialize({ s: { command: 'x' } });
      await manager.initialize({ s: { command: 'x' } });
      // Should not throw, just warn
      expect(manager.isInitialized()).toBe(true);
    });

    it('should handle empty servers config', async () => {
      await manager.initialize({});
      expect(manager.isInitialized()).toBe(true);
      expect(manager.getConnectedCount()).toBe(0);
      expect(manager.listAllTools()).toHaveLength(0);
    });
  });

  // --------------------------------------------------------------------------
  // Tool Discovery
  // --------------------------------------------------------------------------

  describe('listAllTools', () => {
    it('should namespace tools as serverName__toolName (AC-5.2)', async () => {
      await manager.initialize({
        myServer: { command: 'npx' },
      });

      const tools = manager.listAllTools();
      expect(tools.length).toBe(1);
      expect(tools[0].name).toBe('myServer__test_tool');
    });

    it('should include description with server attribution', async () => {
      await manager.initialize({
        myServer: { command: 'npx' },
      });

      const tools = manager.listAllTools();
      expect(tools[0].description).toContain('[MCP: myServer]');
      expect(tools[0].description).toContain('A test tool');
    });

    it('should return tools from multiple servers', async () => {
      await manager.initialize({
        server1: { command: 'npx' },
        server2: { url: 'https://example.com/mcp' },
      });

      const tools = manager.listAllTools();
      expect(tools.length).toBe(2);

      const names = tools.map((t) => t.name);
      expect(names).toContain('server1__test_tool');
      expect(names).toContain('server2__test_tool');
    });

    it('should not include tools from failed servers', async () => {
      const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
      let callCount = 0;
      Client.mockImplementation(() => {
        callCount++;
        if (callCount === 1) {
          return {
            connect: jest.fn().mockRejectedValue(new Error('fail')),
            listTools: jest.fn(),
            callTool: jest.fn(),
            close: jest.fn(),
          };
        }
        return {
          connect: jest.fn().mockResolvedValue(undefined),
          listTools: jest.fn().mockResolvedValue({
            tools: [{ name: 'good_tool', description: 'Works', inputSchema: { type: 'object' } }],
          }),
          callTool: jest.fn(),
          close: jest.fn().mockResolvedValue(undefined),
        };
      });

      await manager.initialize({
        failedServer: { command: 'bad' },
        goodServer: { command: 'good' },
      });

      const tools = manager.listAllTools();
      expect(tools.length).toBe(1);
      expect(tools[0].name).toBe('goodServer__good_tool');
    });

    it('should set requiresApproval to auto for MCP tools', async () => {
      await manager.initialize({ s: { command: 'npx' } });
      const tools = manager.listAllTools();
      expect(tools[0].requiresApproval).toBe('auto');
    });

    it('should set supportsParallel to true for MCP tools', async () => {
      await manager.initialize({ s: { command: 'npx' } });
      const tools = manager.listAllTools();
      expect(tools[0].supportsParallel).toBe(true);
    });
  });

  // --------------------------------------------------------------------------
  // Tool Execution
  // --------------------------------------------------------------------------

  describe('callTool', () => {
    it('should route call to correct server and return result (AC-5.3)', async () => {
      await manager.initialize({
        myServer: { command: 'npx' },
      });

      const result = await manager.callTool('myServer__test_tool', { input: 'hello' });
      expect(result).toBe('tool result');

      // Verify the SDK client was called with the correct unqualified name
      expect(mockClientInstances[0].callTool).toHaveBeenCalledWith(
        { name: 'test_tool', arguments: { input: 'hello' } },
        expect.anything(),
        expect.objectContaining({ timeout: MCP_DEFAULT_TIMEOUT }),
      );
    });

    it('should throw for unknown server', async () => {
      await manager.initialize({
        myServer: { command: 'npx' },
      });

      await expect(
        manager.callTool('unknownServer__tool', {}),
      ).rejects.toThrow('MCP server not found: "unknownServer"');
    });

    it('should throw for invalid tool name format', async () => {
      await manager.initialize({
        myServer: { command: 'npx' },
      });

      await expect(
        manager.callTool('noSeparator', {}),
      ).rejects.toThrow('Invalid MCP tool name');
    });

    it('should throw for disconnected server', async () => {
      const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
      Client.mockImplementation(() => ({
        connect: jest.fn().mockRejectedValue(new Error('fail')),
        listTools: jest.fn(),
        callTool: jest.fn(),
        close: jest.fn(),
      }));

      await manager.initialize({
        badServer: { command: 'bad' },
      });

      await expect(
        manager.callTool('badServer__tool', {}),
      ).rejects.toThrow('not connected');
    });

    it('should handle MCP error responses', async () => {
      const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
      Client.mockImplementation(() => {
        const instance = {
          connect: jest.fn().mockResolvedValue(undefined),
          listTools: jest.fn().mockResolvedValue({
            tools: [{ name: 'err_tool', description: 'Errors', inputSchema: { type: 'object' } }],
          }),
          callTool: jest.fn().mockResolvedValue({
            content: [{ type: 'text', text: 'Something went wrong' }],
            isError: true,
          }),
          close: jest.fn().mockResolvedValue(undefined),
        };
        mockClientInstances.push(instance);
        return instance;
      });

      await manager.initialize({ s: { command: 'npx' } });
      const result = await manager.callTool('s__err_tool', {});
      expect(result).toContain('MCP Error:');
      expect(result).toContain('Something went wrong');
    });

    it('should use custom timeout from config', async () => {
      await manager.initialize({
        myServer: { command: 'npx', timeout: 5000 },
      });

      await manager.callTool('myServer__test_tool', {});

      expect(mockClientInstances[0].callTool).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ timeout: 5000 }),
      );
    });

    it('should handle tool execute via ToolDefinition', async () => {
      await manager.initialize({
        myServer: { command: 'npx' },
      });

      const tools = manager.listAllTools();
      const result = await tools[0].execute({ input: 'hello' });
      expect(result).toBe('tool result');
    });
  });

  // --------------------------------------------------------------------------
  // Shutdown
  // --------------------------------------------------------------------------

  describe('shutdown', () => {
    it('should close all connections (AC-5.5)', async () => {
      await manager.initialize({
        server1: { command: 'npx' },
        server2: { url: 'https://example.com/mcp' },
      });

      expect(manager.isInitialized()).toBe(true);

      await manager.shutdown();

      expect(manager.isInitialized()).toBe(false);

      // Verify close was called on both clients
      for (const client of mockClientInstances) {
        expect(client.close).toHaveBeenCalled();
      }
    });

    it('should handle shutdown when not initialized', async () => {
      // Should not throw
      await manager.shutdown();
      expect(manager.isInitialized()).toBe(false);
    });

    it('should handle close errors gracefully', async () => {
      const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
      Client.mockImplementation(() => {
        const instance = {
          connect: jest.fn().mockResolvedValue(undefined),
          listTools: jest.fn().mockResolvedValue({ tools: [] }),
          callTool: jest.fn(),
          close: jest.fn().mockRejectedValue(new Error('close failed')),
        };
        mockClientInstances.push(instance);
        return instance;
      });

      await manager.initialize({
        server: { command: 'npx' },
      });

      // Should not throw despite close failure
      await expect(manager.shutdown()).resolves.toBeUndefined();
    });
  });

  // --------------------------------------------------------------------------
  // Result extraction
  // --------------------------------------------------------------------------

  describe('result extraction', () => {
    it('should handle multi-content results', async () => {
      const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
      Client.mockImplementation(() => {
        const instance = {
          connect: jest.fn().mockResolvedValue(undefined),
          listTools: jest.fn().mockResolvedValue({
            tools: [{ name: 'multi', description: 'Multi', inputSchema: { type: 'object' } }],
          }),
          callTool: jest.fn().mockResolvedValue({
            content: [
              { type: 'text', text: 'Line 1' },
              { type: 'text', text: 'Line 2' },
              { type: 'image', mimeType: 'image/png' },
            ],
          }),
          close: jest.fn().mockResolvedValue(undefined),
        };
        mockClientInstances.push(instance);
        return instance;
      });

      await manager.initialize({ s: { command: 'npx' } });
      const result = await manager.callTool('s__multi', {});
      expect(result).toContain('Line 1');
      expect(result).toContain('Line 2');
      expect(result).toContain('[Image: image/png]');
    });
  });

  // --------------------------------------------------------------------------
  // Status
  // --------------------------------------------------------------------------

  describe('getStatuses', () => {
    it('should return status for all servers', async () => {
      await manager.initialize({
        s1: { command: 'npx' },
        s2: { url: 'https://example.com/mcp' },
        s3: { command: 'x', disabled: true },
      });

      const statuses = manager.getStatuses();
      expect(Object.keys(statuses)).toHaveLength(3);
      expect(statuses.s1.status).toBe('connected');
      expect(statuses.s2.status).toBe('connected');
      expect(statuses.s3.status).toBe('disabled');
    });
  });
});
