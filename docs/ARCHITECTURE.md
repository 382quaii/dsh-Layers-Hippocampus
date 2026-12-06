# 海马体记忆（dsh-layers-hippocampus）· 架构说明

> 版本基线：v1.10.39 · 测试 922/922 · 主机 `@deepseek-ai/dsh-desktop 0.2.2-rc.5`
> 用途：宣传视频脚本的素材底稿 + 接手者的一页纸全景。所有数字都来自本仓库当前代码与近两周现场记录。

---

## 1. 一句话定位

**给 DSH 一个不会随会话结束而消失的记忆底座**：把「说过的话、做过的决定、踩过的坑」沉淀成可检索、可衰减、
可交接的分层记忆，并在上下文快满时用可逆的方式压缩，而不是简单截断。

非目标（写在最前面，避免误解）：

- 不是向量数据库，不依赖外部 embedding 服务；
- 不保证“上下文永生”——原话：**本插件不能保证一个会话永生不死，只能保证人格不死**；
- 不替宿主做系统级决策（压缩后端、会话切换仍归宿主/编排器）。

---

## 2. 运行形态

```
DSH Host 进程                                  浏览器（Web GUI）
┌──────────────────────────────┐              ┌────────────────────────────┐
│ Cordis 插件：dsh-layers-     │   HTTP JSON  │ Client 半边 ui/client.js    │
│ hippocampus                  │◄────────────►│ · 侧栏图标 + 主面板          │
│ · index.js（Host 入口）      │  /api/hippo  │ · 抽屉 overlay               │
│ · src/memory.js（引擎）      │   campus/*   │ · 设置 section               │
│ · src/handoff/*（交接）      │              │ · 样式：注入 CSS + token     │
│ · src/context/*（上下文工程）│              └────────────────────────────┘
└──────────────────────────────┘
         │ 只读/可写
         ▼
   dataDir（默认 ~/.dsh/...）: log/ index/ state/ raw/
```

- **单包双端**：`package.json` 的 `dsh.client.platform = web` 声明 Client 半边；Host 半边是普通 Cordis 插件，
  `apply(ctx, config)` 里注册工具、事件、HTTP 路由。
- **Client 硬规则**（写在 `ui/client.js` 头注释里）：module scope 只把 factory 交给 loader；factory 永不抛；
  `apply` 永不抛；所有 seat 走 `slots.inject`。违反任何一条都会让整个 Web boot 失败。
- **slot 注入**：`sidebar.panellist + main`（成对入口）、`sidebar.footer.action`（兜底）、`shell.overlay`（抽屉）、
  `settings.section`（设置页）——seat 名是开放字符串，写错会“注册成功但什么都不显示”，所以有专门的 seat 测试。

---

## 3. 数据与存储

### 3.1 记忆金字塔

| 层 | 内容 | 写入时机 | 读取方式 |
|---|---|---|---|
| **L1** | 单条事实/事件（episode） | ingest 当下 | 检索、deep_raw |
| **L1.5** | 段记 / 章节摘要 / 幽灵节点 | 归档、合并、交接摘要 | recall 默认返回摘要，详情走 deep_raw |
| **L2** | 日记式合并（同标签重复事件压缩） | `maintain` 离线任务 | 语义召回 |
| **L3** | 语义层（跨事件的稳定结论） | L2.5 观测到期且「窗口内强化 + hitCount≥2」→ 晋升；或删除围栏蒸馏 | recall 摘要 |

> **L3 的入口只有两条**（v1.10.40 对齐）：① L2.5 趋势隔离层的晋升判定（Dream 合并组、burst 检测、
> 显式 `is_transient_trend` 都先进入这一层）；② 删除管线对被删高价值事件的蒸馏。
> 离线 Dream **不直接写 L3**——它产出 L2 合并组，再作为一次 L2.5 观测参与晋升/淘汰。
| **raw** | 原文回合（取证用） | `raw.mode` 采样/全量 | `deep_raw`（可逆恢复） |

### 3.2 存储约定

- **append-only 事件日志**：`log/` JSONL 分片，写入即追加；删除走 **tombstone + 宽限队列**，不是物理抹除。
- **索引**：内存索引 + 磁盘 `index/`，启动时重建；索引可丢，日志不可丢。
- **多物理 store**：默认空间 `default`，另有工作空间/项目空间；跨 store 隔离，读取不串库。
- **raw 冷热分层**：日分片 → 归档 `.jsonl.gz/.br/.zst`，按 30 天零访问 + 非 pinned 条件压缩。
- **A/B 双缓冲**：迁移/重建时保留旧目录，失败可回滚。

> 宣传点：**可逆**。任何“折叠/驱逐/压缩”都有指针或归档可以回读——`recall`、`decompress`、`deep_raw` 三条路。

---

## 4. 写入路径（一条记忆怎么诞生）

```
session/event ──► turnFromSessionEvent ──► 会话用量记账（交接用）
                          │
                          ├─► captureSessionEvent（raw 采样：salience/off/all，预算+去重）
                          └─► tagger（规则 + 自动标签）──► episode 写入（内容哈希幂等）
                                                        └─► 索引更新（指针/倒排）
```

工程纪律：

- **幂等账本**：同一内容哈希 + 事件时间 + 出现序号才允许重复落盘；重放不会写两遍。
- **去重模板**：`dedupeTemplates` 后必须 resolve 内存索引（历史上这里出过 `content=''` 的坑）。
- **预算**：turn/day/total 三级上限；超限只丢 raw，不丢 L1。
- **隐私**：隐私正则拦截；跨空间迁移默认需要人类二次授权（`requireExplicitConsentForTransfer`）。

---

## 5. 上下文工程（本插件的差异化核心）

宿主只会在“快满”时做压缩；海马体做的是**分层的、可逆的、可配置的**上下文治理。

### 5.1 四条阈值线（任何一条配错都会“静默失效”）

```
onceFoldAt（一次性折叠点） ≤ smartPrune.threshold（折叠阈值） < hardStopRatio（硬停线） ≤ autoRolloverThreshold（交接阈值）
```

- `threshold ≥ hardStop` 时折叠门**永远打不开**——这是典型“死参数”，设置页现在会实时显示顺序并在错误时禁止保存（v1.10.38）。
- 代码默认值：`onceFoldAt 0.65` / `smartPrune.threshold 0.8` / `hardStopRatio 0.85` / `autoRolloverThreshold 0.85`
  （`context.threshold 0.85` 是**注入/召回**阈值，不是折叠阈值，别混）；本机 profile 曾调到 onceFold 0.5、交接 0.9 做实验。

### 5.2 三条压缩路线（`context.compaction.mode`）

| 模式 | 谁在压 | 覆盖 | 依赖 |
|---|---|---|---|
| `pointer`（默认） | 海马体逐节点折叠 | user / tool / assistant（v1.10.18 起，约 96% 可折） | 无 |
| `host` | 宿主 `ctx.compaction`（如 `compaction-basic`，0.8 摘要替换整段） | 整段历史 | 必须有后端，否则自动回落 pointer |
| `off` | 都不压 | —— | —— |

两条路都验证过：`host` 一次把会话从 83% 压到 ~20%（`compaction/start → summary → end`，约 14 秒，同一会话）。

### 5.3 折叠（smartPrune / liveCompact）

- **按节点折叠**：把一条长消息替换成“指针”（`ev_xxx` / `raw:turn_xxx`），只改 content、不改日志；
  指针可 `recall` 回读。
- **不可折红线**：`[Hippocampus Policy]` 安全声明、`system/message`（编码器校验）、最近 N 轮用户输入。
- **大工具结果即时折**：单条 tool/result > `toolResultChars`（默认 8000）在**下一个请求边界**折成“头 4k + 尾 2k + 指针”，
  最近 `protectTurns`（默认 2）轮保持原样（模型刚拿到的输出必须完整可见）。
- **2% 最小释放守卫**：一次折叠释放的 token < 窗口 2% → 视为无效，折叠通道退避 15 分钟（防 fold storm）。

### 5.4 交接（handoff）

- **触发**：交接阈值；**硬停线以上**强制；`fail-fast`（请求已确定放不下时）。
- **产物**：L1.5 摘要（`ev_...`）+ 交接标记 `state/handoff.json` + 最近真实对话（`tailTurns`，只收 `source.kind='user'` 与助手发言）。
- **两种继续方式**：
  - `new-session`（默认）：提示新建对话，新会话冷启动注入摘要 + 最近几轮；
  - `relay`（实验性）：不换会话，把「交接骨架」注入当前 agent 的下一轮，并清掉 `nextSessionRequired`。
- **不换会话的底线**：不调 `startSession`、不改 `sessionId`、不物理清空 transcript（append-only）。

---

## 6. 配置系统

- **schema 版本 + 迁移**：`configVersion` 缺失按 legacy 迁移；每组配置有默认值与边界校验（fail-fast）。
- **HTTP 白名单**：`EDITABLE_CONFIG_KEYS` 之外的键**直接拒绝**（不是静默丢弃）；
  回归防线：`save()` 发的每个 key 必须在该清单里（v1.10.36 的漂移测试）。
- **分组**：identity / context / ingest / retention / graph / space（设置页 6 组）。
- **简洁/专业模式**：简洁模式只提交可见键，隐藏项保持文件原值（不会“重置成默认”）。

---

## 7. UI 架构

- **四个 surface**：侧栏图标、主面板、抽屉 overlay、设置 section；每个 surface 外包 `.mem-ui`（`display:contents`），
  内容型 surface 用 `.mem-ui--box`（`container-type: inline-size`）以支持容器查询。
- **视觉系统**（v1.10.28–35）：token 化（尺寸/字号/圆角/语义色）、按钮四态、固定 4 列指标网格、
  图谱光效跟随主题 token、`prefers-reduced-motion` 全量关闭动画。
- **设置页体验**（v1.10.36–39）：搜索过滤、未保存计数 + Ctrl+S + 离开提醒、阈值顺序实时校验、
  危险区折叠、窄容器导轨横向化、错误带字段名。

---

## 8. 可靠性：踩过的坑（都留了测试）

| 现场 | 根因 | 现在 |
|---|---|---|
| 50–60% 后“吞消息” | 交接/折叠在 turn 打开期间写 surface | 硬规则：turn 内不写，改为下一个请求边界 |
| 宿主反复 `exit 1` | 第三方插件写退役 `source.kind:'plugin'`，写入路径单条坏行即 fatal | 定位到 `dsh-batch-tool-calls` 并本地修；给上游写了 issue（#14973） |
| 会话日志打不开 | 压缩检查点的 `source` 被折叠继承 | v1.10.25 修复 + `docs/SESSION-LOG-REPAIR.md` 修复配方（分帧规则 + 唯一可信验收） |
| 折叠“风暴” | 每次只释放一点点仍反复改写 | 2% 守卫 + 15 分钟退避 |
| 设置页开关存不进 | 新键没进 HTTP 白名单 | 审计 + 漂移测试 |

---

## 9. 测试与工程纪律

- `node test/run.mjs`：**922 条**，覆盖纯函数、插件契约、宿主兼容、UI 静态断言；
- 守卫测试：seat 名、`React #310`（hook 顺序）、`save()` key 白名单、表单默认值、阈值顺序；
- 版本纪律：每次改动 = 版本号 + CHANGELOG 一段 + 至少一条能复现该问题的测试；
- 现场问题先写进 `_diag/report/`，再修代码（近两周 6 份报告：崩溃根因、交接设计、A 批状态、日志修复）。

---

## 10. 宣传视频素材建议（5 个镜头）

1. **开场对比（15s）**：普通会话 vs 同一话题隔天新会话——后者说“你昨天提过…”（演示 `recall` 命中 L1.5/L3）。
2. **分层可视（30s）**：打开海马体面板 → 指标卡（记忆总量 / 活跃标签 / 图谱 / raw 覆盖）→ 知识图谱旋转/拖拽，
   切深浅主题（光效跟主题）。
3. **上下文治理（45s）**：把窗口压到 80% → 展示 `compaction mode=host` 一次压到 20%（同一会话不换），
   再演示 pointer 模式逐节点折叠 + 指针可回读。
4. **交接与人格（30s）**：触发交接 → 标记/摘要 → 新会话冷启动带上“最近真实对话 + 当前任务”，
   字幕：“会话会死，人格不会”。
5. **设置与可控（20s）**：搜索 `hardStop` 直达；改一个阈值 → 顶部“1 项未保存” → Ctrl+S；
   故意把 threshold 调到硬停线 → 红字“永远不会触发折叠” → 保存被拦。

**演示数据**：用真实 workspace 的 3–4 个会话（含一次真实交接与一次 host 压缩），比造数据更有说服力。
**建议口径**：不要承诺“无限上下文”；承诺“可检索、可逆、可配置、可交接”。

---

## 11. 文件地图

```
dsh-memory/
├─ index.js                 Host 入口：工具、路由、事件、运行时
├─ src/
│  ├─ memory.js             引擎（写入/检索/交接/维护）
│  ├─ config.js             配置解析、默认值、校验
│  ├─ webRoutes.js          HTTP 路由 + EDITABLE_CONFIG_KEYS + validatePatch
│  ├─ log/ rawStore.js      事件日志 / raw 分片
│  ├─ index/                索引与倒排
│  └─ context/              windowGuard · smartPrune · liveCompact · ownership · peerProbe
├─ ui/client.js             Client 半边（面板/抽屉/设置/图谱/样式）
├─ docs/                    ARCHITECTURE / UI-RELEASE-NOTES / visual-tokens / SESSION-LOG-REPAIR
└─ test/                    922 条测试（纯函数 + 契约 + 现场回归）
```

关键常量（当前）：窗口默认 1,048,576；`toolResultChars` 8000；`protectTurns` 2；
`FOLD_MIN_RELEASE_RATIO` 0.02；交接预算 `handoff.requestBudgetMs` 1500。

---

## 12. 已知边界

- `relay` 仍是实验性（默认关）；真实长会话连续多轮尚未做满量验证；
- 宿主 `appendLines` 对单条坏行仍是 fatal（上游问题，已上报）；
- 跨空间迁移需要人类二次授权，自动化场景会被拦（设计如此）；
- UI 仍有 P2 项未做：设置页降频轮询、错误精确滚动到字段。
