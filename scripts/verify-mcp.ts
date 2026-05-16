#!/usr/bin/env npx ts-node
/**
 * MCP Connection Verification Script
 *
 * This script tests MCP server connections and tool discovery
 * without running a full agent loop.
 *
 * Usage:
 *   npx ts-node scripts/verify-mcp.ts
 *   npx ts-node scripts/verify-mcp.ts --server issue_tracker_mcp_http
 *   npx ts-node scripts/verify-mcp.ts --call "issue_tracker_mcp_http__lookup_issue-tracker_tool" '{"task_description":"查询需求"}'
 */

import { loadConfig, AgentCoreConfig } from '../src/config';
import { McpConnectionManager } from '../src/mcp';
import { configureLogger, getLogger } from '../src/logger';

// Initialize logger
configureLogger({ level: 'info', consoleLevel: 'warn' });
const log = getLogger().child('MCP-Verify');

// ANSI colors
const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
};

function style(code: string, text: string): string {
  return `${code}${text}${ANSI.reset}`;
}

async function main() {
  const args = process.argv.slice(2);
  const serverFilter = args.includes('--server') ? args[args.indexOf('--server') + 1] : null;
  const callIndex = args.indexOf('--call');
  const callTool = callIndex !== -1 ? args[callIndex + 1] : null;
  const callArgs = callIndex !== -1 && args[callIndex + 2] ? JSON.parse(args[callIndex + 2]) : {};

  console.log('\n' + style(ANSI.bold, '🔌 MCP Connection Verification') + '\n');

  // Load config
  let config: AgentCoreConfig;
  try {
    config = await loadConfig({ cwd: process.cwd() });
    console.log(style(ANSI.green, '✓') + ' Configuration loaded from agent-core.json + mcp.json\n');
  } catch (err) {
    console.error(style(ANSI.red, '✗') + ` Failed to load config: ${err}`);
    process.exit(1);
  }

  // Check MCP servers config
  const mcpServers = config.mcpServers;
  if (!mcpServers || Object.keys(mcpServers).length === 0) {
    console.log(style(ANSI.yellow, '⚠') + ' No MCP servers configured.\n');
    console.log('Add MCP servers to a mcp.json file (recommended) or agent-core.json:\n');
    console.log(style(ANSI.gray, `  // mcp.json (recommended)
  {
    "mcpServers": {
      "example-server": {
        "command": "npx",
        "args": ["-y", "some-mcp-server"]
      }
    }
  }`));
    process.exit(0);
  }

  // Display configured servers
  console.log(style(ANSI.bold, 'Configured MCP Servers:'));
  const entries = Object.entries(mcpServers);
  for (const [name, cfg] of entries) {
    const transportType = 'command' in cfg ? 'stdio' : 'streamable-http';
    const disabled = 'disabled' in cfg && cfg.disabled;
    const status = disabled ? style(ANSI.gray, '(disabled)') : style(ANSI.cyan, '(enabled)');
    const endpoint = 'command' in cfg
      ? `${cfg.command} ${(cfg.args || []).join(' ')}`
      : cfg.url;

    if (serverFilter && name !== serverFilter) continue;

    console.log(`  ${style(ANSI.bold, name)}`);
    console.log(`    Type: ${transportType}`);
    console.log(`    Status: ${status}`);
    console.log(`    Endpoint: ${style(ANSI.gray, endpoint)}`);
    console.log('');
  }

  // Filter servers if --server is specified
  const serversToTest = serverFilter
    ? { [serverFilter]: mcpServers[serverFilter] }
    : mcpServers;

  if (serverFilter && !mcpServers[serverFilter]) {
    console.error(style(ANSI.red, '✗') + ` Server "${serverFilter}" not found in config.`);
    process.exit(1);
  }

  // Initialize MCP connections
  console.log(style(ANSI.bold, 'Testing Connections...\n'));

  const manager = new McpConnectionManager();

  try {
    const startTime = Date.now();
    await manager.initialize(serversToTest);
    const elapsed = Date.now() - startTime;

    console.log(style(ANSI.green, '✓') + ` MCP initialization completed in ${elapsed}ms\n`);

    // Display connection statuses
    const statuses = manager.getStatuses();
    console.log(style(ANSI.bold, 'Connection Status:'));

    for (const [name, status] of Object.entries(statuses)) {
      let icon: string;
      let statusText: string;

      switch (status.status) {
        case 'connected':
          icon = style(ANSI.green, '✓');
          statusText = style(ANSI.green, `connected (${status.toolCount} tools)`);
          break;
        case 'disabled':
          icon = style(ANSI.gray, '○');
          statusText = style(ANSI.gray, 'disabled');
          break;
        case 'failed':
          icon = style(ANSI.red, '✗');
          statusText = style(ANSI.red, `failed: ${status.error}`);
          break;
        default:
          icon = style(ANSI.yellow, '?');
          statusText = style(ANSI.yellow, status.status);
      }

      console.log(`  ${icon} ${style(ANSI.bold, name)}: ${statusText}`);
    }

    // List discovered tools
    const tools = manager.listAllTools();
    if (tools.length > 0) {
      console.log('\n' + style(ANSI.bold, `Discovered Tools (${tools.length}):`));

      // Group by server
      const toolsByServer = new Map<string, typeof tools>();
      for (const tool of tools) {
        const serverName = tool.name.split('__')[0];
        if (!toolsByServer.has(serverName)) {
          toolsByServer.set(serverName, []);
        }
        toolsByServer.get(serverName)!.push(tool);
      }

      for (const [serverName, serverTools] of toolsByServer) {
        console.log(`\n  ${style(ANSI.cyan, serverName)} (${serverTools.length} tools):`);
        for (const tool of serverTools.slice(0, 20)) {
          const shortName = tool.name.replace(`${serverName}__`, '');
          const desc = tool.description.replace(`[MCP: ${serverName}] `, '').substring(0, 60);
          console.log(`    • ${style(ANSI.bold, shortName)}`);
          if (desc) {
            console.log(`      ${style(ANSI.gray, desc)}${desc.length >= 60 ? '...' : ''}`);
          }
        }
        if (serverTools.length > 20) {
          console.log(`    ${style(ANSI.gray, `... and ${serverTools.length - 20} more tools`)}`);
        }
      }
    } else {
      console.log('\n' + style(ANSI.yellow, '⚠') + ' No tools discovered from connected servers.');
    }

    // Execute tool call if requested
    if (callTool) {
      console.log('\n' + style(ANSI.bold, 'Executing Tool Call:'));
      console.log(`  Tool: ${style(ANSI.cyan, callTool)}`);
      console.log(`  Args: ${style(ANSI.gray, JSON.stringify(callArgs))}`);
      console.log('');

      try {
        const callStart = Date.now();
        const result = await manager.callTool(callTool, callArgs);
        const callElapsed = Date.now() - callStart;

        console.log(style(ANSI.green, '✓') + ` Tool call completed in ${callElapsed}ms\n`);
        console.log(style(ANSI.bold, 'Result:'));
        console.log(style(ANSI.gray, '─'.repeat(60)));

        // Pretty print result (truncate if too long)
        const resultStr = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
        if (resultStr.length > 2000) {
          console.log(resultStr.substring(0, 2000));
          console.log(style(ANSI.gray, `\n... (truncated, ${resultStr.length - 2000} more chars)`));
        } else {
          console.log(resultStr);
        }
        console.log(style(ANSI.gray, '─'.repeat(60)));
      } catch (err) {
        console.error(style(ANSI.red, '✗') + ` Tool call failed: ${err}`);
      }
    }

    // Summary
    const connected = manager.getConnectedCount();
    const total = entries.length;
    const disabled = entries.filter(([, cfg]) => 'disabled' in cfg && cfg.disabled).length;

    console.log('\n' + style(ANSI.bold, 'Summary:'));
    console.log(`  Total servers: ${total}`);
    console.log(`  Connected: ${style(ANSI.green, String(connected))}`);
    console.log(`  Disabled: ${style(ANSI.gray, String(disabled))}`);
    console.log(`  Failed: ${style(ANSI.red, String(total - connected - disabled))}`);
    console.log(`  Total tools: ${style(ANSI.cyan, String(tools.length))}`);
    console.log('');

  } catch (err) {
    console.error(style(ANSI.red, '✗') + ` MCP initialization failed: ${err}`);
    process.exit(1);
  } finally {
    // Clean up
    await manager.shutdown();
  }
}

main().catch((err) => {
  console.error('Unexpected error:', err);
  process.exit(1);
});
