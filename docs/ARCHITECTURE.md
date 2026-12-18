# 海马体记忆（dsh-layers-hippocampus）· 架构说明

> 版本基线：**v1.12.3** · 测试 **1007/1007** · 宿主 DSH 0.2.x
> 用途：一页纸全景（接手者）+ 宣传视频素材底稿。
> 数字取自本仓库代码与 2026-12-08 的现场审计；会随使用变化，不当作常量。

---

## 1. 定位与边界

**给 DSH 一个不会随会话结束而消失的记忆底座**：把「说过的话、做过的决定、踩过的坑」沉淀成
可检索、可衰减、可交接的分层记忆，并在上下文快满时用**可逆**的方式压缩，而不是简单截断。

**非目标（宣传口径据此收口）**

- 不是向量数据库，不依赖任何 embedding / 外部服务；`dependencies: {}` 由测试锁死；
- 不保证“会话永生”——原话：**不能保证一个会话永生不死，只能保证人格不死**；
- 不替宿主做系统级决策（压缩后端、会话切换仍归宿主/编排器）。

**已知边界**

- `relay` 交接仍实验性（默认 `new-session`）；
- L3 增长慢：只由真实复发产生（晋升要求到期前窗口内被再次强化），历史回填无法伪造；
- 字典分词是**可选接口**，词表用户自备，默认关；7z 导出需要用户自己装 7-Zip；
- 宿主 `appendLines` 对单条坏行仍 fatal（上游 issue #14973，已上报）。

---

## 2. 运行形态

```
DSH Host 进程                                  浏览器（Web GUI）
┌────────────────────────────────┐            ┌──────────────────────────────┐
│ Cordis 插件 dsh-layers-        │ HTTP JSON  │ Client 半边 ui/client.js     │
│ hippocampus                    │◄──────────►│ · 侧栏 seat（三处）          │
│ · index.js        入口 facade  │ /api/hippocampus/* │ · 主面板（总览/图谱/记忆 tab）│
│ · plugin.js       注册/工具/   │            │ · 设置 section               │
│                   prompt/生命周期│           │ · 图谱 / 标签树 / 状态栏     │
│ · src/memory.js   记忆引擎     │            └──────────────────────────────┘
│ · src/handoff/*   交接         │
│ · src/context/*   上下文工程   │
│ · src/semantic/*  L3 + L2.5    │
└────────────────────────────────┘
              │ 只读/可写
              ▼
   dataDir: log/ index/ state/ raw/ semantic/ journal/ spaces/
```

- **单包双端**：`package.json` 的 `dsh.client.platform = web` 声明 Client 半边；Host 是普通 Cordis 插件；
- **入口**：`index.js` 只做 `export * from './plugin.js'`（v1.12.3）；宿主导入路径不变；
- **Client 硬规则**：factory 永不抛、`apply` 永不抛、所有 seat 走 `slots.inject`——违反任一条会让 Web boot 失败；
- **seat**：`sidebar.panellist + main`（成对）、`sidebar.footer.action`（兜底）、`settings.section`（设置页）。
  座名是开放字符串，写错会“注册成功但不显示”，所以有专门的 seat 测试。

---

## 3. 数据模型与存储

### 3.1 记忆金字塔（五层 + 一层隔离）

```
raw（原文回合，取证层，可压缩/归档）
  └─► L1 episode（单条事实/事件，append-only 事件日志）
        └─► L1.5（段记：tag-tree 的 root/mid/leaf + 交接摘要 + 折叠指针）
              └─► L2（离线 Dream / L2 合并：同标签重复经验合成一条持久记录）
                    └─► L3 semantic（跨事件稳定结论；容量熔断 + LRU）
L2.5 temp（趋势隔离层）：先观察，到期只判“晋升 L3 / 物理删除”，没有第三态
```

### 3.2 目录

| 目录 | 内容 | 备注 |
|---|---|---|
| `log/` | append-only 事件 JSONL（分 generation 分片） | 唯一真相源；索引可丢、日志不丢 |
| `index/` | 倒排索引 + 邻接 + 模板去重 + `retrievalSpec` | 由 `maintain()` 离线重建 |
| `state/` | handoff / dream / l2-merge / months / tag-tree / reviews / raw-access … | 派生状态，可重建 |
| `raw/` | 按日分片；冷后按**月**归并 `raw-archive-YYYY-MM.jsonl.{br,gz,zst}` | 引擎由档位决定；流式回读 |
| `semantic/` | `sem.log.jsonl`（L3）、`temp.log.jsonl`（L2.5） | 追加日志 |
| `journal/` | 删除任务日志（两阶段删除） | |
| `spaces/` | 多物理 store（工作空间隔离） | 读取不串库 |

### 3.3 存储约定

- **append-only**：写入只追加；删除走 **tombstone → 宽限队列 → 物理删除**；
- **幂等**：内容哈希 + 事件时间 + 出现序号；重放不写两遍；
- **预算**：turn/day/total 三级上限；超限只丢 raw，不丢 L1；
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

## 5. 检索与召回（v1.11.23–1.12.3）

### 5.1 打分

- 文本查询：**精确子串 = 1**；否则 latin/digit token 覆盖率 + **中文 2-gram** 覆盖率，并对
  “查询里相邻、文档里也相邻”的 bigram 加**邻接奖励**；
- 最终分 = `salience × decay × tagAffinity × lexicalBoost × association × timeBoost × handoff`，
  `lexicalBoost = 0.3 + 0.7 × lexical`；
- **词面候选前置**：按 salience 的扫描会早停，词面命中可能没被打分；召回前先扫事件表取命中，
  再进入排序（degraded 模式不启用；带 tag 过滤时只取标签匹配的事件）。

### 5.2 候选与容错

- 候选来自标签倒排 + 至多 `blockTopK` 个日记块；**从不全量扫日志**；
- **诚实返回空**：文本查询无词面/标签/pinned/月记证据时返回 `hits: []` + `noMatch: true` +
  `notes: ['no-match']`；无文本的浏览式查询保留“最近记录”兜底；
- **可选分词**：`retrieval.segmenter: dictionary` + `segmenterPath`（用户自备词表，最长匹配；
  文件缺失 fail-open 回 bigram）；打分 = `max(bigram, 0.4·bigram + 0.6·word)`；
- **可选多路融合**：`retrieval.fusion: 'rrf'` 对文本/标签/新近/显著度四条路由做 RRF
  （k=60，权重 1/0.7/0.4/0.3，pinned 加成）；默认 `weighted`。排序键不参与 `policyHash`。
- **句子窗口**：命中带 `charStart`/`charEnd`/`windowText`，指向命中最高的那句。

### 5.3 度量与健康

- 基线（120 条真实 episode / 30 条查询，查询均非原文子串）：
  **recall@5 6.7% → 60%**；`noMatch` 让“没找到”可观测；
- `memory_admin action=health` 只读报告：`INDEX_MISSING` / `INDEX_STALE`（日志 mtime vs
  manifest mtime）/ `INDEX_SPEC_MISMATCH` / `POSTINGS_TRUNCATED` / `INDEX_EMPTY`。

---

## 6. 上下文工程（核心差异化）

### 6.1 四条阈值线（配错会“静默失效”）

```
onceFoldAt（一次折叠点） ≤ smartPrune.threshold（折叠阈值） < hardStopRatio（硬停线） ≤ autoRolloverThreshold（交接阈值）
```

- 代码默认：`onceFoldAt 0.65` / `threshold 0.8` / `hardStop 0.85` / `autoRollover 0.85`；
- `threshold ≥ hardStop` 时折叠门永远打不开——设置页实时显示顺序并禁保存；
- `context.threshold 0.85` 是**注入/召回**阈值，不是折叠阈值，别混。

### 6.2 三条压缩通道（`context.compaction.mode`）

| 模式 | 谁在压 | 覆盖 | 依赖 |
|---|---|---|---|
| `pointer`（默认） | 海马体逐节点折叠 | user / tool / assistant（约 96%） | 无 |
| `host` | 宿主 `ctx.compaction`（0.8 摘要替换整段） | 整段历史 | 必须有后端，否则自动回落 pointer |
| `off` | 都不压 | —— | —— |

实测：`host` 一次把会话从 83% → ~20%（`compaction/start → summary → end`，约 14 秒）。

### 6.3 折叠

- **逐节点**：长消息替换为指针（`ev_xxx` / `raw:turn_xxx`），只改 content、不改日志；可回读；
- **红线**：`[Hippocampus Policy]`、`system/message`、最近 N 轮用户输入；
- **大工具结果**：单条 > `toolResultChars`（8000）在下一个请求边界折成“头 4k + 尾 2k + 指针”；
  最近 `protectTurns`（2）轮保持原样；
- **2% 守卫**：一次释放 < 窗口 2% → 视为无效，退避 15 分钟（防 fold storm）。

### 6.4 交接

- 触发：阈值 / 硬停强制 / fail-fast；
- 产物：L1.5 摘要 + `state/handoff.json` + 最近真实对话（`tailTurns`）；
- 两种继续：`new-session`（默认）与 `relay`（实验性，同会话注入骨架）；
- 底线：不调 `startSession`、不改 `sessionId`、不物理清空 transcript。

---

## 7. 记忆生命周期（L2.5 → L3 是唯一趋势晋升链）

```
重复出现的内容 / Dream 合并组
    └─► L2.5 隔离层（temp.log.jsonl）：先观察，永不直接晋升
          ├─ 到期时：最后窗口内被强化 且 hitCount ≥ 2 → semanticStore.upsert → L3
          └─ 其它 → 物理删除（没有“也许留下”的第三态）
```

- **Dream**（离线，唯一允许联网的入口）：同标签重复 L2 → LLM 蒸馏 / 本地降级合并；结果也作为
  **一次 L2.5 观测**进入隔离层，不直接写 L3；
- **删除围栏**：被删除的高价值事件在 consolidation 阶段蒸馏成 L3（另一条入口）；
- **L3 容量**：`semantic.maxEntries`（100）+ LRU 熔断；无标签的 L3 被拒绝。

---

## 8. 冷档与压缩（P14，v1.12.0–1.12.2）

### 8.1 分层冷档（在线路径）

- raw 按日分片；满足 `archiveAfterDays`（90）+ 近 `coldAccessWindowDays`（90）零访问 +
  不含 pinned/handoff/hot-tag 才归档；
- **按月龄选引擎**：`raw.compressionTiers = [{ minAgeDays, engine }, ...]`，升序、自动补 0 天档；
  `raw.compressionEngine` 仅无档位时兜底；引擎记录在归档状态里；
- 可用引擎 `gzip / zstd / brotli`（Node 内置，零依赖）；zstd 不可用自动回 gzip；
- `deep_raw` 对每种格式**流式逐行解压**，命中即停。

### 8.2 手动 7z 备份（可选，不参与在线路径）

- `memory_admin action=export_7z target=<path.7z>`：把 `raw/` 打成 LZMA2 极限卷
  （`-mx=9 -md=256m -mfb=273 -ms=on`，字典上限 512MB）；
- **不删源**；默认 `7z t` 校验，失败删半成品；未装 7-Zip 返回 `7z-not-found`；
- 原因：7z 适合“一次写、几乎不读”的备份，不适合 `deep_raw` 的按月流式扫描。

---

## 9. UI 架构

- **三个 seat**：`sidebar.panellist + main` 成对入口、`sidebar.footer.action` 兜底；无抽屉；
- **面板**：`总览 / 图谱 / 记忆` 三个 tab（display 切换，不卸载组件——hooks、请求、滚动位置稳定）；
  总览 = 存储环 + 4 张关键卡 + 详情折叠 + 归档明细；图谱 = 检索 + 知识图谱；记忆 = 勾选/转移；
- **设置页**：schema 驱动的数值控件（越界禁用 + 对照说明）+ 保存前未知键闸门 + **diff 保存**
  （只发改动键，未改不发空 patch）；
- **视觉**：token 化、按钮四态、固定 4 列指标网格、光效跟主题、`prefers-reduced-motion` 全关动画；
- **轮询**：共享 GET 通道（5s），隐藏暂停，单实例，避免多 seat 多份轮询。

---

## 10. 配置系统

- **schema 版本 + 迁移**：缺失按 legacy 迁移；每组配置有默认值与边界校验（fail-fast）；
- **HTTP 白名单** `EDITABLE_CONFIG_KEYS`：清单外直接拒绝；`save()` 发出的每个 key 必须在清单里（漂移测试）；
- **分组**：identity / context / ingest / retention / graph / space / retrieval；
- **简洁/专业模式**：简洁模式只提交可见键，隐藏项保持文件原值。

---

## 11. 可靠性：现场坑表（每条都有测试）

| 现场 | 根因 | 现在 |
|---|---|---|
| 50–60% 后“吞消息” | turn 打开期间写 surface | 硬规则：改到下一个请求边界 |
| 宿主反复 `exit 1` | 第三方插件写退役 `source.kind:'plugin'`，单条坏行即 fatal | 定位到 `dsh-batch-tool-calls` 并本地修；上游 issue #14973 |
| 会话日志打不开 | 压缩 checkpoint 的 source 被折叠继承 | v1.10.25 + `SESSION-LOG-REPAIR.md` 配方 |
| 折叠风暴 | 每次只释放一点点仍改写 | 2% 守卫 + 15 分钟退避 |
| 设置页开关存不进 | 新键没进 HTTP 白名单 | 审计 + 漂移测试 |
| 设置区整块空白 | `settingsBag` 缺 `configSchema`，schema 驱动控件全部消失 | v1.11.20 带上 schema + 空 schema 退化为全量渲染 |
| 面板切 tab 后白屏 | hooks 顺序被条件渲染改变、首屏数据缺失 | v1.11.8 `foldOrder` + v1.11.13 首屏占位 |
| 指标卡只剩一列 | 删掉容器的 flex 基准 | v1.10.31/32 修复 + 测试 |
| Dream 19/117 次退回本地 | 模型回 prose 而非 JSON | 纠正重试一次 |
| 倒排静默丢指针 | 超 `maxPostingsPerTag` 按 salience 丢 | 面板/状态行显示截断 + `health` 的 `POSTINGS_TRUNCATED` |
| 日分片永远归不了档 | `count>0` 累计值被当成“最近访问” | 改按 `lastAt` 时间窗 |
| 中文查不到 | 整句一个 token → 错字/词序 0 命中 | bigram + 邻接 + 词面前置（recall@5 60%） |

---

## 12. 文件地图与关键常量

```text
dsh-memory/
├─ index.js              入口 facade（export * from ./plugin.js）
├─ plugin.js             插件主体：注册、工具、prompt、生命周期、后台任务
├─ host/uiConfig.js      浏览器/配置投影（纯函数）
├─ src/
│  ├─ memory.js          引擎（写入/检索/交接/维护/面板）
│  ├─ config.js          配置解析、默认值、校验、迁移
│  ├─ webRoutes.js       HTTP 路由 + EDITABLE_CONFIG_KEYS + validatePatch + buildConfigSchema
│  ├─ rawStore.js        raw 分片、归档、流式读
│  ├─ rawArchive.js      月度归档（多层压缩档位）
│  ├─ compression.js     gzip/zstd/brotli 流 + 档位选择
│  ├─ export7z.js        手动 7z 导出（外部工具、校验、不删源）
│  ├─ health.js          索引健康检查（stale/spec/truncation）
│  ├─ retrieval.js       词面打分、RRF、候选与排序
│  ├─ sentences.js       句子窗口（charStart/End）
│  ├─ segmenter.js       可选字典分词接口
│  ├─ tagTreeRebuild.js  L1.5 树构建
│  ├─ semantic/          L3 semanticStore + L2.5 tempSemantic
│  ├─ dream.js           离线蒸馏（LLM + 本地降级 + 纠正重试）
│  └─ context/           windowGuard · smartPrune · liveCompact · ownership
├─ ui/client.js          Client 半边（面板/设置/图谱/样式）
├─ docs/                 ARCHITECTURE / PLAN-P13-baseline / UI-RELEASE-NOTES / SESSION-LOG-REPAIR
└─ test/                 1007 条测试（node:test，零依赖）
```

关键常量：窗口 1,048,576；`toolResultChars` 8000；`protectTurns` 2；
`FOLD_MIN_RELEASE_RATIO` 0.02；`index.maxPostingsPerTag` 500；`semantic.maxEntries` 100；
`handoff.requestBudgetMs` 1500；`RETRIEVAL_SPEC` 2。

---

## 13. 实测数字（2026-12-08 审计）

| 项 | 值 |
|---|---|
| 事件 | 894 episodes / recordCount 3,870 |
| 标签 | 115 活动标签（上限 200）；截断 3 个标签 / 丢 871 指针 |
| raw | 30 个日分片；归档 1 份（2026-10，brotli 压缩 34.5%） |
| Dream | runs 126 / merged 27 / LLM 8 / fallback 19 |
| L2 合并 | 333 runs，合并 12 组 / 29 条源 |
| 月记 | 2 个月（2026-10 / 2026-11） |
| L3 语义 | 0（晋升链已修，等真实复发） |
| L2.5 | 18 条观测（历史回填） |
| 复习队列 | 889 条，due 0 |
| pinned | 18 |
| 索引 | generation gen-000482，`retrievalSpec=2`，健康检查 `ok:true` |

---

## 14. 宣传视频：5 个镜头

1. **开场对比（15s）**：普通会话 vs 隔天新会话——后者能说出“你昨天提过…”（recall 命中 L1.5/L3）。
2. **分层可视（30s）**：打开面板 → 指标卡（记忆数 / 标签数 / 图谱节点 / raw 覆盖）→ 拖拽知识图谱、
   切深浅主题（光效跟主题）。
3. **上下文治理（45s）**：把窗口压到 80% → `host` 通道一次压到 20%（同会话不换）；再演示 pointer
   折叠 + 指针可回读；字幕：**“可逆压缩，不是截断”**。
4. **交接与人格（30s）**：触发交接 → 摘要/标记 → 新会话冷启动带上真实对话与当前任务；
   字幕：**“会话会死，人格不会”**。
5. **设置与可控（20s）**：搜索 `hardStop` 直达 → 改一项 → “1 项未保存” → Ctrl+S；把 threshold
   调到硬停线 → 红字“永远不会触发折叠” → 保存被拦。

**演示数据**：用真实 workspace 的 3–4 个会话（含一次真实交接与一次 host 压缩），比造数据有说服力。
**口径**：承诺“可检索、可逆、可配置、可交接”，不承诺“无限上下文”。

---

## 15. 演进记录与维护

### 15.1 已完成（时间线）

| 版本 | 内容 |
|---|---|
| 1.10.x | 核心引擎、五层记忆、交接、压缩三通道、冷档归档、UI 视觉与设置页体验 |
| 1.11.x | P8 侧边栏重构（三 seat、单实例、共享 GET、滚动修复）、P8.2 schema 驱动设置页、P8.3 面板 tab 化 |
| 1.12.0 | P14 分层冷档压缩（`raw.compressionTiers`）+ P13 整编（召回质量） |
| 1.12.1 | P13.2 RRF 多路融合（可选，默认 weighted） |
| 1.12.2 | 冷档 7z 手动导出（`memory_admin action=export_7z`） |
| **1.12.3** | **P8.4 文件拆分**（facade + `plugin.js` + `host/uiConfig.js`，无构建步骤） |
| 1.13.x | 首次使用「收录本会话」卡片 + 会话选择（raw/标签/日记/月记/Dream）；`ingest:session` 记账标签 1.16.1 清理 |
| 1.14.x | 教训层：跨会话证据强度的 hard lessons、红盾 guard（`lesson:npm-publish`）、人格预案、设置 UI 粘性保存列 |
| 1.15.x | 简洁模式（记什么 / 记多少 / 怎么用）；浮窗 token 权限工作流 |
| 1.16.x | DSH 0.3 兼容（ctx.root→ctx）、assistant 整轮折叠修复（1.16.0）、recall 查询语法（1.16.4，`tag:`/`before:`/`after:`/`within:`/`pinned:`/`limit:`+引号短语）、lesson 门禁 |
| **1.17.x** | **工作模式 · 任务大局图**（`memory_work` + 面板卡片 + `state/work.json`）；**L1 展开协议**（`memory_expand`、`details`、`file:` 按会话 cwd 解析）；`context.mode` 移除；UI details 编辑 |

### 15.2 未做 / 不打算做

- **上游协作**（非本仓库可单独完成）：单条坏行 fatal（issue #14973）、写/读准入一致（已备最小复现）；
- **relay 转正**：需真实长会话连跑 ≥3 次交接后评估；
- **向量语义层**：与零依赖冲突；最多做可选适配层（默认关）；
- **zpaq**：生态差、解压极慢，不做；7z 只做手动导出。

### 15.3 维护节奏

- 月度维护自动跑：raw 冷归档、Dream、L2 合并、标签树、图、复习队列；
- 11 月冷档按自然到期（最后访问约 11-29 + 90 天 ≈ **2027-02-27** 起可归），不强制；
- 体检入口：`memory_admin action=health`（索引）与 `action=status`（面板数据）；
- 反馈处理顺位：**召回质量 → 面板体验 → 存储冷档 → 与其它项目对比**。

## 16. 工作模式与 L1 展开协议（v1.17.x）

### 16.1 任务大局图（L0）

- 文件：`<dataDir>/state/work.json`；结构 `{ version, sessions: { <sessionId>: { goal, phase, done[], next[], decisions[], risks[], files[], details{}, createdAt, updatedAt } } }`。
- 只在有档案的会话里每轮注入到 memory-state 的 `[工作模式 · 任务大局图]` 块（`renderWorkOutline`，≤1200 字）；**不含 raw 正文**；
  没有档案 → 完全无感（默认日常模式）。
- 工具 `memory_work({ action: get|update|off, ...fields, details?, session_id? })`；`update` 只改传入字段、数组整体替换、`details` 按 key 合并（`null` 删除）。
- UI：`WorkModeCard`（总览 tab 顶部）：开启/关闭/编辑档案；编辑含 7 个 L0 字段 + 7 个 `details` textarea；
  HTTP `GET/POST /api/hippocampus/work` → `{ok, mode:'work'|'off', doc, outline}`。
- **工作模式可正常写代码**（write/edit/apply_patch 不受影响）。之前一版“只读红盾”已撤销，不做。

### 16.2 L1 展开：`memory_expand({pointer, depth?})`

| pointer | 层 | 返回 |
|---|---|---|
| `work:<section>` | L1 | 该节 `details` 文本（`empty:true` + note 说明无详情，不编造；未知节 `ok:false`） |
| `ev_<eventId>` | L2 | memory log 对应事件原文（≤6000 字 depth2）；`found:false` 即没找到 |
| `file:<相对路径>[:line]` | L2 | 该位置前 10 行（depth2 30 行）带行号片段；读不到 `found:false` |

- `file:` 相对路径按**会话 cwd**（会话日志头部 `session.cwd`，`readSessionCwd`）解析；读不到才回退 `process.cwd()`，
  返回 `cwd`、`cwdSource: 'session-cwd' | 'process-cwd'`。
- L0 大纲只列 `可展开：work:<section>` + 脚注提示 `memory_expand pointer="work:<节>"`；**details 永不进入 L0**。
- 契约：每一层必须有可核验指针；没登记/没找到就明确回报，不补全。
- `context.mode`（task/expert）已移除：旧配置里残留的 `mode` 被忽略；提示单向静默与状态行总是生效（状态行仍由 `context.statePointer.enabled` 控制）。
