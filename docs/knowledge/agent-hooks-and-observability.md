# Agent Hooks 与可观测性 -- 原理、实现与实践

> 基于 codex、gemini-cli、opencode、aider 四个项目的真实源码分析总结。

---

## 1. 什么是 Agent Hooks

Agent Hooks 是一种机制，允许外部代码在 **Agent 执行流水线的关键节点** 介入。它使用户/插件能够在不修改 Agent 源码的前提下，**拦截、修改甚至中止** Agent 的行为。

一句话概括：**在 Agent 执行流水线的预定义位置，执行用户注册的外部代码。**

核心要素：
- **时机 (When)**：框架定义了哪些执行节点对外暴露 hooks
- **接口 (What)**：hook 接收什么参数、返回什么结果
- **注册 (How)**：用户如何把自己的函数挂载上去

本质是 **拦截器模式 (Interceptor Pattern)** -- 框架在每个关键执行节点暂停，把当前上下文传给已注册的 hooks，再根据 hook 的返回值决定继续、修改还是中止。

---

## 2. Hooks 分类

### 2.1 按能力分：观察型 vs 控制型

这是最根本的分类维度。

**观察型 Hooks** -- 只能看，不能改：

- 触发后返回值被忽略或不被读取
- 例子：
  - gemini-cli 的 `SessionStart`、`SessionEnd`、`Notification` 事件 -- 返回值中没有 `decision: deny` 语义
  - codex 的通知 hook（发射后不管，甚至不读 stdout）
  - codex 的事件通道（`EventMsg::TurnStarted`、`EventMsg::AgentMessage` 等）-- 消费者只能接收事件

**控制型 Hooks** -- 能改数据，能阻断流程：

- hook 的返回值 **直接影响** Agent 后续行为
- 例子：
  - gemini-cli 的 `BeforeTool` -- hook 可返回 `decision: "deny"` 阻止工具执行，或通过 `hookSpecificOutput.tool_input` 修改工具参数
  - gemini-cli 的 `AfterAgent` -- hook 可拒绝 Agent 的回复，用 reason 作为新 prompt 让 Agent 重做
  - opencode 的 `tool.execute.before` -- hook 直接修改 output 对象来改变行为
  - agent-core 的 `onToolApproval` -- 返回 allow/deny/modify 直接决定工具是否执行

### 2.2 按生命周期节点分

gemini-cli 定义了最完整的 hook 事件体系：

```
会话级:     SessionStart / SessionEnd
Agent 级:   BeforeAgent / AfterAgent
模型级:     BeforeModel / AfterModel / BeforeToolSelection
工具级:     BeforeTool / AfterTool
上下文级:   PreCompress
横切面:     Notification
```

每个节点既可以是观察型也可以是控制型，取决于具体实现。

### 2.3 按数据流向分：单向 vs 双向 vs 拉取

| 类型 | 数据流 | 例子 |
|------|--------|------|
| 单向（发射后不管） | Agent -> Hook | codex 通知（JSON 作为 CLI 参数传入，不读返回值） |
| 双向（请求-响应） | Agent -> Hook -> Agent | gemini-cli BeforeTool（stdin 传入 JSON，stdout 读出 JSON，exit code 决定结果） |
| 拉取式（协作交替） | Agent yield <-> Consumer next | gemini-cli Turn.run（AsyncGenerator yield 事件，消费者 for-await 拉取） |

---

## 3. Hooks 实现方式

从工作区的 5 个项目中深入挖掘，总结出 **9 种不同的实现方式**。其中前 5 种是基础模式，后 4 种是在更深入分析后发现的进阶模式。

### 3.1 进程内回调 (agent-core, opencode)

hook 是与 Agent 运行在同一进程中的 TypeScript/JavaScript 函数，直接调用。

agent-core 的 `RunHooks` 接口：

```typescript
export interface RunHooks {
  onBeforeTurn?: (ctx: TurnContext) => void | Promise<void>;
  onAfterTurn?: (ctx: TurnContext, response: TurnResult) => void | Promise<void>;
  onBeforeToolExec?: (toolName, args, ctx) => boolean | Promise<boolean>;
  onAfterToolExec?: (toolName, args, result, ctx) => string | void | Promise<string | void>;
  onToolApproval?: (request) => ToolApprovalResult | Promise<ToolApprovalResult>;
}
```

在 runner.ts 中直接调用：

```typescript
const decision = await hooks.onToolApproval(approvalReq);
const shouldProceed = await hooks.onBeforeToolExec(tool.name, args, turnCtx);
const transformed = await hooks.onAfterToolExec(tool.name, args, result, turnCtx);
```

opencode 的插件系统原理类似 -- 插件是通过 `import()` 加载的 JS/TS 模块，每个模块导出一个函数返回 `Hooks` 对象。触发时遍历所有插件 hooks 依次调用。Hooks 接收 `(input, output)` 参数，**直接修改 output 对象** 来影响 Agent 行为。

**特点**：零序列化开销，hooks 可以直接修改对象引用。

### 3.2 子进程 + stdin/stdout JSON 通信 (gemini-cli)

hook 是一个外部可执行命令（可以是任意语言的脚本），通过 spawn 子进程执行，stdin 传入 JSON 上下文，stdout 读取 JSON 结果。

架构分 4 层：

```
用户配置 (settings.json)
    |
    v
HookRegistry      -- 注册：从配置中解析所有 hook 定义
    |
    v
HookPlanner        -- 规划：按事件名 + matcher 匹配，生成执行计划
    |
    v
HookRunner         -- 执行：spawn 子进程，stdin 传 JSON，stdout 读 JSON
    |
    v
HookAggregator     -- 聚合：合并多个 hook 的结果，产出最终决策
```

配置层 -- 在 settings.json 中声明 hooks：

```json
{
  "hooks": {
    "BeforeTool": [{
      "matcher": "write_file",
      "hooks": [{
        "type": "command",
        "command": "node /path/to/my-hook.js",
        "timeout": 5000
      }]
    }]
  }
}
```

执行层 -- hookRunner 核心逻辑：

```typescript
// 1. 启动子进程
const child = spawn(shellConfig.executable, [...shellConfig.argsPrefix, command], {
  env, cwd: input.cwd, stdio: ['pipe', 'pipe', 'pipe']
});

// 2. 通过 stdin 向 hook 脚本传递上下文数据
child.stdin.write(JSON.stringify(input));
child.stdin.end();

// 3. 从 stdout 读取 hook 的返回值（JSON）
child.stdout.on('data', (data) => { stdout += data.toString(); });

// 4. 根据退出码判定结果
//    exit 0 = 成功，解析 stdout JSON
//    exit 2 = 阻断，用 stderr 作为拒绝原因
//    其他   = 警告，继续执行
```

规划层 -- hookPlanner 支持正则匹配：

```typescript
private matchesToolName(matcher: string, toolName: string): boolean {
  try {
    const regex = new RegExp(matcher);
    return regex.test(toolName);
  } catch {
    return matcher === toolName;  // 回退到精确匹配
  }
}
```

**特点**：不限语言，进程隔离，但有启动开销和序列化成本。

### 3.3 子进程 + CLI 参数传递 (codex 通知)

codex 的 user_notification.rs 用了第三种方式 -- 把 JSON 序列化为 **命令行参数** 传给外部程序：

```rust
fn invoke_notify(&self, notify_command: &[String], notification: &UserNotification) {
    let json = serde_json::to_string(&notification)?;
    let mut command = std::process::Command::new(&notify_command[0]);
    command.args(&notify_command[1..]);
    command.arg(json);           // JSON 作为 CLI 参数，不是 stdin
    command.spawn();             // 发射后不管，不等待返回
}
```

**与方式 3.2 的关键区别**：(a) JSON 通过命令行参数传递，不是 stdin；(b) 发射后不管，不读返回值。这意味着它是 **单向通知型** -- hook 无法影响 Agent 行为，只能被动接收通知。

### 3.4 异步 Channel 事件流 (codex 核心架构)

codex 的主架构不用回调函数，而是用 **异步 mpsc channel** 在 Agent 核心和消费者（TUI / app-server / MCP server）之间传递结构化事件：

```rust
// Session 通过 channel sender 发出事件
pub(crate) async fn send_event(&self, turn_context: &TurnContext, msg: EventMsg) {
    let event = Event { id: turn_context.sub_id.clone(), msg };
    self.tx_event.send(event).await;
}

// 消费者通过 channel receiver 接收事件
pub async fn next_event(&self) -> CodexResult<Event> {
    self.rx_event.recv().await.map_err(|_| CodexErr::InternalAgentDied)
}
```

EventMsg 是一个枚举，有几十个变体（AgentMessage、ToolCallBegin、ToolCallEnd、TurnStarted、TurnComplete 等），覆盖了整个 Agent 生命周期。

**特点**：完全异步、解耦，消费者和 Agent 可以在不同线程/进程中。消费者只能观察和响应事件，无法直接拦截或修改 Agent 的行为流程（控制流通过另一个反向通道 -- Submission/Op 处理）。

### 3.5 依赖注入 / 策略对象 (aider)

aider 没有显式的 "hooks" 系统，但通过 **依赖注入一个 `InputOutput` 对象** 达到类似效果。`Coder` 类通过构造函数接收 `io` 对象：

```python
coder = Coder.create(
    main_model=main_model,
    io=io,           # 注入 IO 策略对象
)
```

`io` 对象控制所有的输入输出行为（`tool_output`、`tool_error`、`confirm_ask` 等）。替换 `io` 实现就等于替换了整套 hooks。比如在 GUI 模式下，用 `CaptureIO` 替代默认的终端 IO，就实现了行为定制。

**特点**：没有 "注册/触发" 的 hook 语义，通过 OOP 多态/策略模式达到相同效果。更传统但也更简单。

### 3.6 进程内 EventEmitter / Pub-Sub 事件总线 (gemini-cli coreEvents)

gemini-cli 除了子进程 stdin/stdout 的外部 hooks 机制之外，**内部还有一套完全不同的 hooks 机制** -- 基于 Node.js `EventEmitter` 的进程内事件总线。

gemini-cli 的 `coreEvents` 是一个继承了 `EventEmitter` 的单例，定义了十几种事件类型：

```typescript
export enum CoreEvent {
  HookStart = 'hook-start',
  HookEnd = 'hook-end',
  ModelChanged = 'model-changed',
  SettingsChanged = 'settings-changed',
  ConsentRequest = 'consent-request',
  AgentsDiscovered = 'agents-discovered',
  // ...
}
```

订阅者用 `coreEvents.on(CoreEvent.HookStart, listener)` 注册，发布者用 `coreEvents.emitHookStart(payload)` 触发。它甚至有一个 `_eventBacklog` 队列 -- 在订阅者还没注册时，事件先缓冲，等订阅者就绪后再 `drainBacklogs()` 一次性投递。

**与方式一（进程内回调）的区别**：回调是"一对一直接调用"，EventEmitter 是"一对多发布-订阅"。agent-core 的 `hooks.onToolApproval()` 只能有一个 handler；而 `coreEvents.on('hook-start')` 可以有任意多个 listener 同时监听。

**与方式四（codex 的 async channel）的区别**：channel 是点对点的（一个 sender 对一个 receiver），EventEmitter 是广播的（一个 emit 对所有 listeners）。channel 天然跨线程，EventEmitter 天然在同一个事件循环内。

**特点**：一对多广播、事件缓冲机制、主要用于内部模块间通信和 UI 层同步。

### 3.7 请求-响应消息总线 / MessageBus + Correlation ID (gemini-cli)

gemini-cli 还有一个 `MessageBus` 用于工具确认（Tool Confirmation），它和 EventEmitter 不同 -- 它支持 **请求-响应模式**。

核心思路是：发布者发出一个带 `correlationId` 的请求消息，然后阻塞等待同一个 `correlationId` 的响应消息。这实现了 **在异步消息总线上做同步的请求-响应通信**：

```typescript
async request<TRequest, TResponse>(
  request: Omit<TRequest, 'correlationId'>,
  responseType: TResponse['type'],
  timeoutMs: number = 60000,
): Promise<TResponse> {
  const correlationId = randomUUID();
  return new Promise((resolve, reject) => {
    const responseHandler = (response: TResponse) => {
      if (response.correlationId === correlationId) {
        resolve(response);  // correlationId 匹配，返回
      }
    };
    this.subscribe(responseType, responseHandler);
    this.publish({ ...request, correlationId });
  });
}
```

更关键的是，MessageBus 内部集成了一个 `PolicyEngine`。当收到工具确认请求时，它先查策略引擎：
- `ALLOW` -> 直接自动放行，不打扰用户
- `DENY` -> 直接拒绝
- `ASK_USER` -> 把请求转发给 UI，由用户决定

**与方式一（回调）的区别**：回调是同步的函数调用链，MessageBus 是异步的消息交换，支持超时、相关性匹配、策略自动裁决。

**与方式二（子进程 stdin/stdout）的区别**：子进程 hook 适合跨语言的外部扩展，MessageBus 适合同进程内多模块之间的工具审批协调（比如 Agent core 和 UI 层之间）。

**特点**：带策略引擎的异步确认闸门，特别适合 Agent 的工具审批场景。

### 3.8 AsyncGenerator / 流式迭代器 (gemini-cli Turn.run)

gemini-cli 的 turn 执行不是用回调、不是用事件发射，而是用 **AsyncGenerator（异步生成器）** 以 `yield` 的方式向消费者逐个推送事件：

```typescript
async *run(modelConfigKey, req, signal): AsyncGenerator<ServerGeminiStreamEvent> {
  for await (const streamEvent of responseStream) {
    if (streamEvent.type === 'retry') {
      yield { type: GeminiEventType.Retry };
      continue;
    }
    // ...
    yield { type: GeminiEventType.Content, value: text, traceId };
    // ...
    yield { type: GeminiEventType.ToolCallRequest, value: toolCallInfo };
  }
}
```

消费者用 `for await (const event of stream)` 消费：

```typescript
for await (const event of responseStream) {
  if (event.type === GeminiEventType.Content) { /* 处理文本 */ }
  else if (event.type === GeminiEventType.ToolCallRequest) { /* 收集工具调用 */ }
}
```

**这和其他方式的根本区别**：生产者和消费者共享同一个执行流的控制权。`yield` 暂停生产者，把控制权交给消费者；消费者处理完后，通过 `for await` 的下一次迭代把控制权还给生产者。这是一种 **协作式的、拉取模型（pull-based）** 的事件传递方式。

对比其他方式的数据流：
- 回调 / EventEmitter 是推送模型（push-based）-- 生产者主动推数据给消费者
- Channel 也是推送模型 -- sender push, receiver await
- AsyncGenerator 是拉取模型（pull-based）-- 消费者主动拉取下一个事件，生产者在 yield 处暂停等待

**特点**：pull-based 模式，生产消费共享控制流，天然适合 Agent 的流式 LLM 响应场景。

### 3.9 网络代理 Hook / Network Proxy + Policy Decider (codex)

codex 的 `codex-network-proxy` 实现了一种非常独特的 hook 方式 -- 在 **网络代理层** 放置策略 hook。

它不是在 Agent 代码层面放 hook，而是在 Agent 的所有出站网络流量上做拦截。核心是一个 `NetworkPolicyDecider` trait：

```rust
#[async_trait]
pub trait NetworkPolicyDecider: Send + Sync + 'static {
    async fn decide(&self, req: NetworkPolicyRequest) -> NetworkDecision;
}
```

使用方式是通过 builder 模式注入策略闭包：

```rust
let proxy = NetworkProxy::builder()
    .policy_decider(|request: NetworkPolicyRequest| async move {
        if let Some(command) = request.command.as_deref() {
            if command.starts_with("curl ") {
                return NetworkDecision::Allow;
            }
        }
        NetworkDecision::Deny { reason: "policy_denied".to_string() }
    })
    .build()
    .await?;
```

**与其他方式的区别**：其他所有方式都是在 **Agent 应用层** 放 hook，而这个是在 **基础设施层** 放 hook。Agent 代码和 LLM 调用完全不知道自己的网络请求被审查了。这是一种 **透明代理式** 的 hook -- 它拦截的不是 Agent 的函数调用，而是 Agent 发出的 TCP/HTTP 连接。

这在 Agent 安全场景中意义重大 -- 即使 Agent 代码本身没有任何 hook 机制，你依然可以通过网络层代理来控制它能访问哪些外部资源。这是唯一一种 **不需要 Agent 框架任何配合** 就能实现控制型 hook 的方式。

**特点**：基础设施层透明拦截，Agent 无感知，唯一不依赖框架配合的控制型 hook。

### 3.10 九种实现方式对比

| # | 方式 | 通信模型 | 代表 | 观察/控制 | 核心特征 |
|---|------|---------|------|----------|---------|
| 1 | 进程内回调 | 同步/异步函数调用 | agent-core, opencode | 两者皆可 | 最简单、最直接 |
| 2 | 子进程 stdin/stdout | 双向 JSON 管道 | gemini-cli | 两者皆可 | 跨语言、进程隔离 |
| 3 | 子进程 CLI 参数 | 单向 fire-and-forget | codex (通知) | 仅观察 | 零等待、纯通知 |
| 4 | 异步 Channel | 点对点 mpsc | codex (核心) | 主要观察 | 跨线程、天然异步 |
| 5 | 策略对象注入 | OOP 多态 | aider | 两者皆可 | 无显式 hook 语义 |
| 6 | EventEmitter / Pub-Sub | 一对多广播 | gemini-cli (coreEvents) | 主要观察 | 多订阅者、事件缓冲 |
| 7 | 消息总线 + 相关 ID | 异步请求-响应 | gemini-cli (MessageBus) | 控制 | 带策略引擎的确认闸门 |
| 8 | AsyncGenerator | 拉取式协作 | gemini-cli (Turn.run) | 观察 | pull-based，生产消费共享控制流 |
| 9 | 网络代理 Hook | 透明流量拦截 | codex (network-proxy) | 控制 | 基础设施层，Agent 无感知 |

### 3.11 九种方式的层级关系

```
应用层 hooks（在 Agent 代码中）
  |-- 直接调用：方式 1（回调）、方式 5（策略对象）
  |-- 事件驱动：方式 6（EventEmitter）、方式 4（Channel）、方式 7（MessageBus）
  |-- 流式协作：方式 8（AsyncGenerator）

外部扩展 hooks（跨进程）
  |-- 双向：方式 2（子进程 stdin/stdout）
  |-- 单向：方式 3（子进程 CLI 参数）

基础设施层 hooks（Agent 无感知）
  |-- 方式 9（网络代理）
```

三层越往下，对 Agent 框架的要求越低：
- 应用层 hooks 需要 Agent 框架主动暴露接口
- 外部扩展 hooks 需要 Agent 框架支持配置外部命令
- 基础设施层 hooks **不需要 Agent 框架的任何配合**

---

## 4. Agent 可观测性

### 4.1 Tracing / Span 核心概念

Tracing 是一种 **结构化嵌套计时日志**。核心概念：

- **Trace**：一次完整请求的端到端记录（如从用户发送 prompt 到 Agent 返回结果）
- **Span**：一个 trace 内的嵌套时间段（如 "LLM 调用" 是一个 span，"工具执行" 是另一个 span，两者嵌套在父级 "turn" span 下）
- 每个 span 记录：开始时间、结束时间、输入、输出、属性（如模型名、token 数）、错误

gemini-cli 的 `trace.ts` 中 `runInDevTraceSpan` 是一个典型实现：

```typescript
await runInDevTraceSpan({ name: 'my-custom-span' }, async ({ metadata }) => {
  metadata.input = { key: 'value' };
  metadata.attributes['gen_ai.request.model'] = 'gemini-4.0-mega';
  const output = await somethingRisky();
  metadata.output = output;
  return output;
});
```

它创建一个 OpenTelemetry span，包裹一段代码块，自动记录输入/输出/耗时/错误。Langfuse 做的事情本质上一样，只是提供了专门针对 LLM 应用可视化的 SaaS 后端和 UI。

### 4.2 Tracing 与 Hooks 的关系

Tracing 和 hooks 解决的是不同层面的问题，但它们有交叉，实践中经常协作。

**关键区别**：

| | Tracing/Span | Hooks |
|---|---|---|
| **谁写代码** | 框架开发者埋点 | 用户/插件开发者写 hooks |
| **能否修改 Agent 行为** | 不能 -- 纯观察 | 能（控制型 hooks） |
| **数据去向** | 发送到后端（Jaeger/Langfuse/GCP） | 在 Agent 进程/子进程内执行 |
| **粒度** | 任意，开发者想在哪埋就在哪埋 | 只在预定义的生命周期节点触发 |
| **目的** | 事后分析、调试、监控 | 实时干预、拦截、定制 |

**交叉点**：观察型 hooks 和 tracing 高度重叠。gemini-cli 的 `HookEventHandler` 在运行完所有 hooks 后，将每个 hook 的执行结果记录为一条遥测事件 -- 这意味着 **hooks 系统本身也被 tracing 观测**。Hooks 和 tracing 不互斥，而是处于不同层级。

**协作关系图**：

```
Agent 执行流水线
|
+-- [内建埋点] -------------------> OpenTelemetry Span --> Langfuse/Jaeger/GCP
|   (源码中直接调用 trace API)         (结构化嵌套计时)
|
+-- [观察型 Hooks] ----------------> 用户代码 -----------> 用户自己的后端
|   (SessionEnd, Notification...)      (可调 Langfuse SDK)   (或什么都不做)
|
+-- [控制型 Hooks] ----------------> 用户代码 -----------> 返回决策给 Agent
    (BeforeTool, AfterAgent...)        (deny/modify/allow)    (改变 Agent 行为)
```

---

## 5. 观测 Agent 的四种策略

### 5.1 策略一：API 代理 (Proxy Gateway)

**原理**：不碰 Agent 代码，只把 Agent 的 LLM API baseURL 从 `api.openai.com` 改成 `ai-gateway.helicone.ai`。所有请求先经过网关，网关自动记录输入/输出/延迟/token 数，再转发到真正的 LLM 供应商。

```
Agent --> Helicone Gateway --> OpenAI/Anthropic API
                |
                v
        Helicone Dashboard（观测所有数据）
```

**优点**：几乎零侵入。只需要 Agent 允许配置 LLM API 的 baseURL。

**局限**：
- 只能看到 LLM 请求/响应层面的数据；看不到内部的工具执行细节、turn 逻辑、会话管理等
- 请求转发型代理有风险：API Key 经过第三方服务器，可能违反 API 提供商的服务条款，数据合规隐患
- 客户端异步上报型则没有这些问题（请求直达 API 提供商，数据异步上报）

**代表**：Helicone Gateway、Portkey、LiteLLM Proxy

### 5.2 策略二：框架内建埋点

**原理**：框架代码在开发时就直接使用 OpenTelemetry API 在关键位置创建 span。

gemini-cli 的遥测 SDK 初始化支持多种导出器（OTLP gRPC/HTTP、GCP Cloud Trace、File、Console）：

```typescript
spanExporter = new OTLPTraceExporterHttp({
  url: parsedEndpoint,   // 可以指向 Langfuse / Jaeger / 任意 OTLP 后端
});
spanProcessor = new BatchSpanProcessor(spanExporter);
```

opencode 也有 `experimental.openTelemetry` 配置项 -- 启用后，通过 AI SDK 的每次 LLM 调用都会自动生成 OpenTelemetry span。

**优点**：可以看到 Agent 内部任意粒度的数据 -- 每个 turn、每次工具调用、每次 LLM 请求都可以是一个 span，嵌套父子关系形成完整的调用树。

**局限**：需要框架开发者在开发期 **主动** 埋入 OpenTelemetry span。可观测性必须在架构设计阶段作为一等公民规划，后期补加成本很高。

**代表**：gemini-cli OTel、opencode OTel

### 5.3 策略三：通过 Hooks/插件注入观测代码

**原理**：用户编写插件，挂载到 Agent 的 hook 节点上，在 hook 内注入观测逻辑。

opencode 的 Helicone Session 插件：

```typescript
export const HeliconeSessionPlugin: Plugin = async (ctx) => {
  return {
    "middleware.request": async (input, output) => {
      output.headers["Helicone-Session-Id"] = ctx.sessionId;
      output.headers["Helicone-Session-Name"] = ctx.sessionName;
    }
  }
}
```

**优点**：不需要修改框架代码；用户在 hook 里想写什么采集逻辑都行。

**局限**：只能覆盖 hooks 暴露的节点；Agent 必须提供 hooks/插件接口。

**与策略二的区别**：策略二是框架自己给自己埋点，用户只需配置导出端点；策略三是框架提供 hook 口子，用户自己写采集逻辑。

### 5.4 策略四：SDK 包装 / Monkey Patching

**原理**：在代码层替换/包装底层 LLM SDK 的方法，在调用前后自动采集数据。Agent 代码不需要改，请求也不经过第三方服务器。

```python
# 原来：import openai
# 改为：
from langfuse.openai import openai  # 只改这一行

# 后面的代码完全不变
client = openai.OpenAI()
response = client.chat.completions.create(
    model="gpt-4",
    messages=[{"role": "user", "content": "hello"}]
)
```

Langfuse 内部大致做了这样的事：

```python
original_create = openai.ChatCompletion.create

def wrapped_create(*args, **kwargs):
    span = langfuse.start_span("llm-call")
    span.input = kwargs          # 记录输入
    result = original_create(*args, **kwargs)  # 调用原始方法
    span.output = result         # 记录输出
    span.end()
    return result                # 原样返回，Agent 完全无感

openai.ChatCompletion.create = wrapped_create  # 替换原始方法
```

**谁来做**：是观测平台（Langfuse/Helicone）做的，不是 Agent 开发者。用户只需要改一行 import。

**优点**：Agent 开发者什么都不用做；深度观测中侵入性最低。

**局限**：
- 需要动态语言支持运行时方法替换（Python/JS 可以，Rust/Go/Java 困难）
- 需要 Agent 用的 SDK 是观测平台已经封装好的（openai/anthropic/litellm 有现成的 wrapper；自定义 HTTP 调用就没有）

**代表**：Langfuse Python `@observe`、Langfuse OpenAI wrapper

### 5.5 四种策略对比

| | 策略一：API 代理 | 策略二：内建埋点 | 策略三：Hooks/插件 | 策略四：SDK 包装 |
|---|---|---|---|---|
| **谁来做** | 用户配置 URL | 框架开发者 | 框架开发者 + 用户 | 观测平台 + 用户 |
| **Agent 开发工作量** | 零 | 在代码中埋 span | 暴露 hook 接口 | 零 |
| **侵入性** | 几乎为零 | 内建于框架 | 低 | 低（改一行 import） |
| **能看到** | 只有 LLM 请求/响应 | 完整 Agent 生命周期 | 取决于 hook 覆盖范围 | 仅 LLM SDK 层 |
| **看不到** | 工具执行、内部逻辑 | 只有开发者埋了点的地方 | 没有暴露 hook 的地方 | Agent 内部逻辑 |

### 5.6 拦截层级图

```
        你的 Agent 代码
             |
     [策略三：Hooks]  <-- Agent 框架暴露的扩展点
             |
        LLM SDK (openai, anthropic...)
             |
     [策略四：SDK 包装]  <-- 替换/包装 SDK 方法
             |
        HTTP 请求
             |
     [策略一：API 代理]  <-- 网络层拦截
             |
        API 提供商 (OpenAI, Anthropic...)

     [策略二：内建埋点]  <-- 遍布框架代码各处，不在某一层
```

拦截层级越低，对 Agent 的侵入性越低，但能获取的上下文越少（只有 HTTP 级别的请求/响应）。拦截层级越高（hooks、内建埋点），信息越丰富（turn 逻辑、工具调用链、会话状态），但需要 Agent 框架的配合越多。

---

## 6. 现实：观测闭源 Agent 产品 (Cursor / Codex / Claude Code)

### 6.1 为什么策略 2/3/4 基本不可用

这些产品有一个共同特征：**它们是闭源的、打包好的客户端应用**。你改不了它们的源码，改不了它们的 import，加不了 hooks。

- **策略四 (SDK 包装)**：你没有源码。你无法在编译好的二进制文件或打包好的 Electron 应用中把 `import openai` 改成 `from langfuse.openai import openai`。
- **策略三 (Hooks)**：这些产品通常没有向终端用户暴露观测用的 hook 接口。Codex 有事件通道和通知 hook，但那是给开发者/集成者用的。Claude Code 和 Cursor 目前没有公开的针对 Agent 内部的 hooks/插件系统。
- **策略二 (内建埋点)**：这些产品内部大概率都有遥测（供自己用来改进产品），但它们 **不会把这些数据暴露给你**。Cursor 的遥测数据发往 Cursor 的后端；Claude Code 的遥测数据发往 Anthropic 的后端。

### 6.2 唯一可行的路径：网络层拦截

对于闭源 Agent 产品，你唯一的选择是在网络层拦截：

**方法 A：配置自定义 API 端点** -- 大多数产品允许配置 API Key 和 base URL。把它指向你控制的代理服务器（如 Helicone、Portkey、LiteLLM Proxy）。

**方法 B：本地网络抓包** -- 用 mitmproxy 或 Fiddler 做本地中间人代理，拦截所有 HTTPS 流量。需要安装自签名证书；有些产品可能做了证书固定（certificate pinning），导致无法拦截。

**方法 C：读取日志文件** -- 有些产品会把调试信息写入本地日志文件。你可以写脚本实时解析这些日志并上报到 Langfuse。但这很脆弱 -- 日志格式没有稳定的 API 保证，产品更新可能随时改变格式。

### 6.3 能看到什么 vs 看不到什么

```
你想看到的（理想情况）:
  Session
   |-- Turn 1
   |    |-- System Prompt 构建
   |    |-- LLM 调用 #1 (输入/输出)
   |    |-- 工具: read_file (参数, 结果)
   |    |-- 工具: edit_file (参数, 结果)
   |    |-- LLM 调用 #2 (输入/输出)
   |-- Turn 2
   |    |-- ...

你实际能看到的（通过 API Proxy）:
  LLM 调用 #1 (输入/输出, tokens, 延迟)
  LLM 调用 #2 (输入/输出, tokens, 延迟)
  LLM 调用 #3 (输入/输出, tokens, 延迟)
  ...扁平的，没有嵌套结构
```

通过 API Proxy 你能看到每次 LLM 调用的完整 prompt 和 response -- 这已经包含了大量信息（因为工具调用结果通常会作为后续 prompt 的一部分发送给 LLM）。但你看到的是一个 **扁平的 API 调用序列**，不是结构化的 Agent 执行树。你需要自己从 prompt 内容中还原 Agent 的执行逻辑。

### 6.4 结论：观测深度与 Agent 开放程度正相关

- 观测越浅（只看 LLM API），对 Agent 的要求越低
- 观测越深（Agent 内部决策链），需要 Agent 框架配合越多
- 即使是最深的观测，也只需要 "框架暴露了观测接口"，不需要 "你完全掌控 Agent"
- 可观测性厂商（Langfuse、LangSmith、Helicone）主要面向的是 **自己造 Agent 的开发者**，而不是打包好的 Agent 产品的终端用户 -- 因为只有自己的 Agent 才能埋 span、开 hook、拿到完整的结构化观测数据

---

## 7. 总结

| 维度 | 本质 |
|------|------|
| **Hooks** | 在 Agent 执行流水线预定义生命周期节点执行外部代码的机制（拦截器模式） |
| **分类** | 观察型 vs 控制型（最根本）；也可按生命周期节点和数据流向（推送/拉取/请求-响应）分类 |
| **实现** | 9 种方式，分三层：应用层（进程内回调、策略对象、EventEmitter、异步 Channel、消息总线、AsyncGenerator）、外部扩展层（子进程 stdin/stdout、子进程 CLI 参数）、基础设施层（网络代理 Hook） |
| **Tracing** | 结构化嵌套计时日志（Span/Trace），与 hooks 平行的机制，常协作使用 |
| **观测** | 4 种策略：API 代理、内建埋点、Hooks/插件注入、SDK 包装 -- 观测深度与 Agent 接入要求正相关 |
| **闭源产品** | 只能在网络层 "隔墙听" |
