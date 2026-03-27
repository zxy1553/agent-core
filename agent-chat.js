require("dotenv").config(); 
const readline = require("readline"); 
const { Marked } = require("marked");
const { markedTerminal } = require("marked-terminal");
const { ensureClientInitialized, createAgent, runAgent, allTools, clearAgents, configureLogger, resolveConfig, getConfig } = require("./dist"); 

// Silence console logs, keep file logging
configureLogger({ level: 'info', consoleLevel: 'silent' });

// Setup markdown renderer for terminal
const marked = new Marked(markedTerminal({
  width: 80,
  reflowText: true,
  tab: 2,
}));

/**
 * Render markdown to terminal-friendly output
 */
function renderOutput(text) {
  try {
    return marked.parse(text.trim());
  } catch {
    return text.trim();
  }
}

/**
 * Main entry point - async to allow config loading
 */
async function main() {
  let configInfo = '';
  
  try {
    // Load config from agent-core.json (async)
    await resolveConfig();
    const cfg = getConfig();
    ensureClientInitialized(cfg); // Initialize with config
    const provider = cfg.provider || 'default';
    const providerConf = cfg.providers?.[provider];
    const model = cfg.model || providerConf?.model || 'unknown';
    configInfo = `\n   Provider: ${provider}, Model: ${model}`;
  } catch (e) {
    // Fallback to legacy env var initialization
    console.error('Config load error:', e.message);
    const { initializeClient } = require("./dist");
    initializeClient({ apiKey: process.env.TIMI_API_KEY, baseURL: process.env.TIMI_BASE_URL }); 
    configInfo = '\n   (Using legacy env var config)';
  }

  clearAgents(); 
  const agent = createAgent({ 
    name: "StandaloneAgent", 
    instructions: "You are a helpful assistant. Format responses with markdown when appropriate.", 
    tools: allTools 
  }); 

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout }); 
  console.log(`\n🤖 Agent started with ${allTools.length} tools.${configInfo}`);
  console.log(`   Type your message, or "exit" to quit.\n`); 

  const ask = () => rl.question("\x1b[36mYou>\x1b[0m ", async (q) => { 
    if (q.trim().toLowerCase() === "exit") { 
      console.log("\nBye! 👋\n");
      rl.close(); 
      process.exit(0); 
      return; 
    } 
    try { 
      console.log();
      const result = await runAgent(agent, q); 
      console.log("\x1b[33m━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\x1b[0m");
      console.log(renderOutput(result.output)); 
      console.log("\x1b[33m━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\x1b[0m\n");
    } catch (e) { 
      console.error("\x1b[31mError:\x1b[0m", e?.message || e); 
    } 
    ask(); 
  }); 

  ask();
}

main().catch(e => {
  console.error('Fatal error:', e);
  process.exit(1);
});
