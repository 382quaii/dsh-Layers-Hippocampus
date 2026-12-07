# P8 · 侧边栏与设置页重构方案（v1）

> 状态：**方案（待评审）** · 依据：2026-12-06 的 `sidebar-plan.md` 草案 + v1.11.6 现状复核
> 结论先行：**先做 P8.0/P8.1（1 天）**——把"三入口 × 双实例 × 六轮询"收成"一入口 × 一实例 × 一条流"，
> 不碰服务端、可当天回滚；P8.2 的 schema 驱动设置页是更大收益，但需要服务端配合，单独排期。

---

## 1. 目标与非目标

### 目标

1. **一个入口**：侧栏图标（`sidebar.panellist`）是唯一入口；footer 兜底改为"注册期判定"，不再"渲染后自己隐藏"；
2. **一个实例**：抽屉（`shell.overlay`）与主面板（`main`）共享**同一个** `MemoryPanel` 组件实例与同一份数据；
3. **一条数据流**：插件级 store + 单 in-flight + seq/abort，同一时刻只有一条 `/stats` 轮询；
4. **首屏可读**：面板从"一条长列"改成"摘要条 + 3 tab"，8 张卡收敛为 4 张关键卡 + 「详情」折叠；
5. **设置页可维护**：配置键从 6 处各写一遍改成"服务端 schema 一处声明"，可见性与提交性同源。

### 非目标（本方案不做）

- 不重做视觉系统（token/卡片/图谱已稳定）；
- 不改服务端存储与记忆引擎；
- 不接 i18n（`locale/*.json` 目前是死文件，另案处理：要么真接 `t()`，要么删）；
- 不引入构建链之外的新依赖（P8.4 拆分用 esbuild，`devDependencies` 已有则用，没有则不拆）。

---

## 2. 现状盘点（可核对的证据）

| # | 事实 | 位置（当前代码） | 状态 |
|---|---|---|---|
| 1 | 挂了 **6 个 seat**：`sidebar.panellist` / `main` / `sidebar.footer.action` ×2（打开 + 续接）/ `shell.overlay` / `settings.section` | `ui/client.js` 注册块 6102–6160 | ❌ 未改 |
| 2 | footer 兜底靠"渲染后 `return null`"隐藏，配套 `markPanelSeat`/`usePanelSeat` 全局探针 | 987–1109 / 898 / 917 | ❌ 未改 |
| 3 | 抽屉里**又渲染一份** `MemoryPanel`（`MemoryOverlay`） | 1293–1377 | ❌ 未改 |
| 4 | 轮询散在 5–6 处：`POLL_MS=3000`(170)、config `useConfig`(默认 3000，设置页已 15000)、activity 1000、layers 10000、resume 20000 | 170 / 540 / 1828 / 2562 / 1062 | ⚠️ 部分改（设置页已 15s） |
| 5 | `useActivity` 的 `cursor` 进了依赖数组：每批数据 → effect 重跑 → 清定时器再 tick | 1857 | ❌ 未改（实际频率接近翻倍） |
| 6 | 面板首屏：标题/空间/分层卡/4 chip/存储环/8 StatCard/归档/图谱/搜索/标签树/最近记忆/迁移 | `MemoryPanel` 主体 | ❌ 未改 |
| 7 | 设置页"同一键写 6 处"：draft 别名、edit、save patch、NUMBER_RULES、SIMPLE_PATCH_KEYS、服务端常量 | 3529–3746 / 5284 / 3488 等 | ❌ 未改 |
| 8 | 设置页已修：搜索、未保存计数 + Ctrl+S、阈值顺序校验、危险区折叠、窄容器导轨、错误滚到字段 + 字段级红字 | v1.10.36–v1.11.6 | ✅ 已改 |
| 9 | `ui/client.js` 单文件 ~6.1k 行 / 6 seat，测试用 `includes` 断言 14 处结构 | `test/v150.ui.test.js` | ❌ 未拆 |

> 复核口径：以上行号均为 **v1.11.6**；已修项不要重复施工。

---

## 3. 目标架构

### 3.1 入口：注册期判定，不做渲染期隐藏

```js
// 伪代码
const hasPanelSeat = typeof slots.has === 'function' ? slots.has('sidebar.panellist') : false;
if (!hasPanelSeat) slots.inject('sidebar.footer.action', () => slots.register(... SidebarMemoryAction));
```

- 删掉 `memoryPanelStore.seat`、`markPanelSeat`、`usePanelSeat`、`MemoryPanelHost` 四个补丁；
- 宿主的 seat 存在性以 `slots.has` 为准；无 `has` 时**默认不挂兜底**（宁可没有按钮，也不闪一下再消失）；
- 验收：删除 footer 入口相关 4 个符号，`grep` 为 0；侧栏图标打开面板正常。

### 3.2 数据层：插件级 store + 单 in-flight

```
store = { stats, graph, activity, layers, handoff, space, revision }
refresh(space, { reason })   // 单 in-flight + AbortController + seq
subscribe(fn) -> unsubscribe
```

规则：

1. **只有一条 `/stats` 轮询**（3s；`document.visibilityState !== 'visible'` 时暂停）；
2. `/config` 不再周期轮询：`/stats` 的 payload 已含 config（index.js:2286），保存后走 `config-changed` 事件刷新；
3. `/activity` 仅在**面板可见且打开**时 1s，关闭即停；
4. `/layers` 跟随 stats 的 10s 节流，不独立定时器；
5. `/handoff` 的 20s 轮询删除：交接状态从 `panel.session` 读，面板打开时渲染状态条；
6. 所有请求经同一包装器注入 `?space=`，每个响应带 `seq`，旧响应不能覆盖新响应。

### 3.3 单实例：overlay 复用主面板

- `MemoryPanel` 只渲染一次，放在一个 portal/`mask` 容器里；
- `shell.overlay` 注册的组件只负责"开关 + 定位"，内部 `h(MemoryPanel, { open })`；
- 验收：抽屉打开时 DOM 里 `MemoryPanel` 根节点**恰好 1 个**（`[data-mem-panel]` 计数）。

### 3.4 面板 IA（摘要条 + 3 tab）

```
┌ 标题  空间选择器  PhaseBadge ─────────────┐
│ 状态条（会话行 / 上下文一行 / 降级警告）    │  只留 2 个 chip
├ 总览 │ 图谱 │ 记忆 ───────────────────────┤
│ 总览：存储环 + 4 张关键卡（记忆/标签/节省/上下文）
│       其余 4 张（tagTree/raw 覆盖率/冷归档/压缩率）→「详情」折叠
│ 图谱：KnowledgeGraph + TagSearch + TagRail
│ 记忆：最近记忆 + 多选 + 转移
└ 危险区（迁移/重置会话）收进设置页 ────────┘
```

- 交接"续接"从 footer 按钮改为**面板顶部 banner**（72 分钟时效，放面板里才有上下文）；
- 验收：1080p 首屏无滚动可见 4 张关键卡 + 3 个 tab。

### 3.5 设置页：服务端 schema 驱动（P8.2）

新增 `GET /api/hippocampus/config/schema`（或并入 `/stats`），每项：

```js
{ path, type: 'number'|'boolean'|'enum'|'string', min, max, step, default,
  group, label, hint, modes: ['simple'|'expert'], dependsOn }
```

前端：

| 现在 | 改成 |
|---|---|
| `draftFromConfig` 217 行手写字段 | `draftFromConfig(config, schema)` ≈ 10 行 |
| 94 行 `patch` 全量覆盖 | `diff(draft, baseline)` 只发改动键 |
| `NUMBER_RULES` 范围表 | 读 schema 的 min/max/step |
| `SIMPLE_PATCH_KEYS` 白名单 | schema 的 `modes` 过滤（可见 ⊆ 可提交） |
| 手选 Toggle/Field/Select/Slider | 按 `type` 自动选控件 |

三条结构性测试（比加 50 个业务用例更值）：

1. `EDITABLE_CONFIG_KEYS` 每项都能被 `resolveConfig` 接受（抓 `semantic` / `space_transfer` 这类幽灵）；
2. schema `default` 与 `DEFAULT_CONFIG` 逐叶子相等（抓 90/7 漂移）；
3. 设置页渲染出的控件 key 集合 ⊆ 提交 key 集合（抓"可见但存不下去"）。

---

## 4. 阶段与验收

| 阶段 | 内容 | 验收 | 工作量 |
|---|---|---|---|
| **P8.0** | 删 footer 兜底与 `usePanelSeat` 补丁；`useActivity` cursor 移 `useRef`；overlay 复用同一 `MemoryPanel`；`/config` 轮询删除 | DevTools Network：抽屉打开时 `/stats` 只有 1 条 3s 流；`/activity` 关闭面板后 0 请求；`[data-mem-panel]` 计数 = 1 | 0.5 天 |
| **P8.1** | 插件级 store + 单 in-flight + seq/abort + visibility 暂停；layers/resume 并入 stats 节流 | 打开面板 60s 内请求总数下降 ≥50%；切空间无旧响应覆盖 | 1 天 |
| **P8.2** | 服务端 `config/schema` + 前端 schema 驱动 + diff 保存 + 三条结构测试 | 新增一个开关只改服务端 schema 一处；设置页可见键 = 可提交键 | 2 天 |
| **P8.3** | 面板 IA：摘要条 + 3 tab + 4 卡 + 详情折叠 + 危险区下移 + 续接 banner | 1080p 首屏无滚动；4 卡可见；危险操作不在面板 | 2 天 |
| **P8.4**（可选） | `ui/src/*` 多源 → esbuild 打回 `ui/client.js` | 产物行为等价；14 处 `includes` 断言改读模块或保留 | 2–3 天 |

**建议先做 P8.0 + P8.1（1.5 天）**：不碰服务端、收益最大、可当天回滚。

---

## 5. 风险与回滚

| 风险 | 对策 |
|---|---|
| `slots.has` 在宿主不存在 | 没有 `has` 就不挂兜底（宁可无按钮，不闪） |
| overlay 复用导致定位/层级异常 | portal 容器只由 overlay 控制，面板内部不感知；保留旧 `MemoryOverlay` 一天的 feature 分支 |
| 单 in-flight 丢请求 | `seq` 丢弃旧响应，不做重试；失败走既有退避 |
| schema 驱动一次性替换风险大 | 先对**一个分组**（context）灰度，其余继续手写；两套渲染断言并存 |
| 拆文件破坏测试 | P8.4 单独分支；`includes` 断言先改成读模块再拆 |
| 双实例改单实例后抽屉动画不自然 | 抽屉动画放在 mask 层，面板本身不动 |

**回滚**：每个阶段独立 commit + tag；P8.0/P8.1 均为纯前端，回退即恢复旧注册块。

---

## 6. 度量基线（做之前先记）

| 指标 | 当前（估） | 目标 |
|---|---|---|
| 面板打开 60s 请求数 | ~100（stats 20 + activity 60 + config 20 + layers 6 + handoff 3） | ≤ 45 |
| `MemoryPanel` DOM 实例（抽屉打开） | 2 | 1 |
| 设置页可编辑键 vs 可提交键 | 不一致（已知 2 个漏） | 100% 一致 |
| 1080p 首屏可见关键卡 | 0–1 张 | 4 张 |
| `ui/client.js` 行数 | ~6.1k | P8.4 后任一季度内 ≤ 8 个文件 |

---

## 7. 待你拍板

1. **先做 P8.0 + P8.1**（我建议），还是直接上 P8.2（schema）？
2. P8.2 是否接受"只对 context 分组灰度 schema"，其余手写保持不动？
3. P8.4 文件拆分是否本轮做（需要 esbuild 在 devDependencies；没有就跳过）？
