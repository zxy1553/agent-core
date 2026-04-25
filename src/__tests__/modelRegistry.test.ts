/**
 * Tests for modelRegistry.ts -- provider-agnostic model metadata.
 *
 * Validates that the model registry can be queried without initializing
 * any LLM provider (the key separation constraint).
 */

import {
  DEFAULT_MODEL,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_PROVIDER,
  BUILTIN_MODEL_REGISTRY,
  BUILTIN_MODEL_CAPABILITIES,
  getModelContextWindow,
  getModelEntry,
  getModelCapabilities,
  getResolvedModels,
  formatModelDisplay,
  getModelDisplayList,
  getConfigModelEntry,
  getBuiltinModelEntry,
  findBestMatch,
  getModelPricing,
  updateModelRegistryConfig,
  resetModelRegistryConfig,
  getAllProviderNames,
  getProviderDisplayLabel,
} from '../modelRegistry';
import type { ModelEntry } from '../modelRegistry';
import type { AgentCoreConfig } from '../config';

// Suppress logger output during tests
jest.mock('../logger', () => ({
  getLogger: () => ({
    child: () => ({
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

// Mock models-dev so tests are self-contained
jest.mock('../models-dev', () => ({
  getModelsDevContextWindow: jest.fn().mockReturnValue(undefined),
  getModelsDevModel: jest.fn().mockReturnValue(undefined),
  getModelsDevPricing: jest.fn().mockReturnValue(undefined),
}));

afterEach(() => {
  resetModelRegistryConfig();
});

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

describe('constants', () => {
  it('DEFAULT_MODEL is gpt-5.4-pro', () => {
    expect(DEFAULT_MODEL).toBe('gpt-5.4-pro');
  });

  it('DEFAULT_CONTEXT_WINDOW is 128_000', () => {
    expect(DEFAULT_CONTEXT_WINDOW).toBe(128_000);
  });

  it('DEFAULT_PROVIDER is timi', () => {
    expect(DEFAULT_PROVIDER).toBe('timi');
  });
});

// ---------------------------------------------------------------------------
// getModelContextWindow
// ---------------------------------------------------------------------------

describe('getModelContextWindow', () => {
  it('returns context window for a known model', () => {
    expect(getModelContextWindow('claude-opus-4-6')).toBe(200_000);
  });

  it('returns DEFAULT_CONTEXT_WINDOW for an unknown model', () => {
    expect(getModelContextWindow('totally-unknown-model-xyz')).toBe(DEFAULT_CONTEXT_WINDOW);
  });

  it('supports prefix matching', () => {
    // "gpt-5.4-pro-20260301" should match "gpt-5.4-pro" (128_000)
    expect(getModelContextWindow('gpt-5.4-pro-20260301')).toBe(128_000);
  });
});

// ---------------------------------------------------------------------------
// getModelEntry
// ---------------------------------------------------------------------------

describe('getModelEntry', () => {
  it('returns entry for a known model', () => {
    const entry = getModelEntry('gpt-5.4-pro');
    expect(entry).toBeDefined();
    expect(entry!.model).toBe('gpt-5.4-pro');
    expect(entry!.displayName).toBe('GPT-5.4 Pro');
    expect(entry!.contextWindow).toBe(128_000);
  });

  it('returns undefined for an unknown model', () => {
    expect(getModelEntry('totally-unknown-model-xyz')).toBeUndefined();
  });

  it('supports prefix matching', () => {
    const entry = getModelEntry('claude-opus-4-6-20260301');
    expect(entry).toBeDefined();
    expect(entry!.model).toBe('claude-opus-4-6');
  });
});

// ---------------------------------------------------------------------------
// getModelCapabilities
// ---------------------------------------------------------------------------

describe('getModelCapabilities', () => {
  it('returns capabilities for a known model', () => {
    const caps = getModelCapabilities('claude-opus-4-6');
    expect(caps.id).toBe('claude-opus-4-6');
    expect(caps.input.pdf).toBe(true);
    expect(caps.input.audio).toBe(false);
  });

  it('returns default capabilities for an unknown model', () => {
    const caps = getModelCapabilities('totally-unknown-model-xyz');
    expect(caps.id).toBe('totally-unknown-model-xyz');
    expect(caps.input.text).toBe(true);
    expect(caps.input.image).toBe(true);
    expect(caps.input.audio).toBe(false);
    expect(caps.input.pdf).toBe(false);
  });

  it('supports prefix matching', () => {
    const caps = getModelCapabilities('gemini-3.1-pro-preview-20260401');
    expect(caps.id).toBe('gemini-3.1-pro-preview');
    expect(caps.input.video).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// getResolvedModels
// ---------------------------------------------------------------------------

describe('getResolvedModels', () => {
  it('returns models for a known provider', () => {
    const models = getResolvedModels('timi');
    expect(models.length).toBeGreaterThan(0);
    const slugs = models.map((m) => m.model);
    expect(slugs).toContain('gpt-5.4-pro');
  });

  it('returns empty array for an unknown provider', () => {
    const models = getResolvedModels('unknown-provider-xyz');
    expect(models).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// formatModelDisplay
// ---------------------------------------------------------------------------

describe('formatModelDisplay', () => {
  it('formats known provider with display label', () => {
    expect(formatModelDisplay('gpt-5.4-pro', 'timi')).toBe('gpt-5.4-pro(Timi)');
  });

  it('uses provider name as-is for unknown provider', () => {
    expect(formatModelDisplay('some-model', 'custom-provider')).toBe('some-model(custom-provider)');
  });
});

// ---------------------------------------------------------------------------
// getModelDisplayList
// ---------------------------------------------------------------------------

describe('getModelDisplayList', () => {
  it('returns non-empty entries for built-in providers', () => {
    const list = getModelDisplayList();
    expect(list.length).toBeGreaterThan(0);
    // Every entry should have the expected shape
    for (const entry of list) {
      expect(entry.provider).toBeTruthy();
      expect(entry.model).toBeTruthy();
      expect(entry.display).toContain('(');
    }
  });
});

// ---------------------------------------------------------------------------
// config override
// ---------------------------------------------------------------------------

describe('config override', () => {
  it('config models take priority over built-in registry', () => {
    const config: AgentCoreConfig = {
      providers: {
        timi: {
          models: {
            'custom-model-1': {
              name: 'Custom Model 1',
              contextWindow: 999_999,
            },
          },
        },
      },
    };
    updateModelRegistryConfig(config);

    // getResolvedModels should return config models, not built-in
    const models = getResolvedModels('timi');
    expect(models.length).toBe(1);
    expect(models[0].model).toBe('custom-model-1');
    expect(models[0].contextWindow).toBe(999_999);

    // getModelContextWindow should find it via config
    expect(getModelContextWindow('custom-model-1')).toBe(999_999);
  });
});

// ---------------------------------------------------------------------------
// findBestMatch
// ---------------------------------------------------------------------------

describe('findBestMatch', () => {
  const entries: ModelEntry[] = [
    { model: 'gpt-5.4', displayName: 'GPT-5.4', contextWindow: 128_000 },
    { model: 'gpt-5.4-pro', displayName: 'GPT-5.4 Pro', contextWindow: 128_000 },
  ];

  it('prefers exact match over prefix', () => {
    const result = findBestMatch(entries, 'gpt-5.4');
    expect(result).toBeDefined();
    expect(result!.model).toBe('gpt-5.4');
  });

  it('returns longest prefix match', () => {
    const result = findBestMatch(entries, 'gpt-5.4-pro-20260301');
    expect(result).toBeDefined();
    expect(result!.model).toBe('gpt-5.4-pro');
  });

  it('returns undefined when no match', () => {
    const result = findBestMatch(entries, 'totally-unknown');
    expect(result).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// getModelPricing
// ---------------------------------------------------------------------------

describe('getModelPricing', () => {
  it('returns pricing for a known built-in model', () => {
    const pricing = getModelPricing('claude-opus-4-6');
    expect(pricing).toBeDefined();
    expect(pricing!.input).toBeGreaterThan(0);
    expect(pricing!.output).toBeGreaterThan(0);
  });

  it('returns pricing via prefix match', () => {
    // 'claude-opus-4-6' should match 'claude-opus-4' prefix
    const pricing = getModelPricing('claude-opus-4-6-20260401');
    expect(pricing).toBeDefined();
    expect(pricing!.input).toBe(15.0);
  });

  it('returns pricing for GPT models', () => {
    const pricing = getModelPricing('gpt-5.4-pro');
    expect(pricing).toBeDefined();
    expect(pricing!.input).toBeGreaterThan(0);
    expect(pricing!.output).toBeGreaterThan(0);
  });

  it('returns undefined for completely unknown model', () => {
    const pricing = getModelPricing('totally-unknown-model-xyz');
    expect(pricing).toBeUndefined();
  });

  it('pricing has correct structure', () => {
    const pricing = getModelPricing('claude-opus-4-6');
    expect(pricing).toBeDefined();
    expect(typeof pricing!.input).toBe('number');
    expect(typeof pricing!.output).toBe('number');
    // Cache pricing is optional
    if (pricing!.cacheRead !== undefined) {
      expect(typeof pricing!.cacheRead).toBe('number');
    }
  });
});
