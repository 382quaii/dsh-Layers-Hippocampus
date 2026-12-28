# LongMemEval-S（检索层）— dsh-memory 2026-12-28

**口径**：每个问题新建一个临时 `Memory`（`makeMemory()`，temp dataDir，不接触真实记忆）→ 把该问题 `haystack_sessions` 的所有 turn 依次 `remember`（role 前缀 + content，tags `['lme']`，`eventTime` 用 `haystack_dates`；>256 的 base64 段与 >20000 字 content 截断）→ `recall({text: question, topK: 10})`。
**指标**：hit 的 session 是否命中 `answer_session_ids`（session-level R@5/R@10、MRR@10）；`has_answer:true` 的 turn 命中（turn-level R@5/R@10）。**LLM-free，不评答案准确率**。

## 结果（342/500 题，因 HuggingFace 下载反复被重置，JSON 只完整到第 342 条）

| 指标 | 值 |
|---|---:|
| positive 题数（非 `_abs`）| 324 |
| abstention 题数（`_abs`）| 18 |
| **session R@5** | **73.15%** |
| **session R@10** | **82.10%** |
| **MRR@10** | **0.6044** |
| top1 命中 | 160/324 = 49.4% |
| turn R@5 | 37.65% |
| turn R@10 | 48.46% |
| 完全未进 top10（miss）| 58/324 = 17.9% |
| positive 被 `noMatch` | 1/324 |
| abstention 题 `noMatch` | 0/18 |

### 按 question_type

| type | n | R@5 | R@10 | MRR@10 | turn R@5 |
|---|---:|---:|---:|---:|---:|
| single-session-user | 64 | 84.38% | 92.19% | 0.6854 | 56.25% |
| multi-session | 121 | 71.90% | 81.82% | 0.6186 | 29.75% |
| temporal-reasoning | 109 | 81.65% | 87.16% | 0.6353 | 44.04% |
| single-session-preference | 30 | **23.33%** | 43.33% | 0.2621 | 6.67% |

**没覆盖到**：`single-session-assistant`、`knowledge-update`（数据按类型排序，这两类落在后面的 158 条里，下载未完成）。

## 观察

1. 词面检索在 LongMemEval-S 上 session R@5 73.2%，不是 T4 的 100% —— 真实长对话 40–50 个 session 的噪声大得多。
2. **preference 题最差（R@5 23%）**：不是点名事实，而是“我一直喜欢/习惯什么”的归纳，词面与答案表达常不通（如 “What is my preferred …” vs 原文 “I like …”）。
3. 58 个 miss 的典型：`How long is my daily commute to work?` 的 top score 只有 0.009，查询词（commute）与原文（“drive to work 25 minutes”）不重合 → 词面法天生的语义鸿沟。
4. abstention 18 题 `noMatch` 0/18 —— 和 Golden80 的负例同样，说明 **abstention guard 是跨数据集的真实短板**；但按之前结论，不应急着用阈值硬拒（避免误伤 positive；这次 positive 也已有 1 例 noMatch）。
5. 目前 `whyMatched`/trust 等未在本 harness 开启（只测 `Memory.recall` 基本路径）；查询未加日期/类型提示，纯原问题。

## 结论 / 下一步

- 词面路线在 LongMemEval-S 的基线：**session R@5 73.2% / MRR 0.604**（342 题子集）。
- 最大可改进信号：preference（23%）与 18 个 abstention（0 拒绝）。
- 数据下载恢复后补全剩下 158 题（含 knowledge-update、assistant），并把 ABSTAIN 指标单列。
- 要对比 LoCoMo 的话按此前同口径（不 LLM）再跑；本结果不能与 LLM 答题准确率跨表比。
