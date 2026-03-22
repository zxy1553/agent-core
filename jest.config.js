// Load environment variables from .env file
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

/** @type {import('@jest/types').Config.InitialOptions} */
const sharedConfig = {
  testEnvironment: 'node',
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  transform: {
    '^.+\\.tsx?$': ['@swc/jest', {
      jsc: {
        parser: {
          syntax: 'typescript',
          decorators: true,
        },
        target: 'es2022',
      },
    }],
  },
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
};

module.exports = {
  ...sharedConfig,
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.test.ts'],
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.d.ts',
    '!src/__tests__/**',
  ],
  // Increase timeout for integration tests
  testTimeout: 30000,

  // Jest projects for selective test execution
  projects: [
    {
      ...sharedConfig,
      displayName: 'unit',
      roots: ['<rootDir>/src'],
      testMatch: ['**/__tests__/**/*.test.ts'],
      testPathIgnorePatterns: ['/node_modules/', 'integration\\.test\\.ts$', '__tests__/e2e/'],
      testTimeout: 15000,
    },
    {
      ...sharedConfig,
      displayName: 'integration',
      roots: ['<rootDir>/src'],
      testMatch: ['**/__tests__/integration.test.ts'],
      testTimeout: 60000,
    },
    {
      ...sharedConfig,
      displayName: 'e2e',
      roots: ['<rootDir>/src'],
      testMatch: ['**/__tests__/e2e/**/*.test.ts'],
      testTimeout: 120000,
    },
  ],
};
