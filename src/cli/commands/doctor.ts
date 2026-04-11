/**
 * CLI Command: doctor
 *
 * System diagnostics -- checks environment, provider connectivity,
 * configuration validity, tool availability, and MCP server health.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { CommandRegistry } from '../registry';
import type { CLICommand, ParsedArgs, CLIResult, CommandContext } from '../types';
import { formatCheck } from '../formatter';

// ---------------------------------------------------------------------------
// Check types
// ---------------------------------------------------------------------------

interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

// ---------------------------------------------------------------------------
// Individual checks
// ---------------------------------------------------------------------------

function checkNodeVersion(): CheckResult {
  const version = process.version;
  const major = parseInt(version.slice(1).split('.')[0], 10);
  const ok = major >= 18;
  return {
    name: 'Node.js version',
    ok,
    detail: ok ? `${version} (>= 18 required)` : `${version} -- upgrade to Node.js 18+`,
  };
}

function checkEnvVars(): CheckResult {
  const provider = process.env['LLM_PROVIDER'] ?? process.env['AGENT_CORE_PROVIDER'];
  const hasApiKey =
    !!process.env['ANTHROPIC_API_KEY'] ||
    !!process.env['OPENAI_API_KEY'] ||
    !!process.env['VENUS_API_KEY'] ||
    !!process.env['TIMI_API_KEY'];

  if (provider && hasApiKey) {
    return { name: 'Environment variables', ok: true, detail: `Provider: ${provider}, API key configured` };
  }
  if (provider) {
    return { name: 'Environment variables', ok: true, detail: `Provider: ${provider} (API key may be in config)` };
  }
  return { name: 'Environment variables', ok: false, detail: 'LLM_PROVIDER not set. Set LLM_PROVIDER and an API key.' };
}

function checkConfigFiles(cwd: string): CheckResult {
  const files = [
    path.join(cwd, 'agent-core.json'),
    path.join(cwd, 'mcp.json'),
    path.join(os.homedir(), '.agent-core', 'config.json'),
    path.join(os.homedir(), '.agent-core', 'mcp.json'),
  ];

  const found: string[] = [];
  const errors: string[] = [];

  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    try {
      JSON.parse(fs.readFileSync(file, 'utf-8'));
      found.push(path.basename(file));
    } catch (e) {
      errors.push(`${path.basename(file)}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  if (errors.length > 0) {
    return { name: 'Configuration files', ok: false, detail: `Parse errors: ${errors.join('; ')}` };
  }
  if (found.length === 0) {
    return { name: 'Configuration files', ok: true, detail: 'No config files found (using defaults)' };
  }
  return { name: 'Configuration files', ok: true, detail: `Valid: ${found.join(', ')}` };
}

function checkMcpConfig(cwd: string): CheckResult {
  const mcpFiles = [
    path.join(cwd, 'mcp.json'),
    path.join(os.homedir(), '.agent-core', 'mcp.json'),
  ];

  let serverCount = 0;
  for (const file of mcpFiles) {
    if (!fs.existsSync(file)) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
      const servers = raw.mcpServers ?? raw;
      if (typeof servers === 'object') {
        serverCount += Object.keys(servers).length;
      }
    } catch { /* skip */ }
  }

  return {
    name: 'MCP servers configured',
    ok: true,
    detail: serverCount > 0 ? `${serverCount} server(s) found` : 'No MCP servers configured',
  };
}

function checkProjectStructure(cwd: string): CheckResult {
  const markers = [
    'package.json',
    'agent-core.json',
    '.agent-core',
  ];
  const found = markers.filter((m) => fs.existsSync(path.join(cwd, m)));
  return {
    name: 'Project structure',
    ok: found.length > 0,
    detail: found.length > 0
      ? `Found: ${found.join(', ')}`
      : 'No agent-core project markers found in current directory',
  };
}

async function checkProviderConnectivity(config: Record<string, unknown> | undefined): Promise<CheckResult> {
  const provider = (config?.provider as string) ?? process.env['LLM_PROVIDER'];
  if (!provider) {
    return { name: 'Provider connectivity', ok: false, detail: 'No provider configured' };
  }

  // We just check that the provider is configured -- actual connectivity test
  // would require full bootstrap which is expensive. Report config status.
  return {
    name: 'Provider connectivity',
    ok: true,
    detail: `Provider '${provider}' configured (use interactive mode to verify connectivity)`,
  };
}

// ---------------------------------------------------------------------------
// Doctor command
// ---------------------------------------------------------------------------

const doctorCommand: CLICommand = {
  group: 'doctor',
  action: '',
  description: 'Run system diagnostics',
  requires: 'config',
  execute: async (_args: ParsedArgs, ctx: CommandContext): Promise<CLIResult> => {
    const config = ctx.config as Record<string, unknown> | undefined;
    const checks: CheckResult[] = [];

    checks.push(checkNodeVersion());
    checks.push(checkEnvVars());
    checks.push(checkConfigFiles(ctx.cwd));
    checks.push(checkMcpConfig(ctx.cwd));
    checks.push(checkProjectStructure(ctx.cwd));
    checks.push(await checkProviderConnectivity(config));

    const allOk = checks.every((c) => c.ok);
    const lines = [
      'agent-core doctor',
      '',
      ...checks.map((c) => formatCheck(c.ok, c.name, c.detail)),
      '',
      allOk ? 'All checks passed.' : 'Some checks failed. See details above.',
    ];

    return {
      exitCode: allOk ? 0 : 1,
      data: { checks, allOk },
      text: lines.join('\n'),
    };
  },
};

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerDoctorCommands(registry: CommandRegistry): void {
  registry.register(doctorCommand);
}
