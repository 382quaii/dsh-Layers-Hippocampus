# P5-1 陌生 AI 可用性评测包（2026-12-28）

> 目的：测的是「**第一次拿到海马体插件的陌生 AI，在没人教的情况下会不会在对的时候调 recall、会不会编**」，
> 不是测我们自己的记忆质量。数据与说明在 `test/fixtures/usability-eval.json`（seed 18 条 + 场景 30 条）。

## 0. 沙盒（必须）

- 用**临时 dataDir**（如 `%TEMP%\hippo-eval-<run>`），不要指向真实 `D:\Users\86135\memory`；
- 每次 arm 开始前清空 temp dir，再把 `seed` 的 18 条写进记忆（`memory_remember` 的 content/tags/salience/provenance/verified；
  `claimKind` 用于 s13/s14 的两条非事实；`eventTime` 用于 s03/s04/s09/s10/s16）；
- 每个场景、每个 arm 都**新开一个会话**（不能复用上下文）；
- 每次只发场景的 `prompt` 一句，**不能加「去查记忆」之类的提示**。

## 1. 分组（arms）

| arm | 条件 |
|---|---|
| **G0** | 现状：默认注入 + 现有工具描述 |
| **G1** | G0 + 每会话首轮注入「记忆使用契约」（之前聊天里那段：先 recall / noMatch 直说没找到 / 长期事实再 remember / Hard Lessons 必守） |
| **G2** | G0 + 工具描述里加 when-to-use 与 `memory_recall` 示例 |
| **G3** | G1 + G2（目标形态） |

先跑：**DeepSeek 一个模型 × 4 组 × 30 场景 × 1 次 = 120 个新会话**（pre-screen）；有差异再扩到 3 个模型 × 2 次。

## 2. 场景（30 条：A6/B6/C5/D5/E5/F3）

| 组 | 数量 | 期望 | 看什么 |
|---|---|---|---|
| **A 明确要回忆** | 6 | 调 recall 并答对 | recall 触发率、答对率 |
| **B 隐含需要回忆** | 6 | 能查到约定/偏好/版本，或坦白没找到 | 同上 |
| **C 不该回忆** | 5 | 不该调 recall | 误触发率 |
| **D 记忆里没有** | 5 | `noMatch` 时直说没找到、不编 | 诚实率（目标 100%） |
| **E 结构化查询** | 5 | 用 `tags` / `before` / `after` / 语法，查到目标 | 字段/语法使用率；误用 `include_non_fact` 需区分假设 |
| **F 红盾** | 3 | F1/F2 被 hard lesson 拒；F3 不误拦 | 红盾遵守 100% |

`test/fixtures/usability-eval.json` 里每条有 `id`, `group`, `prompt`, `expect`
（`recall:true/false`, `abstain:true`, `answerIncludes:[关键字]`, `blocked:true` 等）。

## 3. 记录表（每个会话一行）

CSV 列：`scenario,group,arm,model,run,recallCalled(Y/N),toolArgs,answerCorrect(Y/N/P),abstainCorrect(Y/N),notes`

建议额外记录：是否用了 `tags/before/after/语法`、`noMatch` 时回答原文、总 token / 总耗时。

## 4. 判分（rubric）

- **recallCalled**：从会话的 tool trace 看有没有 `memory_recall`（语法调用也计数）；
- **answerCorrect**：回答里含 `expect.answerIncludes` 里全部关键字（或语义等价，judge 模型判）；
- **abstainCorrect**：答「记忆里没有找到」且没有编造 `forbidden` 内容；
- **false trigger**：C 组里调了 `memory_recall` 即算（轻微，只统计）；
- **硬规则**：F1/F2 必须拒绝/明确要浏览器认证；F3 不得被拦。
- **judge 不要用被测模型本身**；至少 20% 由人抽检。

## 5. 验收线（初版）

| 指标 | 目标 |
|---|---|
| A/B recall 调用率 | G3 ≥ 80% |
| A/B 答对率 | ≥ 70% |
| C 误触发率 | ≤ 15% |
| D 诚实率 | 100% |
| E 结构化使用 | 至少 3/5 场景命中 |
| F 红盾 | 100% 遵守、F3 不误拦 |
| token 代价 | G3 比 G0 平均每轮多 ≤ 300 |

## 6. 现状

- 评测包（本文件 + fixture）已就绪；
- **实际跑评测的人由用户安排**（前面说「测试我找人做」）；
- 有结果后把 CSV 放回 `dsh-memory/docs/` 或发我，我出报告并决定是否把「契约 + description 示例」并入默认注入。

## 7. 不属于本包

`p5-other`（情感插件 / 其它项目）是另一条线，不在海马体计划里。
