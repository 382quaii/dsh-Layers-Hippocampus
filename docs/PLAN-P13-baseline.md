# P13.0 模糊召回基线（2026-12-08）

> 目的：在改 recall 之前，把“现在到底有多差”量化并固化成测试，避免“感觉变好了”。
> 测试：`test/v120.p13-baseline.test.js`；数据：`test/fixtures/real-episodes.json`（120 条真实
> episode，内容截断 400 字）、`test/fixtures/fuzzy-eval.json`（30 条查询）。

## 一、基线数字

| 指标 | 值 | 说明 |
|---|---|---|
| 查询数 | 30 | typo 10 / reorder 8 / mixed 6 / omission 6 |
| **0 命中率** | **0%** | recall 永远返回最多 topK 条，不会有“空结果” |
| **recall@5** | **6.7%**（2/30） | 与随机抽签相当；2 次是单字偶然重叠 |
| 分项 | typo 1/10、reorder 1/8、mixed 0/6、omission 0/6 | 没有任何类别过 20% |

**结论：当前 recall 对“不是原文子串”的中文查询基本等于返回噪声。** 0 命中率这个指标在这里
掩盖了问题——它不是“找不到时返回空”，而是“找不到时也返回 5 条看起来很像的”。

## 二、根因（基线过程中确认）

1. **中文整句是一个 token**
   `TOKEN_RE = /[a-z0-9]{2,}|[\u4e00-\u9fff]{1,}/gi` 把连续汉字整段当一个 token。
   10 字的查询与正文里的 40 字 token 不相等 → `similarity()` = 0 → 错字/词序/省略全部 0 分。
2. **recall 永不返回空**
   `minScore=0.02` 过滤后若为空，会回退到“全部候选按 salience 排”的结果（retrieval.js 里
   `if (filtered.length === 0 && scored.length > 0) filtered = scored;`），于是每次都有 5 条。
3. **按 salience 顺序扫描 + topK 上限**
   候选按 salience 降序访问并早停；当大量事件 salience 相同时，排在 cap 之后的事件**根本不会被
   打分**。基线调试中，一个含独特数字串的期望事件就因为排在 100 名之后而被剪掉——即使它与
   查询词元完全匹配。这解释了“明明有这条，但召回永远不出现”。
4. **词面信号太弱**
   即便单个数字 token 命中，Jaccard 也约 0.026，lexicalBoost 只从 0.6 抬到 0.61；
   在“所有事件 salience 相同”的平局里，这点差异会被 eventId 排序吞掉。

## 三、M1/M2 的目标（写进验收）

| 指标 | 基线 | M1+M2 目标 |
|---|---|---|
| recall@5（30 条中文模糊查询） | 6.7% | **≥ 50%** |
| 严格路径（数字/英文 token） | 正常 | 保持正常 |
| 精确原文子串查询（严格一致性） | 100% | 100%（不得回退） |
| 无匹配时的行为 | 返回 5 条噪声 | 明确 `mode: 'none'` 或 notes 说明“无匹配”，由调用方决定 |

## 四、复现

```powershell
node test/v120.p13-baseline.test.js
# [P13.0 baseline] zeroHit=0.0% recall@5=6.7% byCategory={...}
```

数据集用真实 store 生成（脚本在 `_diag/tmp/gen-fuzzy-eval.mjs` 留档）；查询保证**不是原文子串**，
否则严格 `includes` 会假阳性。
