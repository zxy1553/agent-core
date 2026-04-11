/**
 * CLI Command: model
 *
 * Manage LLM provider and model settings.
 * Actions: list, get, set
 */

import type { CommandRegistry } from '../registry';
import type { CLICommand, ParsedArgs, CLIResult, CommandContext } from '../types';
import { formatTable } from '../formatter';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface ResolvedConfig {
  provider?: string;
  model?: string;
  providers?: Record<string, {
    model?: string;
    displayLabel?: string;
    models?: Record<string, { name?: string; contextWindow?: number }>;
  }>;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const modelList: CLICommand = {
  group: 'model',
  action: 'list',
  description: 'List available models across all providers',
  execute: async (_args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const config = ctx.config as ResolvedConfig | undefined;
    if (!config?.providers) {
      return { exitCode: 0, data: [], text: 'No providers configured.' };
    }

    const rows: Record<string, string>[] = [];
    for (const [providerName, pConfig] of Object.entries(config.providers)) {
      if (!pConfig?.models) continue;
      for (const [slug, mConfig] of Object.entries(pConfig.models)) {
        rows.push({
          provider: pConfig.displayLabel ?? providerName,
          model: slug,
          name: mConfig.name ?? slug,
          context: mConfig.contextWindow ? String(mConfig.contextWindow) : '-',
        });
      }
    }

    if (rows.length === 0) {
      return { exitCode: 0, data: [], text: 'No models found in provider configuration.' };
    }

    return {
      exitCode: 0,
      data: rows,
      text: formatTable(rows, ['provider', 'model', 'name', 'context']),
    };
  },
};

const modelGet: CLICommand = {
  group: 'model',
  action: 'get',
  description: 'Show the currently active model and provider',
  execute: async (_args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const config = ctx.config as ResolvedConfig | undefined;
    const provider = config?.provider ?? process.env['LLM_PROVIDER'] ?? '(not set)';
    const model = config?.model ?? '(not set)';
    const providerConfig = config?.providers?.[provider as string];
    const displayLabel = providerConfig?.displayLabel ?? provider;

    const data = { provider, model, displayLabel };
    const text = [
      `Provider: ${displayLabel}`,
      `Model:    ${model}`,
    ].join('\n');

    return { exitCode: 0, data, text };
  },
};

const modelSet: CLICommand = {
  group: 'model',
  action: 'set',
  description: 'Set the active model',
  positionals: [{ name: 'model', description: 'Model slug to set', required: true }],
  options: [
    { name: 'provider', alias: 'p', description: 'Also set the provider', type: 'string' },
    { name: 'scope', alias: 's', description: 'Config scope: user or project', type: 'string', default: 'project' },
  ],
  execute: async (args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const model = args.positionals[0];
    if (!model) return { exitCode: 1, text: 'Usage: agent-core model set <model> [--provider <name>]' };

    const provider = args.flags['provider'] as string | undefined ?? args.flags['p'] as string | undefined;
    const scope = (args.flags['scope'] as string) ?? (args.flags['s'] as string) ?? 'project';

    // Delegate to config set
    const { registerConfigCommands: _ } = await import('./config');
    const configFs = await import('fs');
    const configPath = await import('path');
    const configOs = await import('os');

    const filePath = scope === 'user'
      ? configPath.join(configOs.homedir(), '.agent-core', 'config.json')
      : configPath.join(ctx.cwd, 'agent-core.json');

    let existing: Record<string, unknown> = {};
    try {
      existing = JSON.parse(configFs.readFileSync(filePath, 'utf-8')) as Record<string, unknown>;
    } catch { /* new file */ }

    existing.model = model;
    if (provider) existing.provider = provider;

    const dir = configPath.dirname(filePath);
    if (!configFs.existsSync(dir)) configFs.mkdirSync(dir, { recursive: true });
    configFs.writeFileSync(filePath, JSON.stringify(existing, null, 2) + '\n', 'utf-8');

    const parts = [`Set model = ${model}`];
    if (provider) parts.push(`provider = ${provider}`);
    parts.push(`in ${scope} config`);

    return {
      exitCode: 0,
      data: { model, provider: provider ?? null, scope },
      text: parts.join(', '),
    };
  },
};

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerModelCommands(registry: CommandRegistry): void {
  registry.register([modelList, modelGet, modelSet]);
}
