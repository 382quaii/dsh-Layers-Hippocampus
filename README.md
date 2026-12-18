# dsh-layers-hippocampus · 海马体记忆

> **本插件不能保证一个会话永生不死，只能保证人格不死。**
>
> 给 DeepSeek Harness（DSH）智能体的分层长期记忆：会话会被截断、被压缩、被交接，
> 但人格、经验与用户偏好沉淀在独立的记忆层里，下一个会话接着活。

| | |
| --- | --- |
| 版本 | **1.12.3** |
| 包名 | `dsh-layers-hippocampus` |
| 仓库 | <https://github.com/382quaii/dsh-Layers-Hippocampus> |
| 许可证 | MIT |
| 运行时依赖 | **零**（Host 只用 Node 内置模块；React 由 Harness 注入） |
| 详细设计 | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| 历史长文 | [docs/ARCHITECTURE.zh.md](docs/ARCHITECTURE.zh.md)（旧版细节，未随 v1.12 重排） |
| 变更记录 | [CHANGELOG.md](CHANGELOG.md) |

---

## 核心特性

以下每一条都对应代码中的真实实现，没有规划中的占位功能。

### 事件溯源（append-only 是唯一真相源）

- 原始事件以 JSONL 追加写入，**不可变**；`event_id` 由内容哈希推导，重复写入天然幂等。
- 标签倒排索引、天日记、语义摘要、知识图谱**全部是可重建的读模型**：删掉 `index/`、
  `state/graph.json`、`state/tag-tree.json` 都安全，下次维护从日志重建。
- **A/B 双缓冲索引**：新索引写入独立代目录（`.tmp-*` → 原子 rename 发布），读者要么看到
  完整旧代、要么看到完整新代，永不加读锁、永不读到半成品。

### 墓碑防复活（Tombstone）

- 删除是**两阶段**的：先进入 `pending_delete` 宽限期（默认 24h，可 `restore`），到期后走
  `tombstone → archive → consolidation → purge`。
- Tombstone 哈希参与 recall 与 `deep_raw` 的过滤：**已遗忘的内容不会因为日志冗余而复活**，
  即使同一段文本再次出现在磁盘上也会被剔除。

### 召回质量（v1.12.0，零依赖）

- **中文 2-gram + 邻接加权**：中文整句不再被当成一个 token；错字/词序/省略按 bigram 覆盖率
  降级，相邻 bigram 额外加分。实测（120 条真实 episode、30 条查询）**recall@5 = 60%**，
  改造前基线 **6.7%**。
- **诚实返回空**：文本查询找不到匹配时返回 `hits: []` + `noMatch: true` + `notes: ['no-match']`，
  不再凑 5 条“看起来很像”的噪声；无文本的浏览式查询仍保留最近记录兜底。
- **可选字典分词**：只提供接口，词表由用户自备（`retrieval.segmenter: dictionary` +
  `retrieval.segmenterPath`），最长匹配；文件缺失自动 fail-open 回 bigram。
- **附件描述符（v1.12.5）**：图片、文件、Office、音频、视频、Agent 产出的交付物都会写成一行
  `[附件:…]` 记入 raw（不存字节，base64 丢弃）；`media_url` 指针进入索引，recall 命中返回 `media`；
  带附件的消息不会被折叠。
- **索引健康**：`memory_admin action=health` 报告 `INDEX_STALE` / `INDEX_SPEC_MISMATCH` /
  `POSTINGS_TRUNCATED` / `INDEX_EMPTY`，只读、不触发重建。
- **图边模型**：边带 `kind` —— 同事件共现（`cooccur`）与相邻两天（`temporal`）；
  时间边只看最近 30 天、每个标签最多 3 个时间邻居，共现边优先。

### L1–L3 记忆金字塔

| 层 | 内容 | 位置 |
| --- | --- | --- |
| **L1 raw** | 逐回合原始取证（未索引、永不进 prompt，只供 `deep_raw` 与恢复） | `raw/` |
| **L1.5 段记** | L1 内、**日记的下一级**：标签层级树投影（活树 + **幽灵节点**），与 raw 一样**逐日落盘保存** | `state/tag-tree.json` |
| **L2 日记** | 按天滚动的原始日记摘要，带 pinned / 合并逻辑 | `journal/`、`archive/` |
| **L2.5 趋势隔离** | 防热词隔离区：趋势先进这里接受 TTL 考察，**永不直接成为 L3 特质** | `semantic/temp.log.jsonl` |
| **L3 语义** | 独立语义层摘要（置信度、标签、来源事件溯源） | `semantic/` |

- **L1.5 幽灵节点**：叶子归零不会立刻消失，`mid` 半衰期是叶子的 3 倍，修剪按批限量执行；
  历史可见但不占活跃预算。它和 raw 一样是**每日落盘的持久结构**，但属于派生缓存：
  删掉只会丢失幽灵历史，活树由 `maintain()` 从日志重建。

### L2.5 防热词结构（趋势隔离层）

威胁：喂进上万条对话后，模型会把语料里的**统计热词**（网络梗、一次性流行语、群体腔调）
当成用户特质，于是它学到的是人群，不是这个人——这就是“助手变味”。

所以趋势**永远不能直接进 L3**：

- **入口两条**：`memory_remember({ is_transient_trend: true })`，或维护时的**爆发检测**
  （同内容在 `temp.burstWindowDays=3` 天内出现 ≥ `temp.burstMinOccurrences=3` 次）。
  入口只创建隔离条目，**不写 L3**。
- **隔离期**：`temp.ttlDays` 内按 `temp_observe` 累计 `hitCount`，同源事件去重（幂等）。
- **出口只有两条**，到期由维护裁决：
  1. **晋升**：在最后 `promotionWindowDays` 窗口内被强化 **且** `hitCount ≥ 2` → 写入 L3
     （`title: "Trend: …"`，置信度 `0.5 + 0.1·hitCount`）；
  2. **淘汰**：其余一律物理删除并重写 `temp.log.jsonl`，不留字节。
- **检索惩罚**：隔离条目仍可被召回，但 `priority: "temp"`、分数乘 `retrievalPenalty=0.4`，
  并带 `ttlDays` / `expiresAt`；已过期未裁决的不返回。
- **容量闸门**：最多 `temp.maxEntries=500` 条，超限拒绝新条目并回报 `over-cap`。
- **不可复活**：已晋升条目再次被提交 → `{action:"ignored", reason:"status:permanent"}`。

### 自动交接（Handoff）与新会话防呆

- 上下文接近窗口上限时，引擎生成**交接摘要**并写 marker；新会话读取 marker 恢复工作模式
  （`agentPreset`）与进行中的任务，而不是从零开始。
- 交接状态机 `active → consumed | failed`，带超时看门狗：**任何异常都降级为可继续的标记**，
  绝不会把会话卡死。
- 新会话首轮可注入 `[Cold-Start Detected]` 与两段可独立开关的历史块
  （`context.coldStartInjectSummary` 默认开、`context.coldStartInjectRecentTurns` 默认开）；
  **注入按会话幂等**（键为 `session|交接批次`），兄弟 agent 先装配不会吞掉用户新对话的注入；
  「前几轮原话」取自交接标记里的 `tailTurns`（最后 ≤5 轮原话），摘要之外还能接上具体语境。
  静态「状态唤醒」策略常驻，两个开关都关时也不会退化成客服腔。
- 交接**不会**自动弹出新对话：交接发生在对话中间，宿主在标记后继续同一对话；是否需要另开
  新对话由用户自己决定（v1.5.6 的 `context.autoNewSession*` 已在 1.6.4 移除）。
- **窗口分母来自宿主，而不是配置文件**（1.6.4）：真实上限取
  `llm.resolveModelInfo().context.contextWindow`（或 `tokenMeter.contextPressure().contextWindow`），
  `context.nativeTokenLimit` 降级为“用户覆盖”，只在宿主无法上报时兜底；
  `panel.session.windowSource` 会显示这次用的是 `host` / `config` / `default`。
- **交接判定 = 已用 + 预留输出**：`used_tokens + reserved_completion_tokens >= window × threshold`。
  已用优先取宿主 `tokenMeter` 的测量值（含系统提示、工具 schema、历史），不再是
  `字符数 ÷ 4`。**必定放不进窗口的请求会在本地 fail-fast**，抛 `MEM_E_CONTEXT_EXCEEDED`
  并说明 used / reserved / window，不会发出去再被 API 拒绝。
- **同会话可续交**：交接后同一对话若压力继续上涨（比上次交接时高 ≥5 个百分点，或投影
  ≥95% 硬上限），会重新蒸馏交接摘要，不会出现“第一次交接后就再也不交接”。
- **单轮超大工具输出熔断（Live Compact）**：单个 `tool/result` 超过
  `context.liveCompact.thresholdChars`（默认 200,000 字符）时，保留头 4000 / 尾 2000 字符，
  中间压成一行指向 raw 日志的指针（带 `seq` / `call` / `tool` 坐标），原文仍可用
  `deep_raw` 取回。**只跑本插件自己的保守策略**，不委托宿主的 `toolResultPruner`
  （1.6.6：宿主的预算是预设自己的 8k 级阈值，每轮委托等于每轮偷偷掉几十 k tokens）。
- **密文不写入（1.6.8）**：写侧（`raw` 捕获、`remember`、auto-capture）会检测高熵载荷，
  命中 base64/hex 长串或 PEM 甲壳时抛 `MEM_E_ENCRYPTED_RAW_REJECTED` 并**零落盘**；
  auto-capture 只降级成 `skipped: 'encrypted-blob'`，不刷警告。密文块永远无法被 recall、
  蒸馏或打标，却会永久占用保留期与预算——所以在入口就拒绝，而不是留着当垃圾。
  散文、源码、URL、路径与短 base64 片段不受影响。
- **索引式注入（1.6.7，默认）**：`context.injectMode = 'index'` 时，每个记忆块只往 Prompt
  里放一行指针 `- [memory <eventId>] 标签 · 标题`，正文按需用 `recall` 取；
  8,000 字符的正文（≈2,000 tokens）变成通常不到 60 tokens 的指针行。
  `context.injectMode = 'full'` 是旧行为的一键回退（正文直接进 Prompt，按整段计费）。
  `[Memory Blocks]` 标记名与缓存前缀语义保持不变；`briefing` 块（运营方钉死的策略）
  永不降级为指针。
- **Dream 默认就用你现在这个模型（1.9.1），并给了它足够答完的预算（1.9.2）**：`dream.useLlm` 一直是 `true`，
  但 LLM 原本只有「显式 OpenAI 兼容端点」一条通道，而端点和 API key 只能写在 profile（UI/HTTP 故意不接受凭据），
  于是全新安装的每次 Dream 都在走确定性兜底。现在默认走**宿主自己的模型**
  （`ctx.get('llm')` + `agentDefaultModel.currentSelection()`），无需配置任何 endpoint 或 key；
  传输优先级是 `host → http → 本地兜底`，`dream.llm.useHost: false`（或 `DSH_DREAM_LLM_HOST=0`）
  可让后台维护完全不碰你的额度。`dreamStatus()` 会写明 `llmPath`（`host` / `http` / `null`）。
  **输出预算** `dream.llm.maxTokens` 默认 1200：旧实现从摘要长度推导出 464，推理型模型常在写出 `{`
  之前就耗尽预算，于是每次都被判「不是 JSON 对象」。现在截断单独报 **`llm-truncated`**（附
  `hint: raise dream.llm.maxTokens`），而「停笔却没给 JSON」才是 `llm-error`；诊断只记
  `phase/chars/hasBrace/maxTokens`，**从不记录模型返回的正文**。
- **「空间」与「分层」是两回事，别混着叫（1.9.0）**：`space` 是**物理目录**（可建、可删、可迁移），
  `layer` 是**业务语义**（`session` / `project` / `public`）。海马体不该知道「当前会话属于哪个项目」，
  所以配置主键换成 `features.layers`（`features.multiSpace` 保留为别名，解析后两者始终镜像；
  两个键互相矛盾直接报 `MEM_E_CONFIG_OUT_OF_RANGE`），能力握手同时给出
  `capabilities.layers` / `layerReason` 与旧的 `spaces` / `multiSpaceReason`。
  新路由 `GET /api/hippocampus/layers` **只读**，目录一律由 `dsh-orchestrator` 算
  （`layers.dirsFor()` + `bindingOf()`），海马体只转发作用域并探一下有没有数据；
  没有 orchestrator 或配置关闭时返回 `200 { available:false, layers:[] }`，面板退回单一目录界面。
  面板在 `layers:true` 时显示三层目录卡片，**不可点、不可切换**——归属由编排器的 `bindSession()` 决定。
- **多空间开关会说明自己为什么没生效（1.6.7，M6）**：`features.layers`（旧名 `features.multiSpace`）
  默认 `true`，但只有注入了能创建空间适配器的 `orchestrator` 服务时才真正运行。以前两者的差异是静默的
  ——「我开了分层」和「我实际在单目录」可以同时为真。现在
  `capabilities.layerRequested` / `capabilities.layerReason`
  （`active` / `disabled-by-config` / `orchestrator-missing`）一起返回，
  `panel.spaces.{requested,reason}` 同样如此，设置页会直接写明是哪一种。
  **默认值没有改动**：改默认会静默改变已部署 profile 的行为。
- **外部价格 / 通知是可插接的，但不会假装接了（1.6.7，M2）**：
  `dsh-price-tip` / `dsh-peak-runner` / `dsh-notify-plugin` 这类兄弟插件**不是依赖**。
  引擎只探测约定服务键（`priceTip` / `notifier` / `peakRunner`，或 `notify` / `peak`），
  探测不到就用本地时间窗（价格）或记账型空操作（通知）：`notify()` 返回
  `{delivered:false, reason:'no-notifier'}`，既不发明投递通道，也不会因缺插件抛错。
  `capabilities.externalSeams` 会如实报告 `{wired, source}`，所以「没装」是可见事实。
  **高峰期不丢任务**：LLM 蒸馏在高峰只被写入持久化队列并在谷时唤醒，不是跳过。

### 设置页：左侧目录 + 五个分组（1.7.2）

17 张卡片按用途收进五组，左侧竖排目录固定在视口、点击平滑跳转、滚动自动高亮：
**身份与行为** / **上下文与注入** / **摄入与蒸馏** / **留存与归档** / **空间与存储**。
卡片本身逐字搬迁，控件与校验行为零变化；简洁模式仍只显示四组（`ingest` 整组不渲染）。

### 提示预算治理（1.7.1；`context.mode` 已移除）

记忆插件过去只回答「记住什么」，不回答「该不该现在说」。1.7.1 把注入面收紧：

- **摘要卫生（常开）**：注入的摘要会先去掉写那一刻的簿记数字（`events 348`、`reviews due 337`、
  版本号），再补一个 `(snapshot …)` 时间戳。**带教训的数字不会被删**——`854,668 + 256,000 >
  1,048,576` 这类结论原样保留。
- **提示标签单向静默**：同一标签连续 `context.hintsIdleSilenceAfter`（默认 8）次出现
  且一次都没换来 `recall`，就永久不再出现；之后偶然被召回也不会自动复活。
  看不出来源时用 `/memory status` 查看被静默的标签。
- **`[Task State]` 当前状态行**：Prompt 末尾一行
  `repo@branch · HEAD <sha7> · window 291k/1048k (host)`，不 spawn git、硬上限 300 字符。
- `context.mode`（任务 / 专家）已移除：旧配置里残留的 `mode` 会被忽略；上面两项不再需要切换模式。
  真正按会话的“工作模式”见 `memory_work` 与面板的「工作模式 · 任务大局图」。

### 工作模式 · 任务大局图与 L1 展开（1.17.0–1.17.5）

- **任务大局图（L0）**：会话级任务档案 `state/work.json`（goal / phase / done / next / decisions / risks / files）；
  面板「海马体记忆 → 总览 → 工作模式 · 任务大局图」可开关、编辑（另有 7 节 L1 详情 `details`），
  `memory_work` 工具供 AI 增删改。开启后该会话每轮注入 `[工作模式 · 任务大局图]`（≤1200 字，**不含 raw 正文**）。
  只有开了工作模式的会话才有；其它会话不受影响。
- **L1 展开：`memory_expand({ pointer, depth? })`**（每层都带可核验指针，没登记就明说没有，不许编）：
  - `work:<节>` → 该节 `details` 长文（L1 详情，平时不进 L0 大纲）；
  - `ev_<eventId>` → 该记忆事件原文（L2；含 tags / eventTime；找不到 `found:false`）；
  - `file:<相对路径>[:line]` → 代码锚点附近 10 行（depth 2 为 30 行）；相对路径按**会话 cwd** 解析
    （会话日志头部 `cwd`；取不到才退回进程 cwd，返回里带 `cwdSource`）。
- **工作模式照常写代码**：`write/edit/apply_patch` 等写工具正常工作。曾试行的“只读红盾”已撤销，不是工作模式的一部分。
- **提示预算**：L0 每轮固定注入的只有大纲；细节按需展开（避免把整库或长文倒进 prompt）。

### 全链路记忆：写入归并 / 检索联想 / 自动指针（1.6.9）

- **写入时归并实体**：`entity:` 标签先查别名字典，再按**子串包含**（已有 `entity:红薯`，写入
  `entity:烤红薯` 直接折向短词）与**编辑距离**（相似度 ≥0.8 且长度差 ≤2）合并。
  折名记在事件的 `meta.entity_merged` 里，日志本身不改写——「旧节点消失」是索引重建的结果，
  原始记录仍可 `deep_raw` 取回。
- **Dream 学同义词**：后台蒸馏时额外取 24h 内新增的实体词，让模型给出
  `{"aliases":{"地瓜":"红薯"}}` 这样的映射写入 `state/entity_alias.json`；
  **只允许折向已存在的规范词**，避免模型凭空造节点。
- **1 跳联想**：`recall` 命中 `entity:红薯` 后，从共现图谱的邻接表里**一次 `Map.get()`** 取最强
  邻居（如 `topic:吃饭`），把该标签下最多 2 条语义摘要以 `score × 0.5` 一并返回，
  并在 `associative` 里写明来源。没有图遍历：`maxAssociativeHops` 只接受 `0` 或 `1`，
  `>1` 直接抛错。
- **时间窗加成**：最近 `policy.retrieval.recentWindowTurns`（默认 50）个事件内，
  越新越接近 **1.2x–1.5x** 加成（旧记忆不会被删除，只是不再抢先）。
- **自动指针注入**：不再指望模型主动 `recall`。插件就绪或会话切换时立即布防，
  每 `everyNTurns`（默认 3）个 user turn 输出一段 `[Memory Index]`：
  `- [memory ev_xxx] lesson:npm-publish · 标题`——**只有 eventId + 标签 + 标题，没有正文**，
  整段硬限 `maxChars`（默认 300）。注入过的 id 进去重池，标签签名不变时不重复注入。
  `context.autoInjectIndex: false` 可整体关闭。
### `/memory` 指令集（0 Token）

引擎半侧不驱动对话：它只提供存储、检索、蒸馏和纯文本指令。四条子命令通过宿主的
`commands` 服务注册，`commands.execute()` 的语义是「执行已知命令、**不发给模型**」，
所以它们**不消耗任何模型 Token**（测试用 `fetch` 调用计数断言为 0）。

| 指令 | 作用 |
|---|---|
| `/memory resume` | 拉取上一次交接摘要并**强制重新注入**当前上下文（绕过“每会话只注入一次”的去重） |
| `/memory maintain` | 立即触发一次后台维护：索引重建 / 月记 / L2 合并 / Dream / 冷归档，并回报各阶段计数 |
| `/memory status` | 事件数、L3 摘要数、活跃标签、会话 token 与窗口来源、静默状态、冷启动队列 |
| `/memory mute` / `unmute` | 紧急静默 / 恢复 `[Memory Hints]`；静音期间不消费标签，解除后提示原样回来 |

外部插件要自己决定「什么时候续上」时，用原子服务接口而不是解析提示词：

```js
const summary = ctx.get('hippocampus').getLatestHandoffSummary();
// { active, state, at, sessionId, summaryEventId, agentPreset, tailTurns, text, found }
```

该接口纯读：不装配 prompt、不消费交接标记、无副作用。

### 交接协调、折叠归属与可见性（1.9.8 – 1.9.11）

三段硬约束，把「交接」从后台动作变成有契约的组件。

**① 单飞协调器（1.9.8）** — `src/handoff/coordinator.js`

六条路径（工具边界 / 自动 / 一次性折叠 / 硬停 / fail-fast / `/memory handoff`）全部改走
协调器：同一时刻只允许一次蒸馏，后来的请求**合并**而不是排队（默认 `handoff.maxPending: 0`；
设 `1` 才开一深队列）。`force` 收窄成三档 —— `none` 走全部闸门、`early` **只**绕阈值
（再交接的 5 点增量仍然生效）、`manual` 仅人类命令可跳过增量。按路径分预算：
请求 1500ms / fail-fast 800ms / 命令 10000ms —— **provider 调用不再等蒸馏**，超时即放行，
蒸馏在后台写完 marker 留给下一轮。源码扫描测试禁止任何新的裸 `checkHandoff()` 调用。

**② 折叠归属（1.9.9）** — `context.ownership` = `auto`（默认）/ `lone` / `shared`

`auto` 下只要探测到别的组件在折叠（`dsh-context-fold` 的 pruner 启用、或宿主 compaction
启用），海马体**让出** `smartPrune` + `liveCompact`（让出 = 完全不调用，不是折得更轻），
但**绝不交出交接**。只探测到宿主 `tool-result-pruner` 时仅让出 `liveCompact`。让出期间
一次性折叠额度不消费，切回 `lone` 立刻生效。探测不到 loader（老宿主）时保持原行为并上报
`probe-unavailable`（只在**探测到**外部折叠者时让出）。状态行显示 `fold=on` /
`fold=off(<reason>)`。

**③ 可见性与契约（1.9.10 / 1.9.11）**

- marker 升到 `schema: 2`：`nextSessionRequired`（只有蒸馏成功才 `true`）、`handoffEpoch`、
  `reason`、`visibleNotice`。v1 marker 逐字段兜底，`undefined` 不会被读成 `true`。
- 通知走 `agent.inject()` —— DSH 唯一合法的可见通道（插件不能写 `system/message`）。
  文案固定 `[系统通知]` 前缀、120 字符上限，`memory:policy` 常驻一条禁止模型复述。
- **1.9.11 起按 driver 状态选通道**：`running` → `inject()`（下一个 step 边界领取）；
  `idle` → `steer()`（空闲 driver 只会被 `followup`/`steer` 唤醒，注入会永远挂起）。
  消息体是 `UserMessage`（`{id, role:'user', content:[{type:'text',text}], source:{kind:'user'}}`），
  不是字符串、也不是 `ContentBlock[]`。
- `visibleNotice` 记录三件**独立**的事：`injectThrew` + `error`（调用本身是否抛错）、
  `channel`（实际走的通道）、`claimed`（`null` = 写盘时尚未观测；`agent/inbox/claimed`
  到达后由 `updateHandoffVisibleNotice()` 补成 `true`）。
- 宿主缺 `commands` 服务时不再静默跳过：warn（点明「/memory 会被当普通文本发给模型」）
  + `commandsAvailable=false` + `[Task State]` 的 `cmd=off` + 面板 `commands.available`。

### 打破线性增长：压缩 / 编码 / 语义三层

append-only 日志天然是 O(n)，只压不改斜率。三层各自掰弯一段曲线：

**① 压缩层（冷数据极限压榨）**

- 原始回合按天分片（`raw/YYYY-MM-DD.jsonl`）；热数据保持明文，供 `deep_raw` **倒序流式扫描**
  （64 KiB 反向分块，峰值内存 = 一个 chunk + 一行）。
- **多维冷热判定**（严禁只看时间）：同时满足 `生成时间 > raw.archiveAfterDays`（默认 **90 天**）、
  近 `raw.coldAccessWindowDays`（默认 **90 天**）**零访问**、且不含 `pinned` / `status:handoff` /
  高频标签，才进入归档。
- **分层冷档压缩（v1.12.0）**：冷数据按月合并为 `raw-archive-YYYY-MM.jsonl.{br,gz,zst}`。
  用 `raw.compressionTiers` 按**月份年龄**选引擎（同一份配置、随月龄自动换档，时间可改）：

  ```yaml
  raw:
    compressionTiers:
      - { minAgeDays: 0,   engine: gzip  }   # 刚归档：快
      - { minAgeDays: 120, engine: brotli }  # 4 个月后：省空间
      - { minAgeDays: 365, engine: zstd  }   # 一年后：换 zstd（快解压）
  ```

  档位按 `minAgeDays` 升序、自动补 0 天档；`raw.compressionEngine` 只在没有档位时兜底。
  Brotli quality 11 仍是默认档，`gzip`/`zstd` 全部 Node 内置，**零依赖**。旧格式历史归档依然可读。

- **手动 7z 备份（可选，不参与在线归档）**：装好 7-Zip 后可用
  `memory_admin action=export_7z target=D:/backup/hippocampus.7z` 把冷档打成 LZMA2 极限压缩卷；
  默认 `7z t` 校验、字典 256MB、**不删除源文件**。7z 不存在时明确返回 `7z-not-found`。
- 读取归档时用 `createBrotliDecompress()` / `createGunzip()` / `createZstdDecompress()`
  **流式逐行解压**，命中即停，绝不把整个归档读进内存。
- **稀疏行索引**：每个分片旁挂 `<day>.jsonl.idx.json`（每 64 行采样），`deep_raw` 据此跳过
  时间窗不重叠的分片并复用行数，索引缺失/陈旧/损坏时自动降级为顺序扫描。

**② 编码层（引用去重，不碰列式存储）**

- 明确拒绝 Parquet / 列式：那会摧毁事件溯源的行级读取能力。
- 重复的超长内容（工具 schema、系统提示块，≥512 字符且出现 ≥2 次）在**索引层**只存一份
  （`templates.json`），事件用 `contentRef` 指向它；索引加载时还原成原文，读者无感。
- **日志本身一字不改**：raw 仍是逐行原文，`deep_raw`、哈希恢复、行级游标全部不受影响。

**③ 语义层（从线性到亚线性）**

- 哲学：**无损存记忆、有损存过程**。原始 raw 降级为可选审计层，蒸馏后的 L2/L3 才是长期主体。
- 热窗口内保留 raw 原文；超出 `raw.hotWindowDays`（默认 30 天）且**已被 L3 摘要覆盖**的 raw
  分片，可在 `raw.distillPrune: true` 下被物理清理——**必经 Tombstone 路径**，删除即不可复活。
- **L2 走同类项合并**（`l2Merge`），绝不无限追加。
- **L3 硬熔断**：`semantic.maxEntries`（默认 **100**），超限按 LRU 淘汰最久未更新的摘要，
  淘汰以 append-only 的 `semantic_retire` 记录落盘（决策本身可审计）。
- 结果：L2/L3 随**事件重要性**增长，而不是随对话条数线性膨胀。

### raw 保留三档

raw 层提供三档，覆盖从“只留关键”到“全留”：

| `raw.mode` | 行为 |
| --- | --- |
| `off` | 不保存任何原始回合（只保留 L1 之上的记忆） |
| `salience` | **默认**。只保留高价值回合：`salience ≥ raw.minSalience`、代码块、栈轨迹、错误类型等形态 |
| `all` | 全部保存，受 `maxTurnKb` / `maxBytesPerDay` / `maxTotalMb` 预算约束 |

配合 `raw.retentionDays`（默认 **365 天**，必须严格大于 `archiveAfterDays`）与 `pinned` 永不清除，
形成“高价值永存 / 全量长期存 / 按需不存”的完整谱系。

### 检索、衰减与面板

- 综合打分 `salience × decay × tagAffinity × lexicalBoost × association × timeBoost`；
  半衰期默认 30 天，`pinned` 与月记永不衰减。
- **上限剪枝**：`salience × 3.9` 是分数硬上界，候选按 salience 降序早停，长尾不再计算 decay。
- 全量 Web 面板：图谱、标签树、记忆列表、空间管理、设置页、raw 归档与索引统计。

### 纯存储面：按路径寻址的「笨数据库」（1.8.0）

`src/db/` 是给编排层用的**无业务语义**接口：只认一个绝对 `dataDir` 加不透明 id，
不认识空间 / 项目 / 会话，两个目录天然隔离。

| 模块 | 导出 | 落盘位置 |
| --- | --- | --- |
| `src/db/pureApi.js` | `write_event` / `recall` | `<dataDir>/log`（与引擎同一套记录格式） |
| `src/db/dropbox.js` | `append_to_dropbox` / `read_dropbox` / `clear_dropbox` | `<dataDir>/state/dropbox.jsonl` |

```js
import { write_event, recall } from 'dsh-layers-hippocampus/src/db/pureApi.js';
import { read_dropbox, clear_dropbox } from 'dsh-layers-hippocampus/src/db/dropbox.js';

write_event('D:/mem/sessions/abc', { content: '用户偏好极简风格', tags: ['preference'] });
const hits = recall('D:/mem/sessions/abc', '偏好', { topK: 5 });

const notes = read_dropbox('D:/mem/sessions/abc');   // 原样返回，不判重不摘要
clear_dropbox('D:/mem/sessions/abc');
```

**红线**：信箱只存取。判重、摘要、蒸馏、归档一律属于 `dsh-layers-orchestrator`。
本版仅新增模块与测试，**未接线**到任何既有路由或 UI。

---

## 快速开始

### 1. 安装

```bash
# npm
pnpm add dsh-layers-hippocampus

# 或从 GitHub 指定 tag
pnpm add "github:382quaii/dsh-Layers-Hippocampus#v1.9.7"
```

### 2. 挂到 profile

```yaml
- insert:
    - id: hippocampus
      name: "dsh-layers-hippocampus"
      config:
        briefing: true
```

宿主启动后 UI 半边随页面加载生效。确认路由就绪：

```bash
node scripts/wait-for-routes.mjs
```

### 3. 最小配置

```yaml
- insert:
    - id: hippocampus
      name: "dsh-layers-hippocampus"
      config:
        dataDir: "C:/Users/<you>/.dsh/memory"  # 可选；默认 <DSH_HOME>/memory
        raw:
          mode: salience          # off | salience | all
          retentionDays: 365      # 必须 > archiveAfterDays
          archiveAfterDays: 90    # 超过该天数的分片按月归档
          coldAccessWindowDays: 90  # 近 N 天零访问才允许归档
          compressionEngine: brotli # brotli(11) | gzip(9) | zstd
```

### 4. 配置版本与启动安全

配置对象带 `configVersion`（当前 **3**）。加载顺序是 **迁移 → 严格校验**：

- **迁移**：缺少 `configVersion` 的旧配置视为 legacy，先补齐版本号与新增默认值
  （例如 `archiveAfterDays` 缺失且 `retentionDays` 不大于新默认 90 时，派生为
  `retentionDays - 1`），每条迁移都会 `console.warn` 并记录在 `config.warnings` 里。
  迁移只补值、不覆盖你显式写下的键，也从不抛错。
- **严格校验**：迁移之后仍按类型/取值范围/未知键严格检查。
- **安全降级**：`strictStartup: false`（默认 `true`）时，若严格校验发现取值越界，
  引擎回退到安全值并继续启动，同时把 `startup.degraded` 置为 `true`、记录
  `degradedReason` 并输出 `hippocampus/config-degraded:` 警告。
  类型错误与未知键**不会**被降级吞掉。

启动结果可在 `memory_admin action=status` 的 `panel.startup` / `panel.configVersion` /
`panel.configWarnings` 里看到——插件绝不会静默地以与你写的不一样的配置运行。

> 2026-11-13 的生产事故正是这一层缺失造成的：新默认值与旧 profile 冲突，`apply()`
> 抛错导致插件整体不加载，UI 只能看到 HTTP 404。该路径自 1.6.4 起由
> `test/v163.migration.test.js` 锁定。

### 5. 设置页的两种视图

设置 → 海马体记忆 顶部可切换 **简洁模式 / 专业模式**：

- **简洁模式**只显示四块：**身份**（事件时间策略）、**上下文窗口**（预算 / 注入上限 /
  淘汰阈值 / 收敛目标 / 是否注入 / 注入形态）、**系统级存储位置迁移**、**原始回合留存**
  （只留 `raw.mode`、总量上限、冷压缩引擎三项）。
- 它是**纯显示层**：隐藏项不渲染，也不参与保存——POST 只携带可见键，文件里其余配置
  保持原值（新装即默认值，专业模式下调过的不会被覆盖）。
- 视图选择只存在浏览器 `localStorage`（`hippocampus:settings-mode`），不进插件配置、
  不影响引擎行为；默认是专业模式。

### 6. 验证

```bash
npm test        # 进程内全量用例（555 个）
npm run check   # 语法检查 + 全量测试
```

---

## 工具一览

| 工具 | 用途 |
| --- | --- |
| `memory_remember` | 追加长期记忆；`pinned: true` 永不衰减（必须带 tags） |
| `memory_recall` | 检索记忆；`mode="deep_raw"` 走时间窗流式扫描 |
| `memory_capture` | 保留单条原始回合（取证用，不入索引） |
| `memory_bulk_ingest` | 批量入库，单条失败隔离 |
| `memory_reinforce` | 奖励有用记忆，推进衰减锚点 |
| `memory_forget` | 两阶段删除（宽限期 → 墓碑 → 归档 → 清理） |
| `memory_checkpoint` | 记录唯一进行中的重任务 |
| `memory_admin` | 状态 / 维护 / 活跃标签 / 语义 / 待删队列 |
| `memory_space_transfer` | 跨空间迁移（**必须用户显式授权**） |
| `memory_transfer_to_global` | 迁移到全局空间（**必须用户显式授权**） |
| `memory_decompress` | 把折叠块展开回原文（按指针） |
| `memory_work` | 工作模式任务大局图（goal/phase/done/next/decisions/risks/files + details）；`action: get|update|off` |
| `memory_expand` | L1 展开协议：`work:<节>` → details；`ev_<id>` → 事件原文；`file:<path>[:line]` → 代码锚点 |

---

## 数据目录

```
<dataDir>/
  log/          追加式事件日志（真相源）
  archive/      归档的旧日志段
  index/        A/B 代索引（可删，重建）
  semantic/     L3 语义摘要
  journal/      L2 日记
  state/        图、标签树、handoff marker、raw 归档索引等
  identity/     身份账本
  raw/          原始回合分片 + 月度归档 + 稀疏索引
```

---

## 开发与验证

```bash
npm test                                        # node test/run.mjs
npm run bench                                   # 基准协议（5 次取中位数）
npm run check                                   # 语法检查 + 全量测试
node scripts/wait-for-routes.mjs 55879          # 冷启动验收（指定端口）
node scripts/check-binding.mjs --port 55879     # 绑定/注册体检
node scripts/compact-raw.mjs --apply            # raw 黑匣子整理（先备份）
node scripts/repair-handoff.mjs --data-dir ...  # 交接脏数据修复（默认 dry-run）
```

时间相关测试一律注入 `FakeClock`，不读真实时钟、不访问网络、不 spawn 子进程。

> 提示：`context.minInjectConfidence` 已在 1.5.3 移除；旧配置带该键会 fail-fast 报
> `MEM_E_CONFIG_UNKNOWN_KEY`。

---

## 从旧名字迁移

存储位置不变（`<DSH_HOME>/memory`）。旧目录名（`memory`、`dsh-memory`、`hippocampus`、
`Layers-Hippocampus`、`dsh-Layers-Hippocampus`）在 `migrateFrom` 未设置且目标目录为空时会
**自动识别为迁移源**；迁移带 PID 存活锁与完成标记，可重复执行。

---

## 许可证

MIT

## 代码布局（v1.17.5）

`	ext
index.js            入口 facade（export * from ./plugin.js）
plugin.js           插件主体：注册、工具、prompt、生命周期
host/uiConfig.js    浏览器/配置投影（纯函数）
src/**              引擎：记忆、索引、检索、上下文、冷档、导出
ui/client.js        Web 面板客户端
test/**             测试（node:test，零依赖）
`

- 宿主直接加载 ESM，**没有构建步骤**；不引入 esbuild（打包只增依赖与生成物）。
- 新测试引用实现请指向 plugin.js；index.js 只做转发，保持宿主导入路径不变。
