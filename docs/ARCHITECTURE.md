# 海马体记忆（dsh-layers-hippocampus）· 架构说明

> 版本基线：**v1.10.45** · 测试 **939/939** · 宿主 `@deepseek-ai/dsh-desktop 0.2.2-rc.5`
> 用途：宣传视频的素材底稿 + 接手者的一页纸全景。数字来自本仓库当前代码与 2026-12-06 的现场审计。

---

## 1. 一句话定位

**给 DSH 一个不会随会话结束而消失的记忆底座**：把「说过的话、做过的决定、踩过的坑」沉淀成可检索、可衰减、
可交接的分层记忆，并在上下文快满时用可逆的方式压缩，而不是简单截断。

非目标（写在最前面，避免宣传口径翻车）：

- 不是向量数据库，**不依赖任何 embedding / 外部服务**（`dependencies: {}` 是测试锁死的）；
- 不保证“会话永生”——原话：**本插件不能保证一个会话永生不死，只能保证人格不死**；
- 不替宿主做系统级决策（压缩后端、会话切换仍归宿主/编排器）。

---

## 2. 运行形态

```
DSH Host 进程                                   浏览器（Web GUI）
┌────────────────────────────────┐             ┌──────────────────────────────┐
│ Cordis 插件 dsh-layers-        │  HTTP JSON  │ Client 半边 ui/client.js     │
│ hippocampus                    │◄───────────►│ · 侧栏图标 + 主面板          │
│ · index.js（工具/路由/事件）   │ /api/hippo  │ · 抽屉 overlay               │
│ · src/memory.js（记忆引擎）    │  campus/*   │ · 设置 section               │
│ · src/handoff/*（交接）        │             │ · 注入 CSS + token           │
│ · src/context/*（上下文工程）  │             │ · 图谱 / 标签树 / 状态栏     │
│ · src/semantic/*（L3 + L2.5）  │             └──────────────────────────────┘
└────────────────────────────────┘
              │ 只读/可写
              ▼
   dataDir: log/ index/ state/ raw/ semantic/ journal/ spaces/
```

- **单包双端**：`package.json` 的 `dsh.client.platform = web` 声明 Client 半边；Host 半边是普通 Cordis 插件。
- **Client 硬规则**（`ui/client.js` 头注释）：module scope 只把 factory 交给 loader；factory 永不抛；
  `apply` 永不抛；所有 seat 走 `slots.inject`。违反任一条都会让整个 Web boot 失败。
- **slot 注入**：`sidebar.panellist + main`（成对入口）、`sidebar.footer.action`（兜底）、
  `shell.overlay`（抽屉）、`settings.section`（设置页）。seat 名是开放字符串，写错会“注册成功但不显示”，
  所以有专门的 seat 测试。

---

## 3. 数据与存储

### 3.1 记忆金字塔（五层 + 一层隔离）

```
raw（原文回合，取证层，可压缩/归档）
  └─► L1 episode（单条事实/事件，append-only 事件日志）
        └─► L1.5（段记：tag-tree 的 root/mid/leaf + 交接摘要 + 折叠指针）
              └─► L2（离线 Dream / L2 合并：同标签重复经验合成一条持久记录）
                    └─► L3 semantic（跨事件稳定结论；容量熔断 + LRU）
L2.5 temp（趋势隔离层）：短期观察，到期判定“晋升 L3 / 物理删除”，没有第三态
```

### 3.2 目录

| 目录 | 内容 | 备注 |
|---|---|---|
| `log/` | append-only 事件 JSONL（分 generation 分片） | 唯一真相源；索引可丢、日志不丢 |
| `index/` | 倒排索引 + 邻接 + 模板（去重长文本） | 由 `maintain()` 离线重建 |
| `state/` | handoff / dream / l2-merge / months / tag-tree / reviews / raw-access … | 派生状态，可重建 |
| `raw/` | 按日分片原文，冷后按**月**归并为 `raw-archive-YYYY-MM.jsonl.br` | brotli 11；流式解压 |
| `semantic/` | `sem.log.jsonl`（L3）、`temp.log.jsonl`（L2.5） | 追加日志 |
| `journal/` | 删除任务日志（两阶段删除） | |
| `spaces/` | 多物理 store（工作空间隔离） | 读取不串库 |

### 3.3 存储约定

- **append-only**：写入只追加；删除走 **tombstone → 宽限队列 → 物理删除**，先墓碑后回收。
- **A/B 双缓冲**：迁移/重建保留旧目录，失败可回滚。
- **幂等**：内容哈希 + 事件时间 + 出现序号；重放不写两遍。
- **预算**：turn/day/total 三级上限；超限只丢 raw，不丢 L1。
- **隐私**：正则拦截；跨空间迁移默认需要人类二次授权（`requireExplicitConsentForTransfer`）。

---

## 4. 写入路径

```
session/event ──► 会话用量记账（交接判定用）
        │
        ├─► captureSessionEvent（raw 采样 salience/off/all + 去重 + 预算）
        ├─► tagger（规则 + autoTag 兜底）──► episode 写入（幂等）
        └─► 索引追加（下次 maintain 重建）
```

---

## 5. 上下文工程（核心差异化）

### 5.1 四条阈值线（配错会“静默失效”）

```
onceFoldAt（一次折叠点） ≤ smartPrune.threshold（折叠阈值） < hardStopRatio（硬停线） ≤ autoRolloverThreshold（交接阈值）
```

- 代码默认：`onceFoldAt 0.65` / `threshold 0.8` / `hardStop 0.85` / `autoRollover 0.85`；
- `threshold ≥ hardStop` 时折叠门**永远打不开**——设置页 v1.10.38 起实时显示顺序并禁保存；
- `context.threshold 0.85` 是**注入/召回**阈值，不是折叠阈值，别混。

### 5.2 三条压缩通道（`context.compaction.mode`）

| 模式 | 谁在压 | 覆盖 | 依赖 |
|---|---|---|---|
| `pointer`（默认） | 海马体逐节点折叠 | user / tool / assistant（v1.10.18 起，约 96%） | 无 |
| `host` | 宿主 `ctx.compaction`（`compaction-basic` 0.8 摘要替换整段） | 整段历史 | 必须有后端，否则自动回落 pointer |
| `off` | 都不压 | —— | —— |

实测：`host` 一次把会话从 **83% → ~20%**（`compaction/start → summary → end`，约 14 秒，同一会话）。

### 5.3 折叠

- **逐节点**：长消息替换为指针（`ev_xxx` / `raw:turn_xxx`），只改 content、不改日志；可回读。
- **红线**：`[Hippocampus Policy]`、`system/message`（编码器校验）、最近 N 轮用户输入。
- **大工具结果**：单条 > `toolResultChars`（默认 8000）在**下一个请求边界**折成“头 4k + 尾 2k + 指针”；
  最近 `protectTurns`（默认 2）轮保持原样。
- **2% 守卫**：一次释放 < 窗口 2% → 视为无效，退避 15 分钟（防 fold storm）。

### 5.4 交接

- 触发：阈值 / 硬停强制 / fail-fast；
- 产物：L1.5 摘要 + `state/handoff.json` + 最近真实对话（`tailTurns` 只收真实用户与助手发言）；
- 两种继续：`new-session`（默认，提示新建对话）与 `relay`（实验性，同会话注入骨架）；
- 底线：不调 `startSession`、不改 `sessionId`、不物理清空 transcript。

---

## 6. 记忆生命周期（L2.5 → L3 是**唯一**的趋势晋升链）

```
重复出现的内容 / Dream 合并组
    └─► L2.5 隔离层（temp.log.jsonl）：先观察，永不直接晋升
          ├─ 到期时：最后窗口内被强化 且 hitCount ≥ 2 → semanticStore.upsert → L3
          └─ 其它 → 物理删除（没有“也许留下”的第三态）
```

- **Dream**（离线、唯一允许联网的入口）：同标签重复 L2 记录 → LLM 蒸馏 / 本地降级合并；
  结果现在也作为**一次 L2.5 观测**进入隔离层（v1.10.40），**不直接写 L3**；
- **删除围栏**：被删除的高价值事件在 consolidation 阶段蒸馏成 L3（另一条入口）；
- **L3 容量**：`semantic.maxEntries`（默认 100）+ LRU 熔断；
- **L3 标签不变量**：无标签的 L3 是死知识，upsert 拒绝空标签；离线路径自动派生 `origin:unlabelled-*` 锚点。

现场（2026-12-06）：`semanticSummaries = 0`。原因已定位——删除围栏从未触发、Dream 不写 L3；
修完后历史数据仍不会立即产出 L3（晋升要求“到期前最后 20 天内被再次强化”，历史重复都发生在前 10 天）。

---

## 7. 配置系统

- **schema 版本 + 迁移**；缺失按 legacy 迁移；每组配置有默认值与边界校验（fail-fast）。
- **HTTP 白名单** `EDITABLE_CONFIG_KEYS`：清单外直接拒绝（不是静默丢弃）；
  回归防线：`save()` 发出的每个 key 必须在清单里（v1.10.36 漂移测试）。
- **分组**：identity / context / ingest / retention / graph / space。
- **简洁/专业模式**：简洁模式只提交可见键，隐藏项保持文件原值。

---

## 8. UI 架构

- **四个 surface**：侧栏图标、主面板、抽屉、设置页；`.mem-ui`（`display:contents`）做作用域，
  内容型 surface 用 `.mem-ui--box`（`container-type: inline-size`）支持容器查询。
- **视觉系统**（v1.10.28–35）：token 化、按钮四态、固定 4 列指标网格、光效跟主题、
  `prefers-reduced-motion` 全量关闭动画。
- **设置页体验**（v1.10.36–44）：搜索、未保存计数 + Ctrl+S + 离开提醒、阈值顺序实时校验、
  危险区折叠、窄容器导轨横向化、错误滚到字段并高亮、设置页轮询降到 15s。

---

## 9. 可靠性：现场坑表（每条都有测试）

| 现场 | 根因 | 现在 |
|---|---|---|
| 50–60% 后“吞消息” | turn 打开期间写 surface | 硬规则：改到下一个请求边界 |
| 宿主反复 `exit 1` | 第三方插件写退役 `source.kind:'plugin'`，单条坏行即 fatal | 定位到 `dsh-batch-tool-calls` 并本地修；上游 issue #14973 |
| 会话日志打不开 | 压缩 checkpoint 的 source 被折叠继承 | v1.10.25 + `SESSION-LOG-REPAIR.md` 配方 |
| 折叠风暴 | 每次只释放一点点仍改写 | 2% 守卫 + 15 分钟退避 |
| 设置页开关存不进 | 新键没进 HTTP 白名单 | 审计 + 漂移测试（v1.10.36） |
| 指标卡只剩一列 | 删掉了容器的 flex 基准 | v1.10.31/32 修复 + 测试 |
| Dream 19/117 次退回本地 | 模型回 prose 而非 JSON | v1.10.41 纠正重试一次 |
| 倒排静默丢指针 | 超 `maxPostingsPerTag` 按 salience 丢 | v1.10.43 面板/状态行显示截断 |
| 日分片永远归不了档 | `count>0` 累计值被当成“最近访问” | v1.10.45 改按 `lastAt` 时间窗 |

---

## 10. 当前库的真实数字（2026-12-06）

| 项 | 值 |
|---|---|
| 事件 | 891 episodes / recordCount 3,739 |
| 标签 | 113 活动标签（上限 200）；索引截断 3 个标签 / 丢 868 指针 |
| raw | 30 个日分片，10.6 MB；归档 1 份（2026-10，brotli 压缩 34.5%） |
| Dream | runs 117 / merged 27 / LLM 8 / fallback 19 |
| L2 合并 | 284 runs，合并 12 组 / 29 条源 |
| 月记 | 2 个月（2026-10 / 2026-11） |
| L3 语义 | 0（晋升链已修，等真实复发） |
| L2.5 | 18 条观测（历史回填）；单次命中，到期将按规则删除 |
| 复习队列 | 889 条，due 0 |
| pinned | 18 |

---

## 11. 宣传视频：5 个镜头

1. **开场对比（15s）**：普通会话 vs 隔天新会话——后者能说出“你昨天提过…”（演示 `recall` 命中 L1.5/L3）。
2. **分层可视（30s）**：打开面板 → 指标卡（891 记忆 / 113 标签 / 图谱 102 节点 / raw 覆盖 29/30）→
   拖拽知识图谱、切深浅主题（光效跟主题）。
3. **上下文治理（45s）**：把窗口压到 80% → `host` 通道一次压到 20%（同会话不换）；再演示 pointer
   折叠 + 指针可回读；字幕：**“可逆压缩，不是截断”**。
4. **交接与人格（30s）**：触发交接 → 摘要/标记 → 新会话冷启动带上真实对话与当前任务；
   字幕：**“会话会死，人格不会”**。
5. **设置与可控（20s）**：搜索 `hardStop` 直达 → 改一项 → 顶部“1 项未保存” → Ctrl+S；
   把 threshold 调到硬停线 → 红字“永远不会触发折叠” → 保存被拦。

**演示数据**：用真实 workspace 的 3–4 个会话（含一次真实交接与一次 host 压缩），比造数据有说服力。
**口径**：承诺“可检索、可逆、可配置、可交接”，不承诺“无限上下文”。

---

## 12. 文件地图

```
dsh-memory/
├─ index.js                 Host 入口：工具、路由、事件、运行时
├─ src/
│  ├─ memory.js             引擎（写入/检索/交接/维护/面板）
│  ├─ config.js             配置解析、默认值、校验
│  ├─ webRoutes.js          HTTP 路由 + EDITABLE_CONFIG_KEYS + validatePatch
│  ├─ rawStore.js           raw 分片、归档、流式读
│  ├─ tagTreeRebuild.js     L1.5 树构建（slash / slash+colon）
│  ├─ semantic/             L3 semanticStore + L2.5 tempSemantic
│  ├─ dream.js              离线蒸馏（LLM + 本地降级 + 纠正重试）
│  └─ context/              windowGuard · smartPrune · liveCompact · ownership
├─ ui/client.js             Client 半边（面板/抽屉/设置/图谱/样式）
├─ docs/                    ARCHITECTURE / UI-RELEASE-NOTES / visual-tokens / SESSION-LOG-REPAIR
└─ test/                    939 条测试
```

关键常量：窗口 1,048,576；`toolResultChars` 8000；`protectTurns` 2；`FOLD_MIN_RELEASE_RATIO` 0.02；
`index.maxPostingsPerTag` 500；`semantic.maxEntries` 100；`handoff.requestBudgetMs` 1500。

---

## 13. 已知边界

- `relay` 仍实验性（默认关）；
- L3 增长慢（只由真实复发产生），历史回填无法伪造；
- 宿主 `appendLines` 对单条坏行仍 fatal（上游问题已上报）；
- 11 月 raw 按规则尚未到归档窗口（最后一次访问 ~7 天前，`coldAccessWindowDays=90`）；12 月未结束；
- 本机运行实例需要重启才能加载 v1.10.40–45 的改动。

---

## 14. 路线图：计划中的（尚未实现）

> 这张表是**近期**的收口计划；更长的历史积压在 `docs/ROADMAP-未完成.md`。
> 「验收」一栏是这一项完成时可对外演示/可测试的证据。

### 14.1 上下文与人格连续性

| # | 计划 | 现状 | 计划动作 | 验收 |
|---|---|---|---|---|
| P1 | **relay 转正** | 已实现、默认 `new-session` | 真实长会话连跑 ≥3 次交接后把默认改为 `relay` | 同会话内完成 3 次阈值交接，`sessionId` 不变、无重复摘要 |
| P2 | **模块五骨架注入** | 骨架已生成并注入，但只在 relay 下用 | 与宿主 compaction 叠加验证（`mode=host` + `relay`） | 压缩后模型仍能复述“当前任务 + 最近 3 条用户原话” |
| P3 | **L3 跨窗口复发**（规则扩展，需你拍板） | 目前只认 TTL 最后 20 天内的强化 | 允许 `lesson` / `topic:*` 标签的内容在整个 TTL 内复发即计数 | 周期性复发的教训 30 天内晋升 L3；交接摘要类系统文本被排除 |
| P4 | **Dream 质量回收** | 纠正重试已上线 | 观察 fallback 率从 19/117 降到 <5%，再决定是否复用 Dream 组做 L3 素材 | 一周内 fallback <5%，`distilled_by: llm` 占比上升 |

### 14.2 存储与索引

| # | 计划 | 现状 | 计划动作 | 验收 |
|---|---|---|---|---|
| P5 | **raw 冷归档补跑** | 11 月因“近期访问 + 90 天冷线”未到期 | 等自然到期，或经你确认后强制补 11 月；12 月不归档 | `raw-archive-2026-11.jsonl.br` 生成，`deep_raw` 流式可读 |
| P6 | **索引截断治理** | 面板已可见（3 标签 / 868 指针） | 评估调大 `maxPostingsPerTag` 或按 salience 分层保留 | 截断数降到 0，或面板给出“可调大上限”的建议值 |
| P7 | **标签树层级实测** | `slash+colon` 已实现、默认 `slash` | 重启后切 `slash+colon` 跑一次 maintain | `mid` 从 0 变为命名空间数量，root 数下降可对账 |

### 14.3 UI 与交互

| # | 计划 | 现状 | 计划动作 | 验收 |
|---|---|---|---|---|
| P8 | **侧边栏重构**（三入口 × 双实例 × 六轮询） | ✅ P8.0/P8.1（v1.11.8/1.11.13）；✅ P8.2（v1.11.14–1.11.21）；✅ P8.3 tab 化（v1.11.12 + v1.11.22：4 卡 + 详情折叠 + 总览/图谱/记忆三 tab） | P8.4 文件拆分（可选） | 打开面板 60s 请求数 ≤45；设置页可编辑键 = 可提交键；首屏 4 卡无滚动 |
| P9 | **设置页字段级校验可视** | ✅ v1.11.6：错误红字挂在控件下面 + 描边，4 条测试 | 保持 | 任一非法值在字段下方直接显示原因 |
| P10 | **README / 视频素材页** | 架构与 UI 变更文档已有 | 生成一页“卖点 + 5 镜头脚本 + 演示数据清单” | 可直接用于录制，无需再查代码 |

### 14.4 上游协作（非本仓库可单独完成）

| # | 计划 | 现状 | 计划动作 | 验收 |
|---|---|---|---|---|
| P11 | **单条坏行不再 fatal** | 宿主 `appendLines` 仍会 `exit 1`；issue #14973 已提 | 跟进官方；评估 `dsh-source-kind-guard`（npm 404，仅 git 安装） | 官方版本或 guard 能保证“坏行只损失一条消息” |
| P12 | **写/读准入一致** | 写时只拒 `kind:"plugin"`，读时拒四种形状 | 向官方提交最小复现（我们已有 33 会话 RESTORE OK 的对照数据） | 官方讨论里确认修复或明确设计取舍 |

### 14.5 发布节奏（计划）

1. `npm publish` v1.10.45（本地已推 GitHub，未发 npm）；
2. 视频素材：用第 11 节的 5 镜头 + 真实库数字（891 / 113 / 102 / 29）；
3. 发布说明：`docs/UI-RELEASE-NOTES.md` + 本文件第 9 节“坑表”作为可信度背书。

### 14.6 检索增强（P13，计划中）

| # | 计划 | 现状 | 计划动作 | 验收 |
|---|---|---|---|---|
| P13 | **零依赖模糊召回** | ✅ 完成（v1.11.23–1.12.1）：bigram+邻接 recall@5 6.7%→60%、诚实空、可选分词接口、句子窗口、索引健康、图边模型、RRF 多路融合（可选） | 保持；可选语义适配层（默认关） | eval 集 recall@5 ≥50% 且严格路径不回退 |

- 设计文档：`docs/PLAN-P13-FUZZY-RECALL.md`（含 AgentSoul ECHO 的取舍记录）；
- 明确**不引入向量库**：bge-small-zh + ONNX 与“零第三方依赖”冲突，最多做可选适配层（默认关）；
- 顺序：M0 基线 → M1 n-gram 打分 → M2 fallback → M3 句子窗口（可选）→ M4 语义层（只留接口）。

### 14.7 冷档压缩策略（P14，计划中，排在 P13 之后）

> 决策（2026-12-07）：参照 AgentSoul v4 的检索/存储取舍之后再做；**7z 不进在线归档路径**。

| # | 计划 | 现状 | 计划动作 | 验收 |
|---|---|---|---|---|
| P14 | **冷档三档 + 外部导出** | `raw.compressionEngine` 仅 brotli/gzip 生效；zstd 未启用 | 内建三档（gzip 快 / zstd 平衡 / brotli 省空间，三者 Node 26 全内置）+ 能力探测；7z/zpaq 只做**手动导出备份** | 设置页按能力展示档位；归档元数据记录 engine/level/version；`deep_raw` 对每个档位仍能流式回读 |

关键约束（评审结论）：

- 7z 的 `-mx=9 -md=1536m -ms=on` 是“一次写、几乎不读、内存充足”的配置；我们的冷档要被
  `deep_raw` 按月流式扫、跑在 DSH 进程里、且零依赖——**不采用**；
- 若做 7z 导出：必须 `7z t` 校验通过才允许删除源分片，字典上限默认 ≤256MB，并保留稀疏行索引；
- zpaq 不做（生态差、解压极慢，文本数据收益更小）。

