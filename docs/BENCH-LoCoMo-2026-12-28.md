# LoCoMo10（检索层）— dsh-memory 2026-12-28

**数据集**：`snap-research/locomo` 的 `data/locomo10.json`（10 段对话，58 个 session，共 **5,882 turns**；**1,986 个 QA**，category 1–5）。
**口径（LLM-free）**：每段对话新建临时 `Memory`（`makeMemory()`，temp dataDir）→ 把所有 turn 以 `speaker: text` remember（tags `locomo`，`eventTime` 用 `session_<n>_date_time`，但该格式 `"1:56 pm on 8 May, 2023"` 在 V8 `Date.parse` 下多半是 NaN → 实际未传时间）→ `recall({text: question, topK: 10})` → 看命中的 `dia_id`（如 `D1:3`）是否在 `qa.evidence` 里。
**注意**：这是检索证据的命中率，**不是** LoCoMo 答题准确率（官方用 LLM 判分）；不可跨表直接比。

## 总体（n=1,986）

| 指标 | 值 |
|---|---:|
| Recall@1 | 22.71% |
| **Recall@5** | **38.87%** |
| **Recall@10** | **45.67%** |
| MRR@10 | 0.2982 |
| noMatch | 0 / 1986 |

**排除 category 5 后的可检索题**（n=1,540）：R@1 23.38% · R@5 40.00% · R@10 47.01% · MRR 0.3064。

## 按类别（category：1=multi-hop, 2=temporal, 3=open-domain, 4=single-hop, 5=adversarial）

| cat | n | R@1 | R@5 | R@10 | MRR@10 |
|---|---:|---:|---:|---:|---:|
| 1 multi-hop | 282 | 10.64% | 30.50% | 36.17% | 0.192 |
| 2 temporal | 321 | 25.55% | 46.42% | 57.94% | 0.354 |
| 3 open-domain | 96 | 9.38% | 18.75% | 23.96% | 0.133 |
| 4 single-hop | 841 | 28.42% | 43.16% | 49.11% | 0.346 |
| 5 adversarial | 446 | 20.40% | 34.98% | 41.03% | 0.270 |

## 观察

1. **LoCoMo 比 LongMemEval-S 难得多**（R@5 38.9% vs 73.2%）：对话是细碎的日常聊天（每段 ~588 turns），问题经常靠代词/共指（“What did Caroline research?”），词面重叠少；
2. 最弱是 **open-domain（18.8%）** 和 **multi-hop（30.5%）**：前者需要外部世界知识（我们只检索记忆原文，当然找不到），后者需要跨 turn 跳板；
3. **adversarial（446 条）0 条 noMatch**：和 Golden80 负例、LongMemEval abstention 一样——词面召回从不拒答；这是跨三套数据的共同短板；
4. temporal 46.4% 虽然最好，但 `session_date_time` 解析失败 → 实际没利用时间信号；补齐日期归一化还有空间；
5. 4 条 evidence 为空的题（cat3）无法判分，已在 excl 口径标出。

## 结论

- 词面/2-gram 路线在 LoCoMo10 的检索基线：**R@5 40.0% / R@10 47.0% / MRR 0.306**（排除 adversarial 后，n=1540）。
- 短板是共指/多跳/世界知识，不是排序权重；继续堆词面阈值收益有限。
- 下一步（按之前计划）：CN-CausalChain 300；或者先做 **查询扩展/日期归一化** 再用 LoCoMo 检验；abstention guard 仍待沙盒验证（不属于本次）。
