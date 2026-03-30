/**
 * Bootstrap module tests.
 *
 * Tests the deterministic initialization pipeline defined in src/bootstrap.ts.
 * All external dependencies (config, client, logger, agent, tools, session)
 * are mocked so tests run in isolation without real API keys or file I/O.
 */

// ---------------------------------------------------------------------------
// Mock declarations (must be before imports)
// ---------------------------------------------------------------------------

jest.mock('../logger', () => {
  const mockLogger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn().mockReturnThis(),
    enableBuffer: jest.fn(),
    reconfigure: jest.fn(),
  };
  return {
    configureLogger: jest.fn().mockReturnValue(mockLogger),
    getLogger: jest.fn().mockReturnValue(mockLogger),
  };
});

jest.mock('../config', () => ({
  resolveConfig: jest.fn().mockResolvedValue({}),
  resetConfig: jest.fn(),
}));

jest.mock('../client', () => ({
  ensureClientInitialized: jest.fn(),
  getProviderConfig: jest.fn().mockReturnValue({ model: 'test-model' }),
  getActiveModelDisplay: jest.fn().mockReturnValue('test-model(TestProvider)'),
  cleanupClient: jest.fn(),
  resetCachedConfig: jest.fn(),
}));

jest.mock('../agent', () => {
  const frozenAgent = Object.freeze({
    name: 'AgentCore',
    instructions: 'test',
    model: 'test-model',
    tools: [],
  });
  return {
    createAgent: jest.fn().mockReturnValue(frozenAgent),
    unregisterAgent: jest.fn(),
    clearAgents: jest.fn(),
  };
});

jest.mock('../tools', () => ({
  allTools: [{ name: 'mock_tool_1' }, { name: 'mock_tool_2' }],
}));

jest.mock('../session', () => {
  const mockSession = {
    id: 'session_mock_1',
    model: 'test-model',
    messageCount: 5,
    turnCount: 2,
  };
  return {
    ConversationSession: Object.assign(
      jest.fn().mockImplementation((config?: Record<string, unknown>) => ({
        id: 'session_new_1',
        config: config ?? {},
        messageCount: 0,
      })),
      {
        loadFromDisk: jest.fn().mockResolvedValue(mockSession),
        listSessions: jest.fn().mockResolvedValue([
          { id: 'session_recent_1', updatedAt: 2000 },
          { id: 'session_older_1', updatedAt: 1000 },
        ]),
      },
    ),
  };
});

// ---------------------------------------------------------------------------
// Imports (after mocks)
// ---------------------------------------------------------------------------

import {
  bootstrap,
  DEFAULT_AGENT_NAME,
  DEFAULT_INSTRUCTIONS,
  createSession,
  resumeSession,
  resumeLastSession,
} from '../bootstrap';
import type { BootstrapOptions, BootstrapResult } from '../bootstrap';
import { configureLogger } from '../logger';
import { resolveConfig } from '../config';
import {
  ensureClientInitialized,
  getProviderConfig,
  getActiveModelDisplay,
} from '../client';
import { createAgent, unregisterAgent } from '../agent';
import { allTools } from '../tools';
import { ConversationSession } from '../session';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const mockedConfigureLogger = configureLogger as jest.MockedFunction<typeof configureLogger>;
const mockedResolveConfig = resolveConfig as jest.MockedFunction<typeof resolveConfig>;
const mockedEnsureClientInitialized = ensureClientInitialized as jest.MockedFunction<typeof ensureClientInitialized>;
const mockedGetProviderConfig = getProviderConfig as jest.MockedFunction<typeof getProviderConfig>;
const mockedGetActiveModelDisplay = getActiveModelDisplay as jest.MockedFunction<typeof getActiveModelDisplay>;
const mockedCreateAgent = createAgent as jest.MockedFunction<typeof createAgent>;
const mockedUnregisterAgent = unregisterAgent as jest.MockedFunction<typeof unregisterAgent>;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('bootstrap', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    // Reset default mock return values
    mockedResolveConfig.mockResolvedValue({});
    mockedGetProviderConfig.mockReturnValue({
      model: 'test-model',
      apiKey: 'key',
      baseURL: '',
      timeout: 300000,
      defaultHeaders: {},
    } as never);
    mockedGetActiveModelDisplay.mockReturnValue('test-model(TestProvider)');
    mockedCreateAgent.mockReturnValue(Object.freeze({
      name: 'AgentCore',
      instructions: DEFAULT_INSTRUCTIONS,
      model: 'test-model',
      tools: [],
    }));
  });

  // =========================================================================
  // Constants
  // =========================================================================

  describe('DEFAULT_AGENT_NAME', () => {
    it('should be "AgentCore"', () => {
      expect(DEFAULT_AGENT_NAME).toBe('AgentCore');
    });
  });

  describe('DEFAULT_INSTRUCTIONS', () => {
    it('AC-65.10: should be a non-empty string', () => {
      expect(typeof DEFAULT_INSTRUCTIONS).toBe('string');
      expect(DEFAULT_INSTRUCTIONS.length).toBeGreaterThan(100);
    });

    it('AC-65.10: should mention key tools', () => {
      expect(DEFAULT_INSTRUCTIONS).toContain('read_file');
      expect(DEFAULT_INSTRUCTIONS).toContain('write_file');
      expect(DEFAULT_INSTRUCTIONS).toContain('execute_command');
      expect(DEFAULT_INSTRUCTIONS).toContain('grep_search');
      expect(DEFAULT_INSTRUCTIONS).toContain('apply_patch');
      expect(DEFAULT_INSTRUCTIONS).toContain('web_fetch');
      expect(DEFAULT_INSTRUCTIONS).toContain('save_memory');
    });
  });

  // =========================================================================
  // bootstrap() -- initialization order
  // =========================================================================

  describe('bootstrap()', () => {
    it('AC-65.2: should return config, agent, and modelDisplay', async () => {
      const result = await bootstrap();
      expect(result).toHaveProperty('config');
      expect(result).toHaveProperty('agent');
      expect(result).toHaveProperty('modelDisplay');
    });

    it('should configure logger before resolving config (step 1 before step 3)', async () => {
      const callOrder: string[] = [];
      mockedConfigureLogger.mockImplementation((..._args: never[]) => {
        callOrder.push('configureLogger');
        return { enableBuffer: jest.fn(), reconfigure: jest.fn() } as never;
      });
      mockedResolveConfig.mockImplementation(async () => {
        callOrder.push('resolveConfig');
        return {};
      });

      await bootstrap();

      const loggerIdx = callOrder.indexOf('configureLogger');
      const configIdx = callOrder.indexOf('resolveConfig');
      expect(loggerIdx).toBeLessThan(configIdx);
    });

    it('should call resolveConfig before ensureClientInitialized (step 3 before step 5)', async () => {
      const callOrder: string[] = [];
      mockedResolveConfig.mockImplementation(async () => {
        callOrder.push('resolveConfig');
        return {};
      });
      mockedEnsureClientInitialized.mockImplementation((..._args: never[]) => {
        callOrder.push('ensureClientInitialized');
      });

      await bootstrap();

      const configIdx = callOrder.indexOf('resolveConfig');
      const clientIdx = callOrder.indexOf('ensureClientInitialized');
      expect(configIdx).toBeLessThan(clientIdx);
    });

    it('should call ensureClientInitialized with the resolved config', async () => {
      const mockConfig = { provider: 'timi', model: 'gpt-5.4-pro' };
      mockedResolveConfig.mockResolvedValue(mockConfig);

      await bootstrap();

      expect(mockedEnsureClientInitialized).toHaveBeenCalledWith(mockConfig);
    });

    it('AC-65.2: should create agent with allTools', async () => {
      await bootstrap();

      expect(mockedCreateAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          tools: allTools,
        }),
      );
    });

    it('should create agent with DEFAULT_INSTRUCTIONS by default', async () => {
      await bootstrap();

      expect(mockedCreateAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          instructions: DEFAULT_INSTRUCTIONS,
          name: DEFAULT_AGENT_NAME,
        }),
      );
    });

    it('should unregister agent before creating to avoid stale cache', async () => {
      const callOrder: string[] = [];
      mockedUnregisterAgent.mockImplementation(() => {
        callOrder.push('unregisterAgent');
      });
      mockedCreateAgent.mockImplementation((..._args: never[]) => {
        callOrder.push('createAgent');
        return Object.freeze({ name: 'AgentCore', instructions: '', model: '', tools: [] });
      });

      await bootstrap();

      const unregIdx = callOrder.indexOf('unregisterAgent');
      const createIdx = callOrder.indexOf('createAgent');
      expect(unregIdx).toBeLessThan(createIdx);
    });

    it('should return the model display string', async () => {
      mockedGetActiveModelDisplay.mockReturnValue('gpt-5.4-pro(Timi)');

      const result = await bootstrap();

      expect(result.modelDisplay).toBe('gpt-5.4-pro(Timi)');
    });

    it('AC-65.8: should reconfigure logger with config.logLevel (step 4)', async () => {
      mockedResolveConfig.mockResolvedValue({ logLevel: 'debug' });

      await bootstrap();

      // configureLogger called once (initial), then reconfigure called with final level
      expect(mockedConfigureLogger).toHaveBeenCalledTimes(1);
      // The mock logger returned by configureLogger should have reconfigure called
      const mockLogger = mockedConfigureLogger.mock.results[0].value;
      expect(mockLogger.reconfigure).toHaveBeenCalledWith(
        expect.objectContaining({ level: 'debug' }),
      );
    });

    it('should reconfigure logger with default level if config.logLevel is not set', async () => {
      mockedResolveConfig.mockResolvedValue({});

      await bootstrap();

      // configureLogger called once, reconfigure still called (with default level)
      expect(mockedConfigureLogger).toHaveBeenCalledTimes(1);
      const mockLogger = mockedConfigureLogger.mock.results[0].value;
      expect(mockLogger.reconfigure).toHaveBeenCalledTimes(1);
    });
  });

  // =========================================================================
  // bootstrap() -- options
  // =========================================================================

  describe('bootstrap() options', () => {
    it('should pass cwd to resolveConfig', async () => {
      await bootstrap({ cwd: '/custom/path' });
      expect(mockedResolveConfig).toHaveBeenCalledWith({ cwd: '/custom/path' });
    });

    it('should use custom agentName', async () => {
      await bootstrap({ agentName: 'CustomAgent' });
      expect(mockedCreateAgent).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'CustomAgent' }),
      );
    });

    it('should use custom instructions', async () => {
      const customInstructions = 'You are a custom assistant.';
      await bootstrap({ instructions: customInstructions });
      expect(mockedCreateAgent).toHaveBeenCalledWith(
        expect.objectContaining({ instructions: customInstructions }),
      );
    });

    it('should use initialConsoleLevel for logger', async () => {
      await bootstrap({ initialConsoleLevel: 'debug' });
      expect(mockedConfigureLogger).toHaveBeenCalledWith(
        expect.objectContaining({ consoleLevel: 'debug' }),
      );
    });

    it('AC-65.7: should skip dotenv when dotenvPath is false', async () => {
      await bootstrap({ dotenvPath: false });
      expect(mockedResolveConfig).toHaveBeenCalled();
    });

    it('AC-65.9: should not crash when dotenv is unavailable', async () => {
      // Default dotenvPath tries to load .env -- should gracefully continue
      await bootstrap();
      expect(mockedResolveConfig).toHaveBeenCalled();
    });
  });

  // =========================================================================
  // createSession()
  // =========================================================================

  describe('createSession()', () => {
    it('AC-65.11: should return a new ConversationSession', () => {
      const session = createSession();
      expect(session).toBeDefined();
      expect(ConversationSession).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'test-model' }),
      );
    });

    it('should use the active provider model', () => {
      mockedGetProviderConfig.mockReturnValue({
        model: 'custom-model-42',
        apiKey: 'key',
        baseURL: '',
        timeout: 300000,
        defaultHeaders: {},
      } as never);

      createSession();

      expect(ConversationSession).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'custom-model-42' }),
      );
    });
  });

  // =========================================================================
  // resumeSession()
  // =========================================================================

  describe('resumeSession()', () => {
    it('AC-65.11: should return a session when found', async () => {
      const session = await resumeSession('session_mock_1');
      expect(session).not.toBeNull();
      expect(ConversationSession.loadFromDisk).toHaveBeenCalledWith('session_mock_1');
    });

    it('should return null when session not found', async () => {
      (ConversationSession.loadFromDisk as jest.Mock).mockRejectedValueOnce(
        new Error('Session not found'),
      );
      const session = await resumeSession('nonexistent');
      expect(session).toBeNull();
    });
  });

  // =========================================================================
  // resumeLastSession()
  // =========================================================================

  describe('resumeLastSession()', () => {
    it('AC-65.11: should load the most recent session', async () => {
      const session = await resumeLastSession();
      expect(session).not.toBeNull();
      expect(ConversationSession.listSessions).toHaveBeenCalled();
      expect(ConversationSession.loadFromDisk).toHaveBeenCalledWith('session_recent_1');
    });

    it('should return null when no sessions exist', async () => {
      (ConversationSession.listSessions as jest.Mock).mockResolvedValueOnce([]);
      const session = await resumeLastSession();
      expect(session).toBeNull();
    });

    it('should return null when listSessions throws', async () => {
      (ConversationSession.listSessions as jest.Mock).mockRejectedValueOnce(
        new Error('disk error'),
      );
      const session = await resumeLastSession();
      expect(session).toBeNull();
    });

    it('should return null when loadFromDisk throws for the most recent', async () => {
      (ConversationSession.loadFromDisk as jest.Mock).mockRejectedValueOnce(
        new Error('corrupted'),
      );
      const session = await resumeLastSession();
      expect(session).toBeNull();
    });
  });

  // =========================================================================
  // Type exports
  // =========================================================================

  describe('type exports', () => {
    it('AC-65.13: should export BootstrapOptions and BootstrapResult types', () => {
      const opts: BootstrapOptions = { dotenvPath: false };
      const result: BootstrapResult = {
        config: {},
        agent: { name: 'x', instructions: 'x', model: 'x', tools: [] },
        modelDisplay: null,
      };
      expect(opts).toBeDefined();
      expect(result).toBeDefined();
    });
  });
});
