# Tool Selection Evolution Path

> Date: 2026-03-30
> Context: agent-core is a to-B digital worker execution engine that connects to 10-50+ MCP servers.
>          It is the "doing" layer — orchestration (task routing, workspace, MR) is external.
> Problem: 128 tool API limit + MCP tools treated as undifferentiated blob

---

## Current State

`toolSelector.ts` has 12 categories but classifies MCP tools as a single `MCP`
category. All MCP tools are included/excluded as a bloc — no semantic filtering.

Built-in tools get intent-based selection (keyword matching on user input).
MCP tools get quantity-based truncation (`maxMcpTools: 50`).

## Industry Solutions (Researched 2026-03-30)

| Approach | Source | Pros | Cons |
|----------|--------|------|------|
| **RAG-MCP** (vector retrieval) | arxiv 2505.03275 | 50% token reduction, 3x accuracy | Needs embedding model + vector DB; degrades >30 servers |
| **MCP Gateway/Proxy** | MCP Manager, Lunar.dev MCPX | Most scalable, role-based, audit | Separate infrastructure component |
| **Embedding Router** | Cline #3081, mcp-agent | Semantic matching, dynamic | Needs embedding model dependency |
| **Tool Groups** | Lunar.dev | Simple, predictable | Manual configuration |
| **Tool Consolidation** | Toolbelt | Reduces count drastically | Requires wrapper MCP server per group |
| **Keyword Classification** | agent-core (current) | Zero dependency | Inaccurate for MCP tools (no description matching) |

## Evolution Plan

### Phase 1: Description-Based + Config-Driven (Current Sprint)

**What**: Upgrade `getToolCategory()` to extract categories from MCP tool
descriptions using keyword matching. Add `categories` field to MCP server config.

**How**:
```typescript
function getToolCategory(tool: ToolDefinition): ToolCategory[] {
  // 1. Hardcoded table (built-in tools)
  if (TOOL_CATEGORIES[tool.name]) return TOOL_CATEGORIES[tool.name];
  
  // 2. Config-driven (user override via mcpServers.*.categories)
  if (tool._serverCategories) return [ToolCategory.MCP, ...tool._serverCategories];
  
  // 3. Description-based keyword matching (automatic)
  if (tool.name.includes('__')) {
    const desc = (tool.description || '').toLowerCase();
    const matched: ToolCategory[] = [ToolCategory.MCP];
    for (const [cat, keywords] of Object.entries(INTENT_KEYWORDS)) {
      if (keywords.some(kw => desc.includes(kw))) {
        matched.push(cat as ToolCategory);
      }
    }
    return matched.length > 1 ? matched : [ToolCategory.MCP];
  }
  
  return [ToolCategory.FILE_EDIT]; // default
}
```

**Config**:
```json
{
  "mcpServers": {
    "codebuddy-mem": {
      "command": "node",
      "args": ["..."],
      "categories": ["memory", "search"]
    },
    "tapd": {
      "url": "https://...",
      "categories": ["planning"]
    }
  }
}
```

**Compatibility**: Config categories are optional. When absent, falls back to
description keyword matching. When that finds nothing, defaults to `MCP` only
(current behavior preserved).

### Phase 2: Embedding-Based Semantic Routing

**When**: When Phase 1 keyword matching proves insufficient (expected at >50 MCP tools).

**What**: Add optional `EmbeddingProvider` interface. On MCP tool discovery,
embed all tool descriptions into a local vector index. On each task, embed the
task description and retrieve top-K most relevant tools.

**Key design decisions**:
- Embedding model runs locally (all-MiniLM-L6-v2, ~22MB, no API call)
- Vector index built once at MCP init, stored in memory
- Falls back to Phase 1 keyword matching when embedding unavailable
- Configuration: `toolSelector.strategy: 'embedding' | 'keyword' | 'auto'`

**Interface**:
```typescript
interface ToolSelectionStrategy {
  name: string;
  select(allTools: ToolDefinition[], query: string, maxTools: number): ToolDefinition[];
}
```

### Phase 3: MCP Gateway Integration

**When**: Enterprise deployment with multi-tenant, role-based tool access.

**What**: agent-core becomes a Gateway client. The Gateway pre-filters tools
before agent-core sees them. agent-core's toolSelector becomes a secondary
filter (defense in depth).

**Architecture**:
```
Task Config (role: "frontend-dev", tenant: "team-a")
    |
    v
MCP Gateway (filters by role → 30 tools from 200)
    |
    v
agent-core toolSelector (further filters by intent → 20 tools)
    |
    v
LLM (sees 20 tools)
```

**Key design decisions**:
- Gateway is a separate deployable (not built into agent-core)
- agent-core talks to Gateway via standard MCP protocol (transparent)
- Gateway adds HTTP headers for role/tenant (agent-core passes through from task config)
- agent-core's local toolSelector remains active as secondary filter
- No agent-core code change needed if Gateway presents as standard MCP server

**This is the cleanest path**: the Gateway IS an MCP server that proxies
other MCP servers. agent-core doesn't need to know it's talking to a Gateway
vs a direct server.

---

## Decision Log

| Date | Decision | Rationale |
|------|----------|-----------|
| 2026-03-30 | Phase 1 first, no strategy interface | YAGNI; future shape uncertain |
| 2026-03-30 | Config categories at server level, not tool level | Server authors know their tools' domains; per-tool config is too granular |
| 2026-03-30 | Gateway as separate component | agent-core is a runtime, not a platform; separation of concerns |
| 2026-03-30 | Keyword matching as permanent fallback | Zero dependency, works offline, acceptable accuracy for <50 tools |
