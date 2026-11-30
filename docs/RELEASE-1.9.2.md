# Release 1.9.2 — 让宿主真的能答完

> 版本：**1.9.2**（2026-11-30）
> 基线：`dsh-memory` 全量 **638/638** 通过（`node test/run.mjs`）
> 上一版：`docs/RELEASE-1.9.1.md`（Dream 接上宿主模型）

---

## 1. 1.9.1 上线后现场数据

宿主重启后第一次拿到真实数字：

```json
{ "llmConfigured": true, "llmPath": "host", "hostLlm": true,
  "stats": { "runs": 65, "llmSuccess": 1, "llmFallback": 19 },
  "lastFallback": { "reason": "llm-error",
                    "error": { "message": "dream LLM answer is not a JSON object" } } }
```

链路是通的（`llmPath: 'host'`、确实有 1 次成功），但 **20 次只成功 1 次**。
所有失败都是同一句：答案里没有 JSON 对象。

## 2. 根因：预算算错了，不是提示词写错了

旧代码里输出预算只有一处：

```js
maxTokens: Math.max(64, Math.ceil(config.maxSummaryChars * 2) + 64)   // 默认 200 → 464
```

464 tokens 对「直接吐一段 JSON」够用，但**推理型模型会先消耗预算推理**，
常在写出 `{` 之前就撞上上限。于是返回的是一段没有花括号的散文，
`parseDistillation` 报「不是 JSON 对象」——错误信息完全正确，但它指向的位置是错的：
问题不在答案的内容，而在**我们只给了它这么多空间**。

## 3. 改了什么

### 3.1 显式预算 `dream.llm.maxTokens`（默认 1200，范围 128–16000）

实际请求值 = `max(128, 配置值, 摘要长度*2+64)`：

- 配置值说话，但**不会低于摘要下限**——摘要 900 字时下限 1864 优先，避免「配了 128 就真按 128 发」这种自伤；
- 范围 fail-fast（`MEM_E_CONFIG_OUT_OF_RANGE` / `MEM_E_CONFIG_INVALID_TYPE`），不静默夹取；
- 可在面板改，也可经 HTTP PATCH（不是凭据）。

### 3.2 截断与格式错误分开报

宿主接缝现在把 finish reason 一起交回来：

```js
// index.js：接缝返回
{ text, finish, reasoningChars, maxTokens }   // 老接缝只回 string 也照样支持
```

| 情况 | `fallbackReason` | 诊断 |
| --- | --- | --- |
| `finish === 'max-tokens'` 且答案无 `{` | **`llm-truncated`** | `phase:'truncated'`，带 `hint: raise dream.llm.maxTokens` |
| 模型停笔但没给 JSON | `llm-error` | `phase:'format'`、`chars`、`hasBrace:false` |
| `finish === 'max-tokens'` 但答案**含** JSON | 正常采纳 | — |
| 超时 | `timeout` | `timeoutMs` |

为什么值得单独一类：**截断要调大预算，格式错误要改提示词**。把两者混成
`llm-error` 会让人对着提示词改十遍，而真正该动的是数字。

### 3.3 诊断字段，但绝不存正文

`dreamStatus().lastFallback.diagnostic` 只放：

```
phase / transport / chars / hasBrace / maxTokens / timeoutMs
```

模型的回答是从**记忆内容**推导出来的，落进 `state/dream.json` 就等于把记忆正文
写第二遍，还会经 `/stats` 显示到面板。测试里专门有一条：把答案设成含门牌号的句子，
断言 `JSON.stringify(dreamStatus())` 里搜不到它。

推理长度同理——接缝统计 `reasoning-delta` 的**字符数**（它就是截断的解释），
但推理内容不入库、不入状态。

### 3.4 顺手修掉一个隐藏 bug

`block-end` 文本块以前的条件是「`text` 仍为空才采纳」，现在改用 `sawDelta` 显式标记。
一个既发 delta 又发 block-end 的适配器，以前会把整段文本重复拼一次——
在 464 预算下撞不上，在 1200 预算下就会看到重复的 JSON 片段。

## 4. 测试

`test/v192.dream.budget.test.js`（8 例）：

1. `maxTokens` 默认 1200、范围 fail-fast、非法类型 fail-fast；
2. 引擎**确实按配置值请求**（断言不再是 464）——这是本次修复的核心回归；
3. 配置值低于摘要下限时被抬升（900 字摘要 → 至少 1864）；
4. 截断 → `llm-truncated` + 完整诊断；
5. `max-tokens` 但答案含 JSON → 采纳，不算失败；
6. 停笔但无 JSON → `llm-error` + `hasBrace:false`；
7. **隐私**：`dreamStatus()` 序列化后不含模型正文片段；
8. 老式「只返回字符串」的接缝继续可用。

全量：**638/638**（1.9.1 的 630 + 8）。

## 5. 升级与验证

无迁移。升级后默认预算 1200；若仍出现 `llm-truncated`，把 `dream.llm.maxTokens`
调到 1500–2000（推理型模型建议 2000）。可在设置页「LLM 输出预算」直接改，
或 HTTP PATCH `{"patch":{"dream.llm.maxTokens":2000}}`。

**注意**：插件 host 侧不热重载，本版需要重启 DSH 才生效。
`workspace_control refresh(mode=plugins)` 对此插件返回 `changed: []`。
