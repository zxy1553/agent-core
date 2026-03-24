require("dotenv").config(); 
const readline = require("readline"); 
const { initializeClient, createAgent, runAgent, allTools, clearAgents, configureLogger } = require("./dist"); 

// Silence console logs, keep file logging
configureLogger({ level: 'info', consoleLevel: 'silent' });

clearAgents(); 
initializeClient({ apiKey: process.env.TIMI_API_KEY, baseURL: process.env.TIMI_BASE_URL }); 
const agent = createAgent({ name: "StandaloneAgent", instructions: "You are a helpful assistant.", tools: allTools }); 

const rl = readline.createInterface({ input: process.stdin, output: process.stdout }); 
console.log(`Agent started with ${allTools.length} tools. Type your message, or type exit to quit.`); 

const ask = () => rl.question("You> ", async (q) => { 
  if (q.trim().toLowerCase() === "exit") { 
    rl.close(); 
    process.exit(0); 
    return; 
  } 
  try { 
    const result = await runAgent(agent, q); 
    console.log("Agent>", result.output); 
  } catch (e) { 
    console.error("Error:", e?.message || e); 
  } 
  ask(); 
}); 

ask();
