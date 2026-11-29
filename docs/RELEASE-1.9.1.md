# Release 1.9.1 — Dream 接上宿主自己的模型

> 版本：**1.9.1**（2026-11-29）
> 基线：`dsh-memory` 全量 **630/630** 通过（`node test/run.mjs`）
> 上一版：`docs/RELEASE-1.9.0.md`（space → layers）

---

## 1. 被修的那个「未完成事项」

`memory_admin status` 长期显示：

```
dream: { llmConfigured: false,
         stats: { runs: 59, llmSuccess: 0, llmFallback: 15 },
         lastFallback: { code: 'MEM_E_DREAM_LLM_FALLBACK', reason: 'llm-not-configured' } }
```

`dream.useLlm` 明明是 `true`。原因有两层：

1. LLM 只有一条通道：`dream.llm.{baseUrl, model, apiKey}` 的 OpenAI 兼容端点；
2. 这条通道的位置（profile 配置）**和** `apiKey` 都刻意不能从 UI/HTTP 设置
   （`src/webRoutes.js` 的可编辑白名单与 `test/v156.dreamui.test.js` 都在守这条线）。

于是一个全新安装、什么都没配的 profile，Dream 永远走确定性兜底——
**这不是 bug，是缺一条本来就不该由用户手填的通道**。而 DSH 自己早就有模型了。

## 2. 方案：加一条「宿主模型」通道，而不是让用户填 key

```js
// index.js：把宿主的 llm 服务适配成一个可注入的接缝
const hostLlmSeam = () => {
  const llm = ctx?.get?.('llm');
  const modelService = ctx?.get?.('agentDefaultModel');   // currentSelection()
  return {
    available: () => selection() !== null,
    describe:  () => ({ provider, model }),
    chat: async ({ system, user, maxTokens, signal }) => {
      // llm.stream({ provider, model, system, messages, maxTokens, signal })
      // 累积 text-delta；finish.reason.kind === 'error' 时抛 MEM_E_DREAM_LLM_FALLBACK
    },
  };
};
```

为什么这样切：

- **记忆引擎仍然不持有 LLM 客户端、不自己开网络连接**。它只是多了一个可注入的接缝
  （`DreamEngine({ hostLlm })`），跟 1.8.0 立起来的「按路径寻址」是同一个纪律。
- **默认就工作**。用户已经登录了 DSH，Dream 用的是同一个模型、同一份额度。
- **可关**。有人不希望后台维护任务花配额，`dream.llm.useHost: false`（或
  `DSH_DREAM_LLM_HOST=0`）就彻底不碰宿主模型，此时才需要显式 endpoint。

## 3. 传输选择（`llmPath`）

| 条件 | 结果 |
| --- | --- |
| `useLlm: false` | `null`（连本地之外都不走） |
| `useLlm: true` + `useHost !== false` + 宿主可用 | **`'host'`** |
| 上一行不成立，但显式配了 `baseUrl` + `model` | `'http'` |
| 都不满足 | `null` → 本地兜底 + `llm-not-configured` |

宿主优先：它本来就是用户在付钱、在登录的那个模型；显式 endpoint 存在，是为了
**把离线工作从那个模型上挪走**（换更便宜的模型跑 Dream），而不是当主通道。

## 4. 失败纪律与 HTTP 通道完全一致

宿主的超时、抛错、空回答，走的是同一套判定：

| 情况 | `fallbackReason` | 副作用 |
| --- | --- | --- |
| 超过 `dream.llmTimeoutMs` | `timeout` | 计一次失败 |
| 抛错（配额/网络等） | `llm-error` | 计一次失败，写 `lastFallback` |
| 只有空白 | `llm-error`（format） | 计一次失败 |
| 连续失败 ≥ `failureThreshold` | — | 熔断打开，冷却期内**不再调用模型** |

熔断打开后第二次 Dream 不会调用宿主模型——有测试专门锁这一条。

## 5. 可观测：说清是哪条通道

`dreamStatus()` 新增两个字段：

```json
{ "llmConfigured": true, "llmPath": "host", "hostLlm": true }
```

- `llmConfigured` 的语义改成**实际可用**（`llmPath !== null`），不再是「有没有显式 endpoint」。
  这一点很重要：以前的 `false` 会把「没配 key」和「你把宿主通道关了」混成同一个现象。
- `llmPath` 是 `'host'` / `'http'` / `null`；`hostLlm` 表示接缝本身在不在。

## 6. 配置面

```yaml
dream:
  useLlm: true
  llm:
    useHost: true        # 1.9.1 新增，默认 true
    # baseUrl / model / apiKey：显式端点的覆盖项，仍然只能写在 profile
```

- `/stats` 的 `config.dream.llm` **只**包含 `{ useHost }`。端点与凭据**绝不进浏览器**。
- `dream.llm.useHost` 可经 HTTP 编辑（它是策略，不是凭据）；设置页新增
  「用当前宿主模型做提炼」开关，关 `useLlm` 时它自动禁用。
- 环境变量 `DSH_DREAM_LLM_HOST`（`0` / `false` / `no` / `off`）可整体关掉宿主通道；
  显式配置键优先于环境变量。

## 7. 测试

`test/v191.dream.host.test.js`（10 例）：

1. `useHost` 默认与 fail-fast；环境变量解析与「配置键优先」；
2. `llmPath` 四态优先级，含 `useHost:false` 真的不碰宿主；
3. **一次真实提炼，`fetchImpl` 被换成会抛错的函数**——证明走的是宿主而非网络；
4. `useHost:false` 时宿主模型零调用；
5. 无接缝无端点 → `llm-not-configured`，不是异常；
6. 宿主抛错 → 本地兜底 + warn + 熔断打开；第二次不再调用；
7. 空回答 → format 失败；
8. 运行时接线：stock profile（无 `dream.llm`）报 `llmPath:'host'`，
   且 `llm.stream` 收到的 `provider`/`model`/`messages` 形状正确；
9. 无 `llm` 服务时不抛错；
10. 模型选择坏掉 → 当作「没有宿主模型」，不崩。

全量：**630/630**（1.9.0 的 620 + 10）。

## 8. 升级说明

无迁移、无破坏性变更。已有 profile 升级后**默认就接上宿主模型**；
不想要这个行为的人设 `dream.llm.useHost: false` 即可回到「只有显式 endpoint 才走 LLM」。
显式 endpoint 配置（含 `DSH_DREAM_LLM_*` 环境变量）语义完全不变。
`CAPABILITIES.version` 与 `package.json` 同步为 `1.9.1`。
