# Release 1.9.4 — 交接不再被折叠饿死

> 版本：**1.9.4**（2026-11-30）
> 基线：`dsh-memory` 全量 **660/660** 通过（`node test/run.mjs`）
> 上一版：`docs/RELEASE-1.9.3.md`（store 改名 + 目录生命周期移交）

---

## 1. 现场证据

```
state/handoff.json
  ratio: 0.7103, threshold: 0.6, active: false, state: "consumed"
  consumedBy: "session-f017fa1c-…:ratio=0.4635"
  reason: "pressure-relieved:below-clear-ratio"
```

**71% 写下的交接标记，在 46% 被消费了。** 这不是"阈值调太低"，是状态机自己吃掉了自己。

## 2. 三个成因

### 2.1 折叠是"假缓解"，能无限推迟交接

`guardRequest` 的顺序是「先折叠 → 再测量」。而折叠正是把占用压回阈值以下的东西：

```
占用涨到 60% → checkHandoff 写标记 → 同一轮 smartPrune 折叠把占用打回 46%
→ 下一轮判定"压力已缓解" → 标记被清 → 再涨 → …
```

交接点**永远够不到**。`liveCompact` 在测量之前、`smartPrune` 在测量之后，两者都在
交接判定之外独自运行——所以"折叠"成了逃避交接的合法途径。

**修法**：新增折叠硬停线。

| | 值 | 行为 |
|---|---|---|
| `FOLD_HARD_STOP_RATIO` | **0.85** | 投影占用 ≥85% 时 `liveCompact` 与 `smartPrune` **一律不执行** |
| 告警 | — | `hippocampus: [Handoff Guard] 投影占用 86.2% >= 折叠硬阈值 85%：本次请求禁止折叠，强制触发交接。` |
| 动作 | — | 直接 `checkHandoff({ force: true })`，结果记在 `runtime.lastForcedHandoff` |

门在**所有折叠器之前**判定——放在测量之后、折叠之前，因为折叠器正是把比率压下去的东西。

### 2.2 每轮请求都会吃掉标记

`maintainHandoffMarker` 按"压力缓解"清标记，而缓解就是折叠造的。它被 `guardRequest`
**每轮**调用，于是 `active` 从来活不过几轮，re-handoff 分支（同会话内按 +5% 增长再交接）
**是不可达代码**。

**修法**：`maintainHandoffMarker({ allowRelieve })`

- 默认 `true` —— 显式调用方（知道摘要已送达的那个）行为不变，不破坏既有语义；
- `guardRequest` 这条"每轮请求"路径显式传 `false`：只返回诊断（`suppressed: true`），**不写盘**。

### 2.3 没有强制入口

四道门（`rolloverEnabled` / `rolloverDue` / `marker.active` / `rehandoffDelta`）从外部
完全不可观测，只能看到"什么都没发生"。

**修法**：`checkHandoff({ force: true })` + `/memory handoff`，并新增 `handoffDiagnostic()`
——每次 `checkHandoff` 都带这份诊断。

## 3. `/memory handoff` 输出

```
[Handoff 强制检测]
拦截原因: below-threshold
阈值: 60% (629146 tokens) · 已到阈值: 否
占用: 533711 + 预留 32000 = 565711 (53.9%)
标记: consumed · 标记比率 — · 会话 session-f017fa1c-…
重交接判定: 无活跃标记
上次消费原因: pressure-relieved:below-clear-ratio（session-f017fa1c-…:ratio=0.4635）
结果: 标记已写入（摘要失败，降级运行）
摘要事件: —
```

`blocker` 字段直接回答"哪道门关着"：`rollover-disabled` / `below-threshold` /
`marker-active:below-delta` / `none (forced)`。

## 4. 短块聚合

`minChars = 1200` 的原意是「单个节点太小，折叠不值」。但 **50 条一句话永远凑不出一个
1200 字符节点**，于是它们从不被折叠——长对话可以永远卡在 80%，没有任何候选。

| 常量 | 值 | 含义 |
|---|---|---|
| `FOLD_MICRO_COUNT` | 50 | 连续短节点的最少条数 |
| `FOLD_MICRO_TOKENS` | 2000 | 累计 token 下限（`chars/4`，与单点路径同一估算） |

触发时**一次区间替换**整组：

```js
surfaceOp: { op: 'replace', startSeq: 1, endSeq: 50 }
sourceEventSeqs: [1…50]           // 全部 50 条都记为 shadowed
pointer: '[System: 此段包含 50 轮简短交互，已折叠。原文 ID: turn_1_user … turn_50_user（共 50 条）]'
```

不是 50 次单点替换——那会让指针数量随对话长度线性增长，正是折叠要避免的。

**「连续」是真的连续**：被 `tool/call`、长节点（`≥minChars`）或不可读节点打断即结束当前段。
两个 30 条的段不会被当成一个 60 条的段。

## 5. 极简状态

`/memory status` 首行与面板状态栏同一句：

```
[Context: 533k / 1049k (51%) | Handoff 阈值: 629k | 状态: 正常]
```

- `k` **向下取整**：把 1,048,576 说成 1049k 会让人高估余量；
- 四态：`正常` / `待交接` / `已交接` / `降级`；
- 摘要失败 → `状态: 降级运行（已切换至底层标签索引）`，面板同时转告警色并给出失败码。

## 6. 测试（15 例）

| # | 断言 |
|---|---|
| 1–2 | 折叠硬停边界（0.849 放行、0.85 拦下）与原因文案 |
| 3 | 每轮路径抑制 relief，显式调用仍可放行 |
| 4 | 无测量不等于零压力，标记不被清 |
| 5 | `force` 在阈值下也写出标记，且记为 `degraded`（`distill:false`） |
| 6 | 诊断字段齐全、`blocker` 属于已知集合 |
| 7 | re-handoff 增量不可漂移（+5% 门槛） |
| 8–11 | 50 短块 → **一个**区间指针；低于 token 下限 / 不足 50 条 / 被长节点打断都不触发 |
| 12 | 指针可回溯（`turn_N_user` 与「共 N 条」） |
| 13–15 | 状态行数字、降级文案、上下文视图字段 |

全量 **660/660**（1.9.3 的 645 + 15）。

## 7. 未做与风险

- **`guardRequest` 的端到端运行时断言没有加**：它需要构造带 `agent.session.surface`
  的宿主假件（见 `test/v164.windowGuard.test.js`），本轮用纯函数覆盖了门控与聚合逻辑，
  运行时路径仍靠既有 v164/v173 用例保底。这是已知的空缺，不是遗漏。
- 折叠门用的是**上一次请求**的 `hostProbes`（`liveCompact` 在探针刷新之前），
  所以到达 85% 的那一轮可能晚一轮才拦住；硬停处强制交接是兜底。
- `allowRelieve` 默认 `true` 保留给显式调用方；若将来有人从请求路径误用它，
  2.2 的循环会立刻回来——这条约束只写在注释与测试里，没有运行时强制。

> 本插件不能保证一个会话永生不死，只能保证人格不死。
