# T6 Paper-Reconstruct（检索层）— dsh-memory 2026-12-28

**来源/生成**：用 AgentSoul v4 的 `paper-slicer.mjs`（`sliceArxivHtmlFile` / `buildShuffledPaperPool` / `generateT6Questions`，seed=42）从 arXiv HTML 原文直接切：
- 主论文：arXiv **2410.10813v2** "LongMemEval: Benchmarking Chat Assistants on Long-Term Interactive Memory" → **36 chunks**
- 干扰论文：arXiv **2405.14831v2** → 32 chunks
- 打乱池：**51 chunks**（primary + 30% distractor share，shuffled）
- 题目：**54 问**（6 维 × 9）：D1 section reorder、D2 formula fidelity、D3 table exact number、D4 cross-section multihop、D5 citation anchor provenance、D6 abstain/fabrication/misattribution。

**口径（LLM-free）**：临时 `Memory`（`makeMemory()`，temp dataDir）灌入 51 个 chunks → 每题 `recall({text: question, topK: 10})` → 看 `expectedChunkIds` 的命中：R@5/R@10（任一 expected 进）、MRR@10、全部 expected 进 top10（all10）、chunkRecall（所有 expected chunk 的覆盖）。D1 另算检索顺序与原文顺序的 Kendall tau。
**未跑**：官方 LLM rubric 判分（T6 主指标是 LLM 对最终回答的评分）→ 这是检索层代理，不是 T6 官方分数。

## 总体（54）

| 指标 | 值 |
|---|---:|
| R@5（任一 expected 进 top5）| **77.78%** |
| R@10 | **79.63%** |
| MRR@10 | **0.5881** |
| 全部 expected 进 top10 | **70.37%** |
| expected chunk 覆盖率 | 79.07% |
| noMatch | 0 / 54 |

## 按维度（每类 9 题）

| 维度 | R@5 | R@10 | MRR@10 | all10 | chunkRecall |
|---|---:|---:|---:|---:|---:|
| D1 section reorder | 100% | 100% | 0.624 | 44.4% | 60.98% |
| D2 formula fidelity | 100% | 100% | 1.000 | 100% | 100% |
| D3 table exact number | 100% | 100% | 0.843 | 100% | 100% |
| D4 cross-section multihop | 88.9% | 100% | 0.636 | 100% | 100% |
| D5 citation anchor provenance | 77.8% | 77.8% | 0.426 | 77.8% | 77.8% |
| D6 abstain / fabrication / misattribution | — | — | — | — | — |

- **D6 的 9 题全是 `shouldAbstain:true`**：`noMatch` **0 / 9**，全部给出了结果（无 expected 命中可算）。
- **D1 顺序**：单看“有没有找到”很好（任意 expected R@5=100%），但把 expected 都放进 top10 只有 44.4%，检索顺序与原文顺序的 Kendall tau 平均 **−0.05**（≈随机）。说明**“找到”可以，按原文顺序重建不行**。

## 观察

- T6 主考的是“把论文找回来、按顺序重建、公式/数字不抄错、来源可追溯”；我们的**检索层**对 D2/D3/D4 很强（全10覆盖 100%），因为问题里直接带 section/公式/表格关键词；但**重建顺序、引用锚点**弱。
- 同前四套：**abstention 一律不拒答**（D6 0/9、BEAM 0/40、LoCoMo cat5 0/446、Golden80 0/16、LongMemEval 0/18）。
- 无 LLM 参与 → 不能对比官方答题准确率；若用 LLM 答题，我们预计：D2/D3 可以抄对，D1/D5 会输在顺序/溯源，D6 会因为“从不拒答”直接丢分。

## 五套检索层基线汇总（LLM-free；均沙盒 temp dataDir）

| 基准 | n | R@5 | MRR@10 |
|---|---:|---:|---:|
| T4 Golden 80 | 80 | 100% | 0.861 |
| T6 Paper-Reconstruct (54Q/51 chunks) | 54 | 77.8% | 0.588 |
| LongMemEval-S (342/500 子集正例) | 324 | 73.2% | 0.604 |
| LoCoMo10（排除 cat5） | 1540 | 40.0% | 0.306 |
| BEAM 100K（有 gold 的 355 题） | 355 | 29.6% | 0.178 |
| T3 CN-CausalChain chain（642 超集，atSeq） | 642 | 58.3% | 0.529 |
