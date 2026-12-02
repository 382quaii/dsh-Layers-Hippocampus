# 模块五 v2「逻辑接力」——定调与落地对照（2026-12-02）

> 适用版本：`dsh-layers-hippocampus@1.9.26`（C 批 + 版本载体修复）
> 本文只记录**模块五的最终口径**，以及模块一/二/三/四/六为什么保持原样。代码以 `git log` 为准。

## 一、两条事实（决定方案形态）

| 事项 | DSH 现状 | 对插件的含义 |
|---|---|---|
| **compaction 服务** | 已暴露为**可选** Capability Seam：`ctx.get('compaction')` → `compactIfNeeded / compactNow / compactRegion`。一次成功的 compaction 把选中的 surface 区间替换成**一个 summary 节点**，旧区间只是被 shadowed（日志仍是 append-only）。 | 「把历史轮次折叠成一个锚点」**不需要**插件自己做；插件只当策略层（何时折、折完放什么骨架）。 |
| **原地重置 transcript** | 官方不支持：会话是 append-only 事件日志 + 投影缓存，强制改写会破坏事件溯源。社区插件（`dsh-next-reset` / `dsh-session-context-cleaner` / `dsh-resend`）都走 `surfaceOp: replace` 或归档+新建。 | **物理原地重置 = 不做**。海马体与任何插件一样，只有「单条/区间 surface 替换」这一层能力。 |

结论：模块五从「原子替换 transcript、sessionId 不变」改成「**逻辑接力**」：
生成极简骨架 → 用宿主 compaction 把历史折成一个锚点 → 骨架落在锚点之后 → sessionId 全程不变。

## 二、模块五 v2 的四个动作

1. **生成骨架**（本来就有）：交接时 `latestHandoffSummary()` 用**本地代码**产出
   `activeTask / recentFacts / personaTraits / lastRawTurns`，不把折叠指针喂给摘要模型，
   1500ms 预算内超时即降级成本地骨架（A 批）。
2. **立锚点**（C 批新增）：交接产出 live marker 后排队 `runtime.pendingAnchor`，
   在**下一个 `turn/end`** 调 `runtime.requestAnchor()`；它取 `ctx.get('compaction')`，
   以 `compactNow({ session, options, runMaintenance }, signal)` 折当前会话历史。
   为什么等 `turn/end`：契约写的是"idle agent"，流式回合里抢会被判 busy。
3. **骨架贴在锚点后**（C 批新增）：折完立刻 `armColdStartNow({ sessionId, source:
   'anchor-post-compaction' })`，于是同一会话的下一轮 prompt = 锚点摘要 + 交接骨架。
4. **落地投递**（C 批核心修复）：`coldStartText()` 新增 `runtime.adoptableHandoff()`，
   装配本身就是投递信号，不再依赖 `noteColdStart` 与消费判据的先后顺序；
   投递成功才把 marker 记成 `delivered`（`consumedBy` = 该会话）。

边界（写死）：

- 不改 `sessionId`、不追加会话事件、不调 `startSession`、不重写 transcript；
- `context.anchor.enabled` 默认 **false**（花摘要模型的钱、且改变可见历史，必须人工开）；
- 拿不到服务 → `service-unavailable`，自动退回「新会话 + 骨架投递」的老路径；
- 宿主抛出的 `ManualCompactionError`（busy / cancelled / changed-span）**原样**记进
  `runtime.lastAnchor.reason`，不压成 `MEM_E_IO`；
- 120s `unref` 超时 + 外部 `signal` 取消。

## 三、模块一 / 二 / 三 / 四 / 六：保持不变

| 模块 | 状态 | 落在哪 | 开关 |
|---|---|---|---|
| 一 配置开关 | 不变 | 复用 `context.ownership`，只新增 `features.enableAutoHandoff`（A 批） | `features.enableAutoHandoff` |
| 二 事件驱动折叠 | 不变 | `session/event` 里 `tool/result` 超阈值即原地折那一条（B 批） | `context.inlineFold.enabled` / `thresholdChars` |
| 三 锚点重建 + 空闲折叠 + 最小释放守卫 | 不变 | 折后重测即锚点；2s debounce 的 idle fold；<2% 窗口即 15 分钟 backoff（A+B 批） | `context.smartPrune.*` |
| 四 交接降维 | 不变 | 关 state pointer、剔指针、纯代码骨架、1500ms 兜底（A 批） | `context.statePointer.enabled` |
| 六 测试口径 | 不变（仅新增） | 「不调 startSession、不改 sessionId、降级到本地骨架」沿用；C 批新增 C1–C7 / A0–A5 | — |

**模块五的旧表述作废**：`features.enableInPlaceCompaction` 不新建（语义与
`context.ownership` 重叠），"原子替换 transcript" 从需求里删除。

## 四、验收

- `test/v2002.cbatch.test.js`（7）：装配即投递、投递即消费、未武装也认领、本会话不自我投递、
  无摘要不接力、只改 prompt 文本、`/memory resume` 可重放。
- `test/v2003.anchor.test.js`（8）：默认关 / 服务缺失 / 成功（同一会话重新武装）/
  宿主拒绝 / 显式取消 / **A6 锚点失败后普通接力完好（降级是结构性的：锚点在交接完成之后、
  回合边界上跑，失败不可能回滚已完成的交接）** / **A7 版本载体自洽（CAPABILITIES.version
  == package.json.version，现场抓到过错位）** / 可编辑键。
- 全套 **776/776**。
- 真机（本机 DSH）仍待验证：`context.anchor.enabled=true` 后的一次真实交接，
  以 `/stats` 的 `anchor.status` 与 `coldStart.lastDelivery` 为准。

## 五、尚未做（明确记下来，别自欺）

- 真正的「同一 sessionId 下物理清空 transcript」：**不做**，插件层没有这个能力，也不该有。
- 锚点的真机回归：本机 `compaction` 服务是否总是装配（`compaction-basic` 行是否加载）、
  `compactNow` 是否接受 `runMaintenance` 直通，需要在开启开关后跑一次观察。
