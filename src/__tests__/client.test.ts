import {
  initializeClient,
  getProvider,
  isClientInitialized,
  cleanupClient,
  DEFAULT_MODEL,
  API_TIMEOUT,
} from '../client';

describe('client', () => {
  beforeEach(() => {
    cleanupClient();
  });

  afterEach(() => {
    cleanupClient();
  });

  describe('initializeClient', () => {
    it('should initialize client with config', () => {
      initializeClient({
        apiKey: 'test-key',
        baseURL: 'https://api.test.com/v1',
      });

      expect(isClientInitialized()).toBe(true);
    });

    it('should throw error when getProvider called before initialization', () => {
      expect(() => getProvider()).toThrow('LLM provider not initialized');
    });

    it('should return provider after initialization', () => {
      initializeClient({
        apiKey: 'test-key',
        baseURL: 'https://api.test.com/v1',
      });

      const provider = getProvider();
      expect(provider).toBeDefined();
    });
  });

  describe('isClientInitialized', () => {
    it('should return false before initialization', () => {
      expect(isClientInitialized()).toBe(false);
    });

    it('should return true after initialization', () => {
      initializeClient({
        apiKey: 'test-key',
        baseURL: 'https://api.test.com/v1',
      });

      expect(isClientInitialized()).toBe(true);
    });
  });

  describe('cleanupClient', () => {
    it('should cleanup client instance', () => {
      initializeClient({
        apiKey: 'test-key',
        baseURL: 'https://api.test.com/v1',
      });

      expect(isClientInitialized()).toBe(true);

      cleanupClient();

      expect(isClientInitialized()).toBe(false);
    });
  });

  describe('constants', () => {
    it('should have correct DEFAULT_MODEL', () => {
      expect(DEFAULT_MODEL).toBe('gpt-5.2-codex');
    });

    it('should have correct API_TIMEOUT', () => {
      expect(API_TIMEOUT).toBe(300000);
    });
  });
});
