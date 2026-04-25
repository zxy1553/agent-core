# Venus API Response Format

Venus API 兼容 OpenAI Chat Completions 格式，本文档记录其完整的请求和响应数据结构。

> 测试日期: 2026-04-10
> 模型: `gpt-5.4` (实际返回 `gpt-5.4-2026-03-05-short-api-ev3`)
> 端点: `POST /chat/completions`

---

## 目录

- [基本概念](#基本概念)
- [请求格式](#请求格式)
- [响应格式 - Non-Streaming](#响应格式---non-streaming)
- [响应格式 - Streaming (SSE)](#响应格式---streaming-sse)
  - [文本生成](#文本生成)
  - [工具调用](#工具调用)
  - [Usage 统计](#usage-统计)
- [完整字段索引](#完整字段索引)
- [注意事项](#注意事项)

---

## 基本概念

**Streaming 与 Non-Streaming 的区别:**

| 模式 | 行为 | 适用场景 |
|------|------|----------|
| Non-Streaming (`stream: false`) | 等待模型生成完毕后，一次性返回完整 JSON 响应 | 简单请求、后端调用 |
| Streaming (`stream: true`) | 通过 SSE (Server-Sent Events) 逐步推送数据片段，每个片段称为一个 **SSE Event** | 实时显示、交互式 UI |

**SSE Event 格式:** 每个事件以 `data: ` 前缀开头，以换行分隔，流结束时发送 `data: [DONE]`。

```
data: {"id":"chatcmpl-xxx","choices":[{"delta":{"content":"Hello"}}]}

data: {"id":"chatcmpl-xxx","choices":[{"delta":{"content":" world"}}]}

data: [DONE]
```

---

## 请求格式

```json
{
  "model": "gpt-5.4",
  "stream": true,
  "stream_options": { "include_usage": true },
  "messages": [
    { "role": "system", "content": "You are a helpful assistant." },
    { "role": "user", "content": "Hello" }
  ],
  "tools": [
    {
      "type": "function",
      "function": {
        "name": "get_weather",
        "description": "Get weather for a city",
        "parameters": {
          "type": "object",
          "properties": {
            "city": { "type": "string" }
          },
          "required": ["city"]
        }
      }
    }
  ],
  "max_completion_tokens": 2048,
  "temperature": 0.7,
  "top_p": 1,
  "stop": null
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| `model` | string | 模型名称 |
| `stream` | boolean | 是否启用流式返回 |
| `stream_options.include_usage` | boolean | 流式模式下最后返回 usage 统计 |
| `messages` | array | 对话消息列表 |
| `tools` | array | 可用工具定义（可选） |
| `tool_choice` | string/object | 工具选择策略（可选）：`"auto"` / `"none"` / `{"type":"function","function":{"name":"xxx"}}` |
| `max_completion_tokens` | number | 最大生成 token 数（GPT-5.x 系列使用此字段） |
| `max_tokens` | number | 最大生成 token 数（非 GPT-5.x 系列使用此字段） |
| `temperature` | number | 温度参数（可选） |
| `top_p` | number | Top-P 采样（可选） |
| `stop` | string[] | 停止序列（可选） |

---

## 响应格式 - Non-Streaming

```json
{
  "id": "chatcmpl-DT6rJoLheGR3g6lUbXdWInzzUStHz",
  "object": "chat.completion",
  "created": 1775830249,
  "model": "gpt-5.4-2026-03-05-short-api-ev3",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "4"
      },
      "finish_reason": "stop"
    }
  ],
  "usage": {
    "prompt_tokens": 19,
    "completion_tokens": 52,
    "total_tokens": 71,
    "completion_tokens_details": {
      "accepted_prediction_tokens": 0,
      "audio_tokens": 0,
      "reasoning_tokens": 0,
      "rejected_prediction_tokens": 0
    },
    "prompt_tokens_details": {
      "audio_tokens": 0,
      "cached_tokens": 0,
      "cache_read_tokens": 0
    }
  },
  "venusMarker": {
    "spanId": "b347be83c88a5d1a"
  }
}
```

---

## 响应格式 - Streaming (SSE)

### 文本生成

模型逐步生成文本内容时的 SSE 事件序列：

**事件 1 -- 初始化（含 role）：**

```json
{
  "id": "chatcmpl-DT6mKKo42NDL4CTgaL5ZSExvrzjdh",
  "object": "chat.completion.chunk",
  "created": 1775829940,
  "model": "gpt-5.4-2026-03-05-short-api-ev3",
  "choices": [
    {
      "index": 0,
      "delta": {
        "role": "assistant",
        "content": ""
      },
      "finish_reason": null
    }
  ],
  "venusMarker": {
    "spanId": "21493ce6ecd1e3a8"
  }
}
```

**事件 2..N -- 内容片段：**

```json
{
  "id": "chatcmpl-DT6mKKo42NDL4CTgaL5ZSExvrzjdh",
  "object": "chat.completion.chunk",
  "created": 1775829940,
  "model": "gpt-5.4-2026-03-05-short-api-ev3",
  "choices": [
    {
      "index": 0,
      "delta": {
        "content": "Hello"
      },
      "finish_reason": null
    }
  ],
  "venusMarker": {
    "spanId": "21493ce6ecd1e3a8"
  }
}
```

**结束事件 -- finish_reason：**

`finish_reason` 从 `null` 变为 `"stop"`，`delta` 为空对象。

---

### 工具调用

模型决定调用工具时的 SSE 事件序列：

**事件 1 -- 工具调用初始化（含 id 和 name）：**

```json
{
  "choices": [
    {
      "index": 0,
      "delta": {
        "role": "assistant",
        "tool_calls": [
          {
            "index": 0,
            "id": "call_Sg8bME2lozLF16yAhjRW6Ea9",
            "type": "function",
            "function": {
              "name": "get_weather",
              "arguments": ""
            }
          }
        ]
      },
      "finish_reason": null
    }
  ]
}
```

**事件 2..N -- 参数片段（逐步拼接 JSON）：**

```json
{
  "choices": [
    {
      "index": 0,
      "delta": {
        "tool_calls": [
          {
            "index": 0,
            "type": "function",
            "function": {
              "arguments": "{\"city"
            }
          }
        ]
      },
      "finish_reason": null
    }
  ]
}
```

> 需要客户端按 `tool_calls[].index` 累积拼接 `arguments`，最终组成完整 JSON，如 `{"city":"Beijing"}`。

**结束事件：**

`finish_reason` 为 `"tool_calls"`，`delta` 为空对象。

---

### Usage 统计

当请求包含 `stream_options: { include_usage: true }` 时，流的最后会发送一个 usage 事件：

```json
{
  "id": "chatcmpl-DT6mKKo42NDL4CTgaL5ZSExvrzjdh",
  "object": "chat.completion.chunk",
  "created": 1775829940,
  "model": "gpt-5.4-2026-03-05-short-api-ev3",
  "choices": [],
  "usage": {
    "prompt_tokens": 19,
    "completion_tokens": 52,
    "total_tokens": 71,
    "completion_tokens_details": {
      "accepted_prediction_tokens": 0,
      "audio_tokens": 0,
      "reasoning_tokens": 0,
      "rejected_prediction_tokens": 0
    },
    "prompt_tokens_details": {
      "audio_tokens": 0,
      "cached_tokens": 0,
      "cache_read_tokens": 0
    }
  },
  "venusMarker": {
    "spanId": "21493ce6ecd1e3a8"
  }
}
```

> 注意：此事件的 `choices` 为空数组。

---

## 完整字段索引

### 顶层字段

| 字段 | 类型 | 出现时机 | 说明 |
|------|------|----------|------|
| `id` | string | 始终 | 请求唯一标识，格式 `chatcmpl-{hash}` |
| `object` | string | 始终 | `"chat.completion"` (non-streaming) 或 `"chat.completion.chunk"` (streaming) |
| `created` | number | 始终 | Unix 时间戳（秒） |
| `model` | string | 始终 | 实际使用的模型名称 |
| `choices` | array | 始终 | 生成结果数组（通常只有 1 个元素） |
| `usage` | object | non-streaming 始终; streaming 仅最后一个事件 | Token 用量统计 |
| `venusMarker` | object | 始终 | **Venus 特有字段**，用于链路追踪 |

### choices[i] 字段

| 字段 | 类型 | 说明 |
|------|------|------|
| `index` | number | 选项序号，始终为 `0` |
| `message` | object | **Non-streaming** 模式的完整消息 |
| `delta` | object | **Streaming** 模式的增量片段 |
| `finish_reason` | string \| null | 生成停止原因 |

### finish_reason 取值

| 值 | 含义 |
|----|------|
| `null` | 生成中，尚未结束 |
| `"stop"` | 正常结束 |
| `"tool_calls"` | 模型决定调用工具 |
| `"length"` | 达到 max_tokens 限制 |

### message / delta 字段

| 字段 | 类型 | 说明 |
|------|------|------|
| `role` | string | 始终为 `"assistant"`；streaming 中仅第一个事件包含 |
| `content` | string \| null | 文本内容；调用工具时为 `null` |
| `tool_calls` | array | 工具调用信息（与 `content` 互斥） |

### tool_calls[i] 字段

| 字段 | 类型 | 说明 |
|------|------|------|
| `index` | number | 工具调用序号（支持并行多工具调用） |
| `id` | string | 调用唯一标识，格式 `call_{hash}`；streaming 中仅第一个事件包含 |
| `type` | string | 始终为 `"function"` |
| `function.name` | string | 工具名称；streaming 中仅第一个事件包含 |
| `function.arguments` | string | JSON 参数；streaming 中逐步拼接 |

### usage 字段

| 字段 | 类型 | 说明 |
|------|------|------|
| `prompt_tokens` | number | 输入 token 数 |
| `completion_tokens` | number | 输出 token 数 |
| `total_tokens` | number | 总 token 数 |
| `completion_tokens_details.accepted_prediction_tokens` | number | 始终为 `0` |
| `completion_tokens_details.audio_tokens` | number | 始终为 `0` |
| `completion_tokens_details.reasoning_tokens` | number | 始终为 `0`（Venus 未透传 thinking） |
| `completion_tokens_details.rejected_prediction_tokens` | number | 始终为 `0` |
| `prompt_tokens_details.audio_tokens` | number | 始终为 `0` |
| `prompt_tokens_details.cached_tokens` | number | 缓存命中的 token 数 |
| `prompt_tokens_details.cache_read_tokens` | number | 缓存读取的 token 数 |

### venusMarker 字段（Venus 特有）

| 字段 | 类型 | 说明 |
|------|------|------|
| `spanId` | string | 链路追踪 Span ID，可用于 Venus 平台查询请求详情 |

---

## 注意事项

1. **无 thinking/reasoning 支持**: Venus 代理将 Claude API 响应转为标准 OpenAI 格式，`reasoning_tokens` 始终为 `0`，响应中不包含任何 thinking 相关字段。
2. **模型名称映射**: 请求使用 `gpt-5.4`，实际返回的 `model` 字段为 Venus 内部版本号如 `gpt-5.4-2026-03-05-short-api-ev3`。
3. **GPT-5.x 系列使用 `max_completion_tokens`**: 不同于其他模型使用 `max_tokens`。
4. **Usage 需显式请求**: Streaming 模式下需传 `stream_options: { include_usage: true }` 才会在最后返回 usage 事件。
5. **tool_calls 参数拼接**: Streaming 模式下工具参数是分片到达的，客户端需要按 `index` 累积 `function.arguments` 字符串。
