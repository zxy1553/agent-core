/**
 * Configuration System tests -- Feature 7
 *
 * TDD Red phase: all tests written before implementation.
 * Covers AC-3.1 through AC-3.9.
 */
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';

// Module under test -- will be created in green phase
import {
  loadConfig,
  resolveConfig,
  getConfig,
  resetConfig,
  ConfigSchema,
  type AgentCoreConfig,
  DEFAULT_CONFIG,
  substituteEnvVars,
} from '../config';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Create a temp directory for isolated config file tests. */
function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agent-core-config-test-'));
}

/** Write a JSON config file to a directory. */
function writeConfig(dir: string, filename: string, content: Record<string, unknown>): void {
  fs.writeFileSync(path.join(dir, filename), JSON.stringify(content, null, 2), 'utf-8');
}

/** Clean up a temp directory. */
function cleanDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// AC-3.1: loadConfig() with no config file returns valid defaults
// ---------------------------------------------------------------------------
describe('AC-3.1: Default config when no files exist', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
    resetConfig();
  });

  afterEach(() => {
    cleanDir(tmpDir);
    resetConfig();
  });

  test('loadConfig in empty dir returns valid defaults', async () => {
    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });

    // Should be a valid config object
    expect(config).toBeDefined();

    // Default values
    expect(config.provider).toBeUndefined();
    expect(config.model).toBeUndefined();
    expect(config.tools).toBeUndefined();
    expect(config.instructions).toBeUndefined();
    expect(config.mcpServers).toBeUndefined();
    expect(config.context).toBeUndefined();

    // Should pass schema validation
    const parsed = ConfigSchema.safeParse(config);
    expect(parsed.success).toBe(true);
  });

  test('DEFAULT_CONFIG is exported and valid', () => {
    expect(DEFAULT_CONFIG).toBeDefined();
    const parsed = ConfigSchema.safeParse(DEFAULT_CONFIG);
    expect(parsed.success).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// AC-3.2: CWD config discovery and parsing; error handling
// ---------------------------------------------------------------------------
describe('AC-3.2: CWD config file parsing', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
    resetConfig();
  });

  afterEach(() => {
    cleanDir(tmpDir);
    resetConfig();
  });

  test('valid agent-core.json in CWD is parsed', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      model: 'gpt-5.4',
      provider: 'venus',
      tools: { approval: 'always' },
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    expect(config.model).toBe('gpt-5.4');
    expect(config.provider).toBe('venus');
    expect(config.tools?.approval).toBe('always');
  });

  test('invalid JSON produces clear error', async () => {
    // Write malformed JSON
    fs.writeFileSync(
      path.join(tmpDir, 'agent-core.json'),
      '{ "model": "gpt-5.4", INVALID }',
      'utf-8',
    );

    await expect(loadConfig({ cwd: tmpDir, homeDir: tmpDir }))
      .rejects.toThrow(/parse|json|syntax/i);
  });

  test('unknown field triggers Zod strict error', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      model: 'gpt-5.4',
      unknownField: 'should fail',
    });

    await expect(loadConfig({ cwd: tmpDir, homeDir: tmpDir }))
      .rejects.toThrow(/unrecognized|unknown/i);
  });

  test('invalid enum value triggers Zod error', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      tools: { approval: 'invalid_value' },
    });

    await expect(loadConfig({ cwd: tmpDir, homeDir: tmpDir }))
      .rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// AC-3.3: Home dir config merged with CWD config
// ---------------------------------------------------------------------------
describe('AC-3.3: Home dir + CWD config merge', () => {
  let cwdDir: string;
  let homeDir: string;

  beforeEach(() => {
    cwdDir = makeTmpDir();
    homeDir = makeTmpDir();
    // Home dir uses a subdirectory like ~/.agent-core/
    fs.mkdirSync(path.join(homeDir, '.agent-core'), { recursive: true });
    resetConfig();
  });

  afterEach(() => {
    cleanDir(cwdDir);
    cleanDir(homeDir);
    resetConfig();
  });

  test('CWD config overrides home dir config', async () => {
    // Home dir: global defaults
    writeConfig(path.join(homeDir, '.agent-core'), 'config.json', {
      provider: 'timi',
      model: 'gpt-5.4-pro',
      logLevel: 'info',
    });

    // CWD: project-level overrides
    writeConfig(cwdDir, 'agent-core.json', {
      model: 'claude-opus-4-6',
    });

    const config = await loadConfig({ cwd: cwdDir, homeDir });
    // CWD wins for model
    expect(config.model).toBe('claude-opus-4-6');
    // Home dir value preserved for non-overlapping fields
    expect(config.provider).toBe('timi');
    expect(config.logLevel).toBe('info');
  });

  test('home dir config alone works when no CWD config', async () => {
    writeConfig(path.join(homeDir, '.agent-core'), 'config.json', {
      provider: 'venus',
      model: 'gpt-5.4',
    });

    const config = await loadConfig({ cwd: cwdDir, homeDir });
    expect(config.provider).toBe('venus');
    expect(config.model).toBe('gpt-5.4');
  });

  test('nested objects are deep-merged', async () => {
    writeConfig(path.join(homeDir, '.agent-core'), 'config.json', {
      tools: { approval: 'auto', exclude: ['shell_exec'] },
    });

    writeConfig(cwdDir, 'agent-core.json', {
      tools: { approval: 'always' },
    });

    const config = await loadConfig({ cwd: cwdDir, homeDir });
    // CWD overrides approval
    expect(config.tools?.approval).toBe('always');
    // Home dir exclude is preserved (deep merge)
    expect(config.tools?.exclude).toEqual(['shell_exec']);
  });
});

// ---------------------------------------------------------------------------
// AC-3.4: {env:VAR} substitution
// ---------------------------------------------------------------------------
describe('AC-3.4: {env:VAR} variable substitution', () => {
  let tmpDir: string;
  const TEST_KEY = '__AGENT_CORE_TEST_API_KEY__';
  const TEST_VALUE = 'sk-test-12345';

  beforeEach(() => {
    tmpDir = makeTmpDir();
    process.env[TEST_KEY] = TEST_VALUE;
    resetConfig();
  });

  afterEach(() => {
    delete process.env[TEST_KEY];
    cleanDir(tmpDir);
    resetConfig();
  });

  test('substituteEnvVars replaces {env:VAR} tokens', () => {
    const input = 'Bearer {env:__AGENT_CORE_TEST_API_KEY__}';
    expect(substituteEnvVars(input)).toBe(`Bearer ${TEST_VALUE}`);
  });

  test('unset env var is replaced with empty string', () => {
    const input = '{env:NONEXISTENT_VAR_12345}';
    expect(substituteEnvVars(input)).toBe('');
  });

  test('multiple tokens in one string', () => {
    process.env['__AGENT_CORE_TEST_B__'] = 'world';
    const input = '{env:__AGENT_CORE_TEST_API_KEY__}:{env:__AGENT_CORE_TEST_B__}';
    expect(substituteEnvVars(input)).toBe(`${TEST_VALUE}:world`);
    delete process.env['__AGENT_CORE_TEST_B__'];
  });

  test('config file with {env:} tokens are resolved at load time', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      providers: {
        venus: {
          apiKey: '{env:__AGENT_CORE_TEST_API_KEY__}',
          baseURL: 'http://example.com',
        },
      },
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    expect(config.providers?.venus?.apiKey).toBe(TEST_VALUE);
  });

  test('string without {env:} tokens is unchanged', () => {
    expect(substituteEnvVars('no tokens here')).toBe('no tokens here');
  });
});

// ---------------------------------------------------------------------------
// AC-3.5: AGENT_CORE_* env var overrides
// ---------------------------------------------------------------------------
describe('AC-3.5: Environment variable overrides', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
    resetConfig();
  });

  afterEach(() => {
    delete process.env.AGENT_CORE_MODEL;
    delete process.env.AGENT_CORE_PROVIDER;
    delete process.env.AGENT_CORE_APPROVAL;
    delete process.env.AGENT_CORE_LOG_LEVEL;
    cleanDir(tmpDir);
    resetConfig();
  });

  test('AGENT_CORE_MODEL overrides config file model', async () => {
    writeConfig(tmpDir, 'agent-core.json', { model: 'from-config' });
    process.env.AGENT_CORE_MODEL = 'from-env';

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    expect(config.model).toBe('from-env');
  });

  test('AGENT_CORE_PROVIDER overrides config file provider', async () => {
    writeConfig(tmpDir, 'agent-core.json', { provider: 'timi' });
    process.env.AGENT_CORE_PROVIDER = 'venus';

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    expect(config.provider).toBe('venus');
  });

  test('AGENT_CORE_APPROVAL overrides tools.approval', async () => {
    writeConfig(tmpDir, 'agent-core.json', { tools: { approval: 'auto' } });
    process.env.AGENT_CORE_APPROVAL = 'always';

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    expect(config.tools?.approval).toBe('always');
  });

  test('AGENT_CORE_LOG_LEVEL overrides logLevel', async () => {
    writeConfig(tmpDir, 'agent-core.json', { logLevel: 'info' });
    process.env.AGENT_CORE_LOG_LEVEL = 'debug';

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    expect(config.logLevel).toBe('debug');
  });
});

// ---------------------------------------------------------------------------
// AC-3.6: Runtime overrides take highest priority
// ---------------------------------------------------------------------------
describe('AC-3.6: Runtime overrides', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
    resetConfig();
  });

  afterEach(() => {
    delete process.env.AGENT_CORE_MODEL;
    cleanDir(tmpDir);
    resetConfig();
  });

  test('runtime overrides beat both config file and env var', async () => {
    writeConfig(tmpDir, 'agent-core.json', { model: 'from-config' });
    process.env.AGENT_CORE_MODEL = 'from-env';

    const config = await loadConfig({
      cwd: tmpDir,
      homeDir: tmpDir,
      overrides: { model: 'from-runtime' },
    });

    expect(config.model).toBe('from-runtime');
  });

  test('runtime overrides deep-merge with loaded config', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      model: 'from-config',
      tools: { approval: 'auto', exclude: ['shell_exec'] },
    });

    const config = await loadConfig({
      cwd: tmpDir,
      homeDir: tmpDir,
      overrides: { tools: { approval: 'never' } },
    });

    expect(config.tools?.approval).toBe('never');
    expect(config.tools?.exclude).toEqual(['shell_exec']);
  });
});

// ---------------------------------------------------------------------------
// AC-3.7: resolveConfig + getConfig singleton
// ---------------------------------------------------------------------------
describe('AC-3.7: resolveConfig and getConfig singleton', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
    resetConfig();
  });

  afterEach(() => {
    cleanDir(tmpDir);
    resetConfig();
  });

  test('resolveConfig initializes the singleton', async () => {
    writeConfig(tmpDir, 'agent-core.json', { model: 'test-model' });

    await resolveConfig({ cwd: tmpDir, homeDir: tmpDir });
    const config = getConfig();

    expect(config.model).toBe('test-model');
  });

  test('getConfig throws before resolveConfig is called', () => {
    expect(() => getConfig()).toThrow(/not loaded|not initialized/i);
  });

  test('resetConfig clears the singleton', async () => {
    writeConfig(tmpDir, 'agent-core.json', { model: 'test-model' });
    await resolveConfig({ cwd: tmpDir, homeDir: tmpDir });

    resetConfig();
    expect(() => getConfig()).toThrow(/not loaded|not initialized/i);
  });
});

// ---------------------------------------------------------------------------
// AC-3.8: Config used by client (provider resolution)
// ---------------------------------------------------------------------------
describe('AC-3.8: Config integration with client', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
    resetConfig();
  });

  afterEach(() => {
    cleanDir(tmpDir);
    resetConfig();
  });

  test('loadConfig provides provider settings for client consumption', async () => {
    const testApiKey = 'test-key-for-client';
    process.env['__TEST_CLIENT_KEY__'] = testApiKey;

    writeConfig(tmpDir, 'agent-core.json', {
      provider: 'venus',
      providers: {
        venus: {
          apiKey: '{env:__TEST_CLIENT_KEY__}',
          baseURL: 'http://localhost:9999',
          model: 'test-model',
        },
      },
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });

    expect(config.provider).toBe('venus');
    expect(config.providers?.venus?.apiKey).toBe(testApiKey);
    expect(config.providers?.venus?.baseURL).toBe('http://localhost:9999');
    expect(config.providers?.venus?.model).toBe('test-model');

    delete process.env['__TEST_CLIENT_KEY__'];
  });
});

// ---------------------------------------------------------------------------
// AC-3.9: MCP server schema validation (deferred wiring)
// ---------------------------------------------------------------------------
describe('AC-3.9: MCP server config schema', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
    resetConfig();
  });

  afterEach(() => {
    cleanDir(tmpDir);
    resetConfig();
  });

  test('valid mcpServers config passes schema', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      mcpServers: {
        myServer: {
          command: 'node',
          args: ['server.js'],
          env: { PORT: '3000' },
          timeout: 5000,
        },
      },
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    const myServer = config.mcpServers?.myServer as { command: string; args?: string[] } | undefined;
    expect(myServer?.command).toBe('node');
    expect(myServer?.args).toEqual(['server.js']);
  });

  test('invalid mcpServers config fails schema', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      mcpServers: {
        myServer: {
          // missing required 'command' field
          args: ['server.js'],
        },
      },
    });

    await expect(loadConfig({ cwd: tmpDir, homeDir: tmpDir }))
      .rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// Models in provider config schema validation
// ---------------------------------------------------------------------------
describe('Provider models config', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
    resetConfig();
  });

  afterEach(() => {
    cleanDir(tmpDir);
    resetConfig();
  });

  test('valid models config passes schema', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      provider: 'venus',
      providers: {
        venus: {
          apiKey: 'test-key',
          baseURL: 'http://localhost',
          model: 'gpt-5.4',
          displayLabel: 'Venus',
          models: {
            'gpt-5.4': { name: 'GPT-5.4', contextWindow: 128000 },
            'claude-opus-4-6': { name: 'Claude Opus 4.6', contextWindow: 200000 },
          },
        },
      },
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    expect(config.providers?.venus?.models).toBeDefined();
    expect(config.providers?.venus?.models?.['gpt-5.4']?.name).toBe('GPT-5.4');
    expect(config.providers?.venus?.models?.['gpt-5.4']?.contextWindow).toBe(128000);
    expect(config.providers?.venus?.models?.['claude-opus-4-6']?.contextWindow).toBe(200000);
  });

  test('models with only name (no contextWindow) passes schema', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      provider: 'timi',
      providers: {
        timi: {
          apiKey: 'test-key',
          models: {
            'some-model': { name: 'Some Model' },
          },
        },
      },
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    expect(config.providers?.timi?.models?.['some-model']?.name).toBe('Some Model');
    expect(config.providers?.timi?.models?.['some-model']?.contextWindow).toBeUndefined();
  });

  test('displayLabel is preserved in config', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      providers: {
        venus: {
          apiKey: 'test-key',
          displayLabel: 'My Venus',
        },
      },
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    expect(config.providers?.venus?.displayLabel).toBe('My Venus');
  });

  test('models with maxOutputTokens passes schema', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      providers: {
        venus: {
          apiKey: 'test-key',
          models: {
            'gpt-5.4': { name: 'GPT-5.4', contextWindow: 128000, maxOutputTokens: 16384 },
          },
        },
      },
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    expect(config.providers?.venus?.models?.['gpt-5.4']?.maxOutputTokens).toBe(16384);
  });

  test('invalid model config (missing name) fails schema', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      providers: {
        venus: {
          apiKey: 'test-key',
          models: {
            'gpt-5.4': { contextWindow: 128000 },
          },
        },
      },
    });

    await expect(loadConfig({ cwd: tmpDir, homeDir: tmpDir }))
      .rejects.toThrow();
  });

  test('provider without models still works', async () => {
    writeConfig(tmpDir, 'agent-core.json', {
      provider: 'timi',
      providers: {
        timi: {
          apiKey: 'test-key',
          baseURL: 'http://localhost',
        },
      },
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    expect(config.providers?.timi?.models).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Full priority chain test
// ---------------------------------------------------------------------------
describe('Full priority chain: defaults < home < CWD < env < runtime', () => {
  let cwdDir: string;
  let homeDir: string;

  beforeEach(() => {
    cwdDir = makeTmpDir();
    homeDir = makeTmpDir();
    fs.mkdirSync(path.join(homeDir, '.agent-core'), { recursive: true });
    resetConfig();
  });

  afterEach(() => {
    delete process.env.AGENT_CORE_MODEL;
    cleanDir(cwdDir);
    cleanDir(homeDir);
    resetConfig();
  });

  test('all five layers work in correct priority', async () => {
    // Layer 2: home dir
    writeConfig(path.join(homeDir, '.agent-core'), 'config.json', {
      model: 'from-home',
      provider: 'timi',
      logLevel: 'warn',
    });

    // Layer 3: CWD
    writeConfig(cwdDir, 'agent-core.json', {
      model: 'from-cwd',
      provider: 'venus',
    });

    // Layer 4: env var
    process.env.AGENT_CORE_MODEL = 'from-env';

    // Layer 5: runtime override
    const config = await loadConfig({
      cwd: cwdDir,
      homeDir,
      overrides: { provider: 'from-runtime' },
    });

    // model: env wins over CWD over home
    expect(config.model).toBe('from-env');
    // provider: runtime wins over CWD over home
    expect(config.provider).toBe('from-runtime');
    // logLevel: only in home, not overridden
    expect(config.logLevel).toBe('warn');
  });
});

// ---------------------------------------------------------------------------
// AC-71: Configuration Separation -- mcp.json loading (Feature 71)
// ---------------------------------------------------------------------------
describe('AC-71: mcp.json configuration separation', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
    resetConfig();
  });

  afterEach(() => {
    cleanDir(tmpDir);
    resetConfig();
  });

  test('AC-71.1: mcp.json mcpServers are loaded into config', async () => {
    // Write mcp.json with servers
    writeConfig(tmpDir, 'mcp.json', {
      mcpServers: {
        testServer: {
          command: 'node',
          args: ['server.js'],
        },
      },
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    const testServer = config.mcpServers?.testServer as { command: string; args?: string[] } | undefined;
    expect(testServer?.command).toBe('node');
    expect(testServer?.args).toEqual(['server.js']);
  });

  test('AC-71.2: mcp.json mcpServers override agent-core.json mcpServers', async () => {
    // agent-core.json has server with old config
    writeConfig(tmpDir, 'agent-core.json', {
      mcpServers: {
        myServer: {
          command: 'old-command',
          args: ['old-arg'],
        },
        otherServer: {
          command: 'keep-this',
        },
      },
    });

    // mcp.json overrides myServer
    writeConfig(tmpDir, 'mcp.json', {
      mcpServers: {
        myServer: {
          command: 'new-command',
          args: ['new-arg'],
        },
      },
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    const myServer = config.mcpServers?.myServer as { command: string; args?: string[] } | undefined;
    const otherServer = config.mcpServers?.otherServer as { command: string } | undefined;

    // mcp.json wins for myServer
    expect(myServer?.command).toBe('new-command');
    expect(myServer?.args).toEqual(['new-arg']);

    // otherServer from agent-core.json is preserved
    expect(otherServer?.command).toBe('keep-this');
  });

  test('AC-71.3: missing mcp.json is not an error', async () => {
    // Only agent-core.json, no mcp.json
    writeConfig(tmpDir, 'agent-core.json', {
      model: 'test-model',
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    expect(config.model).toBe('test-model');
    // No error thrown
  });

  test('AC-71.4: {env:VAR} substitution works in mcp.json', async () => {
    const testToken = 'mcp-test-token-12345';
    process.env['__MCP_TEST_TOKEN__'] = testToken;

    writeConfig(tmpDir, 'mcp.json', {
      mcpServers: {
        authServer: {
          url: 'https://api.example.com/mcp',
          transportType: 'streamable-http',
          headers: {
            Authorization: 'Bearer {env:__MCP_TEST_TOKEN__}',
          },
        },
      },
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    const authServer = config.mcpServers?.authServer as { url: string; headers?: Record<string, string> } | undefined;
    expect(authServer?.headers?.Authorization).toBe(`Bearer ${testToken}`);

    delete process.env['__MCP_TEST_TOKEN__'];
  });

  test('invalid mcp.json is ignored with warning (does not crash)', async () => {
    // Write mcp.json with invalid extra field (strict mode)
    writeConfig(tmpDir, 'mcp.json', {
      mcpServers: {
        testServer: { command: 'node' },
      },
      invalidField: 'should cause warning',
    });

    // Should not throw -- invalid mcp.json is ignored
    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    // mcpServers from invalid mcp.json should NOT be loaded
    expect(config.mcpServers).toBeUndefined();
  });

  test('mcp.json with only empty mcpServers is valid', async () => {
    writeConfig(tmpDir, 'mcp.json', {
      mcpServers: {},
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    // Empty mcpServers merged as empty object -- no crash
    expect(Object.keys(config.mcpServers || {})).toHaveLength(0);
  });

  test('providers in home config are loaded (Phase 2 verification)', async () => {
    // Home config has providers
    fs.mkdirSync(path.join(tmpDir, '.agent-core'), { recursive: true });
    writeConfig(path.join(tmpDir, '.agent-core'), 'config.json', {
      provider: 'venus',
      providers: {
        venus: {
          apiKey: 'home-key',
          baseURL: 'http://home.example.com',
        },
      },
    });

    // CWD config has no providers (slim format)
    writeConfig(tmpDir, 'agent-core.json', {
      model: 'test-model',
    });

    const config = await loadConfig({ cwd: tmpDir, homeDir: tmpDir });
    expect(config.provider).toBe('venus');
    expect(config.providers?.venus?.apiKey).toBe('home-key');
    expect(config.model).toBe('test-model');
  });
});

// ---------------------------------------------------------------------------
// AC-71: Home-level mcp.json (Layer 2.5) and full MCP priority chain
// ---------------------------------------------------------------------------
describe('AC-71: Home-level mcp.json and MCP priority chain', () => {
  let cwdDir: string;
  let homeDir: string;

  beforeEach(() => {
    cwdDir = makeTmpDir();
    homeDir = makeTmpDir();
    fs.mkdirSync(path.join(homeDir, '.agent-core'), { recursive: true });
    resetConfig();
  });

  afterEach(() => {
    cleanDir(cwdDir);
    cleanDir(homeDir);
    resetConfig();
  });

  test('home mcp.json servers are loaded (Layer 2.5)', async () => {
    writeConfig(path.join(homeDir, '.agent-core'), 'mcp.json', {
      mcpServers: {
        globalServer: {
          command: 'node',
          args: ['global-server.js'],
        },
      },
    });

    const config = await loadConfig({ cwd: cwdDir, homeDir });
    const globalServer = config.mcpServers?.globalServer as { command: string; args?: string[] } | undefined;
    expect(globalServer?.command).toBe('node');
    expect(globalServer?.args).toEqual(['global-server.js']);
  });

  test('CWD mcp.json overrides home mcp.json for same server name', async () => {
    // Home mcp.json: global default
    writeConfig(path.join(homeDir, '.agent-core'), 'mcp.json', {
      mcpServers: {
        sharedServer: {
          command: 'home-cmd',
          args: ['home-arg'],
        },
        homeOnly: {
          command: 'home-only-cmd',
        },
      },
    });

    // CWD mcp.json: project override
    writeConfig(cwdDir, 'mcp.json', {
      mcpServers: {
        sharedServer: {
          command: 'cwd-cmd',
          args: ['cwd-arg'],
        },
        cwdOnly: {
          command: 'cwd-only-cmd',
        },
      },
    });

    const config = await loadConfig({ cwd: cwdDir, homeDir });
    const shared = config.mcpServers?.sharedServer as { command: string; args?: string[] } | undefined;
    const homeOnly = config.mcpServers?.homeOnly as { command: string } | undefined;
    const cwdOnly = config.mcpServers?.cwdOnly as { command: string } | undefined;

    // CWD wins for sharedServer
    expect(shared?.command).toBe('cwd-cmd');
    expect(shared?.args).toEqual(['cwd-arg']);
    // homeOnly preserved
    expect(homeOnly?.command).toBe('home-only-cmd');
    // cwdOnly added
    expect(cwdOnly?.command).toBe('cwd-only-cmd');
  });

  test('full MCP priority: home config < home mcp.json < CWD config < CWD mcp.json', async () => {
    // Layer 2: home config.json has mcpServers
    writeConfig(path.join(homeDir, '.agent-core'), 'config.json', {
      mcpServers: {
        serverA: { command: 'from-home-config' },
        serverB: { command: 'from-home-config' },
        serverC: { command: 'from-home-config' },
        serverD: { command: 'from-home-config' },
      },
    });

    // Layer 2.5: home mcp.json overrides serverB
    writeConfig(path.join(homeDir, '.agent-core'), 'mcp.json', {
      mcpServers: {
        serverB: { command: 'from-home-mcp' },
        serverC: { command: 'from-home-mcp' },
        serverD: { command: 'from-home-mcp' },
      },
    });

    // Layer 3: CWD agent-core.json overrides serverC
    writeConfig(cwdDir, 'agent-core.json', {
      mcpServers: {
        serverC: { command: 'from-cwd-config' },
        serverD: { command: 'from-cwd-config' },
      },
    });

    // Layer 3.5: CWD mcp.json overrides serverD
    writeConfig(cwdDir, 'mcp.json', {
      mcpServers: {
        serverD: { command: 'from-cwd-mcp' },
      },
    });

    const config = await loadConfig({ cwd: cwdDir, homeDir });

    const sA = config.mcpServers?.serverA as { command: string } | undefined;
    const sB = config.mcpServers?.serverB as { command: string } | undefined;
    const sC = config.mcpServers?.serverC as { command: string } | undefined;
    const sD = config.mcpServers?.serverD as { command: string } | undefined;

    // serverA: only in home config -> from-home-config
    expect(sA?.command).toBe('from-home-config');
    // serverB: home mcp.json wins over home config
    expect(sB?.command).toBe('from-home-mcp');
    // serverC: CWD config wins over home mcp.json
    expect(sC?.command).toBe('from-cwd-config');
    // serverD: CWD mcp.json wins over everything
    expect(sD?.command).toBe('from-cwd-mcp');
  });

  test('invalid home mcp.json is ignored without crash', async () => {
    writeConfig(path.join(homeDir, '.agent-core'), 'mcp.json', {
      mcpServers: { testServer: { command: 'node' } },
      badField: 'should fail strict',
    });

    // Should not throw
    const config = await loadConfig({ cwd: cwdDir, homeDir });
    // Invalid home mcp.json ignored -- no servers loaded from it
    expect(config.mcpServers).toBeUndefined();
  });

  test('missing home mcp.json is not an error', async () => {
    // No mcp.json in home dir, only config.json
    writeConfig(path.join(homeDir, '.agent-core'), 'config.json', {
      model: 'test-model',
    });

    const config = await loadConfig({ cwd: cwdDir, homeDir });
    expect(config.model).toBe('test-model');
    // No error thrown
  });

  test('{env:VAR} substitution works in home mcp.json', async () => {
    const token = 'home-mcp-token-99';
    process.env['__HOME_MCP_TOKEN__'] = token;

    writeConfig(path.join(homeDir, '.agent-core'), 'mcp.json', {
      mcpServers: {
        authServer: {
          url: 'https://api.example.com/mcp',
          transportType: 'streamable-http',
          headers: {
            Authorization: 'Bearer {env:__HOME_MCP_TOKEN__}',
          },
        },
      },
    });

    const config = await loadConfig({ cwd: cwdDir, homeDir });
    const authServer = config.mcpServers?.authServer as { headers?: Record<string, string> } | undefined;
    expect(authServer?.headers?.Authorization).toBe(`Bearer ${token}`);

    delete process.env['__HOME_MCP_TOKEN__'];
  });
});
