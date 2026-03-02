import {
  initializeClient,
  getClient,
  isClientInitialized,
  cleanupClient,
  DEFAULT_MODEL,
  API_TIMEOUT,
} from '../client';

describe('client', () => {
  beforeEach(() => {
    // Clean up before each test
    cleanupClient();
  });

  afterEach(() => {
    // Clean up after each test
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

    it('should throw error when getClient called before initialization', () => {
      expect(() => getClient()).toThrow('OpenAI client not initialized');
    });

    it('should return client after initialization', () => {
      initializeClient({
        apiKey: 'test-key',
        baseURL: 'https://api.test.com/v1',
      });

      const client = getClient();
      expect(client).toBeDefined();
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
