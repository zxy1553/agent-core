# Feature 80: Provider Runtime and Model Registry Separation -- Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split the current `src/client.ts` (864 lines) into a provider runtime boundary and a dedicated model registry that can be queried without provider initialization.

**Architecture:** Extract model metadata (ModelEntry, context windows, capabilities, model display) into `src/modelRegistry.ts`. Keep provider lifecycle (init, getProvider, switchProvider, cleanup) in `src/client.ts`. Client.ts re-exports modelRegistry symbols for backward compatibility (AC-80.7, AC-80.11). No caller changes needed initially.

**Tech Stack:** TypeScript strict mode, Jest for tests.

**Spec:** `docs/specs/80.md`

---

## Context

`src/client.ts` (864 lines) currently mixes:
- **Provider lifecycle** (~200 lines): `initializeClient()`, `getProvider()`, `switchProvider()`, `cleanupClient()`, `ensureClientInitialized()`, module-level state (providerInstance, isInitialized, storedConfig, activeProviderName)
- **Model registry** (~250 lines): `BUILTIN_MODEL_REGISTRY`, `getModelContextWindow()`, `getModelEntry()`, `getResolvedModels()`, `findBestMatch()`, lookup helpers
- **Model capabilities** (~100 lines): `BUILTIN_MODEL_CAPABILITIES`, `getModelCapabilities()`, `DEFAULT_MODEL_CAPABILITIES`
- **Model display** (~70 lines): `formatModelDisplay()`, `getActiveModelDisplay()`, `getModelDisplayList()`, `ModelDisplayEntry`
- **Provider discovery** (~80 lines): `getAvailableProviders()`, `getProviderEnvConfig()`, `getAllProviderEnvConfigs()`, `getProviderStatus()`
- **Config** (~30 lines): `updateCachedConfig()`, `resetCachedConfig()`, cached config state

Callers:
- `runner.ts` → `getProvider`, `ensureClientInitialized`, `getModelContextWindow`
- `requestPreparation.ts` → `getModelCapabilities`
- `bootstrap.ts` → `ensureClientInitialized`, `getProviderConfig`, `getActiveModelDisplay`
- `agent.ts` → `DEFAULT_MODEL`
- `chat.ts` → `getActiveModelDisplay`
- `index.ts` → re-exports everything

---

## File Structure

| File | Action | Responsibility |
|------|--------|---------------|
| `src/modelRegistry.ts` | **Create** | Model metadata, context windows, capabilities, display helpers. No provider dependency. (AC-80.1, AC-80.2, AC-80.3) |
| `src/__tests__/modelRegistry.test.ts` | **Create** | ~20 tests for registry (AC-80.8) |
| `src/client.ts` | Modify | Keep provider lifecycle, import from modelRegistry, re-export for backward compat (AC-80.7, AC-80.11) |
| `src/index.ts` | Modify | Update exports |

---

### Task 1: Create Model Registry with Metadata and Lookups (AC-80.2, AC-80.8)

Extract all model metadata types, constants, and lookup functions into a standalone module.

**Files:**
- Create: `src/modelRegistry.ts`
- Create: `src/__tests__/modelRegistry.test.ts`

- [ ] **Step 1: Write failing tests for model registry**

```typescript
// src/__tests__/modelRegistry.test.ts
import {
  getModelContextWindow,
  getModelEntry,
  getModelCapabilities,
  formatModelDisplay,
  getModelDisplayList,
  getResolvedModels,
  findBestMatch,
  updateModelRegistryConfig,
  resetModelRegistryConfig,
  DEFAULT_MODEL,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_PROVIDER,
  BUILTIN_MODEL_CAPABILITIES,
  type ModelEntry,
} from '../modelRegistry';

describe('ModelRegistry', () => {
  beforeEach(() => {
    resetModelRegistryConfig();
  });

  describe('getModelContextWindow', () => {
    test('returns context window for known built-in model', () => {
      const window = getModelContextWindow('gpt-5.4-pro');
      expect(window).toBe(128_000);
    });

    test('returns context window for known venus model', () => {
      const window = getModelContextWindow('claude-opus-4-6');
      expect(window).toBe(200_000);
    });

    test('returns DEFAULT_CONTEXT_WINDOW for unknown model', () => {
      const window = getModelContextWindow('unknown-model-xyz');
      expect(window).toBe(DEFAULT_CONTEXT_WINDOW);
    });

    test('supports prefix matching', () => {
      const window = getModelContextWindow('gpt-5.4-pro-20260301');
      expect(window).toBe(128_000);
    });
  });

  describe('getModelEntry', () => {
    test('returns entry for known model', () => {
      const entry = getModelEntry('gpt-5.4-pro');
      expect(entry).toBeDefined();
      expect(entry!.model).toBe('gpt-5.4-pro');
      expect(entry!.displayName).toBe('GPT-5.4 Pro');
    });

    test('returns undefined for unknown model', () => {
      const entry = getModelEntry('completely-unknown');
      expect(entry).toBeUndefined();
    });

    test('supports prefix matching', () => {
      const entry = getModelEntry('claude-opus-4-6-custom');
      expect(entry).toBeDefined();
      expect(entry!.model).toBe('claude-opus-4-6');
    });
  });

  describe('getModelCapabilities', () => {
    test('returns capabilities for known model', () => {
      const caps = getModelCapabilities('claude-opus-4-6');
      expect(caps.input.text).toBe(true);
      expect(caps.input.pdf).toBe(true);
      expect(caps.input.audio).toBe(false);
    });

    test('returns default capabilities for unknown model', () => {
      const caps = getModelCapabilities('unknown-model');
      expect(caps.input.text).toBe(true);
      expect(caps.input.image).toBe(true);
      expect(caps.input.audio).toBe(false);
    });

    test('supports prefix matching for capabilities', () => {
      const caps = getModelCapabilities('gemini-3.1-pro-preview-latest');
      expect(caps.input.video).toBe(true);
    });
  });

  describe('getResolvedModels', () => {
    test('returns built-in models for known provider', () => {
      const models = getResolvedModels('timi');
      expect(models.length).toBeGreaterThan(0);
      expect(models.some(m => m.model === 'gpt-5.4-pro')).toBe(true);
    });

    test('returns empty array for unknown provider', () => {
      const models = getResolvedModels('nonexistent');
      expect(models).toEqual([]);
    });
  });

  describe('formatModelDisplay', () => {
    test('formats known model with display name', () => {
      const display = formatModelDisplay('gpt-5.4-pro', 'timi');
      expect(display).toContain('GPT-5.4 Pro');
    });

    test('formats unknown model with slug', () => {
      const display = formatModelDisplay('unknown', 'timi');
      expect(display).toContain('unknown');
    });
  });

  describe('getModelDisplayList', () => {
    test('returns model entries with provider info', () => {
      const list = getModelDisplayList();
      expect(list.length).toBeGreaterThan(0);
      expect(list[0]).toHaveProperty('model');
      expect(list[0]).toHaveProperty('displayName');
      expect(list[0]).toHaveProperty('provider');
    });
  });

  describe('config override', () => {
    test('config models take priority over built-in', () => {
      updateModelRegistryConfig({
        providers: {
          timi: {
            models: {
              'custom-model': { name: 'Custom Model', contextWindow: 999_000 },
            },
          },
        },
      } as any);

      const entry = getModelEntry('custom-model');
      expect(entry).toBeDefined();
      expect(entry!.contextWindow).toBe(999_000);

      const window = getModelContextWindow('custom-model');
      expect(window).toBe(999_000);
    });
  });

  describe('findBestMatch', () => {
    test('prefers exact match over prefix', () => {
      const entries: ModelEntry[] = [
        { model: 'gpt-5', displayName: 'GPT-5', contextWindow: 100_000 },
        { model: 'gpt-5.4', displayName: 'GPT-5.4', contextWindow: 128_000 },
      ];
      const match = findBestMatch(entries, 'gpt-5.4');
      expect(match!.model).toBe('gpt-5.4');
    });

    test('prefers longest prefix match', () => {
      const entries: ModelEntry[] = [
        { model: 'gpt', displayName: 'GPT', contextWindow: 50_000 },
        { model: 'gpt-5.4', displayName: 'GPT-5.4', contextWindow: 128_000 },
      ];
      const match = findBestMatch(entries, 'gpt-5.4-pro');
      expect(match!.model).toBe('gpt-5.4');
    });

    test('returns undefined for no match', () => {
      const match = findBestMatch([], 'anything');
      expect(match).toBeUndefined();
    });
  });

  describe('constants', () => {
    test('DEFAULT_MODEL is defined', () => {
      expect(DEFAULT_MODEL).toBe('gpt-5.4-pro');
    });

    test('DEFAULT_CONTEXT_WINDOW is defined', () => {
      expect(DEFAULT_CONTEXT_WINDOW).toBe(128_000);
    });

    test('DEFAULT_PROVIDER is defined', () => {
      expect(DEFAULT_PROVIDER).toBe('timi');
    });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest src/__tests__/modelRegistry.test.ts --no-coverage`
Expected: FAIL (module not found)

- [ ] **Step 3: Create modelRegistry.ts**

Extract from client.ts into `src/modelRegistry.ts`:
- `ModelEntry` interface
- `BUILTIN_MODEL_REGISTRY` constant
- `DEFAULT_MODEL`, `DEFAULT_CONTEXT_WINDOW`, `DEFAULT_PROVIDER`, `API_TIMEOUT` constants
- `ProviderEnvMapping` interface and `PROVIDER_ENV_MAP` constant
- `ModelDisplayEntry` interface
- `BUILTIN_MODEL_CAPABILITIES` constant and `DEFAULT_MODEL_CAPABILITIES`
- Functions: `getModelContextWindow()`, `getModelEntry()`, `getModelCapabilities()`, `getResolvedModels()`, `formatModelDisplay()`, `getModelDisplayList()`, `getProviderDisplayLabel()`, `getAllProviderNames()`, `findBestMatch()`, `getConfigModelEntry()`, `getBuiltinModelEntry()`
- Config state: `cachedAppConfig` (renamed to registry-local), `updateModelRegistryConfig()`, `resetModelRegistryConfig()`
- Import `ModelCapabilities` from `./modalityValidation`
- Import `getModelsDevContextWindow`, `getModelsDevModel` from `./models-dev`

The module should have NO imports from `./llm` (no provider dependency). This is the key separation (AC-80.1).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest src/__tests__/modelRegistry.test.ts --no-coverage`
Expected: All ~20 tests PASS

- [ ] **Step 5: Run build**

Run: `npm run build`
Expected: 0 errors

- [ ] **Step 6: Commit**

```bash
git add src/modelRegistry.ts src/__tests__/modelRegistry.test.ts
git commit -m "feat(80): extract model registry from client module"
```

---

### Task 2: Refactor client.ts to Import from modelRegistry (AC-80.1, AC-80.7, AC-80.11)

Strip model metadata out of client.ts and re-export from modelRegistry for backward compatibility.

**Files:**
- Modify: `src/client.ts`

- [ ] **Step 1: Replace model-related code in client.ts**

In `src/client.ts`:

1. Remove these sections (they now live in modelRegistry.ts):
   - `ProviderEnvMapping` interface and `PROVIDER_ENV_MAP` constant
   - `ModelEntry` interface and `BUILTIN_MODEL_REGISTRY` constant
   - `DEFAULT_MODEL`, `DEFAULT_CONTEXT_WINDOW`, `DEFAULT_PROVIDER`, `API_TIMEOUT` constants
   - `ModelDisplayEntry` interface
   - `getResolvedModels()`, `getProviderDisplayLabel()`, `getAllProviderNames()`, `findBestMatch()`
   - `getConfigModelEntry()`, `getBuiltinModelEntry()`
   - `getModelContextWindow()`, `getModelEntry()`
   - `getAvailableProviders()`, `getProviderEnvConfig()`, `getAllProviderEnvConfigs()`, `getProviderStatus()`
   - `formatModelDisplay()`, `getActiveModelDisplay()`, `getModelDisplayList()`
   - `BUILTIN_MODEL_CAPABILITIES`, `DEFAULT_MODEL_CAPABILITIES`, `getModelCapabilities()`
   - `updateCachedConfig()`, `resetCachedConfig()`, and `cachedAppConfig` state

2. Add import from modelRegistry:

```typescript
import {
  DEFAULT_MODEL,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_PROVIDER,
  API_TIMEOUT,
  getModelContextWindow,
  getModelEntry,
  getModelCapabilities,
  getResolvedModels,
  formatModelDisplay,
  getModelDisplayList,
  getProviderEnvConfig,
  getAllProviderEnvConfigs,
  getAllProviderNames,
  getProviderDisplayLabel,
  updateModelRegistryConfig,
  resetModelRegistryConfig,
  BUILTIN_MODEL_CAPABILITIES,
  PROVIDER_ENV_MAP,
  type ProviderEnvMapping,
  type ModelEntry,
  type ModelDisplayEntry,
} from './modelRegistry';
```

3. Add backward-compatible re-exports:

```typescript
// --- Backward-compatible re-exports from modelRegistry (Feature 80, AC-80.11) ---
export {
  DEFAULT_MODEL,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_PROVIDER,
  API_TIMEOUT,
  getModelContextWindow,
  getModelEntry,
  getModelCapabilities,
  getResolvedModels,
  formatModelDisplay,
  getModelDisplayList,
  getProviderEnvConfig,
  getAllProviderEnvConfigs,
  BUILTIN_MODEL_CAPABILITIES,
  PROVIDER_ENV_MAP,
} from './modelRegistry';
export type { ProviderEnvMapping, ModelEntry, ModelDisplayEntry } from './modelRegistry';

// updateCachedConfig delegates to modelRegistry
export function updateCachedConfig(config: AgentCoreConfig): void {
  updateModelRegistryConfig(config);
}

export function resetCachedConfig(): void {
  resetModelRegistryConfig();
}
```

4. Keep in client.ts (provider lifecycle only):
   - Module-level state: `providerInstance`, `isInitialized`, `storedConfig`, `activeProviderName`
   - Functions: `initializeClient()`, `isClientInitialized()`, `getProvider()`, `getProviderConfig()`, `ensureClientInitialized()`, `switchProvider()`, `switchModel()`, `cleanupClient()`
   - `getAvailableProviders()` (delegates to `listProviders()` from llm)
   - `getProviderStatus()` (needs both provider state and registry)
   - `getActiveProviderName()`, `getActiveModelDisplay()` (needs provider state)

- [ ] **Step 2: Run build**

Run: `npm run build`
Expected: 0 errors

- [ ] **Step 3: Run existing client tests**

Run: `npx jest src/__tests__/client.test.ts --no-coverage`
Expected: All existing tests PASS (backward compat via re-exports)

- [ ] **Step 4: Run full regression**

Run: `npx jest src/__tests__/runner.test.ts src/__tests__/requestPipeline.test.ts src/__tests__/modelRegistry.test.ts src/__tests__/client.test.ts --no-coverage`
Expected: All tests PASS

- [ ] **Step 5: Commit**

```bash
git add src/client.ts
git commit -m "feat(80): refactor client.ts to import from modelRegistry, keep provider lifecycle"
```

---

### Task 3: Export Public API and Update Status

**Files:**
- Modify: `src/index.ts`
- Modify: `.codebuddy/feature_list.json`
- Modify: `.codebuddy/progress.md`

- [ ] **Step 1: Add modelRegistry exports to index.ts**

Add after existing client exports:

```typescript
// Model Registry (Feature #80)
export {
  getModelContextWindow as getModelContextWindowFromRegistry,
  getModelEntry as getModelEntryFromRegistry,
  getModelCapabilities as getModelCapabilitiesFromRegistry,
  getResolvedModels,
  findBestMatch,
  updateModelRegistryConfig,
  resetModelRegistryConfig,
  BUILTIN_MODEL_REGISTRY,
  PROVIDER_ENV_MAP as PROVIDER_ENV_MAP_REGISTRY,
} from './modelRegistry';
```

Note: Most symbols are already re-exported via client.ts. Only add new symbols that weren't previously exported (like `findBestMatch`, `updateModelRegistryConfig`, `resetModelRegistryConfig`, `BUILTIN_MODEL_REGISTRY`).

- [ ] **Step 2: Run build**

Run: `npm run build`
Expected: 0 errors

- [ ] **Step 3: Update feature_list.json**

Set feature 80 to passes: true.

- [ ] **Step 4: Update progress.md**

- [ ] **Step 5: Commit**

```bash
git add src/index.ts .codebuddy/feature_list.json .codebuddy/progress.md
git commit -m "feat(80): export model registry public API, mark feature complete"
```

---

## Verification

1. **Build**: `npm run build` -- 0 errors
2. **New tests**: `npx jest src/__tests__/modelRegistry.test.ts --no-coverage` -- ~20 tests pass
3. **Backward compat**: `npx jest src/__tests__/client.test.ts --no-coverage` -- existing tests pass
4. **Regression**: `npx jest --no-coverage` -- no new failures
5. **Spot check**: `modelRegistry.ts` has NO imports from `./llm` (AC-80.1)
6. **Spot check**: `getModelContextWindow` works without calling `initializeClient()` (AC-80.2)
7. **Spot check**: All existing callers (`runner.ts`, `requestPreparation.ts`, `bootstrap.ts`, `agent.ts`) still work via re-exports (AC-80.7)

## AC Coverage Map

| AC | Covered By |
|----|------------|
| AC-80.1 | Task 1 (modelRegistry has no provider imports) |
| AC-80.2 | Task 1 (registry queryable without provider init) |
| AC-80.3 | Task 1 (getModelCapabilities in registry) |
| AC-80.4 | Task 2 (client.ts retains explicit provider state) |
| AC-80.5 | Task 2 (fallback can consume modelRegistry directly) |
| AC-80.6 | Task 1 (no new singleton reads; config passed via updateModelRegistryConfig) |
| AC-80.7 | Task 2 (re-exports preserve existing imports) |
| AC-80.8 | Task 1 (modelRegistry.test.ts independent of provider) |
| AC-80.9 | Task 2 (client.test.ts covers provider lifecycle independently) |
| AC-80.10 | Task 1 (getModelCapabilities consistent with Feature 56) |
| AC-80.11 | Task 2 (compatibility re-exports) |
| AC-80.12 | Architecture (smaller modules, no mega-client) |
