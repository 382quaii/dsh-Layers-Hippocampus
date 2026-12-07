# P13 · 模糊召回（零依赖）设计计划

> 状态：**计划中，未实现** · 目标版本：v1.12.0（若 M1/M2 通过验收）
> 触发问题：用户问"有没有向量库可借鉴，能不能轻量解决模糊时查不到"。
> 结论：**不引入向量库**；先把中文检索的"分词"这层补上，再决定要不要第二层。

---

## 1. 问题现场（先定位，再设计）

当前 recall 的文本匹配在 `src/db/pureApi.js:117-127`：

```js
const haystack = content.toLowerCase();
if (haystack.includes(text)) return 1;                    // 整串子串命中
const needles = text.split(/[^\p{L}\p{N}]+/u);            // 按"非字母数字"切
const tokens = new Set(haystack.split(/[^\p{L}\p{N}]+/u));// 同样规则切
// 逐个 needle 精确 equals，overlap/needles
```

**中文没有空格 → 一整句中文是"一个 token"。** 后果：

| 查询 | 存储 | 现在 | 应该 |
|---|---|---|---|
| `发布门禁要退避` | `发布门禁要加退避` | `includes` 失败；切词后两边各是一个巨型 token，不相等 → **0 分** | 高相似 |
| `BGE 小模型` | `BGE-small-zh` | 英文按空格/符号切，`bge` 命中、`小模型` 作为中文串不命中 | 部分命中 |
| `retry backoff` | `retry with exponential backoff` | 单词命中 2/2 | ✅ 正常 |
| `错一个字：交接揁要写交接摘要` | `交接前要写交接摘要` | 0 分 | 高分 |

所以"模糊时查不到"的**第一性原因不是没有向量，而是中文被当成一个 token**。
向量能解决同义/跨语言，但绝大多数"查不到"发生在**错字、词序、中英混排、缩写**——这些用字符 n-gram 就能覆盖，且零依赖。

---

## 2. 目标 / 非目标

### 目标

1. **中文 2-gram 打分**替换现有 `textScoreOf`：错字、词序、混排、缩写可命中；
2. **严格路径不变**：正常精确查询结果与现在逐条一致（新增路径只做 fallback 与并列排序）；
3. **可解释**：结果带 `match: { mode: 'strict'|'fuzzy', bigramOverlap, editTolerant }`，绝不把近似命中冒充精确；
4. **可度量**：先有 eval 集与基线（0 命中率），再有实现；
5. **零依赖红线不动**：`dependencies: {}` 测试继续通过。

### 非目标（本计划明确不做）

- 不做真语义 embedding（BGE/ONNX）——与零依赖冲突，最多做成**可选适配层**（M4 观察项）；
- 不建向量库、不引入 SQLite、不改 `dependencies`；
- 不改变 recall 的 tag/图谱/衰减排序主流程（只改文本相似度这一项）；
- 不承诺"同义词也命中"（那需要同义词表或向量；见 M3）。

---

## 3. 设计

### 3.1 M1 · 字符 n-gram 文本相似度（必做，零依赖，无新索引）

写入侧不需要改：`textScoreOf` 在打分时现算。理由：本轮候选集来自 tag 倒排/近邻，规模在千级以内，
891 条事件 × 每条约 64 个 bigram ≈ 微秒级，不值得为它新建磁盘索引。

```js
// 新实现（伪代码）
function textScoreOf(content, query) {
  if (!query) return 0;
  const h = content.toLowerCase();
  if (h.includes(query)) return 1;                     // ① 整串子串仍是满分
  const q = grams(query);  const d = grams(content);   // ② 生成 n-gram
  // q: 中文连续串取 2-gram（长度1的串退化为单字）；拉丁/数字按词；代码标识符按驼峰+下划线拆
  if (!q.length) return 0;
  let hit = 0, exact = 0;
  for (const g of q) if (d.has(g)) { hit += 1; if (/[\u4e00-\u9fff]/.test(g)) exact += 1; }
  // ③ 覆盖率 + 连续命中奖励（命中相邻 bigram 说明是原句片段）
  return clamp01(hit / q.length + 0.1 * Math.min(1, adjacentRuns(q, d) / q.length));
}
```

要点：

- **中文 2-gram**：`发布门禁要加退避` → `发布 布门 门禁 禁要 要加 加退 退避`；
  查询 `发布门禁要退避` → `发布 布门 门禁 禁要 要退 退避` → 命中 5/7，错字只破坏 2 个 bigram；
- **拉丁**：按词；`retry-backoff` 与 `retry_backoff` 归一；数字与 `errno` 保留；
- **代码**：`camelCase`/`snake_case` 拆成词，避免 `metaDbPath` 只有整词命中；
- **评分口径**：覆盖率主导，相邻连续命中给小幅奖励；不引入浮点表/持久化 → 没有"model_key 漂移"问题。

**验收**：现有 942 条测试全绿；`recall` 的严格查询结果与改造前**逐条一致**（golden 对比）。

### 3.2 M2 · fallback 与显式标注（必做）

```
strict 召回结果数 < minHits（默认 3）或 topScore < fuzzyFallbackBelow（默认 0.35）
        └─► 再跑一次 fuzzy 打分（同上，只是把 textScoreOf 换成 bigram 版）
              └─► 命中标注 mode: 'fuzzy'，并在 notes 里写 "fuzzy-fallback:bigram"
```

- 不改变 `recall` 的返回结构，只**追加** `match` 字段与 note；
- 状态行/面板显示"上次召回走的是 fuzzy"（可选，见 M3）；
- 配置：`recall.fuzzyFallback: true|false`（默认 true）、`recall.fuzzyFallbackBelow: 0.35`、`recall.minHits: 3`。

### 3.3 M3 · 句子窗口（可选，借 AgentSoul 的窗口思想）

> 来源：AgentSoul ECHO 的"192 字句子窗口 + charStart/charEnd"。
> 我们只借"窗口"，不借向量。

- maintain 时对长 content（> 400 字）切 ~160 字窗口（按句号/换行对齐），每窗口记录 `charStart/charEnd`；
- fuzzy 命中返回 `window: { charStart, charEnd }`，面板可直接高亮原句；
- 索引仅存窗口区间（每事件 ≤ 8 个），不存文本 → 体积可忽略；
- 验收：长原文的 fuzzy 命中能准确跳句，而不是只给整段。

### 3.4 M4 · 可选语义层（不在本计划内，只留接口）

- 若用户环境有 ONNX Runtime / 本地 embedding 服务，才启用；默认关闭；
- 接口预留：`recall.embeddingAdapter: null | 'onnx' | 'http'`，实现放在独立模块，**不得**进入 `dependencies`；
- 明确文档口径：**默认零依赖、不联网；语义层是可选增强**。

---

## 4. Eval：先量基线，再写实现

### 4.1 数据集（从真实库生成，不造数据）

从当前 891 条 episode 抽样 30 条作为"期望命中"，为每条构造 1 个查询，分四类：

| 类型 | 构造方式 | 例子 |
|---|---|---|
| 错字（10） | 随机替换 1 个汉字 | `交接揁要写摘要` |
| 词序/省略（8） | 交换两词 / 删一个词 | `退避 门禁 发布` |
| 中英混排（6） | 中文串 + 英文术语 | `DSH 插件 界面 空白` |
| 缩写（6） | 首字母/短写 | `compaction 门` → `压缩 门` |

每条：`{ query, expectedEventIds: [...], source: 'real', note }` 存 `test/fixtures/fuzzy-eval.json`。

### 4.2 指标

- **命中率@5**：期望事件出现在 top-5 的查询占比；
- **0 命中率**：严格路径返回空结果的查询占比（核心指标）；
- **严格路径一致性**：30 条精确查询（原文子串）在改造前后 top-5 完全一致；
- **延迟**：P50/P95 召回耗时（本地 891 条，目标 < 50ms）。

### 4.3 基线先行（M0）

先跑当前实现，记录：`0 命中率 = ?%`、`命中率@5 = ?%`、`严格一致性 = reference`。
**没有基线不写代码**；M1/M2 完成后同口径复测，目标：

- 0 命中率 **下降 ≥ 60%**；
- 命中率@5 **提升 ≥ 15 个百分点**；
- 严格一致性 **100%**。

---

## 5. 里程碑

| 阶段 | 内容 | 产出 | 验收 |
|---|---|---|---|
| **M0** | 建 eval 集（30 条）+ 跑基线 | `test/fixtures/fuzzy-eval.json` + `docs/PLAN-P13-baseline.md` | 基线数字入档 |
| **M1** | n-gram `textScoreOf` + 单测 | 代码 + 8 条单测 | 全绿；严格一致性 100% |
| **M2** | fallback + `match.mode` + note + 配置 | 代码 + 6 条测试 | 0 命中率下降 ≥60% |
| **M3** | 句子窗口（可选） | 区间索引 + 4 条测试 | 长文命中定位到句 |
| **M4** | （不做）embedding 适配层 | 接口占位 + 文档 | 默认关闭 |

每个里程碑独立提交、独立可回滚；M3 若 M2 已达标可不做。

---

## 6. 风险与对策

| 风险 | 对策 |
|---|---|
| n-gram 让精确查询"掺入"低分噪声 | fallback 只在严格结果不足时启用；严格路径结果不变 |
| 中文单字查询（1 字）覆盖过宽 | 单字查询不生成 bigram，退回精确子串 + tag 匹配 |
| 长文本 bigram 集合过大 | 只保留 1024 个哈希桶（FNV-1a），去重后计覆盖 |
| 同义词仍然查不到（用户预期落空） | 文档与 UI 文案明确"近似匹配，不做同义扩展"；M4 才谈语义 |
| 分数不可解释 | `match` 字段带 `bigramOverlap`、命中 run 数；面板可解释"为什么它排第一" |
| 影响现有 942 条测试 | 新增实现按开关 `recall.ngram: 'on'` 灰度；先默认 on 但保留 `'off'` 一键回退 |

---

## 7. 配置（新增，全部可热改）

```yaml
recall:
  ngram: 'on'            # on | off（off = 老行为）
  fuzzyFallback: true    # 严格结果不足时才走 fuzzy
  minHits: 3             # 严格结果少于它就 fallback
  fuzzyFallbackBelow: 0.35
```

设置页归入「检索」组；`on/off` 与阈值都可以在面板里调，保存后下一次召回生效。

---

## 8. 测试策略

- **单测**：`grams()` 的 12 个边界（纯中文/纯英文/混排/单字/emoji/代码标识符/空串/超长）；
- **eval 回归**：`node test/run.mjs` 内跑 `fuzzy-eval.json`，断言 0 命中率与命中率@5 不低于基线阈值；
- **严格一致性**：golden 查询 30 条，top-5 id 列表逐条断言；
- **性能**：891 条事件 × 30 查询，P95 < 50ms（CI 上放宽到 200ms）；
- **回退**：`ngram: 'off'` 时与当前实现逐条一致。

---

## 9. 文件改动预估

| 文件 | 改动 |
|---|---|
| `src/db/pureApi.js` | `textScoreOf` 重写 + `grams()` 导出 |
| `src/memory.js` | recall 里接入 fallback 与 `match` 字段 |
| `src/config.js` | `recall.*` 四项 + 校验 |
| `src/webRoutes.js` | 白名单 + `validatePatch` 接线 |
| `ui/client.js` | 「检索」组开关/阈值；结果标注 fuzzy（可选） |
| `test/v120.fuzzy-eval.test.js` | eval 回归 |
| `test/fixtures/fuzzy-eval.json` | 30 条数据集 |

**预期工作量**：M0 半天、M1 一天、M2 一天、M3 一天（可选）。

---

## 10. 与 AgentSoul 的取舍记录（避免以后重复讨论）

| 他们做 | 我们借 | 我们不借的原因 |
|---|---|---|
| bge-small-zh 双层向量（本地 ONNX + DirectML） | "长文本/句子窗口"两层思路 | 依赖 40–50MB 原生库，破坏零依赖；最多做成可选 M4 |
| 中文 2-gram + 英文分词打分（Rust 内核） | ✅ 直接借 | —— |
| 图只保留高信噪比边、剔 81% 冗余 | 后续加"时间邻接边"时照此剪枝 | 我们图现在很小 |
| 索引与原文计数不一致就 `ECHO_INDEX_STALE` | 加一条 stale 断言 | —— |
| `model_key` 读写两侧逐字节一致 | n-gram 规格同样打版本头 | —— |
| 独立 Core / 42 MCP / Rust 双核 | 不抄 | 架构方向不同（我们是单包双端） |

---

## 11. 结论

**先做 M1（中文 n-gram 打分），这是"模糊查不到"的真原因，改动小、零依赖、可回退。**
M2 的 fallback 保证精确路径不受影响；M3/M4 视效果再议。
向量库不是必需品——**先修分母（分词），再谈语义。**
