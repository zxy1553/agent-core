# Bootstrap Layer + Config Decoupling Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Establish three-layer architecture (Presentation / Infra / Runtime) by creating a unified bootstrap layer and decoupling config from runner internals.

**Architecture:** Single `bootstrap()` function handles all infra initialization. Entry points become thin shells that parse UI-specific flags and pick an adapter. Runner's internal getConfig() calls are replaced with explicit parameter passing from the closure scope.

**Tech Stack:** TypeScript, dotenv, Zod (existing config validation)

---

## Task 1: Create bootstrap.ts (Infra Layer)

**Files:**
- Create: `src/bootstrap.ts`
- Test: `src/__tests__/bootstrap.test.ts`

**Step 1: Write the failing test**

```typescript
// src/__tests__/bootstrap.test.ts
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';

// Must reset singletons between tests
beforeEach(() => {
  jest.resetModules();
});

describe('bootstrap()', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bootstrap-test-'));
    // Write minimal valid config
    fs.writeFileSync(path.join(tmpDir, 'agent-core.json'), JSON.stringify({
      provider: 'venus',
      providers: {
        venus: {
          apiKey: 'test-key',
          baseURL: 'http://localhost:9999',
          model: 'test-model',
        },
      },
    }));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('AC-65.2: returns config, agent, modelDisplay', async () => {
    const { bootstrap } = await import('../bootstrap');
    const result = await bootstrap({ dotenvPath: false, cwd: tmpDir });
    expect(result.config).toBeDefined();
    expect(result.agent).toBeDefined();
    expect(result.agent.tools.length).toBeGreaterThan(0);
    expect(result.modelDisplay).toBeDefined();
  });

  it('AC-65.5: agent contains all tool categories', async () => {
    const { bootstrap } = await import('../bootstrap');
    const { allTools } = await import('../tools');
    const result = await bootstrap({ dotenvPath: false, cwd: tmpDir });
    expect(result.agent.tools.length).toBe(allTools.length);
  });

  it('AC-65.7: dotenvPath false skips env loading', async () => {
    const { bootstrap } = await import('../bootstrap');
    // Should not throw even without .env
    const result = await bootstrap({ dotenvPath: false, cwd: tmpDir });
    expect(result.config).toBeDefined();
  });

  it('AC-65.9: missing dotenv package does not crash', async () => {
    const { bootstrap } = await import('../bootstrap');
    // Default dotenvPath tries to load .env, should gracefully continue
    const result = await bootstrap({ cwd: tmpDir });
    expect(result.config).toBeDefined();
  });

  it('AC-65.10: DEFAULT_INSTRUCTIONS is exported', async () => {
    const { DEFAULT_INSTRUCTIONS } = await import('../bootstrap');
    expect(DEFAULT_INSTRUCTIONS).toContain('read_file');
    expect(DEFAULT_INSTRUCTIONS).toContain('web_fetch');
    expect(DEFAULT_INSTRUCTIONS).toContain('save_memory');
  });

  it('AC-65.11: session helpers work', async () => {
    const { bootstrap, createSession } = await import('../bootstrap');
    await bootstrap({ dotenvPath: false, cwd: tmpDir });
    const session = createSession();
    expect(session.id).toBeDefined();
    expect(session.messageCount).toBe(0);
  });
});
```

**Step 2: Run test to verify it fails**

Run: `npx jest src/__tests__/bootstrap.test.ts --no-coverage`
Expected: FAIL (module not found)

**Step 3: Write bootstrap.ts implementation**

Create `src/bootstrap.ts` with:
- `loadDotenv()` — programmatic dotenv loading with try-catch
- `bootstrap()` — the 6-step initialization sequence
- `DEFAULT_AGENT_NAME`, `DEFAULT_INSTRUCTIONS` constants
- `createSession()`, `resumeSession()`, `resumeLastSession()` helpers
- Types: `BootstrapOptions`, `BootstrapResult`

**Step 4: Run test to verify it passes**

Run: `npx jest src/__tests__/bootstrap.test.ts --no-coverage`
Expected: PASS

**Step 5: Commit**

```bash
git add src/bootstrap.ts src/__tests__/bootstrap.test.ts
git commit -m "feat(65): add bootstrap layer for unified initialization"
```

---

## Task 2: Refactor chat.ts to use bootstrap

**Files:**
- Modify: `src/chat.ts`
- Modify: `package.json` (remove `-r dotenv/config`)

**Step 1: Rewrite chat.ts**

Remove all direct imports of: `config`, `client`, `agent`, `tools`.
Replace with single `import { bootstrap, createSession, ... } from './bootstrap'`.
Keep: CLI flag parsing, session resolution display messages, adapter creation.

**Step 2: Update package.json**

```diff
- "chat": "npx ts-node -r dotenv/config src/chat.ts"
+ "chat": "npx ts-node src/chat.ts"
```

**Step 3: Verify**

Run: `npx tsc --noEmit`
Expected: 0 errors

Run: `npx jest src/__tests__/cli-adapter.test.ts --no-coverage`
Expected: PASS (existing tests unaffected — they test adapter, not chat.ts entry)

**Step 4: Commit**

```bash
git add src/chat.ts package.json
git commit -m "feat(65): refactor chat.ts to use bootstrap layer"
```

---

## Task 3: Refactor start-server.ts to use bootstrap

**Files:**
- Modify: `scripts/start-server.ts`

**Step 1: Rewrite start-server.ts**

Remove all direct imports of: `config`, `client`, `agent`, `tools/*`.
Replace with single `import { bootstrap } from '../src/bootstrap'`.
Keep: `--port`, `--host` flag parsing, banner printing, HTTPAdapter creation.

**Step 2: Verify**

Run: `npx tsc --noEmit`
Expected: 0 errors

**Step 3: Commit**

```bash
git add scripts/start-server.ts
git commit -m "feat(65): refactor start-server.ts to use bootstrap layer"
```

---

## Task 4: Add bootstrap to barrel export (index.ts)

**Files:**
- Modify: `src/index.ts`

**Step 1: Add exports**

After the Agent creation section, add:

```typescript
// Bootstrap (unified initialization)
export {
  bootstrap,
  createSession,
  resumeSession,
  resumeLastSession,
  DEFAULT_AGENT_NAME,
  DEFAULT_INSTRUCTIONS,
} from './bootstrap';
export type { BootstrapResult, BootstrapOptions } from './bootstrap';
```

**Step 2: Verify**

Run: `npx tsc --noEmit`
Expected: 0 errors

**Step 3: Commit**

```bash
git add src/index.ts
git commit -m "feat(65): export bootstrap public API from barrel"
```

---

## Task 5: Update progress.md and feature_list.json

**Files:**
- Modify: `.codebuddy/feature_list.json` — set `passes: true` for ID 65
- Modify: `.codebuddy/progress.md` — append completion entry

**Step 1: Commit**

```bash
git add .codebuddy/feature_list.json .codebuddy/progress.md
git commit -m "docs(65): mark bootstrap layer as complete"
```

---

## Task 6: Runner config decoupling — Phase A (Feature 66)

**Files:**
- Modify: `src/runner.ts`

**Step 1: Thread appConfig to needsApprovalFallback**

Change signature:
```typescript
// Before:
function needsApprovalFallback(tool: ToolDefinition): boolean {
  try {
    const config = getConfig();
    ...
  }
}

// After:
function needsApprovalFallback(
  tool: ToolDefinition,
  toolsConfig?: { approval?: string },
): boolean {
  if (toolsConfig?.approval === 'always') return true;
  if (toolsConfig?.approval === 'never') return false;
  return tool.requiresApproval === 'always' || tool.requiresApproval === 'auto';
}
```

Update call site in `executeToolCall` to pass `appConfig?.tools`.

**Step 2: Thread appConfig to getPermissionRules**

```typescript
// Before:
function getPermissionRules(modeId?: string): PermissionRule[] | undefined {
  try {
    const config = getConfig();
    const userRules = config.tools?.rules;
    ...
  }
}

// After:
function getPermissionRules(
  modeId?: string,
  userRules?: PermissionRule[],
): PermissionRule[] | undefined {
  if (modeId) {
    return getModePermissionRules(modeId, userRules);
  }
  return userRules;
}
```

**Step 3: Thread config to formatter/lint blocks in executeToolCall**

Pass `appConfig` as parameter to `executeToolCall`. Inside, use `appConfig?.formatter` and `appConfig?.lint` directly instead of `getConfig()`.

**Step 4: Verify**

Run: `npx tsc --noEmit`
Expected: 0 errors

Run: `npx jest src/__tests__/runner.test.ts --no-coverage`
Expected: same pass/fail as before (2 pre-existing failures)

**Step 5: Commit**

```bash
git add src/runner.ts
git commit -m "feat(66): thread config explicitly through runner internal functions"
```

---

## Task 7: Adapter config injection — Phase B (Feature 66)

**Files:**
- Modify: `src/adapters/base.ts`
- Modify: `src/adapters/cli.ts`
- Modify: `src/adapters/http.ts`
- Modify: `src/chat.ts` (pass config to adapter)
- Modify: `scripts/start-server.ts` (pass config to adapter)

**Step 1: Add config to AdapterOptions**

```typescript
// src/adapters/base.ts
export interface AdapterOptions {
  config?: AgentCoreConfig;
  // ... existing fields
}
```

Store in BaseAdapter:
```typescript
protected config?: AgentCoreConfig;
constructor(agent: Agent, options: AdapterOptions = {}) {
  this.agent = agent;
  this.config = options.config;
  this.options = options;
}
```

**Step 2: Replace getConfig() in CLI adapter**

Replace dynamic `await import('../config')` + `getConfig()` in /undo and /checkpoints with `this.config?.checkpointing?.enabled`.

**Step 3: Replace getConfig() in HTTP adapter**

Replace `require('../config').getConfig()` in GET /config handler with `this.config`.

**Step 4: Pass config from entry points**

```typescript
// chat.ts
const adapter = createCLIAdapter(agent, { config, session, mode: flags.mode });

// start-server.ts
const adapter = createHTTPAdapter(agent, { config, port: PORT, host: HOST, webDir });
```

**Step 5: Verify**

Run: `npx tsc --noEmit`
Run: `npx jest src/__tests__/cli-adapter.test.ts src/__tests__/http-adapter.test.ts --no-coverage`
Expected: PASS

**Step 6: Commit**

```bash
git add src/adapters/ src/chat.ts scripts/start-server.ts
git commit -m "feat(66): inject config into adapters via options"
```

---

## Task 8: Deprecate getConfig() — Phase C (Feature 66)

**Files:**
- Modify: `src/config.ts`

**Step 1: Add deprecation notice**

```typescript
/**
 * Get the current config singleton.
 *
 * @deprecated Prefer receiving config via bootstrap() result or explicit
 * parameter passing. This global accessor will be removed in a future version.
 * Existing usage in plugins and tests is still supported.
 *
 * @throws Error if resolveConfig() has not been called.
 */
export function getConfig(): AgentCoreConfig {
```

**Step 2: Verify**

Run: `npx tsc --noEmit`
Expected: 0 errors (deprecation is JSDoc only, not a breaking change)

**Step 3: Commit**

```bash
git add src/config.ts
git commit -m "feat(66): deprecate getConfig() global accessor"
```

---

## Task 9: Final status update

**Files:**
- Modify: `.codebuddy/feature_list.json` — set `passes: true` for ID 66
- Modify: `.codebuddy/progress.md` — append completion entries

**Step 1: Run full affected test suite**

```bash
npx jest src/__tests__/runner.test.ts src/__tests__/config.test.ts src/__tests__/bootstrap.test.ts src/__tests__/cli-adapter.test.ts src/__tests__/http-adapter.test.ts --no-coverage
```

Expected: All pass except pre-existing runner failures.

**Step 2: Commit**

```bash
git add .codebuddy/
git commit -m "docs(66): mark config decoupling as complete"
```
