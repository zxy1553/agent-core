/**
 * Plugin System Tests -- Feature 48
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  parseManifest,
  substitutePluginPath,
  substituteMcpServers,
  loadPluginFromPath,
  discoverPluginsFromDir,
  loadPlugins,
  loadPluginContextFiles,
  getPluginSkillDirs,
  aggregatePlugins,
  resolvePluginEnv,
  PLUGIN_MANIFEST_FILE,
} from '../plugins';
import type { PluginManifest, PluginInstance, PluginHooks } from '../plugins';

// Mock fs and os modules
jest.mock('fs');
jest.mock('os');

describe('Plugin System', () => {
  const mockFs = fs as jest.Mocked<typeof fs>;
  const mockOs = os as jest.Mocked<typeof os>;

  beforeEach(() => {
    jest.clearAllMocks();
    mockOs.homedir.mockReturnValue('/home/user');
  });

  describe('parseManifest', () => {
    it('should parse a valid manifest', () => {
      const manifest: PluginManifest = {
        name: 'test-plugin',
        version: '1.0.0',
        description: 'A test plugin',
      };

      const result = parseManifest(JSON.stringify(manifest), '/path/to/manifest.json');

      expect(result).toEqual(manifest);
    });

    it('should return null for missing name', () => {
      const manifest = { version: '1.0.0' };

      const result = parseManifest(JSON.stringify(manifest), '/path/to/manifest.json');

      expect(result).toBeNull();
    });

    it('should return null for missing version', () => {
      const manifest = { name: 'test-plugin' };

      const result = parseManifest(JSON.stringify(manifest), '/path/to/manifest.json');

      expect(result).toBeNull();
    });

    it('should return null for invalid JSON', () => {
      const result = parseManifest('not json', '/path/to/manifest.json');

      expect(result).toBeNull();
    });

    it('should parse manifest with all fields', () => {
      const manifest: PluginManifest = {
        name: 'full-plugin',
        version: '2.0.0',
        description: 'Full featured plugin',
        main: 'dist/index.js',
        mcpServers: {
          'my-server': {
            command: 'node',
            args: ['${pluginPath}/server.js'],
          },
        },
        contextFiles: ['CONTEXT.md'],
        skills: ['skills/my-skill'],
        excludeTools: ['run_shell_command'],
        settings: [
          { name: 'apiKey', type: 'string', required: true },
          { name: 'timeout', type: 'number', default: 30000 },
        ],
      };

      const result = parseManifest(JSON.stringify(manifest), '/path/to/manifest.json');

      expect(result).toEqual(manifest);
    });
  });

  describe('substitutePluginPath', () => {
    it('should substitute ${pluginPath} placeholder', () => {
      const result = substitutePluginPath(
        'node ${pluginPath}/server.js --config ${pluginPath}/config.json',
        '/plugins/my-plugin',
      );

      expect(result).toBe(
        'node /plugins/my-plugin/server.js --config /plugins/my-plugin/config.json',
      );
    });

    it('should return unchanged string if no placeholder', () => {
      const result = substitutePluginPath('node server.js', '/plugins/my-plugin');

      expect(result).toBe('node server.js');
    });
  });

  describe('substituteMcpServers', () => {
    it('should substitute ${pluginPath} in MCP server configs', () => {
      const servers = {
        'my-server': {
          command: 'node',
          args: ['${pluginPath}/server.js'],
          cwd: '${pluginPath}',
        },
      };

      const result = substituteMcpServers(servers, '/plugins/my-plugin');

      expect(result).toEqual({
        'my-server': {
          command: 'node',
          args: ['/plugins/my-plugin/server.js'],
          cwd: '/plugins/my-plugin',
        },
      });
    });

    it('should return undefined for undefined input', () => {
      const result = substituteMcpServers(undefined, '/plugins/my-plugin');

      expect(result).toBeUndefined();
    });
  });

  describe('loadPluginFromPath', () => {
    it('should return null if manifest does not exist', async () => {
      mockFs.existsSync.mockReturnValue(false);

      const result = await loadPluginFromPath('/plugins/my-plugin');

      expect(result).toBeNull();
    });

    it('should return null if manifest is invalid', async () => {
      mockFs.existsSync.mockReturnValue(true);
      mockFs.readFileSync.mockReturnValue('invalid json');

      const result = await loadPluginFromPath('/plugins/my-plugin');

      expect(result).toBeNull();
    });

    it('should load a valid plugin', async () => {
      const manifest: PluginManifest = {
        name: 'test-plugin',
        version: '1.0.0',
        description: 'Test',
      };

      mockFs.existsSync.mockReturnValue(true);
      mockFs.readFileSync.mockReturnValue(JSON.stringify(manifest));

      const result = await loadPluginFromPath('/plugins/test-plugin');

      expect(result).not.toBeNull();
      expect(result?.id).toBe('test-plugin@1.0.0');
      expect(result?.name).toBe('test-plugin');
      expect(result?.version).toBe('1.0.0');
      expect(result?.isActive).toBe(true);
    });

    it('should substitute ${pluginPath} in MCP servers', async () => {
      const manifest: PluginManifest = {
        name: 'test-plugin',
        version: '1.0.0',
        mcpServers: {
          'my-server': {
            command: 'node',
            args: ['${pluginPath}/server.js'],
          },
        },
      };

      mockFs.existsSync.mockReturnValue(true);
      mockFs.readFileSync.mockReturnValue(JSON.stringify(manifest));

      const result = await loadPluginFromPath('/plugins/test-plugin');

      // The path will be resolved to an absolute path
      const actualPath = result?.manifest.mcpServers?.['my-server'].args?.[0];
      expect(actualPath).toContain('plugins');
      expect(actualPath).toContain('test-plugin');
      expect(actualPath).toContain('server.js');
    });
  });

  describe('discoverPluginsFromDir', () => {
    it('should return empty array if directory does not exist', async () => {
      mockFs.existsSync.mockReturnValue(false);

      const result = await discoverPluginsFromDir('/plugins');

      expect(result).toEqual([]);
    });

    it('should discover plugins from subdirectories', async () => {
      const manifest1: PluginManifest = { name: 'plugin-1', version: '1.0.0' };
      const manifest2: PluginManifest = { name: 'plugin-2', version: '2.0.0' };

      mockFs.existsSync.mockReturnValue(true);
      mockFs.readdirSync.mockReturnValue([
        { name: 'plugin-1', isDirectory: () => true } as fs.Dirent,
        { name: 'plugin-2', isDirectory: () => true } as fs.Dirent,
        { name: 'not-a-plugin.txt', isDirectory: () => false } as fs.Dirent,
      ]);
      mockFs.readFileSync
        .mockReturnValueOnce(JSON.stringify(manifest1))
        .mockReturnValueOnce(JSON.stringify(manifest2));

      const result = await discoverPluginsFromDir('/plugins');

      expect(result.length).toBe(2);
      expect(result.map((p) => p.name)).toContain('plugin-1');
      expect(result.map((p) => p.name)).toContain('plugin-2');
    });
  });

  describe('loadPlugins', () => {
    it('should return empty array if plugins are disabled', async () => {
      const result = await loadPlugins('/project', { enabled: false });

      expect(result).toEqual([]);
    });
  });

  describe('loadPluginContextFiles', () => {
    it('should load context files from plugin', () => {
      const plugin: PluginInstance = {
        id: 'test-plugin@1.0.0',
        name: 'test-plugin',
        version: '1.0.0',
        path: '/plugins/test-plugin',
        source: 'local',
        isActive: true,
        manifest: {
          name: 'test-plugin',
          version: '1.0.0',
          contextFiles: ['CONTEXT.md', 'GUIDE.md'],
        },
        resolvedSettings: {},
      };

      mockFs.existsSync.mockReturnValue(true);
      mockFs.readFileSync
        .mockReturnValueOnce('Context content')
        .mockReturnValueOnce('Guide content');

      const result = loadPluginContextFiles(plugin);

      expect(result.length).toBe(2);
      expect(result[0]).toContain('Plugin: test-plugin');
      expect(result[0]).toContain('Context content');
    });

    it('should return empty array if no context files', () => {
      const plugin: PluginInstance = {
        id: 'test-plugin@1.0.0',
        name: 'test-plugin',
        version: '1.0.0',
        path: '/plugins/test-plugin',
        source: 'local',
        isActive: true,
        manifest: { name: 'test-plugin', version: '1.0.0' },
        resolvedSettings: {},
      };

      const result = loadPluginContextFiles(plugin);

      expect(result).toEqual([]);
    });
  });

  describe('getPluginSkillDirs', () => {
    it('should return skill directories from plugin', () => {
      const plugin: PluginInstance = {
        id: 'test-plugin@1.0.0',
        name: 'test-plugin',
        version: '1.0.0',
        path: '/plugins/test-plugin',
        source: 'local',
        isActive: true,
        manifest: {
          name: 'test-plugin',
          version: '1.0.0',
          skills: ['skills/skill-1', 'skills/skill-2'],
        },
        resolvedSettings: {},
      };

      const result = getPluginSkillDirs(plugin);

      // Use path normalization for cross-platform compatibility
      expect(result.length).toBe(2);
      expect(result[0]).toContain('skills');
      expect(result[0]).toContain('skill-1');
      expect(result[1]).toContain('skills');
      expect(result[1]).toContain('skill-2');
    });

    it('should return empty array if no skills', () => {
      const plugin: PluginInstance = {
        id: 'test-plugin@1.0.0',
        name: 'test-plugin',
        version: '1.0.0',
        path: '/plugins/test-plugin',
        source: 'local',
        isActive: true,
        manifest: { name: 'test-plugin', version: '1.0.0' },
        resolvedSettings: {},
      };

      const result = getPluginSkillDirs(plugin);

      expect(result).toEqual([]);
    });
  });

  describe('aggregatePlugins', () => {
    it('should aggregate plugin capabilities', async () => {
      const plugins: PluginInstance[] = [
        {
          id: 'plugin-1@1.0.0',
          name: 'plugin-1',
          version: '1.0.0',
          path: '/plugins/plugin-1',
          source: 'local',
          isActive: true,
          manifest: {
            name: 'plugin-1',
            version: '1.0.0',
            mcpServers: { 'server-1': { command: 'node' } },
            excludeTools: ['tool-1'],
          },
          resolvedSettings: {},
        },
        {
          id: 'plugin-2@1.0.0',
          name: 'plugin-2',
          version: '1.0.0',
          path: '/plugins/plugin-2',
          source: 'local',
          isActive: true,
          manifest: {
            name: 'plugin-2',
            version: '1.0.0',
            mcpServers: { 'server-2': { command: 'python' } },
          },
          resolvedSettings: {},
        },
      ];

      mockFs.existsSync.mockReturnValue(false);

      const result = await aggregatePlugins(plugins);

      expect(result.plugins).toEqual(plugins);
      expect(Object.keys(result.mcpServers)).toContain('server-1');
      expect(Object.keys(result.mcpServers)).toContain('server-2');
      expect(result.excludeTools.has('tool-1')).toBe(true);
    });

    it('should skip inactive plugins', async () => {
      const plugins: PluginInstance[] = [
        {
          id: 'inactive@1.0.0',
          name: 'inactive',
          version: '1.0.0',
          path: '/plugins/inactive',
          source: 'local',
          isActive: false,
          manifest: { name: 'inactive', version: '1.0.0' },
          resolvedSettings: {},
          loadError: 'Failed to load',
        },
      ];

      const result = await aggregatePlugins(plugins);

      expect(result.errors.length).toBe(1);
      expect(result.errors[0].pluginId).toBe('inactive@1.0.0');
    });
  });

  describe('resolvePluginEnv', () => {
    it('should resolve static env from plugins', () => {
      const plugins: PluginInstance[] = [
        {
          id: 'plugin-1@1.0.0',
          name: 'plugin-1',
          version: '1.0.0',
          path: '/plugins/plugin-1',
          source: 'local',
          isActive: true,
          manifest: { name: 'plugin-1', version: '1.0.0' },
          resolvedSettings: {},
          pluginHooks: {
            shellEnv: { API_KEY: 'key-1', TIMEOUT: '30000' },
          },
        },
      ];

      const result = resolvePluginEnv(plugins);

      expect(result.API_KEY).toBe('key-1');
      expect(result.TIMEOUT).toBe('30000');
    });

    it('should resolve function-based env from plugins', () => {
      const plugins: PluginInstance[] = [
        {
          id: 'plugin-1@1.0.0',
          name: 'plugin-1',
          version: '1.0.0',
          path: '/plugins/plugin-1',
          source: 'local',
          isActive: true,
          manifest: { name: 'plugin-1', version: '1.0.0' },
          resolvedSettings: {},
          pluginHooks: {
            shellEnv: (cwd: string) => ({ CWD: cwd }),
          },
        },
      ];

      const result = resolvePluginEnv(plugins, '/project');

      expect(result.CWD).toBe('/project');
    });

    it('should skip inactive plugins', () => {
      const plugins: PluginInstance[] = [
        {
          id: 'inactive@1.0.0',
          name: 'inactive',
          version: '1.0.0',
          path: '/plugins/inactive',
          source: 'local',
          isActive: false,
          manifest: { name: 'inactive', version: '1.0.0' },
          resolvedSettings: {},
          pluginHooks: {
            shellEnv: { API_KEY: 'key-1' },
          },
        },
      ];

      const result = resolvePluginEnv(plugins);

      expect(result).toEqual({});
    });
  });
});
