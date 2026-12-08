# P13.0 模糊召回基线（2026-12-08）

> 目的：在改 recall 之前，把“现在到底有多差”量化并固化成测试，避免“感觉变好了”。
> 测试：`test/v120.p13-baseline.test.js`；数据：`test/fixtures/real-episodes.json`（120 条真实
> episode，内容截断 400 字）、`test/fixtures/fuzzy-eval.json`（30 条查询）。

## 一、基线数字

| 指标 | v1.11.23 基线（M1 前） | v1.11.24（M1 后） |
|---|---|---|
| 查询数 | 30 | 30 |
| **0 命中率** | 0% | 0%（仍会填满 topK；“诚实返回空”留给 M2） |
| **recall@5** | **6.7%**（2/30） | **60.0%**（18/30） |
| typo | 2/10 | **8/10** |
| reorder | 1/8 | 4/8 |
| mixed | 0/6 | 3/6 |
| omission | 1/6 | 3/6 |

**M1 达标：recall@5 ≥ 50%。** 剩余主要差在 reorder/omission：换序/删中段会破坏更多 2-gram，
下一步是句子窗口 + 位置感知加权（P13.3），或把 omitted 段的“首尾锚点”纳入打分。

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

## 三、M1 做了什么（v1.11.24）

1. **CJK 2-gram 打分**（`cjkGrams` + `textMatchScore`）：整串子串=1；否则按 latin token 覆盖率
   与中文 bigram 覆盖率加权（bigram 权重 1.5，token 权重 1，CJK token 不参与 token 分母）；
2. **词面候选前置**：按 salience 扫描会早停，词面命中可能根本没被打分；现在先扫描事件表（上限
   `maxScannedEvents`），把词面命中的事件先打分；**degraded 模式不启用**（保留“只扫最近块”的契约），
   **带 tag 过滤时只取标签匹配的事件**；
3. **词面权重加强**：`lexicalBoost` 从 `0.6+0.4×lex` 改为 `0.3+0.7×lex`，让“完全命中”明显高于
   “同 salience 无命中”。

## 四、M2 完成（v1.11.26）：诚实返回空

- text 查询只保留：词面命中（lexical>0）/ 标签命中 / pinned / monthly memo 的 hit；
- 最好的词面分数 < 0.3 → `hits: []`、`noMatch: true`、`notes: ['no-match']`，不再回退到噪声；
- **无 text 的浏览式查询**仍保留“返回最近记录”的兜底（面板/调用方仍能看数据）；
- 月度备忘（时间模糊查询）不受影响：`monthly` 命中保留；
- 验收测试：`v11064`（无关查询→空；错字查询→命中；浏览→有结果）。

## 五、复现

```powershell
node test/v120.p13-baseline.test.js
# [P13.0 baseline] zeroHit=0.0% recall@5=6.7% byCategory={...}
```

数据集用真实 store 生成（脚本在 `_diag/tmp/gen-fuzzy-eval.mjs` 留档）；查询保证**不是原文子串**，
否则严格 `includes` 会假阳性。
