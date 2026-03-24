# Plugin RunHooks Not Merged into Runner Hook Chain

> Date: 2026-03-24
> Severity: High (plugin lifecycle hooks silently never fire)
> Components: `runner.ts` (runAgent → hooks merge section), `plugins/aggregator.ts` (aggregatePlugins)
> Fix commit: (pending)

---

## Symptom

The `codebuddy-mem` plugin (a code-based plugin under `src/plugins/codebuddy-mem/`)
registers `RunHooks` callbacks (`onBeforeTurn`, `onAfterTurn`, `onAfterToolExec`,
`onRunComplete`) to record agent activity to the memory Worker. Despite the plugin
loading successfully (confirmed by log: `Loaded plugin: codebuddy-mem@1.0.0`),
**none of the hooks ever fire** — no session is started, no observations are recorded,
and no session summary is generated.

The MCP side of `codebuddy-mem` (tool calls like `search`, `get_observations`) works
fine because MCP tools go through a separate integration path.

---

## Root Cause

The plugin system has two phases:

1. **Collection**: `aggregatePlugins()` in `src/plugins/aggregator.ts` correctly
   collects each plugin's `RunHooks` into `pluginResults.runHooks[]` (line 112–114):

   ```typescript
   if (plugin.pluginHooks?.runHooks) {
     result.runHooks.push(plugin.pluginHooks.runHooks);
   }
   ```

2. **Merge**: `runner.ts` merges hooks from multiple sources into a single `RunHooks`
   via `mergeRunHooks()`. **The bug was here** — only telemetry hooks and user-provided
   hooks were included; `pluginResults.runHooks` was completely omitted:

   ```typescript
   // OLD CODE (buggy) — inside `if (telemetryInitialized)` block:
   const hooksList = [
     { runHooks: telemetryHooksResult.hooks },  // ✅ telemetry
   ];
   if (initialHooks) {
     hooksList.push({ runHooks: initialHooks }); // ✅ user hooks
   }
   // ❌ pluginResults.runHooks NEVER added!
   const merged = mergeRunHooks(hooksList);
   hooks = merged.runHooks;
   ```

### Additional issue: conditional nesting

The merge logic was nested inside `if (telemetryInitialized) { ... }`, meaning that
when telemetry was disabled (the common case), the merge block was skipped entirely,
and `hooks` remained set to only the user-provided `initialHooks` — still without
any plugin hooks.

---

## Fix

Restructured the hooks merge in `runner.ts` to:

1. **Move the merge logic out** of the `if (telemetryInitialized)` block so it always
   runs.
2. **Include all three hook sources** in the merge list:

```typescript
// NEW CODE — always runs, independent of telemetry:
{
  const hooksList: Array<{ runHooks?: RunHooks }> = [];
  if (telemetryHooksResult) {
    hooksList.push({ runHooks: telemetryHooksResult.hooks });
  }
  if (initialHooks) {
    hooksList.push({ runHooks: initialHooks });
  }
  // Plugin RunHooks — previously missing!
  if (pluginResults?.runHooks) {
    for (const pluginRunHooks of pluginResults.runHooks) {
      hooksList.push({ runHooks: pluginRunHooks });
    }
  }
  if (hooksList.length > 0) {
    const merged = mergeRunHooks(hooksList);
    hooks = merged.runHooks;
  }
}
```

Execution order: telemetry → user → plugin(s), via `mergeRunHooks()` which chains
same-named hooks sequentially using `combineAsyncFunctions()`.

---

## Architecture Clarification

A common source of confusion: there is only **one** `RunHooks` interface (defined in
`src/types.ts`). The plugin type `PluginHooks` (in `src/plugins/types.ts`) is **not**
a second hooks system — it is a **capability bag** that bundles multiple things a
plugin can provide:

| PluginHooks field | What it provides           | Equivalent to               |
|-------------------|----------------------------|-----------------------------|
| `runHooks`        | Lifecycle callbacks        | `RunOptions.hooks`          |
| `tools`           | Custom tool definitions    | `Agent.tools`               |
| `mcpServers`      | MCP server configs         | `agent-core.json.mcpServers`|
| `shellEnv`        | Environment variables      | `process.env` injection     |
| `onEvent`         | Core event subscription    | `CoreEventEmitter.on()`     |

A plugin is just a convenient packaging mechanism. The `runHooks` it returns is the
exact same `RunHooks` interface that any caller can pass via `RunOptions.hooks`.

---

## Lessons Learned

1. **Integration tests should verify plugin hooks fire** — The existing plugin tests
   validated loading, aggregation, and context file resolution, but never verified that
   aggregated `runHooks` actually get called during `runAgent()`. A test like
   "plugin hook `onBeforeTurn` is invoked during a run" would have caught this.

2. **Keep hook merging unconditional** — Nesting the merge inside a feature flag
   (`if telemetryInitialized`) made it easy to overlook that the merge also needs to
   include other hook sources. The merge should always run and simply skip empty sources.

3. **Log hook merge results** — After merging, log how many hook sources were combined.
   This makes it immediately obvious in debug logs whether plugin hooks are included:
   ```
   DEBUG [Runner] Hooks merged { telemetry: false, userHooks: false, pluginHookCount: 1 }
   ```

4. **Plugin hooks have a prerequisite** — `codebuddy-mem` specifically checks Worker
   health on load (`checkWorkerHealth()`). If the Worker is down, the plugin returns
   an empty `PluginHooks {}` (no runHooks). Always ensure dependent services are
   running before expecting plugin hooks to register.

---

## Affected Plugins

Any code-based plugin that returns `runHooks` in its `PluginHooks` was affected.
In this project, the known affected plugin is:

- **`codebuddy-mem`** (`src/plugins/codebuddy-mem/index.ts`) — registers
  `onBeforeTurn`, `onAfterTurn`, `onAfterToolExec`, `onRunComplete` for memory
  session tracking.

Manifest-based hooks (declared in `agent-plugin.json` under the `hooks` key) follow
a different code path and were **not** affected by this bug.
