# TUI Design Document

> Feature ID: 68 | Phase: Frontend | Priority: P1
> Dependencies: Feature 12 (HTTP/SSE Adapter)

---

## 1. 目标

为 agent-core 构建一个基于 React + Ink 的终端 UI，提供 Gemini CLI / Claude Code 级别的交互体验。

**不做什么：**
- 不改动 core 代码（纯消费者，通过 HTTP/SSE）
- 不做 Web UI（已有 `web/index.html`）
- 不做 VS Code 扩展（Phase 11 的事）

---

## 2. 参考项目对比

| 能力 | Gemini CLI | Claude Code | 我们的目标 |
|------|-----------|-------------|-----------|
| 流式文本输出 | React re-render | React re-render | React re-render |
| Markdown 渲染 | 专用 Markdown 组件 | Ink 富文本 | ink-markdown 或自定义 |
| 代码块高亮 | 语法着色 | 语法着色 | chalk + 简单高亮 |
| Tool 进度 | Spinner + 名称 + 耗时 | Spinner + 折叠卡片 | Spinner + 名称 + 耗时 |
| Tool Approval | 确认对话框（Y/n） | 确认对话框（Y/n/Always） | Y/n 确认 |
| Thinking 展示 | 折叠区 | 折叠灰色文本 | 灰色斜体可折叠 |
| Plan 面板 | 无 | 无（内置 todowrite） | checklist 面板 |
| 状态栏 | 模型 + token | 模型 + 任务 + 仓库 | 模型 + token + cost + mode |
| 输入框 | 底部 TextInput | 底部 TextInput | 底部 TextInput |
| 历史消息 | Static 组件（不重绘） | Static 组件 | Static 组件 |
| 斜杠命令 | 有 | 有 | 有 |
| Ctrl+C | 中断 | 中断 | 中断 |
| 布局引擎 | Yoga (Flexbox) | Yoga (Flexbox) | Yoga (Flexbox) via Ink |

---

## 3. 界面设计

### 3.1 整体布局

```
┌─────────────────────────────────────────────────────────────┐
│  agent-core  ●  claude-sonnet-4-6(Venus)  |  code  |  1.2k tokens  $0.03  │  <- Header
├─────────────────────────────────────────────────────────────┤
│                                                             │
│  You> 帮我重构 logger.ts 的 child 传播机制                    │  <- Static (历史消息)
│                                                             │
│  ● read_file (path: src/logger.ts)              done 0.2s  │  <- ToolCallCard (完成)
│  ● grep_search (pattern: "child")               done 0.1s  │
│                                                             │
│  Agent>                                                     │  <- MessageBubble (assistant)
│  我来分析一下当前的 logger 架构：                              │
│                                                             │
│  ## 当前问题                                                 │  <- Markdown 渲染
│  `child()` 方法在创建时 **snapshot** 了 parent 的             │
│  `consoleLevel`，后续 `reconfigure()` 不会传播...            │
│                                                             │
│  ```typescript                                              │  <- 代码块
│  child(subNamespace: string): Logger {                      │
│    const child = new Logger(...);                           │
│    child._parent = this; // <-- 新增                        │
│  }                                                          │
│  ```                                                        │
│                                                             │
│  ◐ edit_file (path: src/logger.ts)             running...   │  <- ToolCallCard (进行中)
│                                                             │
│  ┌─ Approval Required ──────────────────────────────────┐   │  <- ApprovalPrompt
│  │  write_file                                          │   │
│  │  path: src/logger.ts                                 │   │
│  │  content: (245 lines)                                │   │
│  │                                                      │   │
│  │  [Y] Allow    [n] Deny    [a] Always allow           │   │
│  └──────────────────────────────────────────────────────┘   │
│                                                             │
│  [Plan] ──────────────────────────                          │  <- PlanPanel (可选)
│  [x] 分析现有 logger 架构                                    │
│  [>] 修改 child() 方法添加 _parent 引用                      │
│  [ ] 更新 _log() 使用 _effectiveConsoleLevel                 │
│  [ ] 更新测试                                                │
│                                                             │
├─────────────────────────────────────────────────────────────┤
│  You [claude-sonnet-4-6] (code)> █                          │  <- InputArea
└─────────────────────────────────────────────────────────────┘
```

### 3.2 各区域说明

#### Header（顶部状态栏）
- 左侧：项目名 + 连接状态绿点（●/○）
- 中间：模型名 + 协作模式 (plan/code/execute)
- 右侧：累计 token 数 + 累计 cost
- 单行，border-bottom

#### ChatView（主聊天区）
- 占据中间所有空间，垂直滚动
- **已完成的消息用 `<Static>`**：Ink 不会重绘这些，性能关键
- **当前流式消息用普通组件**：每个 content_delta 触发 re-render

#### MessageBubble（消息气泡）
- **User**: `You>` 前缀，白色文字
- **Assistant**: `Agent>` 前缀，正常文字 + Markdown 渲染
- **System**: 灰色居中（如 "Run started", "Session saved"）
- **Error**: 红色前缀

#### ToolCallCard（工具执行卡片）
- Running: `◐ tool_name (key: value)  running...` 带旋转 spinner
- Done: `● tool_name  done 1.2s` 绿色
- Error: `✗ tool_name  failed 0.5s` 红色
- 单行紧凑显示，不需要边框

#### ApprovalPrompt（审批提示）
- 有边框的高亮块
- 显示工具名 + 前 5 个参数
- 底部选项：[Y] Allow  [n] Deny  [a] Always allow
- 键盘捕获：y/n/a 按键即响应，不需要 Enter
- **阻塞所有其他输入**直到决策完成

#### ThinkingBlock（思考展示）
- 灰色斜体文字
- 前缀 `[thinking]`
- 可折叠（默认展开最后 3 行）

#### PlanPanel（计划面板）
- 可选显示（当 plan_update 事件到达时出现）
- checklist 格式：`[x]` / `[>]` / `[ ]`
- 紧凑显示在 ChatView 底部

#### InputArea（输入区）
- 底部固定
- 格式：`You [model_name] (mode)> `
- 多行支持（Shift+Enter 换行，Enter 提交）
- 斜杠命令自动补全（`/` 触发命令列表）

---

## 4. 交互流程

### 4.1 正常对话流程

```
1. 用户输入文字 + Enter
2. InputArea 禁用，Header 显示 "Running..."
3. POST /sessions/:id/messages
4. SSE 事件流开始：
   - content_delta → 累积到当前 MessageBubble，实时 re-render
   - content_done → 完成 Markdown 渲染，移入 Static
   - tool_call_start → 添加 ToolCallCard (spinner)
   - tool_call_done → 更新 ToolCallCard (done/error)
   - usage → 更新 Header token/cost
5. run_complete → InputArea 重新启用
```

### 4.2 Tool Approval 流程

```
1. tool_approval_request 事件到达
2. 显示 ApprovalPrompt（有边框的高亮块）
3. 所有键盘输入被 ApprovalPrompt 捕获
4. 用户按 y/n/a
5. POST /sessions/:id/approve { requestId, approved }
6. ApprovalPrompt 消失，显示 "Approved" / "Denied"
7. 工具继续执行或跳过
```

### 4.3 斜杠命令

```
/help              - 显示所有命令
/new               - 新建 session
/model             - 显示/切换模型
/mode [plan|code|execute] - 切换模式
/compact           - 手动触发 context 压缩
/sessions          - 列出所有 session
/export [json|md]  - 导出当前 session
/clear             - 清屏
/exit              - 退出
```

### 4.4 Ctrl+C 处理

```
- 运行中：POST /sessions/:id/interrupt，显示 "Interrupted"
- 空闲时第一次：提示 "Press Ctrl+C again to exit"
- 空闲时第二次（1s内）：退出进程
```

---

## 5. 技术架构

### 5.1 为什么是独立子包

| 因素 | 说明 |
|------|------|
| **ESM 约束** | Ink 6.x 是 ESM-only，core 是 CJS，不能直接 import |
| **关注点分离** | TUI 是纯展示层，只消费 HTTP/SSE API |
| **独立迭代** | TUI 可以单独更新、测试、发布 |
| **和 Web UI 对等** | 与 `web/index.html` 同一层级，不同渲染目标 |

### 5.2 通信协议

```
TUI (Ink/React)  ←─ SSE (GET /sessions/:id/events) ─→  Core (HTTP Adapter)
                 ─→ REST (POST /sessions/:id/messages) ─→
                 ─→ REST (POST /sessions/:id/approve)  ─→
                 ─→ REST (POST /sessions/:id/interrupt) ─→
```

与 `web/index.html` 使用**完全相同的 API**。

### 5.3 文件结构

```
tui/
  package.json          # ESM 项目，依赖 ink, react
  tsconfig.json         # module: "NodeNext", jsx: "react-jsx"
  src/
    index.tsx           # 入口：解析 CLI 参数，render(<App />)
    App.tsx             # 根组件：布局 + 状态编排
    hooks/
      useSSE.ts         # EventSource 连接，解析 CoreEventEnvelope
      useSession.ts     # session 生命周期（create/select/messages）
      useAgent.ts       # agent run 状态机（idle/running/approval）
      useKeyboard.ts    # 全局键盘事件（Ctrl+C、快捷键）
    components/
      Header.tsx        # 顶部状态栏
      ChatView.tsx      # 消息列表（Static + 当前流式）
      MessageBubble.tsx # 单条消息渲染
      ToolCallCard.tsx  # 工具执行卡片
      ApprovalPrompt.tsx # 审批交互
      ThinkingBlock.tsx # 思考展示
      PlanPanel.tsx     # 计划 checklist
      InputArea.tsx     # 底部输入框
      MarkdownText.tsx  # 终端 Markdown 渲染组件
    lib/
      api.ts            # HTTP fetch 封装
      types.ts          # CoreEvent 类型定义（从 core 复制）
```

### 5.4 关键技术点

#### Ink 的 `<Static>` 组件
- 已完成的消息放入 `<Static items={history}>`
- Ink 不会重绘 Static 内的内容 = O(1) 渲染
- 只有当前流式消息和输入框被每帧重绘
- 这是 Gemini CLI 的核心性能优化

#### 流式 Markdown 渲染
- 使用 `ink-markdown-es`（专为 Ink + LLM streaming 设计）
- Block 级 memo：已完成的 block 不重绘，只重绘正在生成的 block
- Block 级缓存：useMemo 缓存 marked 词法分析结果
- 智能增量更新：性能开销仅与新增内容成正比，与总文本长度无关
- 纯 ESM，兼容 React 19 + Ink 6

#### Approval 的键盘独占
- ApprovalPrompt 挂载时，用 `useInput` 捕获 y/n/a
- InputArea 检查 `isApprovalPending` 状态，pending 时不渲染

---

## 6. 启动方式

### 方式 A：双终端（开发/调试用）
```bash
# 终端 1：启动 core HTTP 服务器
npm run server

# 终端 2：启动 TUI 连接
npm run tui
```

### 方式 B：一键启动（生产用）
```bash
npm run tui
# index.tsx 自动 spawn child_process 启动 server
# 等 /health 返回 ok 后渲染 UI
```

### 方式 C：连接远程 server
```bash
npm run tui -- --url http://remote-host:3000
```

---

## 7. 里程碑

| 阶段 | 内容 | 预期效果 |
|------|------|---------|
| **M1: 骨架** | package 搭建 + App 壳 + 连接检测 | 终端显示 Header + "Connecting..." |
| **M2: 聊天** | SSE hook + 消息发送 + 流式文本 | 能发消息看到流式回复 |
| **M3: 工具** | ToolCallCard + ApprovalPrompt | 看到工具进度，能审批 |
| **M4: 丰富化** | Markdown 渲染 + Thinking + Plan | 完整的渲染体验 |
| **M5: 打磨** | 斜杠命令 + Ctrl+C + 一键启动 | 可日常使用 |

---

## 8. 风险与备选

| 风险 | 影响 | 备选方案 |
|------|------|---------|
| ink-markdown-es 渲染效果不好 | Markdown 显示粗糙 | 降级到 marked + chalk 自写渲染组件 |
| Ink 6.x 在 Windows 上兼容问题 | 布局/颜色异常 | 降级到 Ink 5（如果有 CJS 版本）或用 conpty |
| 流式 re-render 闪烁 | 用户体验差 | 用 Ink 的 incrementalRendering 选项 |
| @inkjs/ui TextInput 功能不足 | 多行输入/历史不支持 | 自己用 useInput + useStdin 手写 |
