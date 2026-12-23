# 冲突复核设计：人工复核清单 + 可选 LLM 预审

> 状态：**设计草案（2026-12-23）· 未实现 · 先不改代码**
> 前置：v1.18.9 的 `memory_admin action="conflicts"`（本地词面启发式候选扫描）已上线。

## 1. 背景与现状

`conflicts` 扫描（v1.18.9）从全库生成候选对：CJK 2-gram + 英文词倒排，
共同词项 ≥6、Jaccard ≥0.35，再要求至少一个矛盾信号
（否定极性 / 数字不同 / 反义词）。

当前库实测：2301 条 episode → 1250 条参与 → 90 对候选 / 0.75s；
其中 14 对带 `negation|antonym` 强信号、76 对仅 `number-mismatch`。
**问题是**：词面相似不是语义蕴含——同一 bug 的连续对话也会被当成候选。
所以它只能当“该看哪里”的清单，**不能自动改 trust**。

## 2. 原则

1. **人工复核是最终裁决**，最准确；必须有一个可用的复核界面（不能只有 JSON）。
2. 额外模型只是**可选预审/排序**：默认关闭；不直接改 `trust.json`；失败/关闭时不影响人工清单。
3. 三级分离：启发式找候选 → 可选 LLM 给意见 → 人确认后才写 `quarantine` / `supersedes`。
4. LLM 预审走宿主模型服务（复用 Dream 已走通的 LLM 通道），不另配 API key、不加依赖。
5. 候选与裁决单独存在 `state/conflict_review.json`；不进 episode 正文，不改 raw。

## 3. 数据流

```
全库 episode ──▶ scanGlobalConflicts() ──▶ candidates (启发式，已有)
                                              │
              ┌───────────────────────────────┴────────────────────────────┐
              ▼                                                            ▼
    人工复核清单（永远显示全量）                                可选 LLM 预审（默认关）
    panel: 并排 A/B 片段 + reasons + LLM 意见                prompt → verdict/confidence/why
              │                                                            │
              └───────────────► 人工「确认矛盾 / 不是矛盾 / 不确定」◀──────┘
                                     │
                确认矛盾 → 选错的那条 → memory_admin quarantine / supersedes
                不是矛盾 → state=rejected（以后不再出现在待复核）
                不确定   → pending 保留
```

## 4. 复核账本 `state/conflict_review.json`（建议）

```json
{
  "version": 1,
  "pairs": {
    "<key = 较短eventId>|<较长eventId>": {
      "a": "ev_…", "b": "ev_…",
      "aHash": "…", "bHash": "…",
      "similarity": 0.69, "reasons": ["negation", "number-mismatch"],
      "state": "pending",            // pending | confirmed | rejected | resolved
      "firstSeenAt": 1798…, "lastSeenAt": 1798…,
      "llmVerdict": { "verdict": "contradiction|duplicate|unrelated|uncertain",
                      "confidence": 0.82, "why": "…", "evidence": "…",
                      "model": "…", "at": 1798…, "tokens": 1200 },
      "humanVerdict": { "verdict": "…", "at": 1798…, "note": "…" }
    }
  }
}
```

- `key` 用 eventId 对（不依赖内容变化）；重扫时若 hash 变（记忆被编辑/重建）重置 `state=pending` 并重评；
- 已 `rejected` 的 pair 不再出现在待复核列表（除非内容变化）；`confirmed` 后记录 `resolvedBy`（哪个 event 被 quarantine/supersede）；
- 账本是**建议/审计层**，不是 trust 本体；写 trust 仍只走 `TrustLedger` / `memory_admin` 现有路径。

## 5. 界面与接口（草案）

**面板**（记忆 → 维护 → 冲突复核）：

- 列表按 相似度、reasons、首次出现时间排序；每行显示 A/B 的「时间 / 标签 / 内容前 120 字」；
- 若开了 LLM 预审，显示其 verdict/confidence/why（灰色小字，不替代按钮）；
- 操作按钮：`确认矛盾（选 A 错 / 选 B 错）`、`不是矛盾`、`不确定`；
- 「确认矛盾」后调用现有 `memory_admin` 同样逻辑的 `quarantine`（信任账本标红）或生成 `supersedes`（若两边都能讲清哪个是新版本）；
- 筛选：待复核 / 已驳回 / 已解决。

**接口**（复用现有 memory webRoutes 风格）：

- `GET  /api/hippocampus/conflicts?state=pending` → 列表 + 账本
- `POST /api/hippocampus/conflicts/verdict` `{pairKey, verdict, note}` → 只写 `conflict_review.json`
- `POST /api/hippocampus/conflicts/apply` `{pairKey, wrongEventId}` → 走 trustLedger quarantine / supersedes
- 工具侧仍保留 `memory_admin action="conflicts"` 给 AI 手动调用（可选）。

## 6. 可选 LLM 预审（开关）

配置建议（默认全关）：

```yaml
context:
  conflictReview:
    llm:
      enabled: false
      maxPairsPerRun: 20
      batchSize: 8
      maxTokensPerRun: 20000
      autoAdopt: false   # 即使开着，也不自动改 trust；仅当用户显式再开
```

- 只审启发式候选（不全库两两）；每对截取两段内容 + 时间/tags，**截断到 ~600 字/段**；
- 一次 6–8 对批量，强约束 JSON 数组，字段：
  `{pairKey, verdict: contradiction|duplicate|unrelated|uncertain, confidence, why, evidence}`；
- **缓存**：`pairs[key].llmVerdict` 按内容 hash 命中就不重审；重扫不重复付费；
- **预算**：`maxPairsPerRun`、`maxTokensPerRun`、超时；超限则标 `truncated` 并保留启发式清单；
- **失败降级**：模型不可用/解析失败 → 该对仍 `pending`，不阻塞人工复核；
- **隐私**：开关处明示「会把候选记忆片段发送给当前模型服务」；默认关；可在发送前对敏感内容脱敏（可选）；
- **不做自动采纳**（`autoAdopt` 默认 false）：LLM 只排序/标注；人看得到原始候选。

### 成本估算

- 当前 90 对候选 → 取前 20 对、每批 8 对 → 约 3 次调用；
- 每次 input 约 3–5k token → 一轮约 **1.5 万 token 级**；只有手动触发或夜间维护才跑，不进 recall 热路径；
- 只对 `state=pending` 且 hash 未变的候选调用（缓存命中不花钱）。

## 7. 实施阶段与验收

| 阶段 | 内容 | 验收 |
|---|---|---|
| M0（本文档） | 设计确认 | 文档评审通过 |
| M1 人工复核（**先做**） | `conflict_review.json` 账本 + 面板列表/按钮 + API；复用 quarantine/supersede | 能在面板上把一对确认/驳回并持久化；trust 只经现有路径；`v11106` 等测试 |
| M2 LLM 预审（可选） | config 开关 + 批量调用 + 缓存 + 预算 | 关时无任何请求；开时预算超限停止；解析失败不阻塞；预算/命中测试 |
| M3 评估 | 抽 30 对人工标注 vs 启发式/LLM 的 precision | 记录“人工确认率/误报率”，再决定是否值得默认开 |

**先做 M1**：不依赖模型、零成本、立刻提升准确度（能把 90 对里大部分不矛盾的从待办里永久清掉）。

## 8. 风险

- LLM 误判被当事实：不自动写 trust；humanVerdict 独立字段；可一键恢复（`restore`）。
- 复核积累/重复噪声：`rejected` 持久化 suppression；pairKey + hash 去重。
- 隐私：默认关；提示语注明会外发内容；可脱敏。
- 账本与 trust 不一致：写操作幂等；以 trust 为准，账本仅记录 verdict/audit。
- 仍需注意：**真正语义蕴含**未必靠一次 LLM 预审就准；所以人工面板不能省。
