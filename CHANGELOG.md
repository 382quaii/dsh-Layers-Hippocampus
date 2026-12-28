# Changelog

All notable changes to `dsh-layers-hippocampus` are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project adheres to [Semantic Versioning](https://semver.org/).

## [1.20.2] — 2026-12-28

**P7-portable 修正：export_portable 写文件而不是把全量内容回显进工具结果。**

- 3016 条 episode 全量内容回显会直接撑爆上下文；改为写 `dataDir/exports/hippocampus-export-<stamp>.{jsonl,md}`，
  返回 `{ok, format, count, path, bytes, hint}`（不再返回 content）；
- 全套 **1153/1153**。

## [1.20.1] — 2026-12-28

**P5-3 工作模式只读红盾 + P7 四项（claimKind / whyMatched / healthreport / export_portable）。**

- **p5-guard**：`src/workGuard.js` — 会话存在工作模式档案时，`write/edit/apply_patch/...` 等写文件工具被单调
  guard 拒绝（「工作模式只读」）；`read`、`memory_*` 和别的会话不受影响；查不到 session 或任何异常一律放行。
  与 hard lesson 红盾同一回调，hard lesson 先判。
- **p7-claimkind**：`memory_remember` 新增 `claim_kind: fact|statement|hypothesis|fiction|unclassified`（存 trust sidecar）；
  `hypothesis/fiction` 默认不注入（notes `non-fact-filtered:N`），`memory_recall({include_non_fact:true})` 可查；trust.claimKind 暴露。谓词不改 provenance，两个维度独立。
- **p7-evidence**：每条命中加 `whyMatched`（anchor:… / text:N% / tag:… / pinned / monthly / association / reinforced）；
  原句证据已有 `windowText/charStart/charEnd`（P13.3），不重复存一份正文。
- **p7-healthreport**：`memory_admin action="healthreport"` → 一页只读清单：索引体检 issues、冲突复核待处理、
  已标错、待复核、孤立 trust 条目、假设/虚构计数等。
- **p7-portable**：`memory_admin action="export_portable"`（`format:"jsonl"|"markdown"`）→ 可带走的纯文本导出，
  含 content/tags/provenance/status/claimKind；不引入向量库。
- 测试：`v11121` 四条；全套 **1153/1153**。

## [1.20.0] — 2026-12-28

**P6 召回质量三项：exact anchor 命中置顶 + RRF 硬命中锁 + 查询约束严格短路。**

- **P6-anchor**：`extractHardAnchors()` 只认「硬标识符」（含 `._-/` 或数字、全大写、camelCase 的 token）
  ——版本号 `v2.6.1`、错误码 `ECHO_VECTOR_STALE`、路径/flag `--remap-path-prefix`、camelCase `budgetRatio`；
  **不把 rust/sqlite/CLI/引号里的中文别名当锚点**（试过，会把两跳桥接文档顶到答案前面）。
  比较用分隔符无关（`DEFAULT_BUDGET_RATIO` 命中 `budgetRatio`）。排序在召回尾部做（pinned 先、匹配锚点多的先、
  其余保持原顺序），并让 `trust.applyToRecall` 的 effectiveScore 排序保留该顺序；命中带 `exactAnchors`。
  T4 Golden 80：**MRR 0.796→0.861，top1 40/64→48/64，R@5 64/64 不变**；P13 真实集 Recall@5 仍 **60%**。
- **P6-rrf**：`reciprocalRankFusion` 改为「有词面命中时只有 lexical>0 的候选参与融合」，纯 tag/salience 命中降为尾部
  （pinned 保持在前）；不再能被标签/显著度通道抬到精确文本命中之上。
- **P6-query**：`detectQueryConstraints()` 识别硬锚点/否定（`不是/不要/禁止/…/not/never`）。有硬锚点时
  **严格只留实际包含锚点的候选**（没有则退回原结果）；否定词仅标注（`query-constraint:negation`）并只保留词面命中，
  不猜极性。
- 测试：`v11119` 2 条、`v11120` 3 条；全套 **1149/1149**。

## [1.19.4] — 2026-12-29

**p2-4 可选 LLM 预审（默认关）：复用宿主模型通道，只给建议、不改 trust。**

- 账本新增 `settings.llmEnabled`（默认 false；持久化在 `conflict_review.json`）；
- 面板「复核」新增 checkbox「LLM 预审（可选，消耗 token）」→ POST `{action:'llm-setting', enabled}`；
  只有开启后且 `待复核` 筛选下出现「LLM 预审待复核」按钮 → POST `{action:'llm-review', limit:8}`；
- 预审走 Dream 的同一 `hostLlmSeam().chat`（宿主默认模型，不新增凭据）；只审 **pending strong**、每次 ≤8 对、
  每对正文截 500 字、maxTokens 1600、严格 JSON（contradiction/duplicate/unrelated/uncertain + confidence + why）；
- 结果缓存在 entry.llmVerdict（修改内容 hash 会清掉）；**仅展示为建议，不自动 changed state/trust**（autoAdopt:false）；
- 失败/未配置模型：抛 INVALID_INPUT 并回显，不修改任何候选；
- 测试：新增 `v11118` 两条；全套 **1144/1144**。

## [1.19.3] — 2026-12-29

**复核：加「批量驳回弱候选」按钮（仅弱候选筛选下出现）。**

- ledger `rejectWeak()`：只把 **pending 且 weak**（仅 number-mismatch）的对写为 rejected（humanVerdict 注明 bulk），
  strong/pending 与已驳回/已解决的对不动；可逐一「恢复待复核」；
- runtime `conflictReview.rejectWeak()` + POST `/api/hippocampus/conflict-review` `{action:'reject-weak'}`；
- 面板「复核」→「弱候选」筛选下显示该按钮；成功回显「已批量驳回全部弱候选（可在「已驳回」恢复）」；
- 测试：新增 `v11117` 两条；全套 **1142/1142**。

## [1.19.2] — 2026-12-29

**冲突复核降噪：L2「经验·tag」摘要不再进候选；只有数字差异的候选降为「弱候选」不占默认清单。**

- `scanGlobalConflicts`：
  - 跳过 `经验·` / `经验:` / `L2经验合并` 开头的 L2 合并摘要（同一正文换了 tag 标题，相似度 0.85 但同源非矛盾）；
  - 候选新增 `strength: 'strong'|'weak'`：仅 `number-mismatch` → weak；含 negation / antonym → strong；
- 账本同步存 `strength`；view `state=pending` 只返回 strong（默认「待复核」），weak 归到新「弱候选」筛选（`?state=weak`），已驳回/已解决/all 不变；
- 数据：清理 12 条 L2 摘要 pending 噪声；剩余 24 条弱候选（周报模板、crash log 路径等数字差异）留在「弱候选」；
- UI：「复核」新增 `弱候选 N` 按钮；默认待复核只显示强信号；
- 测试：新增 `v11116` 两条；全套 **1140/1140**。

## [1.19.1] — 2026-12-29

**P2 M1 人工冲突复核：账本 + 面板「复核」tab + 确认后复用 quarantine。**

- 新 `src/conflictReview.js`：`ConflictReviewLedger`（`state/conflict_review.json`）记录候选对
  `{key,a,b,aHash,bHash,similarity,reasons,state:pending|rejected|resolved,humanVerdict,resolvedWrong,firstSeenAt,lastSeenAt}`；
  - 同一内容 hash 的已驳回对重扫后保持 rejected；**内容 hash 变化自动重置 pending** 并清掉旧裁决；
  - `scanConflictReview` ≤40 对，同 `memory_admin conflicts` 的扫描过滤（排除 quarantined/superseded）；
- 面板新增 **「复核」tab**（`ConflictReviewPanel`）：五个筛选（待复核/已驳回/已解决/全部）+「扫描全库」；
  每对并排显示 A/B 片段、时间、标签、相似度/信号；按钮：
  - `A 说错了（标错）` / `B 说错了（标错）` → 复用 trust ledger quarantine（旧事件无 ledger 记录时先记 provenance=unrecorded），pair 标 resolved + resolvedWrong；
  - `不是矛盾` → rejected（以后不再出现在待复核）；`恢复待复核` → pending；
  - 不自动改 trust；LLM 预审（p2-4）仍未做。
- 新路由 `GET/POST /api/hippocampus/conflict-review`：GET list（?state=）；POST `scan|reject|reopen|apply|`；
  路由数 18→19，相关断言/数组同步；
- 测试：新增 `v11115` 三条（账本/哈希重置/接线）；全套 **1138/1138**。

## [1.19.0] — 2026-12-28

**p5-abstain 保守版：evidence-support hint（有命中≠有答案，先标注不删）。**

- `assessEvidenceSupport(queryText, hitContents)`：提取查询里的拉丁/数字锚点（版本号、路径、报错名、参数名）
  并在命中内容中做归一化子串匹配（小写、去 `_ - / . :` 空白，`budgetRatio` 可匹配 `DEFAULT_BUDGET_RATIO`）；
- 有锚点但**并非全部被 top-k 命中覆盖** → 设 `needsMoreEvidence: true` + `evidenceSupport:{anchors,matched,missing,lowSupport}`
  + notes `low-support:missing-anchor:...`；**不删 hits、不改 noMatch、不降分数**；
- 纯中文查询（无锚点）返回 null，不受影响；只在 text 查询且 hits>0 时计算；
- 三组沙盒回归（临时 dataDir）：
  - AgentSoul T4 Golden 80：**负例 flags 13/16，正例 0/64 误报**（三句纯中文负例 Q-AB-01/02/16 尚未覆盖）；
    Recall@5 仍 64/64，MRR 不变，hits 全保留；
  - P13 自己的 30 条真实口语查询：recall@5 仍 **60%（18/30）**，flags **0/30**（无误报）；
  - 全量测试 **1135/1135**（新增 `v11114` 四条）。
- 已知局限：这是「有英文/数字锚点却没命中」的窄守卫，不是通用语义拒答；下一步看是否用真实回放集补阈值。

## [1.18.16] — 2026-12-25

**P1-4：面板高级模式显示来源/可信度 + 记错了/恢复（默认隐藏，简单模式不受影响）。**

- `/api/hippocampus/memories` 的事件现在附带紧凑 `trust`（provenance、verified、status、needsRecheck，冲突/deadEnd 有则带）;
- 面板「记忆」tab 新增开关「显示来源与纠错（高级）」（默认关）：
  - 每条显示 `来源：用户原话/工具观察/模型摘要/无出处(历史记录)…` + `已验证` / `已标错（不参与召回）` / `已被纠正` / `待复核`；
  - 提供「记错了」→ 走新 `POST /api/hippocampus/trust` `{eventId, action:'quarantine'}`；已标错的行显示「恢复」→ `action:'restore'`；
  - 操作成功后自动刷新列表并提示；高级关闭时界面与之前完全一致。
- 后端 `runtime.setTrustStatus`：与 `memory_admin quarantine/restore` 同一 trust ledger；legacy（无 ledger 记录）标错时保留 provenance `unrecorded`（不误写成 unverified）；校验 eventId 存在。
- `v11112` 静态接线测试；路由数 17→18，相关计数/数组同步；全套 **1131/1131**。

## [1.18.15] — 2026-12-25

**P1-3：`memory_admin` 工具 description 瘦身（1009 → 344 字符，-66%）。**

- 新描述只先讲核心 4 个 action（status / health / maintain / active_task）+ 一句 "Advanced (rarely needed)" 列出其余名字；
- 原来每个 action 的长解释（约 665 字符）不再常驻每次请求的 tool schema；细节看 README / 调用时返回；
- 15 个 action 的 enum 与执行逻辑不变（`v11111` 断言全部仍在）；
- 测试：新增 `v11111` 一条；全套 **1130/1130**。

## [1.18.14] — 2026-12-24

**P1-2：legacy（无 trust 记录）命中改记为 `unrecorded`，不再当成负面的 `unverified`。**

- 无 sidecar 记录的旧记忆：`trust.provenance='unrecorded'`、`verified:false`、tier 仍 medium（权重 0.75 不变，排序不降级）；
- 顶层 `verification`：新增 `unrecorded` 计数；`unverified` 只统计**有 sidecar 记录且未核实**的命中；
  `confidence`：全 legacy 且无显式记录 → `unrecorded`（不再叫 unverified）；全 verified → verified；有 verified 混合 → mixed；有显式未核实且无 verified → unverified；
- `unverified-only` note 只在有显式未核实命中（`declaredUnverified > 0`）且没有 verified 时出现；全 legacy 命中**不再刷**"未核实"提示；
- 适配 `v11101` 未验证默认断言；新增 `v11110` 两条；全套 **1129/1129**。

## [1.18.13] — 2026-12-24

**P1-1 recall trust 输出减负（每命中只留核心字段，详情仍留在 ledger）。**

- 普通命中的 `trust` 现在只有 6 个核心字段：`provenance / verified / needsRecheck / tier / freshness / effectiveScore`；
  例外/按需字段保持：`scope`（仅 session）、`conflict(+conflictWith)`、`deadEnd`、`attempts`、`derivedFrom`、`anchorCheck`；
- 去掉的：`status`（看 `needsRecheck`）、`weight`（tier/effectiveScore 体现）、全局 `scope`、`lastConfirmedAt`、`expiresAt`、`source`、`supersededBy`
  （都在 `trust.json` ledger 里，未丢；顶层 `verification` 汇总不变）；
- 实测（代表 5 条 recall）：JSON 1908 → 1537 字符（**-19.4%**）；每条 trust 平均 208 → 134 字符（**-35.6%**）；
- `v11101` 适配 slim 契约；新增 `v11109` 两条（普通命中恰好 6 字段、详情仍在 ledger；session 作用域/例外字段仍可用）；
- 全套 **1127/1127**。

## [1.18.12] — 2026-12-23

**trust_gc 挂进 Maintenance.run：手动 maintain / cron 定时 / 启动维护 / forget 路径都自动跑。**

- `Maintenance` 新增 `trustLedger` 依赖；`Memory` 构造时把 `this.trustLedger` 传进去；
- `_runLocked` 第 4b 步（temp sweep 后、prune 前）调用 `trustLedger.archiveStale({now: startedAt})`；
  report 新增 `trustGc` 字段；有归档时 notes 加 `trust-archived:N`；异常吞掉不影响维护主流程；
- 因为只有一个维护入口 `runtime.runMaintenance(source)`，手动 / cron / boot / forget-restore 都顺带清理；
- `memory_admin trust_gc` 手动 action 仍保留（立即触发）；
- 测试：新增 `v11108` 一条；全套 **1125/1125**。

## [1.18.11] — 2026-12-23

**trust_gc：过期 / 长期关闭的 trust 记录归档到 `state/trust.archive.json`，并清掉悬空派生/冲突链接。**

- `TrustLedger.archiveStale({now, closedRetentionDays=30})`：
  - 归档条件：`expiresAt <= now`（TTL 过期）或 `status` 为 superseded/quarantined 且 `updatedAt` 超过 30 天；
  - 从 `trust.json` 移到 `trust.archive.json`（保留 eventId/archivedAt/archiveReason，可审计；raw/log 不动）；
  - 剩余记录里的 `derivedFrom` / `conflictWith` 指向被归档 id 的链接被清除（计数 `prunedLinks`）；
  - 幂等：再次调用 archived=0；归档文件按 eventId 覆盖合并；
  - 返回 `{archived, reasons:{expired,closedOld}, prunedLinks, remaining, archiveFile}`。
- `memory_admin` 新 action `trust_gc`（在维护/清理时手动触发；尚无自动定时）。
- 测试：新增 `v11107` 三条；全套 **1124/1124**。

## [1.18.10] — 2026-12-23

**段记索引卡（topic cards）：零模型、按时间间隔把 episode 聚成一行卡，`memory_admin action="topics"`。**

- 新 `src/topicCards.js#buildTopicCards`：episode 按 event_time 排序，相邻间隔 ≤45 分钟的聚成一组（≥2 条才出卡）；
  字段 `{startAt, endAt, count, topTags[{tag,count}], title, clue, eventIds}`；
- top 标签忽略系统/记账/教训/状态标签（`status:` `session:` `ingest:` `check:` `l2-merged` `dream` `lesson:`）；
  标题 = top 标签串；`clue` = 首条正文 64 字；`eventIds` 最多 12 个可直接 deep_raw / memory_expand；
- 不调模型、不做摘要；卡片可随时重算（派生索引，不写 raw/log）。每次最多返回最近 30 张；
- `memory_admin` 新 action `topics`：读全库活跃 episode（trust 过滤）→ 返回 `{builtAt,gapMinutes,totalCards,cards}`；
- 实测当前库：2307 episodes → **49 张卡**（最近 12-22 11:44~14:30 x56；12-23 13:00~14:11 x35 等）；
- 测试：新增 `v11106` 三条；全套 **1121/1121**。

## [1.18.9] — 2026-12-23

**冲突扫描实跑修正：日志要进 gen 子目录；过滤折叠占位符与交接摘要。**

- `readEpisodesFromLog` 之前只看 `memory.paths.log` 根下的 *.jsonl（但日志在 `gen-NNNNNN/` 子目录）→ 实跑 scanned=0；
  现在遍历所有 `gen-*` 子目录并按 event_id 去重；
- 实跑发现词面高相似噪声主要来自折叠占位符（`[System: … 已折叠`，只因 turn_1/turn_2 数字不同就报 number-mismatch）与
  `交接摘要(... tokens≈… ratio=…)`（只因 token 计数不同）→ 这两类不计入冲突扫描；
- 实测（当前库）：2301 条 episode → 扫描 1250 条（过滤后）、0.75s；返回 90 个候选：
  14 个带 strong 信号（negation/antonym），76 个仅 number-mismatch。**词面启发式仍会误报**（片段/连续对话会被当成候选），所以
  `conflicts` 仅作人工复核清单、不自动标记；真正的语义蕴含仍需更强模型；
- 测试：`v11105` 增一条（gen 子目录/去重/过滤占位符），全套 **1118/1118**。

## [1.18.8] — 2026-12-23

**全库冲突候选扫描：`memory_admin action="conflicts"`（零模型、本地词面启发式，只出候选不自动标记）。**

- 新 `src/conflictScan.js#scanGlobalConflicts`：
  - 全部活跃 episode 建 CJK 2-gram + 英文词项倒排索引（忽略出现在 >25% 文档里的高频项）；
  - 共同词项 ≥6、Jaccard ≥0.35 的配对 → 再看矛盾信号：否定极性不一致（如 必须/不能）、数字不一致（8080/9090）、反义词表（必须/无需、可以/不能…）；
  - 输出 `{scanned, comparedPairs, candidates:[{a:{eventId,snippet,eventTime}, b:{…}, similarity, sharedTerms, reasons[]}], truncated, elapsedMs}`，最多 20 对；
  - **不改 trust、不自动 quarantine**：词面相似不是蕴含，候选需要人（或 AI）复核后用 `memory_admin quarantine/restore` 或 `supersedes` 处置；
  - 扫描时跳过 trust 里 superseded/quarantined 的 episode；读 `memory.paths.log` 的 episode JSONL 行。
- 测试：新增 `v11105` 三条（否定/数字矛盾、无关不报、同文无信号不误报、读日志、插件 action 接线）；
  全套 **1117/1117**。

## [1.18.7] — 2026-12-23

**P1-7 作用域 / 记忆卫生：session scope + TTL，草稿级来源默认不提升全局。**

- `memory_remember` 新参数 `scope: 'session'|'global'` 与 `ttl_days`：
  - `scope='session'` → sidecar 记 `scopeRef = 调用 sessionId`；召回时只有同一会话可见，
    其他会话/无会话时被过滤（notes `scope-filtered:N`，全过滤则 `noMatch:true`），仍可审计；
  - **自动降级**：provenance 为 `asr` / `ocr` / `assistant_guess` / `inference` 且未显式指定
    scope 时，默认 `session`（只属于做这条记录的那次会话）；显式 `scope:'global'` 可覆盖；
    其他 provenance（含 unverified）默认 `global`；
  - `ttl_days` → `expiresAt = now + 天`; 过期后不再注入（notes `expired:N`），记录保留。
- `Memory` 现有 sourceSession 通过 `scopeRef` 传入；`applyToRecall(result, { sessionId })`。
- 既有去重（content hash）仍负责重复写入；信任边的 supersede 仍负责错误来源撤销。
- 测试：新增 `v11104` 四条；全套 **1114/1114**。

## [1.18.6] — 2026-12-23

**P0-3 补全：L2 合并摘要 / Dream 摘要自动挂 `derived_from` 父指针。**

- `Memory` 构造函数持有共享的 `this.trustLedger`（`state/trust.json`），`plugin.trustLedgerFor` 直接复用它；
- `L2MergeEngine._mergeGroup` 成功后自动 `trustLedger.record(合并 eventId, { provenance:'model_summary', derivedFrom: 源 sourceEventIds })`；
- `Dream` 摘要成功后自动 `record(摘要 eventId, { provenance: distilledBy==='llm' ? 'model_summary' : 'inference', derivedFrom: sourceEventIds })`；
- 于是 `supersedes` 任一源 episode 时，沿 derived_from BFS 把 L2/Dream 派生摘要也置为 `needs_recheck`（不需要调用方再手填）；
- 测试：新增 `v11103` 一条；全套 **1110/1110**。

## [1.18.5] — 2026-12-23

**P0-5 「查到了」≠「查对了」：召回结果带 `verification` 摘要与 freshness。**

- 每次 recall 结果新增 `verification: {hits, topScore, verified, stale, needsRecheck, conflicted, unverified, confidence}`；
  `confidence`: 全 verified → `verified`；部分 → `mixed`；全未核实 → `unverified`；无命中 → `none`；
- 每条命中 `trust` 增加 `freshness`: `fresh` / `stale`（verified 且 lastConfirmedAt 超过 **30 天**）/ `unconfirmed`；
- 有命中但没有任何 verified 时 notes 加：`unverified-only:没有已核实命中——这些只是线索，不要当已证实事实`；
  有 stale verified 命中时 notes 加 `stale-confirmed:N`；
- `noMatch` 仍然在真实无命中时给（也包含被 trust 全部过滤后的情况）；不引入任何二次模型校验。
- 测试：新增 `v11102` 两条；全套 **1109/1109**。

## [1.18.4] — 2026-12-23

**P0-2 证据等级真正生效：provenance 权重影响召回排序，所有命中统一带 trust，加 lastConfirmedAt。**

- `EVIDENCE_WEIGHT`：user_explicit/user_confirmed 1.0；tool_observation/tool_result 0.95；
  unverified（缺省）0.75；model_summary 0.7；inference 0.65；asr/ocr 0.55；assistant_guess 0.4；
  `tier`: high ≥0.9 / medium ≥0.65 / low；
- 每次召回 **每条命中** 都带 `trust`（无 sidecar 记录 → `provenance:'unverified', verified:false, weight:0.75`），
  带 `weight`、`tier`、`effectiveScore = score × weight`；
- 命中都有数值 score 时按 `effectiveScore` 重排：同分时摘要/ASR 等派生证据被排到用户原话/工具证据之后；
  无分数时保持原顺序（只在插件内联结果层，不改索引得分）；
- `verified:true` 的写入记录 `lastConfirmedAt`；召回 trust 回显。
- 测试：新增 `v11101` 三条；全套 **1107/1107**。

## [1.18.3] — 2026-12-23

**P0-1 内容 ↔ 锚点一致性校验 + `memory_admin` 的 quarantine / restore。**

- `memory_remember` 给 `anchors`（标题/主题关键词）后自动做便宜的 `checkAnchorConsistency(content, anchors)`：
  - 一个锚点都不命中 → `quarantined`（`anchor-mismatch`，召回不注入）；
  - 命中一半以下 → `needs_recheck`（`anchor-weak`，可见但标 weak）；
  - 命中 ≥ 一半 → `consistent`；没给 anchors → `unchecked`，不改变状态；
  - 命中规则：整段锚点在正文出现，或锚点（≥4 字）的字符 bigram ≥40% 出现；纯本地零模型调用；
  - 结果 `anchorCheck {state,score,matched,total}` 存 sidecar，并在召回 `trust.anchorCheck` 里回显。
- `memory_admin` 新 action：`quarantine` / `restore`（必填 `event_id`，可选 `reason`）——人工把某条 episode
  标为不作事实 / 恢复为 active；仅改 sidecar 不改 raw。
- 测试：新增 `v11100` 三条；全套 **1104/1104**。

## [1.18.2] — 2026-12-23

**信任边车补全：显式 `derived_from` 派生图 + 级联。**

- `memory_remember` 新参数 `derived_from: [eventId…]`（这条记忆由哪些父事件推导而来）；
  sidecar 存 `derivedFrom`，召回命中带 `trust.derivedFrom`；
- `supersede(旧, 新)` 时沿 `derived_from` 做 BFS：**所有后代**都置 `needs_recheck`（返回 `derivedRechecked` 计数）；
  与同 `source` 级联并存、互不依赖；不能被 supersede 的已经被过滤的父条本身不注入；
- 测试：新增 `v11099` 三条；全套 **1101/1101**。

## [1.18.1] — 2026-12-23

**信任边车续：同主题冲突并存（P0-4）+ dead-end memory（P1-6）。**

- 冲突（P0-4）：`memory_remember` 新参数 `subject`（同一问题的 claim key）——同一 subject 下
  内容 hash 不同的活跃 episode **同时** 标 `conflict:true` + `needs_recheck`（不静默 last-write-wins）；
  召回命中带 `trust.conflict/conflictWith`，notes 带 `conflict:N`；`supersedes` 讲清旧条后会清掉冲突并恢复新条；
  只按 caller 给的 subject 做范围（不做全库语义两两比对）；
- dead-end（P1-6）：`memory_remember` 新参数 `dead_end:true` + `attempts:[{what,result,error,at,evidence}]`；
  存进 sidecar，召回标注 `trust.deadEnd:true` + `trust.attempts`，notes 带 `dead-end:N`；
  有新证据时照常 `supersedes`；
- 测试：新增 `v11098` 四条；全套 **1098/1098**；
- 仍为 sidecar，raw/log 不改。

## [1.18.0] — 2026-12-23

**信任边车（sidecar）：provenance / quarantine / supersede 级联，raw 保持原样不改。**

- 新 `src/trust.js#TrustLedger`：`state/trust.json` 按 eventId 记录
  `{provenance, source, anchors, verified, status: active|needs_recheck|superseded|quarantined, supersededBy, note}`；
  provenance 枚举 `user_explicit / user_confirmed / tool_observation / tool_result / model_summary / inference / asr / ocr / assistant_guess / unverified`（缺省 unverified）；
- `memory_remember` 新参数：`provenance`、`source`（source_locator）、`anchors`、`verified`、`supersedes`；
  仅对新 appended 的 event 写 sidecar，**不写 raw、不改 log**；
- `supersedes`：旧条 → `superseded`，同一 `source` 的派生条 → `needs_recheck`（并返回级联计数）；
- `recall`：`superseded` / `quarantined` 命中从结果过滤（notes `trust-filtered:N`；全被过滤则 `noMatch:true`）；
  其余命中带 `trust: {provenance, verified, status, needsRecheck, source?}`；
- 测试：新增 `v11097` 三条；全套 **1094/1094**。
- 未做：冲突并存 P0-4、dead-end memory P1-6（下一版）。

## [1.17.16] — 2026-12-22

**上下文联想只走字典：复用现有 entity alias（`state/entity_alias.json` `{别名: 规范词}`）做查询扩展。**

- 新 `src/queryAlias.js#expandWithAliasDictionary(text, aliases)`：扫字典 key 是否出现在 query text 里，
  命中且规范词不在原文本 → 把规范词追加到查询文本末尾；**不进 n-gram 权重、tag 图、graph 邻接**，一遍不递归；
  大小写不敏感（ASCII），文本为空/字典缺失都安全返回 `{applied:false}`；
- `plugin.js` 的 recall：在 `contextualQuery`（指代补全）之后调用
  `runtime.memory.entityAliases.list()` 得字典并扩展 `baseText`，结果里带 `aliasExpansion: { added, expandedText }`
  与 notes `alias-expanded:<别名>`；
- 字典就是既有实现：`state/entity_alias.json` 的 `aliases`（Dream 本来就会 learn，也可直接编辑）。
  已初始化一条用户示例：`{"红盾": "Hard Lessons"}`；
- 测试：新增 `v11096` 两条（扩展逻辑/一遍不递归/大小写/无字典不炸；插件接线与无 graph 写入），全套 **1091/1091**。

## [1.17.15] — 2026-12-22

**工作模式卡片默认折叠 + 自动目标清洗（修掉 system-reminder 污染）。**

- UI：`WorkModeCard` 默认只显示一行摘要（`目标：… · 阶段：… · 下一步 N 条`，超长省略）+「展开详情 ▾」按钮；
  点开才显示完整 `state.outline`，再点「收起详情 ▴」；开启/编辑/关闭逻辑不变；
- 根因：自动工作档案的 goal 取的是 `lastUserText`，其中常包含宿主注入的 `<system-reminder>…` 块，
  80 字截断后整个 goal 只剩提醒文字 → 现在 `cleanGoal` 先剥 `<system-reminder>…</system-reminder>`（含截断未闭合的），
  再剥残留标签；只剩 “The following information describes your current session…” 时返回空，回退到“自动建档：修改 <文件>”；
- 数据：`state/work.json` 中 9 个被污染 goal 全部清洗（先备份 `_diag/backup-workgoal-*`），
  改为「自动建档：修改 <first file/codeRef>」；
- 测试：新增 `v11095` 2 条；全套 **1089/1089**。

## [1.17.14] — 2026-12-20

**O-3：Dropbox 真提炼 + 周期 tick（并为 O-2 补齐完整 storeApi）。**

- **storeApi 补齐**：orchestrator 的 `DropboxPipeline` 还需要 `append_to_dropbox / read_dropbox /
  clear_dropbox`（连同 `write_event`、`recall`）。O-2 只暴露了 `pureApi` → 构造会因缺方法抛
  `DropboxPipeline requires api.append_to_dropbox`。现在海马体服务暴露
  `storeApi = { ...pureApi, ...dropboxApi }`（import `src/db/dropbox.js`），`hippocampusService.pureApi = storeApi`；
- **默认 distil**（dsh-orchestrator 0.2.2）：`src/dropbox.js#defaultDistil` 是一个**确定性摘要式**提炼器
  （拼接非空 mailbox items → 每项 ≤240 字、总 ≤900 字、`salience 0.6`），不调 LLM、不依赖密钥；
  `apply` 在没注入 `rawConfig.distil` 时默认用它 → 信箱不再永久 `NO_DISTILLER`；仍可注入自定义 LLM distiller 覆盖；
- **周期 tick**：`src/tick.js#createDropboxTicker` 每 15 分钟（`rawConfig.tickMs` 可覆盖，最小 50ms；`tick:false` 关闭）
  扫描 `public / projects/* / sessions/*` 下的非空 `state/dropbox.jsonl`，逐个 `dropbox.drain(...→public)`：
  - 单箱 drain 抛错只记 `errors` 不打断其他箱，失败箱保留原文案下次重试；
  - 串行 running 保护；timer `unref()`；`ctx.effect` 清理；服务加 `dropbox.tick()`/`tickStatus()` 给面板/测试用；
  - 返回 `{runs,drained,errors,last:{boxes,report}}`。
- 测试：orchestrator 新增 `test/tick.test.js` 3 条（discover/隔离/定时器、defaultDistil 可归一化），**80/80**；
  dsh-memory 适配 v11094（storeApi/dropboxApi 暴露断言），**1087/1087**。

## [1.17.13] — 2026-12-20

**O-2：三层视野接入 memory_recall（session → project → public），不新增 AI 工具。**

- 根因：海马体 `hippocampusService` 没暴露 `pureApi`（orchestrator 的 LayeredView 需要
  `{recall(dataDir, query, filter), write_event}`），orchestrator 的 `storeApi` 是
  `notReadyApi()` → `recallView` 只会回 `ORCH_E_NOT_READY`；
  - 修复：`hippocampusService.pureApi = pureApi`（`import * as pureApi from './src/db/pureApi.js'`）；
- 新 `src/layeredRecall.js#recallViewIntoRuntime`：
  - 当 `runtime.layersAvailable()`（orchestrator 存在 + `features.layers !== false`）→ 先调
    `orchestrator.recallView({sessionId, query:{text,tags,topK}, topK})`；
  - 有命中 → 返回带 `byLayer` + `layers`（每层 hits/scanned/error，`dataDir` 不外泄）+
    `layersUsed` 的结果；某层 error 进 `layerErrors` 但结果照常用其他层；
  - 0 命中 / 抛错 / 非 ok → 返回 null → 回退经典单目录 recall（数据不会被隐藏）；
  - 显式 `targetSpaceId` 的查询不经过 layers；无 orchestrator 时行为完全不变；
- dsh-orchestrator v0.2.1：`normaliseHit` 保留原 hit 的额外字段（pinned/salience/…），
  layered hit 仍能通过 memory_recall 的 pinned/exclude/time 后过滤；
- 测试：`v11094.layered-recall.test.js` 3 条；orchestrator 77/77；memory 全套 **1087/1087**。

## [1.17.12] — 2026-12-19

**P0-5：Dream 日记/月记给非工作 AI —— `memory_diary` 工具，默认关（只有开了才花 token）。**

- 新 `src/diaryRead.js#readDiary(memory, {action, day, month, limit})`：
  - `action:"list"` → 可用日期（来自当前 index 的 `diary.json` blocks：day/eventCount/tags）+ 月份 + `memoMonths`；
  - `action:"day"`（默认最新）→ 该日 `diary` 块的 `cover` 高亮（eventId + snippet，默认 5 条/最多 10）；
  - `action:"month"`（默认最新有月记的月份）→ `status:monthly` + `month:YYYY-MM` 事件的月记正文与 eventId；
  - 只读、不写任何文件；找不到 → `found:false` 不编造；只读当前 index 快照，不扫全量日志；
- **开关 `diaryTool`（boolean，默认 `false`）**：
  - 置 `true` 才注册 `${toolPrefix}_diary` 工具（带一段 schema）；**默认关 → 每轮零额外 token**；
  - 设置页「行为」区新增 Toggle「日记 / 月记工具（diaryTool）」，带说明；`EDITABLE_CONFIG_KEYS` / `uiConfig`
    投影 / 客户端 draft 同步（可保存并读回）；
- 测试：`v11093.diary.test.js` 2 条（list/day/month 读取 + found:false；默认关配置、UI 接线与条件注册），
  适配 1 条 editable-key 期望；全套 **1084/1084**。

## [1.17.11] — 2026-12-19

**P0-4：工作模式自动建档 + 代码指针直接进大局图。**

- 新 `src/workAuto.js`：
  - `isCodeEditTool` — 识别 write/edit/apply_patch/multi_edit/write_file/str_replace_editor…；
  - `extractEditedPaths(event)` — 从 `tool/call` 的 arguments 里取 `file_path/path/file`（也解析 apply_patch 的
    `*** Update/Add/Delete File:` 行）；
  - `toCodeRef(raw, cwd)` — 会话 cwd 内的文件转相对路径（`src/a.js`）；
  - `recordCodeActivity` — 首次代码编辑**自动建档**（goal=最近用户文本前 80 字、phase=实现、files + codeRefs），
    之后的编辑把新路径合并进 `files/codeRefs`（去重、上限 12/20）；任何异常静默 no-op；
- 触发：`captureListenerUnsafe` 的 `tool/call` 分支（**不依赖 AI 记得调 memory_work**，不新增工具）；
  cwd 用 `readSessionCwd` 并按 session 缓存（`runtime.workCwdBySession`），避免每次工具调用重读日志；
- workMode：
  - doc 新 `codeRefs[]`，`renderWorkOutline` 在列表下直接渲染 `代码指针：src/a.js；…`（最多 6 条）；
  - `memory_work` 新增 `code_refs` 数组参数（`memory_work({action:"update", code_refs:[...]})`），
    outline footer 提示 `memory_expand pointer="file:<代码指针>"` 可展开代码；
  - `details` L1 仍保留，可人工/AI 补充；
- 测试：新增 `v11092.work-auto.test.js` 4 条（工具识别+路径抽取、相对化、自动建档/合并/去重、
  与 code_refs 共用字段）；适配 1 条旧静态断言；全套 **1082/1082**。

## [1.17.10] — 2026-12-19

**P0-3：自动会话入库 — turn/end 后自动 bind + 收录本会话（不需要 AI 调工具）。**

- 新 `src/sessionAutoAdmit.js#createSessionAdmitter`：
  - `admit(sessionId,{sessionsRoot})`：若 Orchestrator 可用 → 用 `readSessionCwd` 拿会话 cwd 调 `bindSession({sessionId, workspacePath})`
    （自动绑定到 Project，不需要工具）；然后 `memory.ingestSession({sessionId, targets:['tags']})` —— 与手动「收录本会话」同一条路径（v1.17.6 去重：重复 run 只 `skippedDuplicates`/`rawSkipped`）；
  - (size, mtime) 未变的会话再次触发直接返回 `skipped:'unchanged'`，不重复解压/扫描；
  - 所有失败被捕获成 `{ok:false, reason:'error'|'no-session'|'memory-not-ready'}`，绝不向宿主抛异常；
  - `schedule(sessionId)` 每会话防抖（4s），`dispose()` 清定时器；`runtime.autoAdmit` 挂在 plugin runtime 上并随 disposers 清理；
- 触发：`captureListenerUnsafe` 的 `turn/end` 里 `runtime.autoAdmit.schedule(sessionId)`（仅 end-of-turn，**不新增 AI 工具**）；
- 实测路径：apply → ready → turn/end → admit → 该 session 的 episodes 可被 memory_recall 搜到（fixture 集成测试）。
- 测试：新增 `v11091.session-auto-admit.test.js` 3 条 + plugin 集成 1 条；全套 **1078/1078**。

## [1.17.9] — 2026-12-19

**P0-2：指代补全 — 短追问「继续 / 上次那个 / 它呢」从本会话上一条用户消息借上下文。**

- `plugin.js` captureListener 记录本会话最近 6 条真实 user 文本（`runtime.recentUserTexts` 环形，去重相邻）；
- 新 `src/contextualQuery.js#contextualQuery(currentText, previousUserTexts)`：
  - 仅当 text ≤30 字且含指代/承接词（继续/接着/上次/上回/前面/上面/前面/那个/这个/它/…）；
  - 取最近一条 prior 文本尾部 ≤140 字 + 去掉指代词后的残留关键词作为查询；
  - 长句或自足的查询完全不碰；
- recall 结果带 `contextExpansion:{label:'deictic',original,prior,expandedText}` + `notes:'context-expanded:deictic'`；
  若仍命中为空，继续走 v1.17.8 的自动放宽链（两层叠加，都显式）；
- 测试：新增 `v11090.contextual-query.test.js` 3 条 + plugin 集成 1 条；全套 **1074/1074**。

## [1.17.8] — 2026-12-19

**P0-1：recall 自动变通（只对 0 命中生效，严格命中永不改道）。**

- 新 `src/queryRelax.js`（`relaxationPlan`）：原查询 hits=[] ∧ text 非空时，按顺序自动放宽重试：
  `drop-time`（去 before/after）→ `drop-exclude` → `drop-tags` → `drop-pinned` → `fewer-terms`
  （保留最长的半数词）→ `or-term:*`（逐词 OR）→ `or-bigrams`（纯中文长串取 CJK bigram OR）；
- 放宽成功：结果带 `relaxed:{label,text,tags,before,after,pinned}`，`notes` 加 `relaxed:<label>`，`noMatch=false`；
- 全失败：保留原结果，`noMatch` 仍为 true，`notes` 加 `relaxed-attempted:<labels>`，并继续附原来的改词提示；
- **不做拼音层**（输入法已兜底）；严格查询（有命中）100% 走原路径，不进入 relax 分支；
- 测试：新增 `v11089.query.relax.test.js`（3 条）+ plugin 集成 1 条（严格命中不标 relaxed、
  drop-time / drop-pinned 生效、无关查询仍 noMatch）；全套 **1070/1070**。

## [1.17.7] — 2026-12-19

**`memory_admin status` 默认精简 + 可选 `sections`；不再返回 config。**

- 之前：status 一次返回 `{panel, boot, fold(整对象), briefing, policyHash, phase, config: uiConfig(config)}` → 几万字符。
- 现在：
  - **默认**只给 `summary`（数行）：phase、events、activeTags、indexTruncated、indexGen、
    contextTokens/contextMaxTokens/savedTokens、`fold.{gate,last,backoff}`（投影后的少量字段）；
    并附一句 `hint` 告诉怎么要更多；
  - `sections:"fold,panel"`（逗号分隔或数组）= 只返回指定段；`sections:"all"` = 全段；
    未知段返回 `MEM_E_INVALID_INPUT` + `allowed`；
  - **`config` 从 status 彻底移除**（所有 sections 都不含）；
  - `fold.gate` / `fold.last` 在 summary 里只保留诊断字段（allowed/ratio/reason/folded/shadowedTokenCount…），
    不再是整对象。
- 实现：新 `src/adminStatus.js`（`parseStatusSections` / `summarizeAdminStatus` / `buildAdminStatusView`）；
  `memory_admin` 参数新增可选 `sections`；全套 **1066/1066**。

## [1.17.6] — 2026-12-18

**收录去重 + memory-state 花括号消毒（两个线上问题的修复）。**

- **收录去重**：`ingestSession` 再次收录同一会话时——
  - episode：先按 canonical 内容与已有 episode 比对，命中 `skippedDuplicates` 跳过；`remember` 带 `idempotencyKey: ingest:<sha>` 兜底防并发；
  - raw：`rawStore.allHashes()` 跨天收集内容哈希（含未落盘的当日 hashes），命中 `rawSkipped` 跳过（旧逻辑只查同一天，换天重收会重复）；
  - 返回新增 `skippedDuplicates`、`rawSkipped`；
  - 本地一次性清理：去掉跨天重复的 ingest raw 489 条，重复 episode 334 条（保留内容相同组里标签最全的一份），先完整备份 `_diag/backup-ingest-dedupe-*`；
- **`{{输入}}` 模板注入崩溃**：memory-state 文本里的 `{{…}}` 会被 DSH 当成提示词变量（非法变量名直接 `malformed prompt variable reference` abort 整轮）。
  `neutralizeTemplateBraces()` 在注入边界把 `{{`→`{ {`、`}}`→`} }`；`memory-state` context 的 `return` 处调用；
- 测试：v11075 增补再次收录断言；新增 `v11087`；全套 **1062/1062**。

## [1.17.5] — 2026-12-18

**工作模式面板可编辑 L1 展开详情（details）。**

- `WorkModeCard` 的「编辑档案」新增 7 个「详情 · <节>」textarea（目标/阶段/已完成/下一步/关键决定/风险/相关文件），
  对应 `memory_work details` 对象；说明：平时不进 L0 大纲，只有追问 / `memory_expand pointer="work:<节>"` 才读到；
- 保存：非空写回；把已有详情清空 → 发送 `null` 删除该节；未改动的其它节保持；
- 测试：新增 `v11086` 静态断言；全套 **1061/1061**；
- 注：1.17.5 的首个尝试（工作模式只读红盾）已撤销——工作模式本来就是写代码用的，恢复可写工具。

## [1.17.4] — 2026-12-18

**修 `memory_expand file:` 的相对路径基准：会话 cwd，而不是 DSH 进程 cwd。**

- 新 `readSessionCwd(sessionId, {sessionsRoot?})`（`src/sessionIngest.js`）：从会话日志首行 `session` 头的 `cwd` 取该会话真实工作目录；
- `memory_expand` 的 `file:<相对路径>[:line]` 解析规则：先取当前会话 cwd（`cwdSource:'session-cwd'`），
  取不到才退回 `process.cwd()`（`'process-cwd'`）并在返回里带 `cwd`/`cwdSource`；绝对路径不受影响；
- 测试：新增 `v11084` 两条（fixture cwd 读取/缓存与静态接线）；全套 **1060/1060**。

## [1.17.3] — 2026-12-18

**L1 展开协议：memory_expand（work:<section> → L1 详情；ev_<id> → L2 证据；file:<path>[:line] → L2 代码）。**

- `src/workMode.js`：
  - work 档案新增 `details`（按节 L1 详情：goal/phase/done/next/decisions/risks/files；单节 ≤2000 字、总 ≤8000 字）；
    `updateWorkDoc` 按 key 合并，值为 `null` 删除该节详情；
  - L0 outline 只列「可展开：work:xxx」，**不把 L1 详情塞进 L0**；脚注改为「展开：memory_expand pointer="work:<节>"；更新：memory_work…」；
  - 新 `expandWorkDoc(dataDir, sessionId, pointer)`：返回 `{ok,layer:'L1',pointer,section,label,items,text,empty}`；
    没有登记详情 → `empty:true` + note「没有登记展开内容（只有 L0 条目），不要编造」；未知节 → ok:false。
- 新工具 **`memory_expand`**（第 13 个工具，白名单加 `expand`）：
  - `pointer:"work:<section>"` → L1 该节详情；
  - `pointer:"ev_<eventId>"` → 从 memory log 找到该事件，返回原文（L2，depth2 上限 6000 字）带 tags/eventTime；
    找不到 → `found:false`「没有该事件——不要编造」；
  - `pointer:"file:<path>[:line]"` → 读代码锚点附近 10 行（depth2 30 行），带行号（L2，只读片段）；
  - `depth` 1/2。
- `memory_work` 参数描述加入 `details`；测试：新增 `v11083` 三条；工具计数/名单更新；全套 **1058/1058**。

## [1.17.2] — 2026-12-17

**移除运行模式（`context.mode`）。**

- 删除 `context.mode` 的默认值/校验/投影/可编辑键/设置页下拉；旧配置里残留的 `mode` 键会被忽略
  （嵌套组本来就不拒未知键），不会导致启动失败；
- `taskMode` 分支去掉：提示单向静默 + `[Task State]` 状态行总是启用（状态行仍由
  `context.statePointer.enabled` 控制，默认 off）；`/memory status` 不再显示“运行模式”；
- 文档：README 删掉任务/专家段，改为说明已移除 + 指向真正按会话的「工作模式 · 任务大局图」；
- 测试：`v171` 改为验证 mode 已无默认值、旧 `context.mode: 'expert'` 配置被忽略；`v11050` 断言 schema 不再有
  `context.mode`；全套 **1055/1055**。

## [1.17.1] — 2026-12-17

**工作模式 UI：总览卡片开关 + 任务大局图显示 + 面板内编辑档案。**

- 新路由 `GET/POST /api/hippocampus/work`：
  - `GET ?sessionId=…` → `{ ok, mode:'work'|'off', doc, outline }`
  - `POST { sessionId, action:'on'|'off'|'update', patch? }` → 同上
  - `on` 建空档案（此后每轮注入）；`off` 删除本会话档案；`update` 合并字段
- 客户端 `WorkModeCard`（总览 tab 顶部，收录卡上面）：
  - 标题「工作模式 · 任务大局图」+「开启工作模式 / 关闭工作模式」按钮
  - 开启后显示当前 `outline`（等宽 pre，≤1200 字）
  - 「编辑档案」→ 目标/阶段/六个列表字段（一行一条）输入 → 「保存档案」走 update；「取消编辑」返回
  - 失败时在卡内显示原因；切换会话自动重新拉取
- 测试：全套 **1056/1056**；路由表 17 条（新增 work），相关路由与 UI 静态断言同步。

## [1.17.0] — 2026-12-17

**工作模式第一版：任务大局图（L0 dossier）常驻 + memory_work 工具。**

- 新 `src/workMode.js`：`state/work.json` 按会话存一份任务档案
  `{ goal, phase, done[], next[], decisions[], risks[], files[] }`，`update` 只改给出的字段（数组整体替换），
  `remove` 删本会话档案；外键会话互不影响。
- **每轮注入**：该会话有档案时，memory-state 顶部注入 `[工作模式 · 任务大局图]`（固定顺序、≤1200 字、无 raw 正文）。
  空档案给一句提示；末尾提示「要细节：memory_recall；要更新：memory_work action=update」。
- **新工具 `memory_work`**：`action=get|update|off`，参数 goal/phase/done/next/decisions/risks/files，
  可选 `session_id`（默认当前会话）；返回 doc + outline。
- 工具白名单 `TOOL_SUFFIXES` 增 `work`，测试计数同步（12 个工具）。
- 测试：新增 `v11082` 三条；全套 **1056/1056**（用 `MEM_TEST_TIMEOUT_MS=180000` 跑，默认 60s watchdog 现在偶尔超时）。
- 还未做（下一版）：UI 开关/面板展示、工作模式只读护栏、L1 展开协议。

## [1.16.4] — 2026-12-17

**recall 复杂查询语法（可选糖，纯文本调用完全不变）。**

- 新 `src/querySyntax.js`：`parseRecallQuery(text)` 支持
  `tag:lesson:npm-publish`（多个 = 任一命中）、`-tag:old`、`before:2026-12-16`（当天末尾）、
  `after:2026-12-16`（当天开始）、`within:7d`、`pinned:true|false`、`limit:10`、`"精确短语"`；
  相对时间 `before:24h` 也认；
- 没写成合法操作符的 token 只计入 `ignoredOperators`，其余裸词照常当 text 搜索；
- 索引 recall 执行时：解析 `text` → 操作符合并（tags 与 args.tags 合并；before/after 合并；exclude/pinned
  后过滤 hits；limit 作 topK 兜底）→ 结果的 `parsedQuery` 回显实际条件；
- 工具描述加了一句语法示例（`tag:lesson:npm-publish, -tag:old, before:…, within:7d, pinned:true, "exact phrase"`），
  `text` 参数描述也标注；
- 测试：新增 `v11081` 四条；全套 **1053/1053**。

## [1.16.3] — 2026-12-16

**修复 v1.16.2 的记忆契约把 ${config.toolPrefix} 当字面量显示。** 两条用单引号拼接的模板没有插值 → 模型看到的是 ${config.toolPrefix}_recall 而不是 memory_recall。改成反引号模板字符串；全套 1049/1049。

## [1.16.2] — 2026-12-16

**陌生 AI 首次使用：每会话注入「记忆使用契约」+ recall 描述前置用法/示例 + before/after 时间参数。**

- 新 systemPrompt section `memory:contract`（order 2456，静态、cache 安全）：用 5 条说清
  「什么时候 recall → 空结果要直说没找到 → 什么时候 remember → [Hard Lessons] 必守 → 引用带 eventId」；
- `memory_recall` description 前置「USE FIRST when the user refers to the past…」+ 简单示例
  `{"text":"关键词"}` + noMatch 不许编造；原来的深细节保留在后半段；
- 索引 recall 新增 `before` / `after`（ISO 8601 或 epoch ms）过滤 hits；`noMatch:true` 时 notes 追加提示：
  「换更短关键词，或用 Memory Index 的标签作 tags 参数再试」；
- 测试：新增 `v11080` 三条；全套 **1049/1049**。

## [1.16.1] — 2026-12-16

**标签清理：收录本会话不再往 episode 上打系统记账标签。**

- 根因：v1.13.0 `ingestSession` 给每条收录的 episode 写了 `ingest:session` + `session:<id>` 两个 tag
  → 325×2 次，成了知识图谱里的两个大节点（`ingest:session`、`session:0fbccdef`）；
- 代码：`src/memory.js` 收录时 `tags: []`（会话来源只用于 provenance，不再进标签云）；
- 数据：从 log 的 342 条事件里剥掉所有 `^(ingest:|session:)` 标签（先备份到 `_diag/backup-tagclean-*`），
  并清理 `semantic/temp.log.jsonl` 里 26 条同类标签；`memory_admin maintain` 重建后
  active tags 150→144（drop 6 个 session/ingest 标签），graph 不再含它们；
- 测试：**1046/1046**。

## [1.16.0] — 2026-12-16

**折叠失效根因确认并修复：DSH 0.3 的 assistant 内容（reasoning / tool-call）从未被折过；改为整轮 range fold，并对齐 host 估算口径。**

- 现场（session-0fbccdef，0.3.0-rc.2）：1146 次 surface replace 里 assistant/message = 0；最终 surface 仍有 917 条 assistant/message（估算 484,745 tokens，占折叠后 625,491 的 77.5%）。重放 surface 估算 641,814（含 tools）vs 真实 usage 774,589，比值 1.208；12-04→12-16（跨 rc.1→rc.2）比值稳定在 1.15–1.23 —— **折叠在请求层一直生效，rc.2 不是原因**。
- 根因 A：v1.12.5 的附件守卫白名单写的是 Anthropic 风格的 `tool_use` / `tool_result`，DSH 0.3 的 assistant 块是 `reasoning` / `tool-call` → 914/917 条 assistant 被误判“带附件”直接跳过（`includeAssistant: true` 空转），micro 的连续短节点 run 也被打断。
- 根因 B：host `assertSourceEventReferences` 要求 `sourceEventSeqs` 覆盖每个被遮蔽节点，而 `assistant/message` 禁止携带 sourceEventSeqs → 单条 assistant/message replace 必被拒（v1.10.18 的假设有误）。
- 修复 A：附件判定改用 DSH 0.3 内容块词汇：`text` / `reasoning` / `tool-call` 是普通内容，`image` / `file` / 未知扩展块才是附件。
- 修复 B：`includeAssistant: true` 时按“整轮”折叠——从一条真实 user/message 到下一个真实 user 之前（user + assistant reasoning/tool-call + 配对 tool/result）作为一个 range，用 user/message 指针替换，`sourceEventSeqs` 列全被遮蔽 seq；只折 `protectedFrom` 之前的轮次，带附件 / `[Hippocampus Policy]` 的轮次跳过；默认每次最多 `maxGroups: 8` 组、单组 ≥ `minGroupTokens: 1500`（host 估算口径）。
- 修复 C：`shadowedTokenCount` 改用 host 0.3.0-rc.2 `estimateMessage` 固定估价（reasoning / tool-call 参数、每块 +4、role +4 都算），修掉 host contextPressure 投影 +21,915 的漂移；单条 user/tool 折叠也改用该口径。
- 移除 assistant/message 单条 replace 路径；`v11018` 按真实 host 契约重写，新增 `v1160` 9 条（用强制执行 surface-replace 规则的假 host 覆盖整轮折叠 / 配对 / 附件 / policy / keepRecentTurns / maxGroups / 估价口径）。
- 模拟 0fbccdef 最终 surface（keepRecentTurns=3）：128 个整轮组，77 组 ≥1500 tokens，可折 562,813 est → 折后约 64,988 msgs + 16,323 tools ≈ 81.3k。全套测试 **1046/1046**。

## [1.15.2] — 2026-12-16

**折叠退避下限继续降到 256 tokens：大候选折完后，小折叠（如 3 条用户短消息 ≈1.3k）也能通过。**

- v1.15.1 把上限降到 4k 后，大候选折完只剩零散小消息（444/批），仍然踩 below-min-release → 15min 退避；
- 现在 `perPassCap=256`（`foldReleaseGuard` 的 256 地板），一次释放 ≥256 就放行，不再因"折得少"反复停车；
- 测试 `v11024` 适配：4k 字符的单次折叠不再被 park，256/255 边界仍受 guard 约束；全套 **1036/1036**。

## [1.15.1] — 2026-12-16

**修复折叠在 71% 处被 below-min-release 反复退避（上下文降不下来）。**

- 现场诊断（`memory_admin status` 的 `fold` 段）：gate 允许（ratio 0.7171），但
  `lastSmartPrune.skippedNext='below-min-release'`，一次折 4,766 tokens < 下限 8,000，
  于是进入 2 分钟 backoff；之后每轮重复，比例只升不降；
- 根因：v1.12.4 的 `perPassCap` 上限 8k 没随实际候选规模调整，24 节点的中等规模折叠
  （4–7k）永远过不了闸门；
- 修：`perPassCap` 8,000 → **4,000**（`min(window 2%, 4k)`），这样的 pass 直接放行，不再退避；
- 该 profile `context.smartPrune.maxNodes` 24 → **48**（备份 `.bak-foldmaxnodes-*`），一次折更多节点；
- 测试 1036/1036。

## [1.15.0] — 2026-12-15

**简洁模式重做：给新手的三个白话问题（记什么 / 记多少 / 怎么用），全部接回后端。**

- 简洁模式不再截取专业模式的一部分：换成独立的三组白话卡片
  - **它记什么**：自动记住对话（不记 / 只记重点 / 全部记）、空闲时自动整理记忆（enableDream）
  - **记多少**：记忆占用 小/中/大（context.maxTokens + half of maxInjectTokens）、一次最多回忆几条 3/5/8
    （retrieval.topK）、最多占用多少空间 50MB/200MB/1GB（raw.maxTotalMb）；实际值不在预设里时
    自动出现「当前 — 实际值」选项
  - **怎么用**：让 AI 主动想起相关记忆（context.injectPrompt）+「第一次使用？」收录指引
- 简洁模式隐藏技术性「当前状态」卡与全部配置键名/术语；新用户默认进入简洁模式（localStorage 存过 pro 的仍是专业）
- **接线修复**：`enableDream` 加入 `SIMPLE_PATCH_KEYS`（之前开关只改前端草稿、保存时被白名单静默过滤）；
  `retrieval.topK` 加入简洁白名单；三组可选值都来自 draft（真实后端配置）
- 测试：新增 `v11079` 五条；全套 **1036/1036**。

## [1.14.5] — 2026-12-15

**设置页 UI：保存块与设置目录粘成一列，整列 sticky。**

- 保存块（未保存计数 / 保存全部 / 放弃改动 / 状态）从右侧卡片区底部移入左侧「设置分组」目录列，
  紧贴目录下方（无 spacer、无 gap，仅一条上边框）；
- 左列改为 `align-self: flex-start` + `position: sticky; top: 0`：右侧设置卡片滚动时，
  **目录 + 保存块整列留在视野里**；
- 去掉无意义的“无未保存改动”占位行：只有真的有改动时才显示「N 项未保存 · Ctrl+S 保存」；
- 顶部搜索栏只保留搜索框；右侧底部原保存行移除。
- 测试：全套 **1032/1032**。

## [1.14.4] — 2026-12-14

**紧急修复 v1.14.3 红盾闭包（所有工具调用报 `memory is not defined`）。**

- guard 回调在 apply 作用域里引用了不存在的 `memory`（只有 `runtime.memory`），
  每次工具调用抛 `memory is not defined`，把包括修复工具在内的所有调用拦死；
- 修：改用 `runtime.memory.hardLessonTags()`，并包 `try { … } catch { return undefined }`——
  guard 自身任何异常都必须放行，绝不能连带拦掉无关工具；
- 测试 `v11078` 断言同步更新；全套 **1032/1032**。

## [1.14.3] — 2026-12-14

**红盾落地：register `ctx.tools.guard()` monotonic guard for hard lessons.**

- 新模块 `src/lessonGate.js`：hard 标签 `lesson:npm-publish` 触发确定性检查——
  shell 类工具（pwsh/bash/run_code…）的调用文本里若出现 `npm|pnpm|yarn … publish` 并带
  `--otp` 或 `--cache` / `NPM_CONFIG_CACHE=` → 返回拒绝理由（同步、不可被后续 listener 推翻）；
  正常 `npm publish --access public` 放行；非 shell 工具、非 publish 命令不动；
- `plugin.js` apply 末尾：`if (typeof ctx.tools?.guard === 'function') disposers.push(ctx.tools.guard(...))`，
  守卫读取 `memory.hardLessonTags()`（5 分钟缓存 ledger，仅 hard 标签生效）；
- 这是单调 guard（在 `tools/pre-execute` 之后），不是可被覆盖的 ask；
- 测试：`v11078` 三条；全套待跑。
- 来源：上游 `dsh-tools` README（`ctx.tools.guard`）、extension-cookbook「permission-gate」示例、
  `auto-review` 的 prepended pre-execute listener 先例。

## [1.14.2] — 2026-12-14

**证据带上来源会话（sessionId provenance）。**

- `ctx.tools.register` 的 execute wrapper 从调用上下文取 `sessionId`（`context.sessionId / context.session.id / context.agent.sessionId`），以 `__sourceSession` 传入 `memory_remember`；
- `memory_remember` 把它合并进 `meta.sourceSession`（不覆盖调用方已有 meta）；
- 教训账本新增 `evidenceSessions`：独立根记录里不同 sourceSession 的个数（旧记录无该字段 → 0，退回按天数）；
- 常驻块显示 `证据 N 条/跨 D 天/会话 S`（有会话数据时）；
- 测试：`v11077` 两条；全套 **1029/1029**。
- 未完：工具调用前 hard 拦截（需 DSH 的 pre-tool hook，下一步）。

## [1.14.1] — 2026-12-14

**教训注入修正：只有显式 hard 才常驻；条款摘要取“规则句”而不是最新状态笔记。**

- 自动 hard 规则（≥3 条/跨≥2 天）把 `lesson:diagnosis`（方法论）也升成了 hard → 撤销，
  **只有 `HARD_LESSON_TAGS` 里显式加冕的才 hard**（目前仅 `lesson:npm-publish`）；
- 常驻块里的文字改为从根记录里提取“含 不要/禁止/必须/绝不/绝对不能/只能”的规则句
  （最多两句）——npm 现在显示的是「不要自己编 OTP。不要覆盖 NPM_CONFIG_CACHE / --cache」，
  而不是 11-30 的版本状态笔记；
- `lesson:diagnosis` 回到 confirmed（走 recall），不占常驻块；
- 测试：`v11076` 四条，全套 **1027/1027**。

## [1.14.0] — 2026-12-14

**教训层（procedural lessons）：独立账本 + 证据计数 + L3 隔离 + hard 教训常驻注入。**

- 新模块 `src/lessons.js`：扫日志里 `lesson:*` / `rule:*` 生成独立账本 `state/lessons.json`；
  - 只把**独立根记录**计入证据；`l2_merged` / `dream` 派生记录只计数不算证据；
  - 证据跨 ≥2 天且 ≥3 条 → hard；≥2 条 → confirmed；否则 candidate；`lesson:npm-publish` 显式定 hard；
- **L3 隔离**：`tempSemantic.adjudicate` 对 lesson/rule 标签直接 purge、永不晋升 L3，
  不再占语义层 100 个位置（当前审计：L3 为空，L2.5 有 2 条 npm 候选已被拦）；
- **常驻注入**：prompt 每次附带 `[Hard Lessons · 必须遵守，不依赖 recall]` 短块（≤900 字，5 分钟缓存），
  只放 hard 教训（现为 npm-publish）；soft/confirmed 仍走 recall；
- 测试：`v11076` 四条（证据计数 / hard 判定 / ledger+注入 / L2.5 拦截）；全套 **1027/1027**；
- 未完：sessionId 证据字段与工具调用前硬拦截（下一步）。

## [1.13.5] — 2026-12-14

**会话选择器清理：过滤空壳会话 + 当前会话显示去前缀。**

- `_no-cwd` 下 9 个会话都是 278–321 B 的空壳（无 title、无 user/assistant 回合），
  是早期测试/探针（无 cwd 启动）留下的残渣；`listSessions` 对 <4KB 的文件解压检查，
  0 回合直接不列出（实测 `_no-cwd` 全部消失，列表 47 个有效会话）；
- 当前会话标签从 `当前会话（session-）` 改为 `当前会话（<uuid 前 8 位>）`；
- 全套 **1023/1023**。

## [1.13.4] — 2026-12-14

**「收录本会话」加会话选择（像 dsh-context 一样选会话）。**

- 卡片新增「选择会话」下拉：列出 DSH 存储里的会话（工作区 · 更新时间 · id 前 8 位），默认当前会话，可选其它会话收录；
- 新接口 GET /api/hippocampus/ingest-sessions → listSessions() 扫描 sessions 目录（裸 uuid 或 session-<uuid> 目录都识别）；
- 修复 session-not-found：DSH 0.3 的会话目录名有的不带 session- 前缀，旧匹配只认 session-<uuid>，现在三种写法都接受；
- 面板仍只保留 Dream 一个勾选：raw / 标签 / 日记 / 月记自动一起上；
- 测试：全套 **1023/1023**。

## [1.13.3] — 2026-12-14

**「收录本会话」去掉多余勾选 + 全量精准收录。**

- 面板只保留一个勾选：**Dream 蒸馏（消耗 token）**；raw / 标签 / 日记 / 月记 这些不花 token 的层默认一起收录；
- 收录上限从 120 回合提到 **3000 回合**，单条正文截断从 4000 字提到 **24000 字**——
  之前只收进了 0fbccdef 会话 308 回合里的前 120 回合，现在会全量收录；
- 审计确认：记忆日志里只有 `session:0fbccdef` 一个会话的收录内容（120 条 episode）
  外加 2 条由它 Dream 蒸馏出的 status:dream 摘要，没有混入其它会话；
- 测试：全套 **1023/1023**。

## [1.13.2] — 2026-12-13

**修复「收录本会话」返回 `session-not-found`。**

- 面板传的会话 id 可能带 `session-` 前缀，而存储目录也以 `session-` 开头；
  旧逻辑再拼一次，变成 `session-session-…`，永远找不到；
- `findSessionDir` 现在同时接受裸 uuid 与存储名；标签里的 session 前缀也会剥掉；
- 已用真实会话目录验证：带前缀/不带前缀都返回 2 条正文，单测覆盖两种形式；全套 **1023/1023**。

## [1.13.1] — 2026-12-13

**修复面板 `React is not defined`（SessionIngestCard 作用域）。**

- v1.13.0 把「收录本会话」组件追加到了 client 模块末尾（工厂函数外），它引用的 `React`
  不在作用域里，导致整个海马体面板渲染失败；
- 组件移回工厂作用域内（与 MemoryPanel 同级），功能不变；
- 测试：hook-order 两条 + 全套 **1023/1023**。

## [1.13.0] — 2026-12-13

**首次使用「收录本会话」：勾选层位，一键把已有会话写进记忆。**

- 面板总览新增卡片：raw 原文 / 标签（L1）/ 日记（L1.5）/ 月记 / Dream 蒸馏，多选后点「开始收录」；
- 新接口 `POST /api/hippocampus/ingest-session`，新模块 `src/sessionIngest.js`：
  - 读取该会话的 `session.v4.jsonl.zstd`，只收真实用户与助手正文（注入目录、system-reminder、工具噪声剔除）；
  - `raw` → 逐回合补录到 raw 分片；`tags` → 逐条 remember 成 L1 episode；
  - `diary` / `monthly` / `dream` → 触发一次维护（标签树 / 月记 / Dream）；
- 结果回显：收录回合数、标签条数、raw 条数；单条失败不中断整次收录；
- 解决“第一次用的人没有历史画像、又不知道调哪些工具”的冷启动问题；
- 测试：`v11075` 四条（正文过滤 / zstd 会话读取 / 写入三层 / UI+路由接线）；全套 **1023/1023**。

## [1.12.8] — 2026-12-13

**适配 DSH 0.3.0-rc.1：不再直接访问 `ctx.root`。**

- DSH 0.3 的 Cordis 收紧了 inject 契约：`include:hippocampus` 加载时报
  `cannot get property "root" without inject`，插件整行 failed，`memory_admin` 等工具随之消失；
- 修改：HostBridge 的事件总线与 capture 订阅都改用插件自身的 `ctx`（`session/event` 会正常冒泡），
  与 0.3 下 whale-widget、batch-tool-calls 等插件的写法一致；
- 验证：宿主 reload 后 `include:hippocampus` 回到 **active**，`memory_admin action=health`
  返回 `ok:true`（events 898、activeTags 123、spec 2）；
- 测试：全套 **1019/1019**。

## [1.12.7] — 2026-12-11

**附件类型推断补齐：音频、压缩包、mime-only 文件也要能按名/类召回。**

- `inferAttachmentKind(type, mime, name)`：显式类型 → mime 前缀/后缀 → 扩展名三级推断；
  - 图片（png/jpg/jpeg/gif/webp/bmp/svg/heic…）、视频（mp4/mov/webm/mkv/avi）、
    音频（mp3/wav/m4a/ogg/flac/aac/opus）、文档（pdf/doc/docx/xls/xlsx/ppt/pptx/odt/ods/odp/csv/txt/md/rtf/epub）、
    **压缩包（zip/7z/rar/gz/tgz/tar → archive）**；
  - mime 含 `word|excel|powerpoint|officedocument|opendocument` 一律归 document；
- episode 内容追加 `[类别:audio|archive|document|…]`，文件名没有扩展名也能被类型搜到；
- 压缩包只记文件标签（不是媒体，不带 `media_url`）；音视频/文档仍是媒体指针；
- 测试：`v11074` 增至四条；全套 **1019/1019**。

## [1.12.6] — 2026-12-11

**附件描述符进入 L1：按文件名/类型直接 `memory_recall`。**

- 捕获路径识别带 `[附件:…]` 的回合，为其生成小型 L1 episode（`src/attachments.js`）：
  - 标签：`attachment` + `file:<扩展名>`（无扩展名则 `attachment:<type>`）；
  - 有绝对路径/URL 的图片/视频/音频/文档同时带 `media{url,type}` 指针；
  - 内容只保留描述行 + `session/seq` 来源，不复制原回合正文；
- 效果：`memory_recall text="架构图.png"` / `"报告.docx"` / `"demo.mp4"` 可直接命中，不必 `deep_raw`；
- 纯函数、失败不影响捕获；raw 仍是唯一真相源；
- 测试：`v11074` 三条（描述符→episode、按文件名召回、接线）；全套 **1018/1018**。

## [1.12.5] — 2026-12-11

**附件适配（不止图片）：图片 / 文件 / Office / 音频 / 视频 / Agent 产出的交付物。**

- **捕获描述符，不存字节**：用户消息里的非文本块转成一行
  `[附件:image, image/png, name=架构图.png]`，随 turn 写入 raw；`data:` URL 与 base64 一律丢弃；
  纯附件消息（只有图/文件）也会产生可检索的一行；
- **Agent 产出的文件也算附件**：`deliverables/presented` 里的路径变成 `[附件:file, name=…, src=…]`，
  “我写的那份文档”能被 raw 检索到；
- **索引与召回**：`memory_remember(media_url, media_type)` 的指针进入索引事件，recall 命中的
  hit 新增 `media: { url, type }`（此前只写不读）；
- **折叠保护**：带附件的消息**永不折叠**——整条替换会丢掉媒体，改为跳过；
- 覆盖类型：image / file / video / audio / document / attachment / input_* / pdf；
  DSH 原生不渲染视频也没关系，描述符照样记录与检索；
- 测试：`v11073` 五条；全套 **1015/1015**。

## [1.12.4] — 2026-12-10

**修复：大窗口下折叠被“最小释放闸门”软锁（现场：上下文 69%、折叠像没生效）。**

- 现场证据（会话 68652b67 日志）：91 次 `hippocampus:smart-context-prune` 分批出现，
  每批 7 个节点、合计 2.7k–8k tokens，批间约 15 分钟；**一次都没有超过 2% × 1M = 20,972
  tokens 的门槛**——每批都被判“释放太少”，于是 park 15 分钟，循环到会话结束；
- 根因：闸门用“真实窗口的 2%”做下限，但单次请求最多折 `maxNodes`（默认 8）个节点，
  **物理上达不到这个下限**；请求侧与 idle 侧都受影响；
- 修法：
  1. `foldReleaseGuard` 增加 `capTokens`：下限取 `min(窗口 2%, 单次容量)`，容量按
     `maxNodes × 1k tokens` 估算（请求侧，上限 8k）；idle 侧按单节点 1k tokens；
  2. 软退避：一次释放 ≥ 下限的一半 → 只 park **2 分钟**（而不是 15 分钟）；
  3. `memory_admin status` 增加 `fold` 诊断（gate / lastSmartPrune / backoff / channel）；
- 测试：`v11072` 三条（不传容量时保持 2% 契约 / 容量下限 / 接线与退避）；全套 **1010/1010**。

## [1.12.3] — 2026-12-08

**P8.4 文件拆分：入口 facade + 独立模块，无构建步骤。**

- `index.js` 只剩入口 facade（`export * from './plugin.js'`），宿主导入路径不变；
- 插件主体移到 `plugin.js`（原 6.5k 行内容，相对路径不需要改）；
- 浏览器/配置投影 `uiConfig` 拆到 `host/uiConfig.js`（纯函数，无运行时、无 I/O）；
- **不加 esbuild**：宿主直接加载 ESM，打包只会多一个依赖与一个生成物、零运行时收益；
- 读取源码做静态断言的老测试改为读 `plugin.js`（实现所在处），`index.js` 只做转发；
- 测试：全套 **1007/1007**（含 facade 导出可达性、来源扫描）。

## [1.12.2] — 2026-12-08

**冷档 7z 手动导出（可选外部工具，绝不进在线归档路径）。**

- `memory_admin action=export_7z target=<path.7z> [verify=true]`：把冷档（`raw/` 分片与月度归档）
  打成 `.7z` 备份；
- 7z 参数沿用评审结论：`-m0=lzma2 -mx=9 -md=256m -mfb=273 -ms=on`；字典上限 512MB、默认 256MB；
- **只导出、不删源**；成功后默认 `7z t` 校验，坏卷直接删除半成品并报错；
- 7z 不存在时返回 `7z-not-found`（提示安装或设置 `sevenZipPath`），插件其余功能不受影响；
- 原因：7z 是“一次写、几乎不读、内存充足”的备份格式，不适合 `deep_raw` 的流式回读；
  因此它只做手动导出，不在线归档；
- 测试：`v11070` 五条（探测/参数/校验/失败清理/工具接线）；全套 **1007/1007**。

## [1.12.1] — 2026-12-08

**P13.2 RRF 多路融合（可选，默认仍为加权）。**

- `reciprocalRankFusion()`：文本 / 标签 / 新近 / 显著度四条路由各出排名，按
  `Σ weight/(k+rank)` 融合（k=60，权重 1/0.7/0.4/0.3）；pinned 固定加成；
- `retrieval.fusion: 'weighted' | 'rrf'`（默认 `weighted`，保持现有行为）；
  可经 `PATCH /config` 修改；
- **实测**（120 条真实 episode / 30 条查询）：weighted 与 rrf 的 recall@5 都是 **60%**
  ——本评测集以文本信号为主，RRF 的价值在“标签命中 + 新近”同时出现时改变排序次序；
- `policyHash` 现在**排除** `retrieval.fusion`/`rrfK`：排序实验不再触发索引重建；
- 测试：`v11069` 四条（融合排序/ pinned / 配置校验 / 融合下召回行为）；全套 **1002/1002**。

## [1.12.0] — 2026-12-08

**P14 分层冷档压缩 + P13 召回质量整版发布。**

### P14 · 分层冷档压缩（本版核心）

- `raw.compressionTiers`：按**月份年龄**选择归档引擎，升序、自动补 0 天档、时间可改：

  ```yaml
  raw:
    compressionTiers:
      - { minAgeDays: 0,   engine: gzip }
      - { minAgeDays: 120, engine: brotli }
      - { minAgeDays: 365, engine: zstd }
  ```

- 每月归档的引擎按其“月末距今”的天数选择；`raw.compressionEngine` 仅在没有档位时兜底；
- 归档状态记录 engine，旧格式历史归档照常可读；`zstd` 在 Node 22+ 可用，不可用自动回 gzip；
- 配置校验：非法引擎 / 重复档位 / 空数组直接 `CONFIG_INVALID`；`raw.compressionTiers` 可经
  `PATCH /config` 修改；
- 测试：`v11068` 三条（档位选择 / 月龄 / 配置校验）。

### P13 · 召回质量（1.11.23–1.11.29 汇总）

- **中文 2-gram + 邻接位置加权**：recall@5 从 6.7% → **60%**（120 条真实 episode / 30 条查询）；
- **诚实返回空**：`noMatch: true` + `notes: ['no-match']`，不再返回噪声；
- **可选字典分词接口**（默认关，用户自备词表，fail-open）；
- **句子窗口**：命中带 `charStart`/`charEnd`/`windowText`；
- **索引健康**：`memory_admin action=health`（`INDEX_STALE` / `INDEX_SPEC_MISMATCH` /
  `POSTINGS_TRUNCATED` / `INDEX_EMPTY`）；
- **图边模型**：`cooccur` / `temporal` 两类边，时间边最近 30 天、每标签 ≤3；
- 注入精简：`[Memory Hints]` 单行、标签上限 3、指针标签上限 2、标题 40 字。

全套测试 **998/998**。

## [1.11.29] — 2026-12-08

**P13.5 图边模型：共现 + 时间邻接（可区分、有上限）。**

- 边新增 `kind` 字段：
  - **`cooccur`**：同一事件的标签共现（强信号，权重按 salience 累计）；
  - **`temporal`**：**相邻两天**出现在不同事件里的标签对（“这两天在折腾同一类事”），
    权重 0.15/次、最多 0.45；
- 时间边只处理最近 30 天，且**每个标签最多保留 3 个时间邻居**（按次数排序），
  防止忙碌的一天把图撑爆；同一对标签已有共现边时**不重复计数**（共现优先）；
- `GRAPH_SCHEMA` 升到 2：旧缓存不会被误读，下次维护自动重建；
- 测试：`v11067` 三条（kind 区分 / 每标签上限 / 共现优先）；全套 **995/995**。

## [1.11.28] — 2026-12-08

**P13.3 句子窗口：命中指向原句，而不是整条记录。**

- 新模块 `src/sentences.js`：按句末标点（。！？；!?; 换行）切窗口，单句超长按 200 字硬切，
  无重叠、无缝隙，返回 `{ charStart, charEnd, text }`；
- recall 命中在 `lexical > 0` 时补三个字段：**`charStart` / `charEnd` / `windowText`**
  （命中分最高的句子）；无文本查询或未命中时字段不出现；
- 成本只发生在“已返回的命中”上（≤ topK 条），不影响候选扫描；
- 测试：`v11066` 两条（窗口切分覆盖性 + 命中偏移能 slice 回原句）；全套 **992/992**。

## [1.11.27] — 2026-12-08

**P13.4 索引健康：`INDEX_STALE` 可观测 + 检索 spec 版本。**

- 新模块 `src/health.js`：`inspectIndexHealth()` 检查
  1. **INDEX_MISSING**（无 generation）
  2. **INDEX_STALE**（日志 jsonl 的 mtime 比索引 manifest 新超过 60s；两侧都用文件系统时间，
     避免 FakeClock 与真实 mtime 混用造成误报）
  3. **INDEX_SPEC_MISMATCH**（索引 manifest 的 `retrievalSpec` ≠ 当前 `RETRIEVAL_SPEC`）
  4. **POSTINGS_TRUNCATED**（有 posting 被裁，带 dropped 计数）
  5. **INDEX_EMPTY**
- 索引 manifest 现在记录 `retrievalSpec`（当前 2：bigram + 邻接 + 诚实空）；
- `memory.checkIndexHealth()` 只读检查，不触发重建；`memory_admin action=health` 暴露同一份报告；
- 测试：`v11065` 三条（合成视图各故障码 + 活库健康 + 工具接线）；全套 **990/990**。

## [1.11.26] — 2026-12-08

**P13.M2：无匹配时诚实返回空，不再凑 5 条噪声。**

- text 查询只保留：词面命中（lexical>0）/ 标签命中（tagAffinity>1）/ pinned / monthly memo；
- 最佳词面分数 < 0.3 → `hits: []` + `noMatch: true` + `notes: ['no-match']`；
  旧的“minScore 过滤后回退到全部候选按 salience 排”对 text 查询不再生效；
- 无 text 的浏览式查询保留兜底（面板/接口仍能列出最近记录）；
- 月度备忘（如“上个月做了什么”）不受影响；
- 测试：`v11064` 两条；全套 **987/987**。

## [1.11.25] — 2026-12-08

**P13：位置加权（adjacency）+ 可选字典分词接口（字典由用户自备，默认关）。**

- `textMatchScore` 增加**相邻度奖励**：查询里相邻的 bigram 在文档里也相邻，才说明是连续短语；
  分开的 2 字片段不再因“在查询里挨着”而误加分；
- 新增 `src/segmenter.js`：**只提供接口**，不随包发字典。`retrieval.segmenter: 'off'|'dictionary'`
  + `retrieval.segmenterPath` 指向用户自备的词表（UTF-8 每行一词，`#` 注释）；最长匹配；
  文件缺失/不可读时**fail-open**（告警并回 bigram），加载失败绝不会让 recall 不可用；
- 分词生效时打分 = `max(bigram, 0.4·bigram + 0.6·word)`——字典只能帮忙，不能降低命中；
- 配置校验：非法枚举 / 空路径直接 `CONFIG_INVALID`；两个键加入可保存白名单；uiConfig 透出；
- 测试：`v11062`（位置加权/分词接口/fail-open）、`v11063`（配置与接线）；全套 **985/985**。

### 性能（本机实测）

- 纯 bigram 扫描 5000 条 × 400 字：约 **6ms/次**（词面前置只在召回时做一次）；
- 位置加权是常数级附加（每个 bigram 一次查表），无额外分配；
- 字典分词按最长匹配逐字符查表（上限 12 字），最坏约为 bigram 的 2–4 倍；默认关闭，开启才付费。

## [1.11.24] — 2026-12-08

**P13.M1：中文 2-gram 召回，实测 recall@5 从 6.7% → 60%。**

- `cjkGrams()`：连续汉字切成 2-gram；`textMatchScore()`：整串子串=1，否则 latin token 覆盖率
  （CJK token 不计入分母）+ 中文 bigram 覆盖率加权；
- **词面候选前置**：词面命中的事件先打分——按 salience 的扫描会早停，命中可能根本没被评估；
  degraded 模式不启用（保留“只扫最近块”契约），带 tag 过滤时只取标签匹配的事件；
- `lexicalBoost` 从 `0.6+0.4×lex` 改为 `0.3+0.7×lex`，完全命中显著高于同 salience 无命中；
- **基线实测**（120 条真实 episode / 30 条查询）：recall@5 **60%**
  （typo 8/10、reorder 4/8、mixed 3/6、omission 3/6），0 命中率仍为 0%（M2 才做“诚实返回空”）；
- 测试：`v11061.recall.ngram.test.js`（gram/打分语义）+ 基线测试改为断言 ≥50%；全套 **980/980**。

## [1.11.23] — 2026-12-08

**P13.0 基线落地 + 注入内容精简。**

### P13.0 基线（先量后改）

- 新增 `test/v120.p13-baseline.test.js`：120 条真实 episode + 30 条构造查询
  （typo 10 / reorder 8 / mixed 6 / omission 6），查询保证不是原文子串；
- **基线：0 命中率 0%，recall@5 = 6.7%（2/30）**——见 `docs/PLAN-P13-baseline.md`；
- 基线过程确认了四个根因：中文整句是一个 token；recall 永不返回空（minScore 过滤后回退到
  salience 排序噪声）；按 salience 扫描 + topK 上限会让靠后的词面匹配**根本没被打分**；
  词面信号太弱（单 token 命中只把 boost 从 0.6 抬到 0.61）。
- 目标（M1/M2 验收）：recall@5 ≥ 50%，严格路径不回退，无匹配时明确“无匹配”。

### 注入内容精简

| 项 | 之前 | 现在 |
|---|---|---|
| `[Memory Hints]` | 两行 + “系统检测到相关经验标签…”整套说明 | 单行：`相关经验：a、b（memory_recall 查看）` |
| 每次最多提示标签 | 5 | **3** |
| 指针行标签数 | 3 | **2** |
| index 模式标题保留字数 | 80 | **40** |
| full 模式正文保留字数 | 200 | **120** |

- 全套 **978/978**。

## [1.11.22] — 2026-12-07

**P8.3 tab 化：面板拆成 总览 / 图谱 / 记忆 三个 tab。**

面板此前是一条长列：存储环 → 7 张卡 → 归档明细 → 搜索 → 图谱 → 记忆列表 → 维护信息，
1080p 首屏看不到图谱，滚到底又丢了指标。

- 顶部新增 tab bar（总览/图谱/记忆）；
- 三块内容各包一个 `data-panel-tab` 容器，用 **display 切换**而不是卸载：
  hooks 顺序稳定、切 tab 不重新请求、滚动位置保留；
- 总览保留存储环 + 4 关键卡 + 详情折叠 + 归档明细；图谱 tab 放 TagSearch + KnowledgeGraph；
  记忆 tab 放记忆详情/勾选/转移；维护信息仍在底部常驻；
- 测试：`v11059` 两条（三 tab 结构 + 各段归属与顺序），全套 **976/976**。

## [1.11.21] — 2026-12-07

**P8.2 收口：graph 规模 / 原生窗口迁入 schema 表；重复控件删除。**

- `graphMaxNodes`、`graphMaxEdges`、`context.nativeTokenLimit` 改为 `SchemaNumberFields` 生成；
- 删掉 space 组里重复的 `graphMaxEdges` 控件（同一配置键只剩一个 owner，与 P8 方案第 ④ 条一致）；
- 测试：`v11058` 两条，全套 **974/974**。

### P8.2 收口账本

| 组 | 迁移 |
|---|---|
| context 阈值线（5） | ✅ v1.11.17 |
| retention L1.5（4） | ✅ v1.11.18 |
| L2.5（2） | ✅ v1.11.19 |
| Dream / L2（12） | ✅ v1.11.20 |
| graph / 原生窗口（3） | ✅ v1.11.21 |

仍未纳入 schema 表的是**非数值控件与特殊组件**（工具目录多选、迁移卡片、颜色选择、模式下拉等）——
它们需要各自的数据源，不属于"数值范围"这一层；后续要做的是把它们也收进 schema 的 `type` 表达。

## [1.11.20] — 2026-12-07

**修复"设置区整块空白" + P8.2 逐组迁移第三组（ingest：Dream / L2 合并）。**

现场（用户截图）：`L2.5 趋势隔离` 一节是空的，且"其他的也不可见"。根因不是 schema 缺 temp，
而是 `settingsBag` 没带 `configSchema` —— `SchemaNumberFields` 收到 undefined，过滤掉所有路径，
于是**所有 schema 驱动的控件一起消失**。

- `settingsBag` 补上 `configSchema`；
- `SchemaNumberFields` 在 schema 为空时**退化为按 UI 表全部渲染**（老宿主/请求失败也不再整块消失）；
- Dream 的 9 个数值（成组条数/每次组数/摘要与来源字数/每组条数/超时/熔断阈值/冷却/补偿小时）
  与 L2 合并的 3 个数值迁移到 `SchemaNumberFields`；`dream.llm.maxTokens` 保留手写
  （它有 `disabled` 依赖，暂不迁移）；
- 顺带增加一条**服务端投影一致性测试**：`buildConfigSchema(uiConfig(resolveConfig({})))` 必须保留
  temp/dream/l2 的类型——这类"投影丢组 → 控件消失"的问题在测试层直接变红；
- 测试：`v11057` 三条，全套 **972/972**。

## [1.11.19] — 2026-12-07

**P8.2 逐组迁移第二组：L2.5 隔离期 / 晋升窗口。**

- `temp.ttlDays`、`temp.promotionWindowDays` 从手写 Field 改为 `SchemaNumberFields` 生成
  （含单位后缀、范围与说明）；baseline（v11054）继续守住 diff 语义；
- 测试：`v11056`，全套 **969/969**。

### 迁移账本

| 组 | 状态 |
|---|---|
| context 五条阈值 | ✅ v1.11.17 |
| retention 的 L1.5 四旋钮 | ✅ v1.11.18 |
| L2.5 隔离期/晋升窗口 | ✅ v1.11.19 |
| ingest 的 Dream / L2 数值 | 待迁（8+ 项） |
| graph 边/节点、space 原生窗口 | 待迁 |

## [1.11.18] — 2026-12-07

**P8.2 收尾：baseline 安全网 + 逐组迁移第一组（retention 的 L1.5 四旋钮）。**

- **baseline 测试**（`v11054`）：用真实 `uiConfig(resolveConfig({}))` 构建草稿，断言
  ① 不改任何东西 → diff 为空；② 只改一个字段 → diff 恰好且仅含该键；
  ③ `buildPatch` 产出的每个键都在 `EDITABLE_CONFIG_KEYS` 里且通过 `validatePatch`。
  这是后续逐组迁移的安全网。
- `buildPatch` 提到 factory 作用域并导出（与保存路径同一个构建器，测试不再靠正则猜）；
- schema 元数据从 `alias` 泛化为 **`draft` 路径**（支持 `tagTree.midHalfLifeMultiplier` 这类嵌套草稿）；
- **retention 组**的四个 L1.5 旋钮（mid 半衰期/宽限期/剪枝批/衰减地板）从手写 Slider 改为
  `SchemaNumberFields` 生成；基线测试保证迁移前后 diff 语义不变；
- 测试：`v11055` + 现有结构测试同步，全套 **968/968**。

### 仍未迁移

- ingest（Dream / L2 / L2.5 的数值）、graph（边数/节点数）、space（原生窗口等）仍是手写控件；
  迁移时沿用同一模式：加 `SCHEMA_NUMBER_UI` 条目 → 换成 `SchemaNumberFields` → 跑 baseline。

## [1.11.17] — 2026-12-07

**P8.2 第三刀（第二步）：schema 驱动渲染试点 + 两个"隐形旋钮"归位。**

试点范围：context 的五条阈值/比例线。宿主 schema 决定"键存在 + 类型"，客户端只保留一张
`SCHEMA_NUMBER_UI`（label/hint/min/max/step/alias），控件由 `SchemaNumberFields` 生成：

| 路径 | 状态 |
|---|---|
| `context.threshold` | 由 schema 生成（替换手写 Field） |
| `context.smartPrune.onceFoldAt` | 由 schema 生成（替换手写 Field） |
| `context.smartPrune.threshold` | **新增可见** + 补进 buildPatch |
| `context.smartPrune.hardStopRatio` | **新增可见** + 补进 buildPatch |
| `context.autoRolloverThreshold` | 由 schema 生成（替换手写 Slider） |

顺带修掉真 bug：`smartPrune.threshold` / `hardStopRatio` 一直"进了 draft、没有控件、也没有进
buildPatch"——界面上看不见、保存也发不出去（阈值顺序那行显示的是它们，但用户改不了）。

- 本机配置：`autoRolloverThreshold` 已由用户手动改为 **0.85**（`/config` 已核对）；
- 测试：`v11053.settings.schema-render.test.js` 三条 + 两条旧结构测试放宽（允许 alias 绑定），
  全套 **964/964**。

### 仍未做

- `draftFromConfig` / `buildPatch` 的其余字段仍手写；下一步把更多组迁到 schema 表并最终删掉
  alias 映射（预计 P8.2 收尾时完成）。

## [1.11.16] — 2026-12-07

**P8.2 第三刀（第一步）：diff 保存 —— 只发用户真正改过的键。**

旧行为：保存 = 94 行 patch 全量 POST。没动过的键也被重新断言，因此“前端默认值写错 /
老客户端”就能覆盖用户没碰过的配置（v1.10.36 抓到的 `raw.retentionDays` 90 vs 365 就是这类）。

- 把保存时的字面量重构成 `buildPatch(source)`，`save()` 变成
  `diffPatch(buildPatch(draft), buildPatch(savedDraft))`；
- 无改动时直接提示「没有需要保存的改动」，连空 patch 都不发；
- 与 v1.11.15 的 schema 闸门串联：先 diff，再按 schema 拦未知键，最后才 POST；
- 测试：`v11052.settings.diff-save.test.js` 两条（diff 语义 + 保存接线），并更新
  5 处仍按旧字面量断言的结构测试；全套 **961/961**。

### 仍未做（P8.2 第三刀第二步）

- 用 schema 驱动 `draftFromConfig` 与控件渲染（消除 217 行手写字段）；
  这一步会重写设置页主体，需单独一轮并先加“未改键值不变”的 baseline 测试。

## [1.11.15] — 2026-12-07

**P8.2 第二刀：设置页开始消费宿主 schema（保存前拦漂移）。**

- 新增 `useConfigSchema()`：GET `/config/schema`，模块级缓存 5 分钟；取不到时表单照旧可用（服务端仍是最终裁判）；
- 保存前用 `unknownPatchKeys(payloadPatch, schema)` 检查：客户端渲染、宿主不发布的键会被**本地拦下并点名**
  （“配置面漂移：宿主不认识 x；请刷新或重启 DSH”），不再换一个服务端 400；
- 设置页状态区新增「配置面：N 个可编辑键（来自宿主 schema）」，证明可编辑面来自宿主而非第二份手写清单；
- 测试：`v11051.settings.schema-consumption.test.js` 两条（闸门单测 + 接线断言），全套 **959/959**。

### 仍未做（P8.2 第三刀）

- 用 schema 驱动 `draftFromConfig` / `patch` 的生成（消除 217 行手写字段与 94 行全量 patch）；
- **diff 保存**（只发改动键），届时“全量覆盖把保留期砍到 90 天”这类风险才彻底消失。

## [1.11.14] — 2026-12-07

**面板滚动真正修好 + P8.2 第一刀：服务端把可编辑配置面变成数据。**

### 滚动（用户实测仍滚不动）

宿主给 `main` 槽位的容器没有可靠的高度链：`height:100% + overflow:auto` 解析成"没有高度"，
于是内容被祖先裁掉、滚动条永远不出现。改成**测量视口**：宿主挂载后
`node.style.height = innerHeight - top - 12`，并在 `resize` 时重算；`overflowY:auto` 这才有盒子可滚。

### P8.2 第一刀

新增 `GET /api/hippocampus/config/schema`：把 `EDITABLE_CONFIG_KEYS` 导出成
`[{ path, type, group, editable }]`（type/group 从解析后的配置推断）。
前端 API 表同步加入 `configSchema`（v153 的“前后端路由必须逐条一致”测试守着）。
下一刀再让设置页用它驱动渲染与 diff 保存，把“同一配置键写 6 遍”彻底收掉。

- 测试：`v11050.config.schema.test.js` 三条（键集合、类型/分组、路由接线），
  并同步 4 处“13 条路由”的旧断言；全套 **957/957**。

## [1.11.12] — 2026-12-07

**P8.3 IA 第一刀：面板首屏只留 4 张关键卡，其余 3 张进「详情」。**

现场：面板首屏是 7 张 StatCard，1080p 下首屏看不到图谱与标签树。按 P8 方案第 ④ 条：

- 常驻：总记忆数 / 活跃标签 / 累计节省 Token / 图谱；
- 收进「显示详情」：标签树（含索引截断提示）/ raw 索引覆盖 / raw 冷归档；
- 折叠状态只影响渲染，不改任何数据与请求；
- 测试：`v11049` 新增 IA 断言，全套 **954/954**。

## [1.11.11] — 2026-12-07

**去掉侧栏底部「记忆」按钮与抽屉（按用户要求）；修掉设置页白屏的真正根因。**

现场（用户截图圈出）：侧栏底部多了一个「记忆」按钮，用户不要；设置页仍白屏，错误边界抓到
`ReferenceError: foldOrder is not defined`（`SettingsIngestGroup`）。

- **入口收口**：删除 `sidebar.footer.action` 启动器、`shell.overlay` 抽屉、`MemoryOverlay` 及其
  store；同时删掉「主栏面板」开关与浏览器标志（没有抽屉可切）。侧栏图标 + `main` 面板是唯一入口/唯一表面；
- **白屏根因**：v1.10.38 把“阈值顺序”那一行放进了 `SettingsIngestGroup`，它把 `foldOrder` 当自由变量读，
  而 `settingsBag` 里从没带过它 → 设置页从 v1.10.38 起就打不开。修法：`foldOrder` 进 bag 并且
  `SettingsIngestGroup` 显式解构；
- 设置页仍包错误边界（下次异常显示文本而不是白屏）；
- 测试：`v11049` 增加“bag 必须携带 foldOrder / group 必须解构”的结构断言，座位测试回到 3 个，
  全套 **953/953**。

## [1.11.10] — 2026-12-07

**修掉设置页空白：`mainPanelEnabled` 被放进了错误的组件。**

现场：设置 → 海马体记忆 右侧全白；错误边界抓到
`ReferenceError: mainPanelEnabled is not defined`。

- 根因：v1.11.9 插 `useState` 时锚定在字符串 `const [status, setStatus] = React.useState(null);`，
  但该字符串在文件里**第一次出现**位于 `SpaceSelector`，于是 hook 进错了组件，`MemorySettings`
  里引用了未定义变量；
- 修法：把 hook 移回 `MemorySettings`（以函数起点为界定位）；
- 防御：设置页 occupant 包上错误边界（`MemorySettingsHost`），再出现渲染异常时页面显示错误文本，
  而不是一块白屏；
- 测试：`v11049` 新增“hook 必须在 MemorySettings 内、且不在 SpaceSelector 内”的结构断言，
  全套 **953/953**。
- 附带发现：`workspace_control refresh(mode=plugins)` 会重载 Client 半边（无需重启 DSH），
  之前设置页 inactive 正是旧 bundle 未重载所致。

## [1.11.9] — 2026-12-07

**P8.3（第一刀）：抽屉常驻、主栏可选；修掉面板不可滚动。**

现场：P8.0 把抽屉删掉后，主栏面板**无法滚动**；用户要求改成"抽屉常驻、主栏可选（省一份渲染）"。

- **抽屉常驻**：`sidebar.footer.action`（记忆按钮）+ `shell.overlay`（抽屉）+ 设置页恢复为
  无条件注册；抽屉正文是独立的滚动容器（`flex:1 + minHeight:0 + overflowY:auto + overscrollBehavior:contain`），
  Esc/遮罩仍可关闭；
- **主栏可选**：`main` + `sidebar.panellist` 只在浏览器标志 `hippocampus:main-panel !== 'off'`
  时注册（默认开）；设置页新增「界面：主栏面板」开关，切换后刷新页面生效。
  两份渲染共用同一个 `MemoryPanel` 与同一条数据通道（P8.1 的共享 GET），代价是同一面板多一份 DOM；
- **修滚动**：主栏宿主改为 `height/maxHeight:100% + minHeight:0 + display:flex + overflowY:auto`，
  抽屉正文同样显式成为滚动视口（这两个位置正是"内容比容器高但滚不动"的断点）；
- 测试：`v11049`（抽屉/主栏开关/两个滚动容器/共享通道/设置开关）+ `clientSlot` 新增
  "flag off 只挂 3 个 seat" 用例，全套 **953/953**。

## [1.11.8] — 2026-12-07

**P8.0 + P8.1：一入口、一实例、一条数据流（第一刀）。**

现场（P8 方案复核）：6 个 seat、`MemoryPanel` 在 `main` 与 `shell.overlay` 各渲染一份、footer
兜底靠"渲染后自己 `return null`"隐藏、轮询散在 5–6 处、`useActivity` 的 cursor 进了依赖数组
（每批数据重启 1s 定时器）。

- **P8.0 入口/实例**：删除 footer 兜底、抽屉副本 `shell.overlay`、以及
  `markPanelSeat`/`usePanelSeat`/`memoryPanelStore` 三个补丁；侧栏图标 → `main` 面板是唯一路径。
  seat 从 5 个降到 **3 个**（main / sidebar.panellist / settings.section）。
- **P8.1 数据流**：`getJson` 拆成 `fetchJson` + 共享 GET 通道（同 URL 并发合并、750ms 结果缓存）；
  标签页隐藏时 stats 轮询暂停；activity 的 cursor 移入 `useRef`；config 轮询默认 3s → **15s**
  （设置页仍 15s；保存后靠 `config-changed` 立即刷新）。
- 行为变化：抽屉入口没了，面板固定在主栏；设置页右上角的「打开面板」改为「刷新状态」。
- 测试：`v11049.ui.p8-dataflow.test.js` 三条 + 更新 `clientSlot`/`v150`/`v1102`/`v11030`/`v11044`
  的 seat 与轮询断言，全套 **951/951**。

## [1.11.7] — 2026-12-07

**折叠归属改用 `lone`（海马体主折），并给“卸载后无兜底”上锁。**

现场：用户观察“只有 0.8 左右才压缩”。查清是 `ownership: auto` 在探测到宿主 compaction 时
把 `smartPrune` 让了出去（`ownership.js` 的 host-compaction 分支），所以配置里的
`threshold: 0.55 / onceFoldAt: 0.5` 从未生效，0.8 那次是宿主 `compaction-basic`。

选择 **B（海马体主折）**，但按用户的卸载安全要求做了两件事：

1. **宿主 compaction 保持启用**（不要关）：它是插件被市场禁用/删除后的唯一兜底，
   “关掉宿主压缩 + 卸载插件”才会出现上下文无限增长；
2. `lone` 的判定会探测宿主压缩：未启用时 reason 标成 **`lone(no-host-fallback)`**，
   状态行能直接看出“现在没有兜底”；设置页 hint 写明“选 lone 前请确认宿主 compaction 仍启用”。

- 本机 profile：`context.ownership: auto → lone`（需重启生效）；
- 测试：`v11048.ownership.lone-safety.test.js` 两条（reason 标记 + hint 文案），全套 **948/948**。

## [1.11.6] — 2026-12-07

**P9 完成：设置页字段级红字（错误挂在控件下面，不再只停在顶部横幅）。**

v1.10.44 只做到"滚动到字段 + 高亮 2.2 秒"，错误正文仍在顶部横幅，用户得来回对照。现在：

- 保存失败且服务端回了 `error.key` 时，在对应 `[data-setting-key]` 控件末尾插入
  `.mem-field-error` 红字（`status.fieldMessage`，不带错误码前缀）；
- 控件同时挂 `.mem-setting-invalid`（1px danger 描边，持续到下次 status 变化），
  与原有的 `.mem-setting-hit` 闪一下并存；
- 切换失败字段/保存成功时**先清掉上一轮红字**，不会把错误残留到别的字段；
- 测试：`v11047.settings.field-errors.test.js` 四条（挂载位置、残留清理、fieldMessage、
  danger token 与 caption 字号），全套 **946/946**。

## [1.11.5] — 2026-12-07

**P1 转正：交接默认改为 `relay`（本会话继续），不再默认提示“新建对话”。**

历史顾虑：v1.10.15 的宿主崩溃是第三方插件写了 `source.kind = 'plugin'` 的注入消息导致的，
所以 relay 当时只做成“显式开启”。现在查清并加了回归测试：

- relay 的骨架消息由 `buildNoticeMessage` 构造，`source.kind` **始终是 `user`**（不是 plugin），
  与那次崩溃的消息形状无关；
- `handoff.mode` 默认值从 `new-session` 改为 `relay`；`new-session` 仍可显式选择；
- 对折叠型长会话的意义：上下文一直被压在阈值以下，自动交接几乎不触发；relay 让手动
  `/memory handoff`（或真触发时的交接）**在当前会话内继续**，不必新开对话；
- 测试：`v11021` 五条（默认 relay、prompt 文案、骨架注入、source.kind 守卫、无标记拒绝），
  全套 **942/942**。

## [1.11.4] — 2026-12-07

**修掉 tagTree.hierarchy 的第二处断点：缓存层把字符串枚举丢了。**

现场：profile 已设 `tagTree.hierarchy: slash+colon`，`/api/hippocampus/config` 也返回
`slash+colon`，但每次 `maintain` 之后 tag-tree 仍是 **106 root / 0 mid**。

根因在 `TagTreeCache.config()`：它用一个只认数字的 picker 逐字段取值，`hierarchy` 是字符串，
被静默丢弃 → `rebuildTree()` 收到的永远是默认 `slash`。v1.10.42 只改了 rebuild 调用，
没改缓存层的归一化，等于开关只通了一半。

- `config()` 显式携带 `hierarchy`（只接受 `slash` / `slash+colon`，其余回落 `slash`）；
- `DEFAULTS` 补上 `hierarchy: 'slash'`；
- 测试：`v11046.tagtree.cache-config.test.js` 两条（枚举透传 + rebuild 接线），全套 **941/941**。
- 注意：这是**代码**改动，需要重启 DSH 后下一次 `maintain` 才会重建出 mid。

## [1.11.3] — 2026-12-06

**版本对齐：npm 上的 1.11.0–1.11.2 是“号大码旧”，1.11.3 才是当前代码。**

排查 `npm publish` 失败（`previously published version 1.11.2 is higher than the new version 1.10.45`）时发现：

- npm 上 `1.11.2` 的 `gitHead` 是 `ed62642`，即本仓库 **v1.10.15** 的提交；
- 把 1.11.2 的 tarball 与 `ed62642` 的树逐文件比对：**83 个文件完全一致，仅 `package.json` 的
  `version` 与 `index.js` 里的 `version` 常量不同**（1.10.15 → 1.11.2），没有任何未入库的代码改动；
- 结论：此前某次发布是从 v1.10.15 的代码直接改号发布的，属于版本号与代码不匹配。

本版本把当前 HEAD（v1.10.16–v1.10.45 的全部修复与文档）作为 **1.11.3** 发布，semver 高于 1.11.2，
`npm publish` 不再需要 `--tag`。代码内容等价于 1.10.45，只有版本号变化。

## [1.10.45] — 2026-12-06

**冷归档的“最近访问”判定改为时间窗：曾读一次不再永久阻止归档。**

现场排查 11 月为什么没归档：`raw-access.json` 每个日分片是 `{ count, lastAt }`，`count` 是**累计**
值；旧判定 `count > 0 || lastAt > recentCutoff` 意味着**任何被读过一次的日分片永远不归档**，
`coldAccessWindowDays` 因此形同虚设（11 月 17 个分片全部命中）。

- 新判定只看 recency：`lastAt` 落在 `coldAccessWindowDays` 内才阻止；只有旧数据缺 `lastAt`
  时才退回 `count > 0` 的保守行为；
- 测试：`v11045.archive.access-window.test.js` 三条（旧访问+count>0 可归档 / 窗口内访问阻止 /
  缺 lastAt 保守），全套 **939/939**。
- 说明：11 月最后一次访问约 7 天前 < `coldAccessWindowDays=90`，所以**按规则仍未到归档时机**；
  本次修的是“就算过期也永远归不了”的病，不是提前归档。

## [1.10.44] — 2026-12-06

**设置页 P2 收尾：错误能滚到字段、设置页轮询降频。**

- **字段定位**：每个控件从 label 里的「（key）」抽出配置键并挂 `data-setting-key`；
  保存失败且服务端回了 `error.key` 时，页面滚动到该控件并短暂高亮
  （`.mem-setting-hit`，2.2 秒后自动消失）。之前只有文案里的“（字段 xxx）”，长表单里仍要自己找。
- **降频**：`useConfig({ pollMs })` 参数化，设置页用 **15s**（面板仍 3s）；保存后依旧靠
  `config-changed` 事件立即刷新，不牺牲“改完马上看到”。
- 测试：`v11044.settings.p2.test.js` 四条（键提取、四个控件都挂属性、滚动+高亮接线、轮询参数），
  全套 **936/936**。

## [1.10.43] — 2026-12-06

**倒排索引的截断不再静默：面板卡片 + 状态行 + admin 状态都看得到。**

现场：`index.maxPostingsPerTag` 默认 500，越界指针按 salience 丢弃；维护统计里有
`postingsTruncated: 3 / postingsDropped: 868`，但面板、卡片、状态行**没有任何提示**——
检索“少了几条”时分不清“本来没有”和“被倒排丢了”。

- `panel.global.indexTruncated = { tags, dropped, cap }`（引擎产出，随 /stats 下发）；
- 面板「标签树」卡片在 `dropped > 0` 时追加
  “索引截断：N 条指针未入倒排（上限 M/标签）”；
- `memory_admin status` 文本多一行“索引截断：X 个标签共丢弃 Y 条指针”；
- 测试：`v11043.index.truncation.test.js` 两条（真实写到截断，断言面板计数与文案接线），
  并更新 `status.test.js` 的面板形状断言，全套 **932/932**。

## [1.10.42] — 2026-12-06

**标签树的 mid 层：不是 bug，是缺一条“冒号命名空间”的读法。**

现场：`tag-tree.json` 是 106 root / 0 mid / 0 leaf。`parseTagPath` 只按 `/` 拆层，
而现有标签几乎都是 `project:dsh`、`lesson` 这类扁平写法 → 全部成为受保护的扁平 root，
mid 永远不会出现。

- 新增 `tagTree.hierarchy`（`slash` 默认 / `slash+colon`）：`slash+colon` 时把
  `namespace:name` 读成两级（`project:dsh` → root `project` + mid `dsh`），mid 层才会长出来；
- 默认值 `slash` 保证现有树**逐字节不变**；切到 `slash+colon` 后下一次 `maintain` 重建生效；
- 设置页「标签树」组新增下拉；HTTP 可编辑；`parseTagPath(tag, {colon})` 纯函数带参数；
- 测试：`v11042.tagtree.hierarchy.test.js` 四条（两种模式分层、枚举校验、设置页接线），
  并更新两处 enumerating 断言，全套 **930/930**。

## [1.10.41] — 2026-12-06

**Dream 的“非 JSON 回复”只纠正一次，而不是立刻降级。**

现场：`state/dream.json` 的 `lastFallback` 是 `MEM_E_DREAM_LLM_FALLBACK · "dream LLM answer is not a JSON object"`；
117 次 Dream 里 19 次因此退回本地规则拼接（摘要质量不稳，也拖累 L3 的素材质量）。

- `_callLlm()` 在 **格式失败**（`DREAM_FALLBACK_CODE`）时追加一条更硬的系统提示重问一次：
  「上一次的回复不是合法 JSON。只输出一个 JSON 对象…」；
- 只重试一次；传输错误/超时/熔断路径保持原样（不重试、仍走 circuit breaker）；
- 第二次仍不是 JSON 才降级到本地合并，并照旧记 fallback；
- 测试：`v11041.dream.retry.test.js` 两条（首次 prose → 重试成功；两次 prose → 仍然降级且只试两次），
  全套 **926/926**。

## [1.10.40] — 2026-12-06

**L3 语义层终于有生产者：按已敲定的规则把 Dream 接进 L2.5 晋升链。**

现场审计：`semanticSummaries = 0`、`semantic/` 目录 0 文件。原因不是阈值配错，而是两条入口都没走到：
删除围栏从未触发（tombstones 1 条、无待删任务），而 **Dream 只产出 L2 合并记录，从不写 L3**
（`src/dream.js` 里没有任何 `semanticStore` 调用）——`ARCHITECTURE.zh.md` 里“Dream → L3”的箭头与实现不符。

按已定稿规则（L2.5 隔离层：到期时「最后窗口内被强化 且 `hitCount ≥ 2`」→ 晋升 L3；否则物理删除，无第三态）：

- `_distillGroup()` 的结果补上 `summary` 文本字段；
- `executeDream()` 把每个合并组作为**一次 L2.5 观测**写入 `tempStore`（`sourceEvents=组内事件`、
  `tags=[组标签]`、`ttlDays=config.temp.ttlDays`），绝不直接 upsert L3；晋升/淘汰仍由
  `tempSemantic.adjudicate()` 判定；
- 报告新增 `trendObservations`，可观测“这次 Dream 往隔离层送了几组”；
- 文档同步：主架构表 L3 的“写入时机”改为两条入口，`ARCHITECTURE.zh.md` 的 Dream 箭头改为先入 L2.5。
- 测试：`v11040.l3.promotion.test.js` 两条（Dream 组只进隔离层不写 L3；窗口内强化→晋升 / 单次→淘汰），
  全套 **924/924**。

## [1.10.39] — 2026-12-06

**设置页 P1/P2 收尾：危险区折叠 + 窄容器导轨 + 错误带字段名。**

- **「高级与危险」折叠区**（默认收起）：逃生舱（强制重置交接）从常调项里收进去；
  展开后仍是原来的按钮与说明，行为未变，只改披露面；
- **窄容器**：`≤480px` 时设置页导轨从 148px 竖条变成横向 chip 条（容器查询，复用阶段 2 的 `.mem-ui--box`）；
- **错误定位**：保存失败时如果服务端回了 `error.key`，横幅显示“（字段 xxx）”，不再只给一句 code；
- 测试：`v11039.settings.danger.test.js` 三条，全套 **922/922**。
- 另交付：`docs/ARCHITECTURE.md`（整篇架构，供宣传与接手）。

## [1.10.38] — 2026-12-06

**设置页 P1：跨字段阈值顺序校验（死参数终于拦在保存前）。**

引擎的真实约束：`smartPrune.threshold ≥ hardStopRatio` 时折叠门**永远打不开**——≥ 硬停被禁止折，
< 硬停又够不到阈值。这就是 2026-12-02 审阅里那条“默认配置下 threshold 是死参数”。

- 新增纯函数 `validateFoldOrdering()`（已导出）：一次折叠 ≤ 折叠阈值 < 硬停 ≤ 交接；
  `threshold ≥ hardStop` 是**错误**，`onceFoldAt > threshold` 与 `autoRollover < threshold` 是**警告**；
- 字段旁实时显示四条线的顺序：`✓ 阈值顺序：0.5 ≤ 0.55 < 0.85 ≤ 0.9`，错误时红字并显示原因；
- 错误会**拦保存**：`validateDraft()` 返回该错误，保存按钮同时 `disabled`；
- 测试：`v11038.settings.thresholds.test.js` 四条（含非数字降级），全套 **919/919**。

## [1.10.37] — 2026-12-06

**设置页 P0：搜索过滤 + “N 项未保存” + Ctrl+S + 离开提醒。**

- **搜索**：顶部搜索框（名称 / 配置键 / 说明 / 当前值），`Esc` 清空；组头命中整组显示，
  否则按键过滤控件，一个都不命中的组直接不渲染。纯逻辑 `settingMatches()` 已导出可单测。
- **dirty 追踪**：`savedDraft` 保存“上次加载/保存”的快照，`countDraftChanges()` 做叶级差异；
  顶部显示“N 项未保存 · Ctrl+S 保存”，旁边给「放弃改动」一键回到基线。
- **Ctrl+S** 保存；有未保存改动时 `beforeunload` 会拦截离开。
- 两个副作用用 ref 读“最新的 save/disabled”，声明在**任何条件 return 之前**——
  仓库里本来就有 `React #310` 的守卫测试，第一版放错了位置被它当场拦下。
- 测试：`v11037.settings.search.test.js` 四条（纯函数真实跑 + 接线静态断言），全套 **915/915**。

## [1.10.36] — 2026-12-06

**设置页配置审计：A 批新增的 5 个开关此前根本存不进宿主。**

审计方法：把 `save()` 实际发送的 71 个 patch key 与 `EDITABLE_CONFIG_KEYS` 逐一对照
（用 `validatePatch` 直接探针，而不是读代码猜）。结果：

| 键 | 之前 | 现在 |
|---|---|---|
| `context.compaction.mode` | `validatePatch` 直接拒绝（not editable） | 可编辑 + 设置页下拉（pointer/host/off） |
| `handoff.mode` | 同上 | 可编辑 + 下拉（new-session/relay，默认 new-session） |
| `context.liveCompact.toolResultChars` | 同上 | 可编辑 + 数字输入（0 = 只用 200k） |
| `context.liveCompact.protectTurns` | 同上 | 可编辑 + 数字输入（0–10） |
| `context.smartPrune.includeAssistant` | 同上 | 可编辑 + 开关 |

- 新增测试 `v11036.settings.audit.test.js`（4 条），其中一条是**防漂移**：
  `save()` 里出现的每个 patch key 必须在该清单里——以后加键忘登记会直接红。
- 同时遵守既有契约（测试 B5“表单不自造默认值”）：draft 只读 GET /config 送来的值。
- 全套 **911/911**。

## [1.10.35] — 2026-12-06

**UI 阶段 4：无障碍与降级（aria / reduced-motion / 空错态），四阶段收尾。**

- `prefers-reduced-motion` 从“只关按钮过渡”扩到**全部**动画与过渡
  （`animation-duration/transition-duration: 0.001ms`），图谱光晕脉冲、节点揭示动画一起关；
- 图谱画布 `role="img"` + `aria-label="知识图谱：N 个节点、M 条边"`（原来是无标注 `<svg>`）；
- 图谱加载/失败占位：`role=status`/`aria-live=polite`，失败时 `role=alert`/`assertive`；
- 标签 chip 是 toggle 按钮：补 `aria-pressed`；空态“暂无标签”补 `role=status`。
- 测试：`v11035.ui.a11y.test.js` 四条，全套 **907/907**。

## [1.10.34] — 2026-12-06

**UI 阶段 3：图谱光效颜色跟随主题 token（不再写死深色 hex）。**

- `GLOW_PRESETS` 三套（accent/vivid/warm）从 `#0a2f6b`、`#63e6a4`、`#ffb481` 这类写死值
  改为 `var(--mem-accent/ok/warn)` + `color-mix(in oklab, … , transparent)`；
  浅色主题下不再出现深蓝叠暖橙的脏色，也不需要为两套主题各抄一份。
- 解析路径不变：preset 值写入 `--hip-glow-*` 自定义属性，由 `GRAPH_STYLE` 的 CSS 规则消费
  （SVG attribute 不解析 `var()`，但这些不是 attribute）。
- 用户自定义 glow 色（`ui.graphGlowCustom`）仍走 hex 混合路径，行为不变。
- 测试：`v11034.ui.glow.test.js` 三条 + 更新 v174 的 preset 断言，全套 **903/903**。

## [1.10.33] — 2026-12-06

**指标区收紧：固定四列 + 更小间距 + 更矮的卡。**

现场（2026-12-06 截图）：`auto-fit 132px` 在大面板里排出 5 列，第 5 张被右栏裁掉；第二行只剩
2 张卡，右侧留一大块空白。

- `.mem-statgrid` 改为固定 `repeat(4, minmax(0, 1fr))`（窄容器仍两列），8 张卡正好两行排满；
- 卡间距 `--mem-5`(12) → `--mem-4`(8)，卡内边距 `12px 14px` → `10px 12px`；
- 内联网格兜底同步（宿主若挡 `<style>`，布局仍正确）。

## [1.10.32] — 2026-12-06

**统计区内联兜底：宿主挡掉注入的 `<style>` 时布局仍成立。**

现场：阶段 2 上线后，统计卡在页面里仍是单列——说明 `.mem-statgrid` 的网格样式没有生效
（注入样式在宿主页面里被挡或未挂载）。处理：保留类名，同时把 `display:grid`、
`grid-template-columns` 直接写成内联；`alignItems:'flex-start'` 让环卡不再被拉成整列高。

## [1.10.31] — 2026-12-06

**修复阶段 2 的现场回归：指标卡只剩一列（2026-12-06 截图）。**

阶段 2 把统计容器换成 `.mem-statgrid` 时，顺手删掉了它的 `flex: 1 1 320px`——但那不是卡片的
尺寸，是**这一列作为“环 + 统计”外层 flex 行的 flex 项**的基准。没有基准 → 列宽度收缩到内容
（约 205px）→ `auto-fit minmax(132px,1fr)` 只能排出一列，于是 8 张卡竖着排成一条，右侧大片空白。

- 统计容器恢复 `flex: 1 1 320px; minWidth: 0`（网格列数仍由 `.mem-statgrid` 决定）；
- 外层“环 + 统计”行加 `alignItems: 'flex-start'`，环卡不再被拉成整列高度；
- 测试补一条：网格容器必须保留自己的 flex 基准（防止再次被当成“卡片样式”删掉）。

## [1.10.30] — 2026-12-06

**UI 阶段 2：指标卡改自适应网格 + 窄容器断点（抽屉里不再挤成两列）。**

- 8 张指标卡原来 `flex: 1 1 120px`（抽屉 360px 下挤成两列且高度参差）；现在由
  `.mem-statgrid` 的 `grid-template-columns: repeat(auto-fit, minmax(132px, 1fr))` 决定列数，
  StatCard 不再自带 flex 基准。
- 断点用**容器查询**而不是 `@media`：宽度取决于宿主槽位。为此内容型 surface（主栏/抽屉/设置）
  用 `.mem-ui--box`（`display:block + container-type:inline-size`）包一层真实盒子；
  侧栏图标仍 `display:contents`，不改宿主布局。
- ≤480px：网格固定两列；`.`mem-hide-narrow` 隐藏长说明（先用于图谱那段 200 字操作说明）。
- 测试：`v11030.ui.grid.test.js` 四条 + 更新 v11028 的作用域断言，全套 **899/899**。

## [1.10.29] — 2026-12-06

**UI 阶段 1：数值收敛到 token，`labelStyle` 拆成四种语义。**

- 机械替换（一次性、可复查）：`fontSize` 69 处（8 档 → 5 档 token）、`borderRadius` 33 处
  （6 档 → 3 档 + pill）、`gap` 53 处（8 档 → 6 档）——client.js 里**已无内联数值字号/圆角/间距**。
- `labelStyle` 原来同时承担 field label / hint / 说明段落 / 标题副行，51 处引用里 32 处是
  `{...labelStyle, marginBottom: 0}` 这类覆盖。拆成 `captionStyle` / `hintStyle` /
  `bodyMutedStyle` / `titleSubStyle`，覆盖模式改成显式语义对象；剩下的 16 处保留自定义
  margin/display（调用点确有布局需求，测试要求它们必须带显式覆盖，不能裸复制）。
- 测试：`v11029.ui.scale.test.js` 四条（无内联数值 / token 真被使用 / 四个语义对象存在 /
  剩余引用必须带显式覆盖），全套 **895/895**。

## [1.10.28] — 2026-12-06

**UI 阶段 0：补一层 CSS —— 视觉 token + 按钮四态（来自 8d8bc7a6 的视觉方案）。**

背景：`ui/client.js` 里 8 档字号、6 档圆角、8 档间距、9 种手调灰，且 hover 0 处、
focus-visible 0 处——因为所有样式都是内联 `style`，而内联 style 无法表达
`:hover` / `:focus-visible` / `@container`。所以视觉优化的第一步是补 CSS 层，不是调颜色。

- 新增 `MEM_UI_CSS`（单个可检查的 `String.raw` 字符串）：尺寸阶、5 档字号、3 档圆角 + pill、
  `--mem-mono`、语义色（补 `--mem-raised/sunken/line/ok/warn/danger/focus`）。
- 按钮补齐四态：hover（边框 accent + sunken 背景）、active（下沉 0.5px）、
  focus-visible（2px 焦点环）、disabled（宿主样式不动）；`prefers-reduced-motion` 关闭过渡。
- 作用域：`memSurface()` 在**每个 surface 外**包一层 `.mem-ui`，且 `display: contents`，
  不改宿主布局；注入幂等（`style[data-mem-ui]` 去重）、失败不抛（factory 不许炸 Web boot）。
- 静态样张（先看效果再落地）：`docs/visual-tokens.html`。
- 测试：`v11028.ui.tokens.test.js` 三条（token/四态/作用域/幂等注入），全套 891/891。

## [1.10.27] — 2026-12-06

**借鉴 weave 的两条工程做法（只借工程，不借它的压缩架构）。**

### 1. `deep_raw` 支持批量查询与时间序

核对“谁先谁后”时，相关度排序是没用的。现在 `memory_recall(mode=deep_raw)` 接受：

- `queries: string[]` —— 一次调用问多个针，逐条扫描后按 turn 合并去重，**每个命中带
  `query` 字段**说明是哪条问出来的；
- `order: 'relevance' | 'chronological'` —— 时间升序（旧的在先）；
- **预算不乘**：`limit` 是整批的上限，按 `ceil(limit/queries.length)` 分摊，问五个问题
  不会花五倍 token（这条是我最在意的，否则“批量”就成了烧钱开关）。

### 2. 迁移的内容哈希基线

`verifyCopiedStore()` 原来比的是 `LogStore.recordCount` + **文件数/字节数**。
同大小换内容（截断后补零、等宽改写一行）它能原样通过。现在追加
`dirContentHash()`：按相对路径排序，对每个文件折叠 `path + size + sha256(body)` 成一个
sha256，**内容不一致即 MEM_E_MIGRATION_MISMATCH**；`.migration-complete` 里同时写入
`contentHash` 与 `targetContentHash`，事后可核对。

### Tests

`test/v2031.borrow.test.js`（4 例：批量 / 时间序 / 同大小换内容被抓 / 标记写双哈希）。
全套 **888/888**。

## [1.10.26] — 2026-12-06

**交接骨架里加一行「约束」，并把 dsh-compaction-weave 认成折叠者。**

### 1. 约束保留（借鉴 dsh-compaction-weave 的 A1，但只借确定性部分）

压缩后最贵的丢失不是“聊了什么”，而是“不能再做什么”：端口、profile 名、插件目录、
`禁止强推已发布的 tag`。新增 `src/context/constraints.js`：

- `extractConstraints()`：正则逐字提取 —— 禁令整句（中英）、`--flag`、绝对/仓库路径、
  端口；每条 ≤120 字、最多 6 条、去重，**不经过任何模型**；
- `composeHandoffSummary()`：约束行排在抬头之后（**第二行**）。1200 字上限截的是尾部，
  硬约束不许被截掉（K2 用溢出用例锁住）。

### 2. 认领 weave（这条是防御，不是功能）

`peerProbe` 原来只认 `dsh-context-fold` / `context-fold`。Weave 是专职压缩插件（README 明写
“严禁与其他压缩插件同时启用”），不认它 → 装了会让两个折叠者同时动 surface，正是我们刚
修过的那类事故。现已加入 `dsh-compaction-weave` / `compaction-weave`：`ownership=auto` 时
折叠让位给它，记忆与交接照旧。

### Tests

`test/v2030.constraints.test.js`（5 例：提取 / 空输入不发明 / 截断保住约束 / 真实骨架带约束 /
weave 认领）。全套 **884/884**。

## [1.10.25] — 2026-12-06

**折叠写坏了一个会话：替换件不许继承「压缩检查点」的 source。**

现场：DSH 打开会话 `0fbccdef…` 直接报

```
stored log is corrupt: SessionFormatError:
compaction checkpoint has no matching compaction/start
```

反编译宿主校验（`app.asar` → `compactionOwner`）后确认：带
`source.kind === 'compact-checkpoint'` 的 `user/message` **必须**落在一次尚未
`compaction/end` 的事务里。而这条会话的 seq 5813 是**我们的折叠指针**

```
[System: 此段包含1 轮关于 [未标注] 的细节，已折叠…]
```

它的 `data.source` 是 `{ kind: 'compact-checkpoint', compactionId: 6d9d2080… }` ——
从被替换的那条检查点消息（seq 5809）原样继承来的。折叠发生在 `compaction/end`（seq 5810）
之后，于是整条历史被拒绝加载。**这是插件把用户会话写坏的真实事故。**

- `replacementData()`：信封（role / id / 嵌套结构）照旧继承，但 `source` 若是
  `compact-checkpoint` 就换成中立的 `runtime-context`（`form: 'snapshot'`，一个
  `folded` section）。宿主接受这种 source 出现在 `user/message` 上（同文件 5819/5821）。
- 其他 source 一字不动（`{kind:'user'}` 等保持原样，避免又回到 v1.10.15 那条“没有
  producer-owned source”的坑）。

**数据修复**：会话 `0fbccdef…` 的 seq 5813 已就地改写为该中立 source，原始文件备份为
`session.v4.jsonl.zstd.bak-20261206`；行数（6794）、seq 编号、surface 操作全部保持不变，
只改了那一条事件的 `source`。随后扫描了本机全部会话：**没有第二例**。

### Tests

`test/v2029.fold.source.test.js` 两条：折叠检查点不得再发 `compact-checkpoint`、
普通 user 消息的 source 不受影响。全套 **879/879**。

## [1.10.24] — 2026-12-05

**A 批模块三的验证落地：最小释放 2% + 15 分钟退避（新增三条断言）。**

- `foldReleaseGuard({ savedTokens, window })`：阈值 = `round(窗口 × 0.02)`；
  `window` 缺失时**不否决**（`reason: 'no-window'`），旧宿主/测试替身不会被数字卡死。
- 折叠后按 `chars/4` 估算释放量；低于阈值 → `runtime.foldBackoff` 15 分钟，
  下一次请求记 `skipped: 'backoff'` —— 防止 fold storm（billion-context #2671）。
- 单次 pass 能释放多少受 `smartPrune.maxNodes` 限制；测试里用 `maxNodes: 40` 才能越过 2%。
- 测试：`v11024.module3.release.test.js` 三条，全套 877/877。
- **决定（未改行为）**：`handoff.mode` 保持默认 `new-session`（按你的要求先不开）。
  转正只需把 `src/config.js` 里默认值改成 `'relay'`，并跑 `v11021` 两条 prompt 断言；
  转正前的风险点：relay 的骨架注入走 `agent.inject`，与本次崩溃无关但尚未在真实长会话里连跑验证。

## [1.10.23] — 2026-12-05

**A 批模块二：`tool/result` 超过 8000 字符就折，不再等到 200k / 不再等压力。**

- `context.liveCompact.toolResultChars`（默认 **8000**，0 = 只用 `thresholdChars`）：
  pointer 通道下实际阈值 = `min(thresholdChars, toolResultChars)`；host/off 通道不变。
- `context.liveCompact.protectTurns`（默认 **2**）：最近 2 轮的工具输出**原样保留**，
  避免“模型刚执行完就看不到自己的工具输出”。`0` 表示连当前轮也折。
- “立刻”的准确语义：落在**下一个请求边界**。宿主在 turn 打开期间禁止写 surface
  （v1.10.12 R0），所以不能在本轮中途替换；但不再需要压力门槛，低压力下也会折。
- 测试：`v11023.module2.bigtool.test.js` 五条（默认值 / 旧结果折 / 新轮保护 / protectTurns=0 /
  低压力请求路径也折）；v164 的“健康请求不重写”固定为 5k 普通结果（8k 阈值以下的语义）。
  全套 **874/874**。
- 另：给 DSH 维护者的 host 级 issue 已写好：
  `_diag/report/issue-host-fatal-on-retired-source.md`（单条坏行不应让宿主 exit 1、
  写时准入应与读时一致、错误需带 seq/会话定位）。

## [1.10.22] — 2026-12-05

**A 批模块六：补齐原文要求的缺口断言（三条）。**

- **100 个长块折完后 prompt 不暴增**：100 × 4k 字符全部折成指针，剩余文本 < 原文 35%，
  指针总量 < 100×200 字符；100 条 `compaction/prune` 声明与替换一一对应。
- **安全红线永不被折**：带 `[Hippocampus Policy]` 的消息不进候选，也不会被 micro 聚合吞掉；
  断言“没有任何替换区间覆盖它”。
- **最近 N 轮身份不变**：`keepRecentTurns=3` 时最后三轮的 `id` 与折叠前逐一相等，
  且所有指针都以 `FOLD_MARKER` 开头（替换只重写它指名的那个节点）。
- 测试：`v11022.module6.assertions.test.js` 三条，全套 869/869。
- 现场补记（同日下午）：宿主 `compaction-basic` 在 0.8 完成一次完整的就地压缩
  （`compaction/start → summary → end`，turn 38），会话从 ~83% 降到 ~20%，**未发生交接、未换会话**；
  `batch-tool-calls` 的 `source.kind` 修复后不再崩溃。

## [1.10.21] — 2026-12-05

**A 批模块五（逻辑接力）落地，但默认关闭：relay 是显式开关，默认仍是 new-session。**

- 新增 `handoff.mode: relay | new-session`（默认 `new-session`）。
- `relay`：交接完成后**不换会话**——用代码拼装骨架（L1.5 摘要 eventId + 最近真实对话 + 当前任务），
  经 `agent.inject()`/`steer()` 送进下一轮；同时把 marker 的 `nextSessionRequired` 清掉，
  prompt 与通知都不再要求“新建对话”。不调 `startSession`、不改 `sessionId`、不物理清空。
- ⚠️ 默认关的原因：2026-12-05 20:47 / 20:49 两次宿主崩溃（写路径
  `format v4 message requires a producer-owned source kind`）与 relay 注入上线同一时间窗；
  33 条会话磁盘复验全部 `RESTORE OK`、无 `kind:"plugin"` 行，说明坏行只在运行期产生。
  在拿到那条注入消息的确切形状之前，relay 只做显式开启。
- 测试：`v11021.relay.test.js` 四条（默认 new-session、relay 注入骨架并清标记、两种 prompt
  文案、无 marker 时拒绝），全套 866/866。

## [1.10.20] — 2026-12-05

**A 批模块四的降维：交接骨架的“最近 N 轮”只收人说的话。**

现场（2026-12-05 这次真实交接）：`state/handoff.json` 的 `tailTurns` 是 git 提交回显和两段
`<system-reminder>`——因为 `skill-catalog` / `catalog` / 目录注入都以 `user` 角色进日志。
新会话按“最近几轮”接上下文时，接到的就是噪声。

- `captureSessionEvent` 现在只把两类写进 tailTurns：`source.kind === 'user'` 的 `user/message`，
  以及 `assistant/message`；catalog / runtime-context / 目录注入一律不进。
- 这正是 A 批模块四“代码级降维（Active Task + 最近 N 轮 + 活跃标签）”里“最近 N 轮”的正确性前提。
- 测试：`v11020.tailturns.test.js` 三条（真用户收、注入不收、assistant 收），全套 862/862。
- 方案原文与六模块对照已落盘：`_diag/report/abatch-plan-20261202.md` +
  `abatch-module5-logical-relay.md`（模块五按“逻辑接力”修订）。

## [1.10.19] — 2026-12-05

**模块五的两条路线做成开关：`context.compaction.mode` 三态（pointer / host / off）。**

- `pointer`（默认）：**自家折叠**，不依赖宿主后端。v1.10.18 起覆盖 user/tool/assistant（≈96%），
  也是 recall 能共享上下文的那条路。
- `host`（`acp` 为旧别名）：把就地压缩让给官方 `ctx.compaction` 后端（典型是
  `dsh-compaction-basic`，0.8 用摘要替换整段），我们只保留阈值之上的交接兜底。
- `host` 但**后端没挂载**时：记一条 warn，并**回落 pointer 折叠**（不出现“切换了却什么都不发生”）。
- `off`：完全不折。
- 观测：`runtime.lastCompactionChannel = { mode, hostBackend, fellBackToPointer }`。
- 测试：`v11019.compaction.channel.test.js` 四条（pointer 折、host 交棒不折、host 无后端回落、
  off 不折），全套 859/859。

## [1.10.18] — 2026-12-05

**`assistant/message` 也能折叠了（形状契约收窄，不是宿主新增能力）。**

v1.10.15 的结论是“assistant 的 replace 被宿主硬禁止”。逐字复核宿主类型契约后要订正：
`assertSourceEventReferences` 拒绝的是**携带 `sourceEventSeqs`** 的 assistant 替换
（“assistant/message … cannot carry sourceEventSeqs”），而
`SurfaceIntent<'assistant/message'>` 本身就把 `sourceEventSeqs` 声明为 `never`——
只改 content、不带引用列表的替换是合法形状。

- 新增 `context.smartPrune.includeAssistant`（默认 **false**）：开启后 assistant 轮次也参与
  折叠，替换时不写 `sourceEventSeqs`；`system/message` 仍然永久跳过（编码器校验那条线）。
- 折叠可覆盖的份额从“user + tool/result ≈ 59%”提升到“≈96%”（assistant 在长会话里通常
  占 35–40%），这是“把大部分上下文折掉”真正缺的那一块。
- 测试：`v11018.assistant.fold.test.js` 三条（默认关 / 开启后不带 sourceEventSeqs /
  user 折叠仍带引用列表），全套 855/855。

## [1.10.17] — 2026-12-05

**折叠与交接解耦：交接只由 `autoRolloverThreshold` 决定（默认 0.85，本机配 0.75）。**

现场（2026-12-05 20:04）：把交接阈值改成 0.75 之后，`state/handoff.json` 仍然在
`ratio 0.7044` 就写了标记，`reason: "once-fold"`——说明 0.75 从未生效。原因在
v1.9.5 的一个耦合：一次性折叠（`onceFoldAt`，默认 0.65）折完会**强制 EARLY 交接**
（`force: FORCE.EARLY` + `rolloverDue: true`），与阈值无关。

- 现在：一次性折叠只消费“折叠额度”，**不再触发交接**；交接仍由三条独立路径决定：
  `autoRolloverThreshold`（回合边界 offer）、≥ hardStop 的强制、fail-fast。
- 例：`onceFoldAt=0.65`、阈值 `0.75` 时，0.70 只会折叠一次、不写标记；
  越过 0.75 才交接。折叠额度仍是一次性的（不会反复缩小表面）。
- `runtime.lastOnceFoldHandoff` 在延后时记录
  `{ deferred: 'below-autoRolloverThreshold', threshold }`，面板/诊断可据此解释“为什么还没交接”。
- 测试：v195 新增一条“低于阈值只折不交”，全套 852/852。

## [1.10.16] — 2026-12-05

**折叠通道开关骨架（`context.compaction.mode`）：给“折多少”这件事一个显式的选择。**

背景（2026-12-05 实测）：当前会话 1.87M 字符里，折叠只覆盖 **1.3%**。原因不是"折得太频繁"，
而是结构上的三重上限——每次最多 8 个节点、单节点 ≥1200 字符、以及宿主**禁止 replace
`assistant/message`**（占 37.6%）。billion-context-dsh 能折掉大部分，是因为它走宿主的
`ctx.compaction` 后端通道（模型自写摘要替换一整段 seq 范围），不是逐节点 replace。

- 新增 `context.compaction.mode`：
  - `pointer`（默认）：逐节点 `surfaceOp: replace` + 指针，现状；
  - `off`：完全不折（记忆/交接不受影响）；
  - `acp`：**预留**——范围压缩 + 模型自写摘要的后端（billion-context 的那条路，能覆盖
    `assistant/message`、一次压 80%+）。配置层接受这个值，引擎**降级为 off 并 warn 一次**，
    绝不静默假装生效；后端落地后只需替换这一处判定。
- 折叠允许的类型不变：`user/message` + `tool/result`（宿主契约）；`system/message` 与
  `assistant/message` 继续跳过。
- 新增 config 测试 5 条：默认值、`off`、`acp`、未知值 fail-fast、非对象 fail-fast。

## [1.10.15] — 2026-12-04

**折叠不再写坏会话；交接标记按时间失效；「续接」按钮删除。**

现场（同一天，两条会话）：折叠把 `user/message` 的替换写成 `data:{message:{…}}`，而 v4 里
`user/message` 的 message 就是 `data` 本身 → 写路径放行、读路径整条会话被判 corrupt：
`format v4 message requires a producer-owned source kind`。修好形状后又暴露第二层：
折叠 `assistant/message` 的 replace 被宿主硬禁止，而 `compaction/prune` 声明已经先写，
声明永远 armed → 之后所有合法 replace（含宿主自己的 system prompt 改写）都撞
`token surface: … has no adjacent shadow price` → 历史加载失败。

- **`src/context/smartPrune.js`**
  - 新增 `replacementData(data, message, content)`：按事件**自身 envelope** 重建替换 ——
    `user/message` 摊平，`assistant/system/tool` 保留 `data.message`，只换 `content`；
  - 只折宿主真正允许 replace 的类型：`user/message` + `tool/result`；
    `assistant/message`（禁 replace）与 `system/message`（编码器校验）一律跳过；
  - micro 聚合锚定组内第一条真实 `user/message`，找不到锚点就不折。
- **`src/handoff/markerScope.js`**：新增 `markerMaySpeak({ marker, currentSessionId, now, staleMs })`。
  本会话的标记永远可说；**别的会话的标记只有 12 小时内才算数**，过期静默但保留文件。
  只比会话 id 的旧判据两个洞都补上了：重启后第一轮 id 未知（旧标记会开口）、
  合法新会话 id 天然不等（真该看到提示的反被挡）。
- **`index.js`**
  - `sanitizeTurn`：append 入口修正 `system/message` / `developer/message` 缺失或非法的
    `turn`（用本会话最近一次 `turn/start`），并写 crash-log（含原始栈）；
  - 持久化自愈：事件后 1.5s 补发 `session/flush` —— 宿主 `dsh-session-persistence-jsonl`
    一次批量失败会把 `drainPaused` 永久置真、此后不再落盘，这是唯一让宿主自己复位的口子；
  - prompt 组装期 4 条裸贡献（`persona` / `memory` / `memory:policy` / `memory:reflection`）
    补边界：失败只写 crash-log 并降级空文本，绝不带走宿主的一轮；
  - 诊断 trace 改为 `DSH_HIPPOCAMPUS_TRACE=1` 才写盘（发布版默认静默，2 MB 上限）。
- **`ui/client.js`**：删除侧边栏「续接」按钮（v1.9.15）。交接现在由冷启动注入做到无感
  （L1.5 摘要 + 前几轮原话），按钮只是第二条路径；`resumeWanted` 保留为纯函数供判定。
  侧边栏注册从 6 个槽位降到 5 个。

测试：**850/850**（新增 `v11015.smartprune.envelope.test.js`、`v11015.handoff.scope.test.js`，
并把 UI 槽位契约测试从 6 改到 5）。

## [1.10.14] — 2026-12-04

**边界取证 + 旧标记归属：插件不许把宿主的一轮带走。**

现场：一条会话在上下文到 50–60% 时开始吞输入 —— `turn/start` 落盘、`user/message`
没有、`turn/end` 也没有，界面永远转圈；**把本插件关掉就消失**。抛出点只可能在
prompt 组装 / `session/event` 监听 / `agent/request` 网关这三处，而宿主日志我们看不到。

这一版不猜是哪一处，先给三个入口都加边界：

- **`src/diagnostics.js`**（新）：`appendCrashLog(dataDir, where, error)` —— 有界（超过
  512 KB 轮转成 `.1`）、永不抛错、只记 `where/code/message/stack`，**不记正文**；
- **`index.js`**：`runtime.noteCrash()` + 三处边界 ——
  `systemPrompt/context:memory-state` 的 text 回调（组装失败降级为“没有记忆块”而不是
  让本轮消失）、`session/event` 的 capture 监听器（异常不再逃进宿主的 `session.append`）、
  `agent/request` 的 catch（连有意的 `MEM_E_CONTEXT_*` fail-fast 也先落盘再决定）；
- **`src/handoff/markerScope.js`**（新）：`markerBelongsToConversation()`；
  `promptState()` 不再把**写给别的会话**的交接标记渲染进本会话。现场正是这个形状：
  `state/handoff.json` 里躺着一张 12-02 写的标记（`sessionId = session-341231cd`、
  `nextSessionRequired = true`、`ratio 0.63`），而用户观察到的触发点正是 50–60%。

### Tests

`test/v2032.crash.boundary.test.js`（5 例）：取证日志的字段与“不记正文”、有界轮转、
坏目录下永不抛、标记归属为真/为假、以及“缺一侧 id 时放行（未知不等于定罪）”。
全套 **840/840**。

**复现指引**：若再次出现，先看 `<dataDir>/state/crash-log.jsonl` 最后一条的
`where` 与 `stack` —— 那就是抛出的入口与行号。

## [1.10.13] — 2026-12-04

**P1-E：迁移的三条“会删用户目录 / 会伪造完成 / 只校验一个数”。**

这是 2026-12-02 只读审计里刻意留到最后的一条 —— 它动的是回滚路径。审计时记下的三个事实，
今天逐条对过代码，全部仍然成立：

1. **`createdTarget` 无条件置真**：`ensureDir(target)` 之后立刻 `createdTarget = true`。
   一个“用户自己建好的空目录”因此也算本次创建，失败回滚时 `fs.promises.rm(target, …)`
   会把它删掉。而 `validateMigrationPaths()` 是**允许**空目录的（只拒绝非空），所以这不是
   理论问题。
2. **`cpSync` 整目录拷**：源里若带着 `.migration-complete`，目标在校验之前就“看起来已完成”；
   一次死在拷贝之后的迁移会留下半个仓库 + 一张完成证。
3. **校验只数 L1**：只比 `LogStore.status().recordCount`。丢掉 `index/`、`raw/`、`state/`、
   `semantic/` 而日志还在的副本会被判为完成，下次启动重建出一个没有索引、没有取证轨迹的仓库。

改法：

- **`copyFilter`**（导出）：`.migration-complete` / `.migration.lock` 永远不进目标；
  `migrateDataDir` 与 `MigrationRunner` 的默认拷贝都用它；
- **`dirFingerprint` + `verifyCopiedStore`**（导出）：两条独立比对 —— 日志条数（业务同款计数）
  + 整树文件/字节指纹（迁移产物排除）。丢失任何旁路目录现在都是
  `MEM_E_MIGRATION_MISMATCH`，并带上两侧的 files/bytes；
- **`created` 成为事实**：`migrateDataDir` 在创建前记录目标是否已存在，返回 `created` 并写进
  marker；`MigrationRunner.createdTarget` 只在“本次真的创建了目录”时为真 ——
  失败回滚不再碰用户的空目录（目标原本存在时保留 `.migration-target` 供人工清理）；
- marker 新增 `created` 与 `dirs: { files, bytes }`，`methodology` 写明现在的校验口径。

### Tests

`test/v2031.migration.hardening.test.js`（7 例）：拷贝过滤器、指纹不数完成证、
源完成证不被搬过去、旁路目录丢失触发 MISMATCH、**预先存在的空目录在失败后仍然存在**、
本次创建的目录在失败后被回滚、runner 对“丢旁路目录”的拷贝 fail-fast 且不留完成证。
全套 **835/835**。

## [1.10.12] — 2026-12-03

> 版本线重排（2026-12-03）：原先跳到 1.11.x 的两个发布回到 1.10 线 ——
> `1.11.0` → **1.10.10**（P1-C），`1.11.1` → **1.10.11**（折叠所有权）；
> 本次改动原号 1.11.2，现为 **1.10.12**。git tag 同步更名，历史提交不改写。

**阈值顺序是一条被检查的关系：交接点低于折叠点时，折叠永远轮不到。**

现场（2026-12-02 23:2x，session-341231cd）：profile 里

```yaml
context.autoRolloverThreshold: 0.60   # 交接
context.smartPrune.threshold: 0.80    # 折叠
context.smartPrune.onceFoldAt: 0.65   # 一次性折叠
```

三个值各自合法（`0 < v < 1`、`threshold < hardStop`），所以没有任何一条校验会响；
但会话到 60% 就被交接，折叠点 0.80 / 0.65 永远轮不到 —— 那条会话带着 55 万 token 的
未折叠 surface 走，随后死在交接前的请求准备里（`failed to project session … kind`）。

- `attachConfigMeta()` 现在调用 `thresholdOrderWarnings()`：`smartPrune.threshold` 或
  `smartPrune.onceFoldAt`（`> 0` 时）不小于 `autoRolloverThreshold` → 在 `config.warnings`
  里给一条警告，写明**具体数值**、**会话会死在百分之几**、以及该恢复成什么关系
  （默认 `0.85 > 0.80 > 0.65`）；
- **只警告、不抛错**：坏数值是既成事实，硬错误会让插件起不来（1.6.2 的 404 事故），
  设置页反而打不开；数值仍然原样保留（config.js 从不 clamp）；
- `smartPrune.enabled: false` 不提示（那是选择，不是装反）；`onceFoldAt: 0` 同理。

### 同日第二处：交接不得在"回合中途"写 surface（R0）

现场（2026-12-03 21:01:02，session-341231cd，精确到毫秒）：

```text
.559  turn/start 24
.659  context-fold 一次剪掉 6 块（含 seq 11 系统提示）
.677  海马体交接：注入可见通知
.679  海马体写 summary + 交接标记
      —— 之后该会话再没有事件；再之后每次投影都抛
         Cannot read properties of undefined (reading 'kind')
```

折叠在改 `surfaceOp`、交接在往同一个 surface 注入消息，两者挤进同一个请求组装窗口，
表面就再也折不回去（`turn` 永久悬空，历史加载失败）。同一个签名在 12-02 23:24 也出现过
（`context-fold/ledger.jsonl` 那次有 12 条 prune 记录）。

- `src/handoff/coordinator.js`：新增 `HANDOFF_STATUS.TURN_OPEN`，`evaluate()` 开头加 **R0** ——
  自动触发在"回合仍开着"时直接让位（不写 summary、不注入通知）；
  人工命令（`FORCE.MANUAL`）不受限，那不是自动决策；
- **R0 第一版是空转的**（同日 21:10:55 现场打脸）：守卫只读 `context.turnOpen`，而 index.js 的
  三个调用点各自拼 `context`（gate ratio + marker + agent），没人会记得带 turn。现在调用点没表态时
  R0 自己问 `probe()`，并保留"调用点显式给出时以它为准"；
- `index.js`：`captureListener` 按 `turn/start` / `turn/end` 维护 `runtime.turnOpen`；
  `probe()` 把 `turnOpen` 交给协调器；`turn/end` 时补一次
  `handoff.offer({ source: 'turn-boundary' })`，让被让位的那次交接在安静时刻重试。
- 兼容性：`context` 里没有 `turnOpen` 时行为与之前完全一致（以 probe 为准）。

### Tests

- `test/v2029.threshold.order.test.js`（8 例）：阈值顺序（现场复现、修正值静默、默认值静默、
  两个折叠点各自被指名、`onceFoldAt: 0`、`enabled: false`、永不抛 `MEM_E_CONFIG_*`）；
- `test/v2030.handoff.turn.guard.test.js`（6 例）：R0 让位、`offer()` 同样让位、回合结束后
  同一压力补上、人工命令不被让位、没有 `turnOpen` 时行为不变、缺 context 不抛错；
- 全套 **826/826**。

## [1.10.11] — 2026-12-02

**折叠所有权要有证据：给一个"不存在的对端"让位是错的。**

现场（22:5x，本会话）：`[Task State]` 写 `fold=off(peer:context-fold)`，而 loader 里那一行是

```json
{ "id": "include:context-fold", "name": "dsh-context-fold", "status": "absent" }
```

`absent` = 包没装上/没加载。`probeContextPeers()` 只看"这行存不存在、`disabled` 吗、
`mode` 是不是 `off`"，于是把**一个不存在的折叠者**当成了正在折的那一个：`ownership=auto`
永久让位。同一台机器上宿主 compaction 也是 `service-unavailable`，于是**既没折叠、也没锚点**，
会话一路长到 60% 只能靠交接——这正是现场看到的现象。

- `rowOf()` 也读 `status`（loader 行与 `options` 两处都认）；
- `absent` / `unsupported` / `missing` 的行**不再算折叠者**（`foldEnabled: false`），
  但仍在 `foreignFolders` 里带着 `status` 报告出来，便于诊断；
- 没有 `status` 字段的旧宿主保持原判（缺证据不等于没在折）。

### Tests

`test/v2028.batch4b.test.js`（4 例）。抽掉 `peerProbe` 的改动复跑：**2/4 红**；恢复后全绿。
全套 **812/812**。

> 生效前提：需要 reload 一次插件（本机运行的是 1.10.2）。急用的话可以先把
> `context.ownership` 改成 `lone`（海马体自己折，并报告冲突）。

## [1.10.10] — 2026-12-02

**P1-C：同名不同义收敛（只合并实现，不动已有数据）。**

| 名字 | 之前 | 现在 |
|---|---|---|
| `canonicalJson` | `util.js` 只排 key；`identity.js` 还规范化标量（NFKC、`1.50→1.5`、`-0→0`、NaN 拒绝、undefined 丢弃） | **一份**，住在 `util.js`；`identity.js` 本地导入并再导出（旧 import 路径继续可用） |
| `isPlainObject` | `config` / `dream` / `policy` 各写一遍 | **一份**，住在 `util.js` |
| `canonicalTag` | `buildIndex` 的（带别名+实体字典）与 `pureApi` 的（小写+空格转横线）同名不同义 | `pureApi` 那个改名 `tagKey`——它只是查表用的 key，不是 canonical |

**唯一会动的输入是浮点噪声**：`0.1+0.2` 之前在前者算 `0.30000000000000004`、后者算 `0.3`，
所以同一条内容可能有两个 hash。合并后统一走后者。`hashPolicy(resolvePolicy({}))` 仍是
`9767b691334aa9fb`（已落盘的 `policyHash` 没有移动，C2 锁住），`semanticStore` 的
`contentHash` 对任何真实值也不变。

### Tests

`test/v2027.batch4a.test.js`（4 例）：两份 `canonicalJson` 字节一致、已落盘 digest 不动、
`isPlainObject` 只剩一份、`canonicalTag` 只定义一次。全套 **808/808**。

## [1.10.9] — 2026-12-02

**P1-B：表单不再对默认值有自己的意见。**

审计写的是"配置有三份真相源（`DEFAULT_CONFIG`、`buildResolvedConfig`、前端
`draftFromConfig`），保存一次就把 `raw` 保留期写成 90 天"。**这一条我实测不可复现**：
`GET /config` 一直带着 `raw`，draft 读到的是 365/90，覆盖在默认路径上不会发生。

但病根是真的：`draftFromConfig` 里**硬编码了 36 个数字兜底**。它们今天不触发，只因为服务端
恰好把每个字段都发全了；一旦某个分组名改了、少发一个字段（1.9.27 的 `handoff` 就是先例），
表单就会拿"它自己认为的默认值"去覆盖 —— 而且是静默的。

- 36 个 `?? <数字>` 全部删除，改成直接读取（可选链，不发明默认值）；
- B5 契约反转：现在断言**draft 里不允许出现任何数字兜底**，并且 draft 读到的每一个
  `config.<path>` 都必须是 `GET /config` 真的带出来的（100 条路径，逐条校验）。

### Tests

`test/v2010.batch1.test.js` 的 B5 重写。抽掉客户端改动复跑：**5/5 里红 1**（就是 B5），
恢复后全绿。全套 **804/804**。

### 附带修掉一个会让别人也踩到的坑：行尾

提交前最后一次全量跑红了 `v156.graph`（"pan move takes priority over node drag"）。查下去
不是代码问题：本仓 `core.autocrlf=true`，而我前面几次 `git stash push/pop` 把工作区里
`ui/client.js` 等源码**写成了 CRLF**，而这条测试是拿 `source.includes('…\n…')` 直接断言
**源码字节**的。

- 新增 `.gitattributes`：`* text=auto eol=lf`，让"能不能通过自己的测试"不再取决于本地
  git 配置；
- 工作区 19 个被写成 CRLF 的文件统一回 LF。

顺带记一笔流程事故：那一次我**看到 `fail 1` 还是提交了**（`$LASTEXITCODE=1` 摆在眼前）。
已经改了习惯——提交前必须先看到 `ℹ fail 0` 那一行，这条也写进本轮记录里。

## [1.10.8] — 2026-12-02

**P1-D：宿主测量是证据，本地估算是猜测。**

审计写的是"`observeSessionTokens` 只有测试在调，生产里 `sessionUsage().tokens` 恒 0，
却被 8 处当 fallback 读"。我照字面先做了最直觉的修法——把 `guardRequest` 里宿主量出来的
大小喂回引擎——**结果造出一个棘轮**：

`nativeState` 取 `max(块表, 本地估算, 宿主)`，一旦本地估算等于"历史上最大的那一次"，
压缩之后宿主说 500k、估算还停在 900k，比值永远降不下来，交接在毫无理由的情况下反复
触发。A1a 用例当场变红，把它抓出来了（这就是为什么"看起来对"的修复也要跑全套）。

最终修法两条：

- **D1 宿主测量必须能压低本地估算**：`tokens = hostUsed ? max(块表, hostUsed) : max(块表, 估算)`。
  块表仍是地板（我们自己看得见的东西不能装作没有），但估算不再能覆盖一个真实的、变小了的
  测量。
- **D2 重放不累加**：`observeSessionTurn` 只看最近一次该会话的文本指纹
  （`长度|前 64|后 64`），相同即视为重放——`max(previous, estimate)` 而不是再累加一次。
  宿主刷新/恢复/重试都会重发同一轮，这正是"估算翻倍 → 提前交接"的来源。

### Tests

`test/v2026.batch3c.test.js`（2 例）。抽掉实现复跑：**2/2 红**；恢复后 2/2 绿。
全套 **804/804**。

## [1.10.7] — 2026-12-02

**P1-A 后半（A2）：85% 之后不再是"四条路互锁只剩报错"。**

那条链是：≥85% 折叠硬停 → `liveCompact` 被**同一把** `foldGate` 连坐 → handoff 被 +0.05
增量挡住 → 块表驱逐只在 `!rolloverEnabled` 时兜底 → 最后只剩 fail-fast 抛
`MEM_E_CONTEXT_EXCEEDED`。用户看到的是"它不回复了"。

- **A2-1 `liveCompact` 与 `foldGate` 解耦**：替换一条超长 `tool/result` 是**逐条改写**，
  不是水位折叠；硬停连坐它等于把最便宜的救命通道也关了。
- **A2-2 fail-fast 说清楚**：错误详情新增 `attempted`（`live-compact` / `handoff` / `fold`）
  与 `remedies`（`host-compaction` / `new-conversation` / `raise-model-window` /
  `trim-the-prompt`）——是可断言的数组，不是需要解析的散文。
- **A2-3 硬停变成开关**：`context.smartPrune.hardStopRatio`（默认 **0.85**，范围 0.5–0.99），
  已进 `EDITABLE_CONFIG_KEYS`，设置页可改。校验改成"`threshold` 必须 < **配置的**硬停"，
  所以把硬停抬到 0.95 时阈值 0.90 就合法了。

**风险说明（写给敢调它的人）**：抬高硬停 = 允许在接近窗口上限时折叠。折叠释放的是
**投影**不是真实窗口，所以它可能只是把报错推迟一次请求。想要的是"别在 85% 就完全停手"，
就调它；想要的是"绝不假释放"，就保持默认。

### Tests

`test/v2025.batch3b.test.js`（3 例）。同样做了**抽掉实现后必红**验证
（`git stash push index.js src/config.js src/webRoutes.js` → 3/3 红 → pop 恢复）。
全套 **802/802**。

## [1.10.6] — 2026-12-02

**P1-A（前半）：两处"进程级状态串到别的会话"的错。**

- **强制交接的进度按会话记，不再按进程。** `lastForcedRatio` 是进程级变量：会话 A 在 90%
  强制交接后，会话 B 从 88% 起步（同样已过硬停 0.85）会被 A 的进度挡住
  （`0.88 < 0.90 + 0.05`），要再涨 7 个点才会触发——而那 7 个点里它可能直接装不下。
  改为 `Map<sessionKey, ratio>`，有界（64）。**注意**：这条只是"该强制时能强制"，
  若 A 的 marker 还在，B 仍会被协调器以 `already-handled` 拒掉——那是**正确**行为
  （B 应该走 C 批的接力，而不是重新蒸馏一份）。
- **关掉折叠就不再在 65% 强制交接。** `onceFoldDue` 原本不看
  `context.smartPrune.enabled`：用户把折叠关了，"折一次然后交接"仍会跑。一次性交接的
  唯一目的是配合那次折叠，折叠没了它就没有意义。

### Tests

`test/v2024.batch3a.test.js`（2 例）。两条都做了**抽掉实现后必红**的验证
（`git stash push index.js` → 2/2 红 → pop 恢复）。全套 **799/799**。

## [1.10.5] — 2026-12-02

**P0-9：墓碑按"年龄"裁剪，默认永不裁剪——删除是承诺，不是缓存。**

`_trim()` 的注释写着"墓碑反正要活得比日志久"，实现却是**按数量**从最旧开始删（上限
200k，每桶 100k）。而 raw 分片保留 `raw.retentionDays`（365 天）且从不重写、冷归档更久——
一旦越过那个数量，早先删掉的内容就会从 `deep_raw` 里**复活**，而这正是墓碑存在的唯一理由。

- 数量裁剪**整体删除**，`MAX_TOMBSTONE_KEYS` 常量一并移除（无引用）；
- `_trim()` 改为年龄裁剪：`retentionDays` 默认 **0 = 永不裁剪**，只有显式给了窗口才按
  `stamp < now - retentionDays` 淘汰；
- 构造函数新增 `retentionDays` 选项，供将来接配置用；**本轮没有**加
  `raw.tombstoneRetentionDays` 配置键——半接的配置比不接更糟（会被静默忽略）。

### Tests

`test/v2023.batch2d.test.js`（4 例）：D1 年轻墓碑必存、D2 显式窗口下按年龄淘汰、
D3 100,001 条年轻墓碑不被数量挤掉、D4 默认下 1000 天前写的墓碑仍在。
全套 **797/797**。

## [1.10.4] — 2026-12-02

**批次 2 收尾（C9）：尾部半行自愈，且只自愈尾部。**

两条独立的隐患叠在一起，效果是"一次断电 = 整库拒绝启动"：

1. `_appendChunk` 忽略 `fs.writeSync` 的返回值——**短写不是异常**，满盘时记录被静默截断，
   而账本已经记下了它；
2. `parseRecord` 遇到坏行直接 `LOG_CORRUPT`，而 `Memory.open()` 的第一件事是全量
   `snapshot()`，所以崩溃留下的半行让整个 store 起不来，bootCheck 的重建也救不了。

修法（刻意收窄）：

- `writeSync` 返回值与 `Buffer.byteLength` 比对，短写抛 `MEM_E_IO`（带 expected/written）；
- 只有**最后一段的最后一行**可以被丢弃：丢弃前把字节备份成 `<segment>.corrupt-tail-<ts>`
  并打 warn，然后截断到上一个换行；
- 坏行后面还有数据 = 真损坏，**仍然**抛 `MEM_E_LOG_CORRUPT`（T2 锁住这条，不许被
  "自动修复"掩盖）；
- 完整但缺尾部换行的记录照常解析，不当作损坏。

### 流程说明

这一版我先写实现、后写用例（本批唯一一处违背 TDD 的地方）。为了不让"绿"变成假象，
用 `git stash` 单独抽掉 `logStore` 的改动复跑：**T1 立刻红、T2 仍绿**（T2 本来就是
"必须继续抛错"的守门用例），然后 pop 恢复。

### Tests

`test/v2022.batch2c.test.js`（2 例）；全套 **793/793**。

## [1.10.3] — 2026-12-02

**C5 收尾：摘要与删除整合这两个"带正文的出口"接上闸门。**

`filterSensitive()` 认的是**标签**，而 `semantic` / `tempSemantic` / 删除整合带的是**正文**，
所以它们从来没被它看见过。这一版补齐：

- **`payload.semantic` / `payload.tempSemantic`**：新增 `filterSensitiveText()`（按正文
  `detectSensitive` 判定），在 recall 组包时过滤；被拦下的条数记为
  `notes: sensitive-withheld-summary:N`。
- **删除整合（L3 摘要）**：这是唯一**永不删除**的记录，此前 `ensureForEvent` 拿到的是原始
  episode，于是凭据在 purge 之后仍以摘要形式活着（我实测：`api key is sk-…` 逐字进了摘要）。
  现在删前先 `redactSensitiveContent()`，`strict` 模式下给人工/摘要器的 `content` 同样脱敏。

### 一次自我纠错

S5 的第一版是**假绿**：`forget()` 读的是 `policy.delete.graceHours`（不是 config），默认 24h，
请求被 park 在队列里，删除流水线根本没跑、也没有摘要，断言自然通过。现改为
`Memory.open({ policy: resolvePolicy({ delete: { graceHours: 0 } }) })`，并先断言
`semanticStore.list().length > 0`——"流水线真的跑过"，否则这条用例什么也不证明。

### Tests

`test/v2021.batch2b.test.js`（5 例：recall / 面板 / hash 通道 / payload 整体 / L3 摘要）。
全套 **791/791**。

## [1.10.2] — 2026-12-02

**C5 第一刀：把敏感内容的三条出口拉到同一道闸门上。**

现场只有一个出口真的挂着 `filterSensitive`：`_recallLocal` 的 `hits`。其余各走各的，
其中最刺眼的是 **`deep_raw` 的 hash 通道**——它在一句敏感判断之前就 `return`，把原文直接
递回去；而 `ToolOutputSlimmer` 生成的恢复提示恰好把模型往这条路上引。

- **`restoreByHash(hash, { allowSensitive })`**：默认按 `detectSensitive` 丢弃并计数
  （`notes: sensitive-withheld:N`），只有显式 `allow_sensitive` 才交还原文；
  `deepRaw({hash})` 透传这个开关。**闸门放在 store 里**，任何调用方都继承。
- **面板 `/recent`**：同样的内容不能从侧栏漏出去；返回值新增 `withheld` 计数，
  列表不再"悄悄变短"。
- **recall**：本来就是对的，这一版补一条回归锁（命中不含敏感事件、计数如实报告、
  `allowSensitive` 仍然可用）。

未覆盖（下一版）：`payload.semantic` / `payload.tempSemantic`、删除管线的 L3 整合。

### Tests

`test/v2021.batch2b.test.js`（3 例）先红后绿；全套 **789/789**。

## [1.10.1] — 2026-12-02

**批次 2（前四条）：删除队列、附件指针、幂等账本、模板解析。**

### 1. `pending_delete` 会自我堵死（P0-8）

`request()` 的注释写着"幂等"，实现每次 `push`。重复 `forget` 于是排了两条同样的请求：
第一条 purge 成功后，第二条找不到 event 抛 `NOT_FOUND`，而促销循环外层只有一个
`try/catch` —— 整轮中止，失败项永不移除，此后**队列里所有到期删除都不再执行**。

- `request()` 真正幂等：同 `mode` + 同 id 集合直接返回已有条目；
- `maintain()` 的促销改为**逐条** try/catch：失败项记录进 `report.pendingDeletes.failed`
  并留在队列里等下一轮，健康项照常推进。

### 2. `media_url` 校验完就被丢掉（P0-3）

`validateMedia()` 返回 `{url,type}`，`buildEpisode()` 只持久化
`content/salience/tags/meta` —— 于是附件指针永久消失，而调用方看到 `appended`。

修法：指针落进 `meta.media`（`meta` 本来就持久化且是自由结构，无需 schema 迁移）。
没有选择"直接拒绝"：拒绝会让"帮我记一下这张图"彻底做不到，而内容是存在的，丢的只是指针。

### 3. 幂等账本的幽灵 event_id（P0-5）

`ledger.register()` 在 `append` **之前**（stage 期注册是必要的：并发相同写入不能都放行）。
一旦 append 失败，这个 payload 之后永远返回"已存在"的幽灵 id，直到重启。

修法：`IdentityLedger.release(key, eventId)` + `commitMany()` 的 append 失败路径逐个释放
（只释放自己注册的那个 event id，新注册者优先）。

### 4. 重建后的索引不解析模板（P0-7）

`dedupeTemplates()` 把重复长文本压成 `content: ''` + `contentRef`；磁盘加载路径会
`resolveTemplates`，而 `IndexManager._swap()` 直接把 build 结果挂上去 —— **跑过一次维护
之后**，这些事件召回正文变空串、词法分恒 0。现在在 `_swap` 里统一解析，所有生产者都覆盖。

### Tests

`test/v2020.batch2.test.js`（5 例）先红后绿；全套 **786/786**。

## [1.10.0] — 2026-12-02

**批次 1「止血」：两条 P0 + 两条不变量；schema 3 → 4。**

### 1. `config.semantic` 是"能读、能写、不能解析"的幽灵键（P0）

`DEFAULT_CONFIG.semantic`、`EDITABLE_CONFIG_KEYS` 的 `semantic.maxEntries|lruOnCap`、
README 都承诺了这个组，唯独 `CONFIG_KEYS` 里没有它。于是 `resolveConfig({semantic:{…}})`
抛 `MEM_E_CONFIG_UNKNOWN_KEY`，`strictStartup`（默认 true）下整个插件 404。
现在 `semantic` 是合法键；未知键仍然被拒（这次是扩白名单，不是关校验）。

### 2. 折叠阈值与折叠硬停撞在 0.85（P0）

`foldBlocked()` 在 `ratio >= FOLD_HARD_STOP_RATIO(0.85)` 拒绝折叠，而 `pruneAllowed`
要求 `ratio >= smartPrune.threshold`；阈值默认也是 **0.85** → 两个条件永不同时成立，
设置页那个"折叠阈值"旋钮是死的（只有 `onceFoldAt: 0.65` 的一次性通道真的会跑）。

- 默认阈值 **0.85 → 0.80**；
- 解析期校验 `threshold < FOLD_HARD_STOP_RATIO`（`MEM_E_CONFIG_OUT_OF_RANGE`，错误信息带
  可用区间）；常量从 `windowGuard` 导入，不再各自硬编码 0.85；
- **迁移不砸人**：schema 3 的旧 profile 若把阈值钉在 0.85，迁移时**截断到 0.80 并告警**，
  而不是让插件起不来——那个值是上一版自己推荐出去的。`CONFIG_SCHEMA_VERSION` 3 → 4。

### 3. 两条不变量（比修两个点更重要）

- **B4** `EDITABLE_CONFIG_KEYS` 里每个键都必须能被 `resolveConfig` 解析、并被
  `GET /config` 带回。这条断言会在下一次"加了白名单忘了 resolver"时直接红（它本来就能
  抓住这次的 `semantic`）。
- **B5** 前端每个数字兜底必须等于服务端默认值。顺带修正 `rawRetentionDays ?? 90`
  （服务端 365）与 `rawArchiveAfterDays ?? 7`（服务端 90）。

> 关于 B5 的诚实说明：这些兜底在默认路径上**不会**触发，因为 `GET /config` 一直带着
> `raw`（我实测 `retentionDays=365`）。所以"保存设置会把保留期改成 90 天"在 1.9.27 上
> **不可复现**——它是哑弹，不是已经发生的丢数据。修它属于拆弹。

### Tests

`test/v2010.batch1.test.js`（5 例）先红后绿；`status.test.js` 的 schema 版本断言改为读
`CONFIG_SCHEMA_VERSION` 常量。全套 **781/781**。

## [1.9.27] — 2026-12-02

**`/config` 少了一个分组，导致「保存一次设置 = 把交接预算重置为默认」。**

`uiConfig()`（`GET /api/hippocampus/config` 的投影）没有 `handoff`。后果是链式的：
表单拿不到 `handoff.*` → `draftFromConfig` 回落到默认值 → 用户按下保存（哪怕只改了别的一项）
→ 把 `0 / 1500 / 800 / 10000 / 15000` 写回 profile，覆盖用户真实配置。这是**静默写**，
比"保存无效"更糟：它悄无声息地改掉了别的值。

1.9.13 的「四方一致」测试只覆盖了 白名单 / 表单绑定 / 保存 patch / `resolveConfig`，
漏了第五方 —— GET 投影。这一版补上：

- **Fixed**：`uiConfig()` 增加 `handoff: config.handoff`（并导出该函数供测试直接断言）。
- **Tests**：`test/v1103.knobs.test.js` 的契约从四方扩到**五方** —— 每个旋钮还必须
  经过 `uiConfig(resolveConfig(...))` 往返；缺任何一方都会红。

## [1.9.26] — 2026-12-02

**版本载体修复：`/stats` 不再报旧版本号。**

`CAPABILITIES.version` 停在 `1.9.24`，而 1.9.25 的 `package.json` 已经是 `1.9.25`——于是
`/stats` 对一个**已经带 anchor 代码**的插件报了旧版本，排查"现在到底跑的是哪一版"时差点
被它带偏（现场：端口已换、anchor 配置项已存在，但 version 仍说 1.9.24）。

现在统一为 1.9.26，并新增 `A7` 把 `CAPABILITIES.version` 与 `package.json` 的 version 锁成
相等：今后任何一次版本 bump 漏改常量都会红。全套 **776/776**。

## [1.9.25] — 2026-12-02

**C 批：模块五 v2「逻辑接力」——消费即投递，锚点交给宿主 compaction。**

### 0. 现场：交接"完成"了，接力没送达

2026-12-02 13:13:09，`f23719e8` 在 61% 触发交接，写下 marker 与摘要事件 `ev_8b1ddf…`；
13:18:21 新会话 `341231cd` 首轮装配时，marker 被"新会话"判据消费（`consumedAt` 与那条
`user/message` **同期**），但那条 prompt 的 memory-state 段落里**没有任何 `[Cold-Start …]`**。
两条老路径互不等待：`observeSessionTokens` / `maintainHandoffMarker` 看到 session id 变了就
`clearHandoff`；`noteColdStart` 在会话事件里 arm，等 prompt 装配时匹配。先消费后 arm 就永久丢一次，
而且两边记下的 session id 不一定是同一个（现场留下 `unknown` 与 `session-8d8bc7a6` 两条永不匹配的 pending）。

### 1. 装配即投递（`runtime.adoptableHandoff`）

`coldStartText()` 不再只认 armed 的 pending：只要存在**别人的、还没投递过的** marker，这一轮
memory-state 就带上骨架——不依赖任何 arm 顺序。adopt 规则（缺一不可）：
有 `summaryEventId`；不是本会话自己写的（A 批的持久化规则）；本会话没收到过；
若是已消费的 marker，必须是**本会话消费的**且不超过 24 小时（`HANDOFF_DELIVERY_WINDOW_MS`）。
投递成功即落账：`state: "delivered"` + `deliveredAt`（新状态，`HANDOFF_STATES.DELIVERED`），
`consumedBy = 当前会话`。`/memory resume`（`armColdStartNow`）仍可显式重放一次。

### 2. 锚点：用宿主的 compaction，不自造（`context.anchor`）

定调：DSH 的会话是 append-only，插件**不许**物理重写 transcript；官方接缝是可选服务
`ctx.get('compaction')`——`compactNow()` 把一段 surface 折成**一个摘要节点**（旧区间只是
shadowed），sessionId 不变。所以插件只做策略层：

- `runtime.requestAnchor()`：`anchor.enabled` 默认 **false**；关=不动（`anchor-disabled`），
  服务缺失=`service-unavailable`（退回"新会话 + 投递"老路径），成功则记录
  `compactionId / summarySeq / shadowedRange / shadowedTokenCount`；
- 交接产出 live marker 时排队（`runtime.pendingAnchor`），在**下一个 `turn/end`** 执行——
  `compactNow` 的契约是"idle agent"，不能在流式回合里抢；
- 折完把骨架重新武装到**同一会话**（`source: "anchor-post-compaction"`），于是锚点之后紧接骨架；
- 宿主自己的 `ManualCompactionError` 代码（busy / cancelled / changed-span）原样记进
  `runtime.lastAnchor.reason`，`asMemoryError()` 不再把它压成 `MEM_E_IO`；
- 120 秒 `unref` 超时 + 外部 signal 取消，绝不挂住进程。
- `context.anchor.enabled` 进 `EDITABLE_CONFIG_KEYS`（设置页可开关）；`/stats` 新增 `anchor` 视图。

全程：不改 `sessionId`、不追加会话事件、不调 `startSession`、不重写 transcript。

### Tests

`test/v2002.cbatch.test.js`（7）+ `test/v2003.anchor.test.js`（7）先红后绿；全套 **775/775**。

## [1.9.24] — 2026-12-02

**B 批：折叠搬出请求路径——事件驱动 + 空闲收敛。**

### 事件驱动（模块二）

`session/event` 里遇到 `tool/result` 且单条字符数 ≥ `context.inlineFold.thresholdChars`
（默认 **8000**，`enabled` 默认 **false**）→ `setImmediate` 里用 `liveCompactSession`
把**那一条**原地换成带 id 的头尾+指针（`maxNodesPerRequest:1`）。不依赖整窗水位，也不必等
下一次请求；不改 sessionId、不碰最近 N 轮与系统前缀。

### 空闲折叠（模块三）

每来一条会话事件就起一个 **2 秒 debounce** 的定时器（`unref`）：若
`context.ownership` 允许、`lastPressure` 是 **5 分钟内**的读数、比例 ≥
`smartPrune.threshold`(0.85)、没有 `foldBusy`、不在 backoff 内 → `smartPruneSession`
折 1 个节点，**折完的读数才是下一次判据**（A 批已保证 request 路径重测；空闲通道按
同一规则收敛）。单次释放 < 窗口 2% 立即写入 15 分钟 backoff，防折叠风暴。

可观测：`runtime.lastInlineFold` / `runtime.lastIdleFold`（含 `skipped` 原因）。

### 开关

`context.inlineFold.*`、`features.enableAutoHandoff` 进 `EDITABLE_CONFIG_KEYS`，
可在设置页/POST 改动而不必改 profile。

### Tests

`test/v2001.bfold.test.js` 4 例（关=不折、开=只折超阈值 tool/result、空闲门禁四态、
收敛用重测读数）。全套 **761/761**。

## [1.9.23] — 2026-12-02

**A 批：交接生命周期、降维骨架、安全隔离、最小释放守卫、两个总开关。**

### 1. 交接标记不再被"压力回落"清掉（60% 锯齿的根因）

旧逻辑：交接后压力低于 `handoffClearRatio`(0.5) 就清 marker → 折叠把 60% 压到 50% 以下 →
marker 被消费 → 又涨回 60% → 再交接。**锯齿中心正好 60%**。现在 marker 只在**新会话**
或 **`/memory resume`** 时被消费（`maintainHandoffMarker` 同会话一律 `held:true`）。
marker 持久、但**公告不再说谎**：`runtime.handoffRelief()` 用 5 分钟内的新读数判断，
压力真的回落时 prompt 不再注入 `[交接标记]`，marker 本身保留给 UI 与「续接」。

### 2. 交接降维（骨架只由代码拼装）

- `context.statePointer.enabled` 默认 **false**：不再往 prompt 注入 `fold=off` 之类的状态行；
- `_distillHandoffTail` 拼装前用 `stripFoldPointers()` 剔除所有 `[System: 此段包含…]`
  指针——指针是账本，不是人说过的话；
- 骨架本来就是 100% 本地代码（`firstSentence`/`extractNames`/`extractTasks`），这一版把
  "不喂指针"补上，`requestBudgetMs` 默认已是 **1500ms**，超时降级写入 degraded marker。

### 3. 安全隔离与按需恢复

- **Constraint Pinning**：`smartPruneSession` 遇到含 `[Hippocampus Policy]` 的消息直接跳过，
  并打断微聚合 run（防止被 50 条微指针吞掉）；
- 新工具 `memory_decompress(eventId)` → `runtime.decompress()`：从索引取回折叠块原文，只读。

### 4. 最小释放守卫

`foldReleaseGuard()`：单次折叠释放 < 窗口 **2%** 视为无效，写入 15 分钟 backoff，
期间不再重写 surface（治折叠风暴 + 省 CPU）。

### 5. 开关收敛

- 不新增 `enableInPlaceCompaction`，复用 `context.ownership`（`off` = 完全不碰 Context）；
- 新增 `features.enableAutoHandoff`（默认 true，只拦自动路径：阈值/once-fold/hard-stop；
  手动、命令与 fail-fast 守卫不受影响）；
- 预置 `context.inlineFold { enabled:false, thresholdChars:8000 }`（B 批的事件驱动折叠用）。

### Tests

`test/v2000.govbatch.test.js` 7 例先红后绿；配套改：工具数 10→11（+decompress）、
状态行相关用例显式开启开关、标记生命周期用例改写为新契约。全套 **757/757**。

## [1.9.22] — 2026-12-02

**侧栏图标又变回按钮了：直接 `register` 在冷启动时会被丢掉。**

重启 DSH 之后（新进程、新端口），实时槽位树里 `sidebar.panellist` 的 8 个占用者中**没有**
`hippocampus-panel`，footer 的「记忆」按钮又出现了 —— 说明那对入口这次根本没注册上。

原因：1.9.17 把成对注册改成了**直接 `slots.register`**（当时的依据是 `main` 占用者显示
`active:false`，误判成 inject 包装回收了注册）。直接注册在 `apply()` 里立即执行，而声明这两个
座位的 factory 在冷启动时还没实例化 → 注册进了一个尚不存在的座位，被静默丢弃。而
`slots.inject(key, cb)` 的全部意义就是**等座位出现再回调**，dsh-context 与
dsh-plugin-tool-management 都是这么写的，它们的占用者长期 `active:true`。

- **Fixed**：`main` + `sidebar.panellist` 回到 `mount()`（inject 包装），删除 `mountDirect`。
  昨天那个 `active:false` 的真因是面板抛错（#310，已在 1.9.20 修复），不是 inject。
- **Tests**：`clientSlot`/`v150.ui` 的注入清单回到 6 条；`v1102.seats` 增加
  「不得存在 mountDirect 直注册路径」断言。全套 **750/750**。

## [1.9.21] — 2026-12-01

**宿主报了两个窗口，谁小听谁的（这次是 262,144 赢了 1,048,576）。**

一次真实的拒绝（我们的本地 fail-fast，不是 provider 收费后才报）：

```
request does not fit the model window: 449021 tokens (prompt 417021 + reserved 32000)
>= 262144 (window source: host)
```

而同一时刻 `/stats` 报的是 `nativeTokenLimit: 1048576`。同一个宿主，两套窗口：
`llm.resolveModelInfo().context.contextWindow` 说 1M，请求守卫按 256k 执行——**被执行的永远是
小的那个**。旧代码把先答的那个（resolveModelInfo）钉死，`tokenMeter.contextPressure().contextWindow`
只在"没人答"时当兜底，于是插件按 40% 算、永不交接，会话一路涨到 418k 才在门口炸掉。

- **Fixed**：`windowGuard.pickWindow()` 收集本次请求里所有窗口候选（model-info / token-meter），
  **取最小**；`resolveWindow` 只负责命名来源。两个 surfaces 再打架也不会乐观。
- **Observable**：`MEM_E_CONTEXT_EXCEEDED` 的 details 现在带 `windowCandidates`
  （每个数字 + 来源），下次现场直接能看出是谁在说 1M。
- **Tests**：新增 `test/v1921.window.test.js` 4 例（最小者胜、顺序无关、垃圾值忽略、全无则返回 null）。
  全套 **750/750**。

## [1.9.20] — 2026-12-01

**真正的根因：`useLayers` 在提前 return 之后才调用 → React #310 → 宿主卸载面板。**

1.9.19 的错误边界把真话打了出来：

```
Error: Minified React error #310
  at useLayers (client.js)
  at MemoryPanel (client.js)
```

#310 = "Rendered more hooks than during the previous render"。`useLayers` 原来写在
`if (state.state === 'migrating') return …` / `if (!ready) return …` **之后**：pending 渲染跑
N 个 hook，ready 渲染跑 N+2 个，React 直接抛错，宿主把抛错的占用者卸载 —— 于是中栏空白、
界面上一句话都没有。前面三版把它当成"座位/注册"问题，其实面板内容第一次进入 ready 就炸了。

- **Fixed**：`useLayers` 提到两个提前 return 之前，入参直接从 `payload` 取。
- **Kept**：`PanelErrorBoundary` 留在面板外——以后任何渲染抛错都会显示错误，而不是静默卸载。
- **Removed**：1.9.18/1.9.19 的诊断件（粉色孪生入口、粉色 banner、静态诊断页），它们完成使命了。
- **Tests**：新增 `test/v1920.hookorder.test.js`——扫描**每个组件**"提前 return 之后是否还有
  hook"，并锁死 `useLayers` 必须在 `migrating` return 之前。全套 **746/746**。

## [1.9.19] — 2026-12-01

**面板"闪一下就没"＝渲染抛错被宿主卸载；这一版把错误显示出来。**

用户实测把范围缩到很小：两颗图标都渲染（说明宿主确实调用我们的图标函数），点任意一颗都能
看到面板顶部的粉色 banner 闪一帧，然后面板消失。这不是座位问题，是**第一次/第二次渲染抛错后
宿主把占用者卸载**——所以中栏回到空白，且界面上一句话都没有。

- **Added — `PanelErrorBoundary`**：抛错时在面板位置画出错误名、消息与 stack 前 1200 字
  （class 组件惰性构造，测试替身没有 `React.Component` 时退化为直接渲染，bundle 不会加载失败）。
- **Changed — 诊断页变纯静态**：`hp-diag` 的 `main` 现在渲染只有一块粉色文字的
  `DiagnosticPanel`。它若留在屏幕上，说明宿主托管没问题、崩在 `MemoryPanel` 里；它若也消失，
  说明这个 shell 不接受插件托管的主面板，入口要改走右栏（`sidebar.right.pane.tab`）。

## [1.9.18] — 2026-12-01

**诊断版：图标为什么是空白方块，主面板为什么 `active:false`。**

- **Fixed — SVG 上的 `stroke` 不能写 `var(--dsh-*)`**：`stroke` 是 presentation
  attribute，不做 CSS 变量替换，`stroke="var(--dsh-text-primary, currentColor)"` 是**非法
  颜色** → 线条按默认 `none` 渲染 = 空白方块。现在改为 `style={{ stroke: … }}`（style 里
  `var()` 才会解析）。footer 按钮里的那颗图标同样是空白的，只是没人注意。
- **Diagnostic — 孪生入口 `hp-diag`**：同一套代码用另一个 id 再注册一对
  （`main` key + `sidebar.panellist` id），面板顶部加一条粉色 banner，图标换成粉色 `H`。
  用途：区分"是我们的注册有问题"还是"是这个 id/状态有问题"。确认后即删。

## [1.9.17] — 2026-12-01

**1.9.16 的两个实测错误：入口注册被 `inject` 回收了，图标里不能有 hook。**

装上 1.9.16 后从实时槽位树读到的现象：`sidebar.panellist` 里 `hippocampus-panel` 是
`active:true`（图标出现），但 `main` 里同一个 key 是 **`active:false`**（面板空白），并且
`markPanelSeat()` 从未执行（footer 的「记忆」没隐藏）。两条根因：

1. **不要把注册写在 `slots.inject()` 的回调里**：注入回调的**返回值被当作 inject 效果的
   cleanup**——而声明这两个座位的 factory 会重新实例化（点一下图标就会），于是注册在第一次
   重建时被 dispose，留下 `active:false` 的墓碑。dsh-market 的 `main` + `panellist` 也是
   **直接 register**，所以它的两个占用者一直 `active:true`。
   现在 `mountDirect()` 直接注册这对；`mount()`（inject 包装）只用于 footer/overlay/settings
   这些列表座位，那里 inject 正是"座位在才注册"的正确语义。
2. **槽位渲染函数可能是被直接调用的函数，不是 React 组件**：`MemoryPanelIcon` 原来用
   `React.useEffect` 做握手，直接调用时抛 "Invalid hook call" → 图标空白、`markPanelSeat()`
   永不触发。现在图标 **零 hook**：在函数体里 `markPanelSeat()`，并把通知
   `queueMicrotask` 延后一拍，避免在别人的 render 里 setState。

- 测试跟进：`strictSlots` 的替身允许直接注册并记录 scope（并断言"只有这对是直接注册"）；
  `v1102.seats` 的成对断言改认 `mountDirect`，降级断言新增"图标必须零 hook"。
  全套 **744/744**。

## [1.9.16] — 2026-12-01

**纠正一个错误诊断：`sidebar.panellist` 一直都在；缺的是「图标 + main 面板」这对，不是座位。**

1.9.12 的判断是「这个 DSH 没有 `sidebar.panellist` 座位，注册被接受但永远不渲染」，于是把入口
搬到 `sidebar.footer.action`。用 `cordis_inspect_query(client, Slots, listSubTree)` 复核：
那个座位**渲染着**，且有 8 个 active 占用者（dsh-market ×2、workspace-control ×4、
dsh-context、rice-guard）。真正的契约是：`sidebar.panellist` 的 **id 是面板图标**，它去
dispatch **同 id 的 `main` 面板**——dsh-market 就是这么成对注册的
（`main` key = `SIDEBAR_PANEL_ID` + `panellist` id = `SIDEBAR_PANEL_ID`），并且另带多个
备用座位，所以宿主一变它是「降级」，我们是「整块消失」。

- **Added — 成对入口**：`main` key `hippocampus-panel`（`MemoryPanelHost`，整页可滚动）+
  `sidebar.panellist` id `hippocampus-panel`（`MemoryPanelIcon`）。同一个常量
  `MEMORY_PANEL_ID` 喂两处，测试锁死「一个 id、两半都注册」。
- **Changed — 降级而不是消失**：图标真的渲染后（`MemoryPanelIcon` 的 mount effect 调
  `markPanelSeat()`）footer 的「记忆」入口自动隐藏；在那之前它一直在。所以「侧边栏又空了」
  这种事故最多降级成「入口挪到下方」，不会再无声消失。
- **Removed — 错误认知派生的无用断言与注释**：`v1102.seats` 里「死座位必须保持死亡」
  「不得 mount('main')」两条断言被删除（它们正是按错误结论写的）；客户端两处注释里
  「这个 DSH 没有 panellist 座位 / 左侧栏 host 不了列表」的表述改成真实契约描述。
- **Tests**：`v1102.seats` 重写为 5 条（座位白名单、成对不变量、组件存在、降级证明、浮层
  同 store）；`clientSlot`/`v150.ui` 的注册数 3 → 6，并按 id 逐条断言。全套 **744/744**。

## [1.9.15] — 2026-12-01

**交接之后「继续」变回一个人能按的按钮，而不是一个会自己换会话的定时器。**

1.5.6 的自动开新会话在 1.6.3 被整条删掉（它在对话中间触发，把人甩进一个空白第二会话）；
从那以后交接只做一件事：在 prompt 尾部写 `[交接标记]`，让模型提醒你去新建。这一版补回
「续接」这一半——**点击才发生**，不做轮询切换。

- **Host — 读模型**：`GET /api/hippocampus/handoff` 返回 `runtime.handoffResume()`
  （`active` / `state` / `nextSessionRequired` / `summaryEventId` / `agentPreset` /
  `resumeAvailable` / `coldStartWillInject` / `prompt`）。路由只有几百字节：侧边栏轮询它，
  `/stats` 那份面板负载太重，不该被一个 99% 时间关着的按钮拖着跑。
- **Host — 摘要只出现一次**：`coldStartWillInject` 为真时 `prompt` 恒为 `null`——
  冷启动本来就会把 `[Cold-Start Summary]` + 最近几轮原话注进新会话，草稿再塞一遍就是
  在全新上下文里重复计费。只有 `context.coldStartInjectSummary: false` 时才返回带摘要
  与前 3 轮原话的 `prompt`，保证按钮点开的新会话不是空白。
- **Client — 一颗按钮**：`sidebar.footer.action` 的「记忆」旁新增「续接」，仅当
  `resumeAvailable` 且（`active` 或 `nextSessionRequired`）且交接时刻在 72h 内才渲染
  （`resumeWanted()`，纯函数、有测试）。点击调用宿主自己的
  `uiWorkspace.startSession(undefined, { agentPreset, prompt? })`——和「+」按钮同一条路径。
  `/handoff` 每 20s 拉一次，页面关掉就自然停。
- **Locked**：客户端全文件只剩 **一处** `get('uiWorkspace')` 与 **一处** `startSession(`，
  都在按钮的点击路径上；`startAutoNewSession`、`autoNewSession*` 三个键依然不得回归。
  `test/v1915.resume.test.js` 6 例；全套 **743/743**（110 文件）。

## [1.9.14] — 2026-12-01

**标签栏不再是「另一份标签列表」：它就是面板那个标签视图的索引。**

1.9.13 的标签栏只是并列的计数列表，点一下只会高亮自己 —— 和插件里真正的标签视图
（`TagSearch` + `KnowledgeGraph`）没有任何关系，所以看起来「和原先不一样」。核查结论：

- `git log -S 'sidebar.panellist'`：这个座位自 1.0.0（2026-10-29）起就只挂 `MemoryIcon`，
  **从来没有过侧边标签列表**；
- 插件里真实存在的标签视图只有一处：面板里的 `TagSearch` + 知识图谱（`filterGraphByQuery`）。

- **Changed — 标签栏驱动同一个视图**：点击标签写 `tagFocusStore` 并 `announce('tag-focus')`，
  `MemoryPanel` 订阅后把自己的 `searchInput/searchQuery` 设成该标签 —— 图谱按标签过滤、
  检索行同步显示「检索：<tag>（命中 N 个标签）」。与 `spaceStore` 同一套模块 store + bus，
  不依赖两个组件在 React 树里的相对位置。
- **Tests**：UI 契约 38 例仍全绿（挂载座位、入口/浮层 store、`edit()` 绑定等）。

## [1.9.13] — 2026-12-01

**把过去四版的机器交给操作者：7 个旋钮真的可写，标签视图回到侧边。**

### 可写旋钮（这次是真的能改，而不是能看）

上一版只在设置页展示了状态；这一版把 1.9.8–1.9.11 的开关接上了写路径。四个环节必须同时成立，
否则就是「保存成功但什么都没发生」——这正是本批要消灭的失败模式：

| 环节 | 改动 |
|---|---|
| 校验 | `EDITABLE_CONFIG_KEYS` 新增 7 个键 |
| 解析 | `resolveConfig` 新增 `context.ownership` 与整个 `handoff` 组（`CONFIG_KEYS` + 嵌套组白名单） |
| 表单 | `draftFromConfig` 读取、`edit()` 浅拷贝 `handoff`、保存 patch 回写 |
| 运行 | `index.js` 读**已解析**的 `context.ownership`（resolved 优先于 raw），协调器策略读 `config.handoff` |

新增可写项：`context.ownership`（auto/lone/shared）、`context.smartPrune.enabled`、
`context.smartPrune.onceFoldAt`、`context.liveCompact.enabled`、`handoff.minIntervalMs`、
`handoff.requestBudgetMs`、`handoff.failFastBudgetMs`。设置页新增「折叠与交接（1.9.8–1.9.13）」
一组，每项都带一句人话解释；范围非法时仍然 fail-fast，不静默夹取。

### 标签视图（带开关）

左侧栏在本版 DSH 里没有可挂载的列表座位，所以标签栏放进记忆抽屉的左列：从 `/memories`（200 条）
聚合出前 40 个标签与计数，点击按标签收窄；「标签栏」按钮显隐，偏好存 `localStorage`。

- **Tests — `test/v1103.knobs.test.js`（4 例）**：三个方向的一致性（白名单 / 保存 patch / 表单绑定）
  逐一断言，外加 `resolveConfig` 往返、默认值等于改造前的常量、非法值 fail-fast、
  「resolved 优先于 raw」的读取顺序。`webRoutes.test.js` 的顶层键清单同步 `handoff`。

## [1.9.12] — 2026-12-01

**侧边栏为什么是空的：挂到了一个不存在的座位。**

面板一直挂在 `sidebar.panellist` 上。当前 DSH 的槽位树（client `Slots.listSubTree`
实测）里**没有这个座位**：槽位名是开放字符串，注册会被接受，但永远不渲染 —— 于是面板
入口彻底消失，而控制台只有一行不显眼的 register 报错。同一时期 `main` 那个 keyed 座位
也因为「没有侧边入口去 dispatch 它」而不可达。

- **Changed — 换到真实存在的座位**：`sidebar.footer.action`（设置旁边的一个动作）+ 
  `shell.overlay`（整帧浮层）。点击侧边栏「记忆」打开右侧抽屉，Esc 与遮罩都能关闭。
  两个座位是不同组件，共享状态用一个模块级 store（`memoryPanelStore`），不靠 prop 传递。
- **Changed — 设置页第一屏回答「现在是什么状态」**：新增只读状态卡 —— 引擎/事件数/活跃标签、
  上下文占用（已用+预留/窗口/百分比）、**交接状态**（已交接建议新建对话 / 已消费 / 无）、
  **折叠归属**（由海马体折叠 / 已让出(原因)）、**/memory 命令可用性**（不可用会红字说明会失效）。
  数据取自面板同一个 `/stats` 载荷，两个界面不可能给出不一致的答案。
- **Tests — `test/v1102.seats.test.js`（4 例）**：挂载点集合必须等于实测存在的座位白名单、
  死座位 `sidebar.panellist` 与不可达的 `main` 不得回归、每个挂载组件必须在包里定义、
  入口与浮层通过同一个 store 连通且 Esc 可关闭。

> 说明：设置页的**可写项**这一版没有扩张 —— 1.9.8–1.9.11 新增的 `context.ownership`、
> `handoff.*`、`smartPrune.onceFoldAt` 等旋钮仍只能改配置文件，因为写入路径要经过
> `src/webRoutes.js` 的白名单校验，属于下一批（需要同时改白名单 + draft + 表单 + 校验）。

## [1.9.11] — 2026-12-01

**按装好的 Agent 契约重做通知：一个 UserMessage、按状态选通道、把「抛错」和「被领取」拆开。**

1.9.10 的通知有三个缺陷，全部来自猜测而非证据：

1. `inject()` 传了字符串，失败后又退化成 `ContentBlock[]` —— 那是 LLM 层的形状，不是 Agent 层的；
2. `inject` 不唤醒 driver：**空闲的 driver 永远不领取**注入内容（要先 `followup`/`steer` 唤醒），
   而「注入了」被当成了「送达了」；
3. 两种完全不同的结局（调用抛错 / 调用成功但没人领取）被压成同一个 `channel: 'none'`。

装好的契约（`@deepseek-ai/dsh-agent/src/runtime-types.ts`）：

```
inject(message: UserMessage): void   // 单个 message 对象；不唤醒 driver
steer(message: UserMessage): void    // 空闲时启动一个 turn
followup(message: UserMessage): void // 排队成独立 turn 并唤醒
```

- **Added — `src/handoff/notice.js`**：`buildNoticeMessage()` 构造 Agent 唯一接受的形状
  （`{id, role:'user', content:[{type:'text',text}], source:{kind:'user'}}`，与
  `dsh-interaction-hub` 喂给 `followup()` 的完全一致）；`deliverNotice()` 按状态选通道 ——
  **running → inject**、**idle → steer（空闲 driver 才会真的启动一轮把它领走）**、
  状态未知 → inject（不凭猜测召一轮）。首选通道抛错才降级到另一个，并把
  `injectThrew` 与真实 error 单独报出来。
- **Added — `agent/inbox/claimed` 监听**（`hostBridge`）：被领取的消息**不会**再以
  `user/message` 出现，所以监听 `user/message` 永远看不到它。marker 的 `visibleNotice.payload`
  现在含 `injectThrew` / `error` / `claimed(null=尚未观测)` / `claimedAt` / `messageId`，
  领取事件到达后用 `memory.updateHandoffVisibleNotice()` 回来把 `claimed` 补成 `true`。
- **Tests — `test/v1101.notice.test.js`（9 例）**：消息形状、running/idle 通道选择、
  空闲但无 `steer` 时仍注入、抛错与降级、无方法不是抛错、marker 记录 + 补丁、
  `claimed` 端到端、没有通知的 marker 不会被补出字段。

> **证据边界**：`inject` 的签名与「空闲不唤醒」来自安装版本的源码文档注释，不是公开资料的转述；
> 真实宿主里第一次交接后看 `handoff.json.visibleNotice`：`injectThrew:false` + `claimed:true`
> 才算闭环，`claimed:null` 表示到写盘那一刻还没被领取（正常，下一次 step 边界才领取）。

## [1.9.10] — 2026-12-01

**交接不再无声：marker 写下契约，人真的会被告知，命令失效会喊出来。**

2026-12-01 那次事故被误判了四次（崩溃、死锁、网络、hub），因为交接是**不可见**的：唯一
可观测的现象是「它不回话了」。这一版把三件事变成持久事实。

- **Added — marker v2（`schema: 2`）**：新增 `nextSessionRequired`（成功交接才为 true，
  摘要失败的降级 marker 一律 false —— 没摘要就不能声称已交接）、`handoffEpoch`
  （`session:压力带`，与协调器去重同源）、`reason`、`visibleNotice`（是否真的通知到、
  走的哪个通道）。`handoffState()` 对 v1 marker 逐字段兜底，`undefined` 不会被当成 true。
- **Added — L2 可见性**：`agent.inject()`（DSH 唯一合法的可见通道，记成 `agent/inbox/spliced`）。
  触发**前**发一条「正在固化记忆」、结束时发「已固化，请新建对话续接」/「固化失败，可继续对话」；
  文案硬编码 `[系统通知]` 前缀、120 字符上限，`memory:policy` 加一条常驻规则禁止模型复述它。
  协调器新增 `onStart` / `onSettle` 两个钩子：`onStart` 在阻塞蒸馏**之前**同步触发，
  `onSettle` 在预算超时、调用方已返回之后仍会触发。
- **Added — 命令降级可见（C4）**：宿主缺 `commands` 服务时不再静默跳过 —— 写 warn（点明
  「/memory 行会被当作普通文本发给模型」）、`runtime.commandsAvailable=false`、
  `[Task State]` 出现 `cmd=off`、状态面板出现 `commands.available=false`。
- **Prompt**：`[交接标记]` 在 `nextSessionRequired` 为真时加一句「本会话已交接，请提示用户
  新建对话续接」。
- **Tests — `test/v1100.visibility.test.js`（9 例）**：marker v2 成功/降级/v1 兼容三态、
  通知先于蒸馏、marker 记录通道、无 `inject()` 降级为 `none`、policy 含禁复述规则、
  缺 commands 的告警与 `cmd=off`、有 commands 时不误报。

## [1.9.9] — 2026-12-01

**谁是折叠的唯一负责人：探测到外部折叠者就让出，但绝不让出交接。**

本机同时有 `dsh-context-fold`、宿主 `tool-result-pruner`、`compaction-basic` 与海马体四方
改写同一个 context surface，各有各自的阈值。任何一方折叠后，其余各方的压力比描述的都是一个
已经不存在的表面 —— 这正是「到 90% 也不交接」的机制。

- **Added — `src/context/peerProbe.js`**：读 loader（`configEditor.entries()`）与宿主服务
  （`toolResultPruner`、`compaction`），报告 `foreignFolders` / `hostPruner` /
  `hostCompaction` / `probed`。禁用行、`mode: off`、`pruner.enabled: false` 都不算折叠者。
  任一环节抛错只降级为 `probed: false`，绝不抛给调用方。
- **Added — `src/context/ownership.js`（纯函数仲裁）**：`auto`（默认）/ `lone` / `shared`。
  `auto` 下：探测到外部折叠者 → `smartPrune` 与 `liveCompact` 全关、**交接保留**；
  仅宿主 pruner → 只关 `liveCompact`（它只重写单个超大工具结果，不折轮次）；
  宿主 compaction 启用 → 两者全关；探测不可用 → **保持原行为并报告 `probe-unavailable`**
  （只在「探测到」时让出，避免在没有 `configEditor` 的宿主上静默丢掉折叠）。
- **Changed — 让出 = 不调用**：`onceFoldDue`、`liveCompact`、`smartPrune` 三处全部前置
  `ownership` 门；让出时**一次性折叠额度不被消费**，切回 `lone` 可立刻生效。
- **Changed — 可见性**：`[Task State]` 增加 `fold=on` / `fold=off(<reason>)`；状态面板与
  `/memory status` 增加「折叠归属」一行；维护 tick 重新探测。
- **Config — `context.ownership`**：`auto|lone|shared`，从 RAW 配置读取（resolved 配置只保留
  已知键，未知嵌套键被忽略而不报错）。
- **Tests — `test/v199.ownership.test.js`（16 例）**：仲裁矩阵 7 例、loader 探测 3 例、
  以及 6 例集成断言 —— 让出时零折叠调用、额度不消费、peer 消失后恢复折叠、`lone` 强行折叠
  并报冲突、86% 硬停时交接照常、状态行/面板暴露决策。

## [1.9.8] — 2026-12-01

**交接六路径收拢为一个协调器：一次事件只蒸馏一次。**

改造前：`recordToolCall`、`_maybeAutoHandoff`、once-fold、硬停、fail-fast、`/memory handoff`
六条路径各自直接调用 `checkHandoff()`，只有 `_maybeAutoHandoff` 带并发保护。同一 tick 内两次
触发 = 两次 `_distillHandoffTail`、两次 `clearHandoff()` + 原子写、最多两次阻塞蒸馏 ——
2026-12-01 那次「没崩溃却不回话」在结构上由它解释。

- **Added — `src/handoff/coordinator.js`**：`request()`（可 await）与 `offer()`（工具边界，
  busy 即丢）。准入顺序 R1 单飞 → R2 时间防抖（默认 `0`，关闭）→ R3 阈值 → R4 再交接增量 →
  R5 压力带去重。默认 `maxPending: 0`（纯合并，不再排第二次蒸馏）；`maxPending: 1` 可选一深
  队列，latest-wins。
- **Added — 按路径预算**：请求路径 `1500ms`、fail-fast `800ms`、命令 `10000ms`。超时后调用方
  拿到 `budget-exceeded` 并放行请求，蒸馏继续在后台跑完，marker 留给下一轮。这是「不回话」
  的直接解药：**provider 调用不再等一次蒸馏**。
- **Changed — `force` 语义收窄**：`'none' | 'early' | 'manual'`。`'early'` 只绕过阈值，
  **不再**绕过再交接增量（活的 marker 不会被强制调用重新蒸馏）；只有人类敲的
  `/memory handoff` 用 `'manual'`。布尔 `force: true` 仍被接受，但降级为 `'early'`。
- **Changed — 引擎侧 `_maybeAutoHandoff` 委托**：宿主装配了协调器就交给它；`_handoffInFlight`
  只留给没有宿主的独立嵌入者（引擎测试夹具）。
- **Tests — `test/v198.coordinator.test.js`（15 例）**：六触发一蒸馏、`offer()` 丢弃、
  预算早退且后台继续、阈值/增量/`manual` 三档语义、legacy 布尔降级、时间防抖、
  压力带去重、失败即值不抛、watchdog 释放锁、脏 policy 回退默认、`maxPending` 队列。
- **Tests — `test/v198.source.scan.test.js`（5 例）**：裸 `checkHandoff` 只允许引擎兜底与
  `index.js` 装配各 1 处；协调器不得 import 引擎或 Node 内置模块；`index.js` 不得出现布尔
  force；`_handoffInFlight` 只能留在引擎；每个调用点必须带 `source` 标签。

## [1.9.7] — 2026-12-01

**85% 以上「每个请求都强制交接一次」——这看起来不像交接，像 agent 不回话了。**

- **Fixed — 强制交接没有防抖（`index.js`）**。`force: true`（1.9.4 引入）故意绕过再交接增量门，
  而触发条件 `!foldGate.allowed` 在 85% 以上**对每个请求都为真**。两者相乘的结果是：
  越过 85% 之后，**每一轮**都要同步做一次交接蒸馏（最多 `HANDOFF_TIMEOUT_MS` = 5 秒的阻塞 LLM 调用）。
  用户看到的现象不是「发生了一次交接」，而是「它不回了」。
  现在强制分支复用未强制分支同一条纪律：**再交接需要压力再涨 5 个百分点**
  （`FORCED_HANDOFF_DELTA = 0.05`，记在 `runtime.lastForcedRatio`）。
- **Tests — 3 个新用例（`test/v197.forced.debounce.test.js`）**：
  86% 连续两次请求只蒸馏一次；压力再涨 3 个百分点仍不重复、涨 6 个百分点才再交接；
  50% 时强制分支完全不走、也不消耗增量预算。

> **证据边界**：这条修复来自读代码确认的真实缺陷（每请求一次阻塞蒸馏），
> 但**不能证明**它就是 2026-12-01「进程没崩却不回话」的原因——
> 那次没有崩溃转储，也没有 agent-loop 级别的日志。当时代谢占用在 65% 附近，
> 尚未越过 85% 的触发线。把它当「已确证缺陷的修复」，不当「事故定论」。
## [1.9.6] — 2026-12-01

**折叠指针被当成了「人说的话」，这才是「反复缩小」与「交接摘要只剩三行通知」的共同根因。**

现场证据（`state/handoff.json`，2026-12-01 12:48）：`tailTurns` 三条全是
`[System: 此段包含1 轮…已折叠。原文 ID: raw:turn_14_user]`，没有一句真实对话。

- **Fixed — 指针挤占保护窗口（`src/context/smartPrune.js`）**。折叠产物是以 `user/message` 类型
  写回表面的，而 `planSmartPrune` 用「从后往前数 N 个 user/message」定位保护窗口——
  于是「最近 3 轮」变成了**三个指针**，真正的最近消息落到保护窗口**之前**，下一轮就被折掉，
  折完又多一个指针……**自我强化**。这正是「反复缩小」停不下来的机制。
  新增 `isFoldPointer()`：数保护窗口与挑选候选时都跳过指针。
- **Fixed — 交接摘要被指针污染（`src/memory.js`）**。`_recordRecentTurn` 无条件记录 surface 文本，
  折叠后记下的就是通知本身。现在以 `FOLD_MARKER` 开头的文本不入 tail，
  所以交接标记带的是「最后真正说了什么」，而不是三条「此段已折叠」。
- **Tests — 6 个新用例（`test/v196.pointer.tail.test.js`）**：尾部三个指针不再遮住真实最近三轮、
  指针自身不会被再折、`_recordRecentTurn` 拒绝指针、空白仍被丢弃、
  **同样的表面两次规划结果一致**（不漂移＝不失控）、只有指针在尾部时最新的真实轮次也不会被折。

> 说明：2026-12-01 那次 DSH 进程退出的**直接原因没有证据**——系统里没有崩溃转储，
> Windows 应用日志只有 SideBySide 配置警告，Electron 侧也没有 error 记录。
> 上面修的是在事故现场**确证存在**的两个 bug（指针挤占保护窗口是自我强化的折叠循环），
> 不宣称它们就是进程退出的原因。
## [1.9.5] — 2026-11-30

**恢复「到点真的缩小上下文」，但只允许缩一次。**
用户的原话是：以前是**直接缩小上下文**的，甚至反复缩小。查证结果：v1.6.4 及更早每轮都委托宿主
`toolResultPruner`，被 v1.6.5（`66a3b93`）关掉，代码里至今留着当时的原话记录——
`"context drops from 10% to 7% over and over"`。而 1.9.4 又把折叠推迟到 85% 并禁止它，
于是 60%~85% 之间什么都不缩。这两个极端都不要。

- **Added — `context.smartPrune.onceFoldAt`（默认 `0.65`，`0` 关闭）**。一个会话**只折叠一次**：
  占用到 65% 时执行一次 `smartPrune`，随后**立即强制交接**，把变小的那面交出去。
  之后本会话不再折叠，所以「反复缩小」不会重演。
- **Added — 折叠后交接**。`checkHandoff({force:true})`，结果记在 `runtime.lastOnceFoldHandoff`
  （`ratio` / `onceFoldAt` / `folded` / `handoffActive` / `degraded`）。
- **Fixed — 守卫用错了测量**。1.9.4 的折叠门在**探针刷新之前**取 `hostProbes`，进程首个请求比率是 0，
  于是硬停与一次性折叠都可能根本不触发。现在门与一次性判定都基于**本请求刷新后的 `state`**。
- **Fixed — 被拒绝的折叠不得消耗一次性机会**。85% 硬停时折叠被拒，但一次性额度若在那一刻被「消费」，
  会话就永久失去它唯一一次变小的机会。现在额度只在 `foldGate.allowed` 为真时才会花掉。
- **Tests — 7 个新用例（`test/v195.oncefold.test.js`）**：`onceFoldAt` 默认值与 fail-fast；
  66% 折叠一次并立刻交接；同一会话第二次/第三次请求**不再改写表面**；
  50% 以下既不折叠也不交接；`onceFoldAt:0` 恢复 1.9.4 行为；
  86% 硬停时折叠被拒；**硬停不消耗一次性额度**（这条是回归测试，实现里真的漏过一次）。
## [1.9.4] — 2026-11-30

**修「卸载外部压缩插件后 Handoff 再也不触发」，并实装短块聚合与极简状态。**
现场证据：`state/handoff.json` 里写着 `ratio: 0.7103` 的交接标记，
在 `ratio=0.4635` 时被以 `pressure-relieved:below-clear-ratio` 消费掉了。

三个独立成因，全部修掉：

- **Fixed — 折叠是「假缓解」，能无限推迟交接**。`guardRequest` 每轮先折叠再测量，
  而折叠正是把占用压回阈值之下的东西，于是「涨到阈值 → 交接 → 折叠 → 掉回去」循环，
  交接点永远够不到。新增 `FOLD_HARD_STOP_RATIO = 0.85`：投影占用 ≥85% 时
  **`liveCompact` 与 `smartPrune` 全部拒绝执行**，并 `warn` 一行
  `[Handoff Guard] … 禁止折叠，强制触发交接`，随后直接 `checkHandoff({force:true})`。
- **Fixed — 每次请求都会吃掉交接标记**。`maintainHandoffMarker` 默认按压力缓解清除标记，
  而缓解恰恰是折叠制造的；于是 71% 写的标记在 46% 就被消费，`active` 从来留不住，
  re-handoff 分支（同会话内按 +5% 增长再交接）**永远走不到**。
  新增 `allowRelieve`：**默认仍为 true**（显式调用方不受影响），
  但 `guardRequest` 这条「每轮请求」路径显式传 `false`，只诊断不写盘。
- **Added — `/memory handoff` 强制入口**。`checkHandoff({ force: true })`
  绕过阈值门与 re-handoff 增量门，并打印状态机全部输入：拦截原因、阈值与阈值 token 数、
  占用/预留/投影、标记状态与比率、最近一次消费原因、re-handoff 判定。
  新增 `handoffDiagnostic()` 产出这份诊断，每次 `checkHandoff` 都会带上。
- **Added — 短块聚合（`FOLD_MICRO_COUNT = 50` / `FOLD_MICRO_TOKENS = 2000`）**。
  `minChars` 的原意是「单个节点太小不值得折」，但 50 条一句话永远凑不出一个 1200 字符节点，
  于是**从来不会被折叠**——长对话可以永远卡在 80%。现在连续不少于 50 个短节点、
  累计超过 2000 tokens 时，用**一次区间替换**把整组合成
  `[System: 此段包含 50 轮简短交互，已折叠。原文 ID: …]`，
  不是 50 次单点替换（那会让指针数量随对话长度线性增长）。
  被 `tool/call`、长节点或不可读节点打断即结束当前段——「连续」必须真的连续。
- **Added — 极简状态行**。`/memory status` 首行与面板状态栏同一行文案：
  `[Context: 533k / 1049k (51%) | Handoff 阈值: 629k | 状态: 正常]`；
  交接摘要失败时状态变为 `降级运行（已切换至底层标签索引）`，面板同时变告警色并给出失败码。
  `k` 向下取整：把 1,048,576 说成 1049k 会让人高估余量。
- **Tests — 15 个新用例（`test/v194.handoff.guard.test.js`）**：折叠硬停的边界（0.849 放行 /
  0.85 拦下）、relief 抑制与显式放行、无测量不清标记、`force` 在阈值下也能写出标记且记为降级、
  诊断字段齐全、50 短块合成**一个**区间指针、低于 token 下限/不足 50 条/被长节点打断都不触发、
  指针可回溯、状态行与降级文案。

## [1.9.3] — 2026-11-30

**「空间」改名为「存储」（store），并把最后一块业务路由搬走：海马体不再创建/删除物理目录。**
至此命名模型才真正干净：**store 是物理目录，layer 是业务语义**（会话/项目/全局）。
1.9.0 把 layer 交给了 orchestrator，1.9.3 把 store 的生命周期也交出去。

- **Changed — 工具改名 `space_transfer` → `store_transfer`**。这是**唯一注册**的名字，
  不再保留旧工具名：一个模型会看到所有已注册工具，同一个操作挂两个名字只会让它挑错。
  操作本身没变（隐私扫描、新 event id、move 走两阶段 pending_delete 全部照旧）。
- **Changed — 参数改名 `target_store_id` / `source_store_id`**，`*_space_id` 作为**弃用别名继续接受**
  （真实调用活在提示词与脚本里，改名字不能把它们的argument弄断）。
  `required` 因此只保留 `event_ids`：id 在 `execute()` 里校验，两者都缺时报
  `MEM_E_INVALID_INPUT` 并点名 `target_store_id`，**绝不静默落到默认 store**。
- **Removed — 创建/删除存储目录的路由**。`POST /api/hippocampus/{stores,spaces}` 一律
  `405 MEM_E_FEATURE_DISABLED`，响应里写明 `substitutedBy: dsh-layers-orchestrator`
  与替代路径 `GET /api/hippocampus/stores`。删除按钮与「新建空间」输入框从面板**整个移除**
  （连同 `create`/`remove` 两个处理函数——留着死代码只会诱使将来有人重新暴露一条必 405 的路）。
  目录本就在首次写入时自动创建，手动"新建"只是提前建；而删除需要 orchestrator 接管。
- **Added — `GET /api/hippocampus/stores`（只读）**。旧路径 `/spaces` 是**同一个 handler**
  的弃用别名，payload 同时给 `stores` 与 `spaces`（一致），并带
  `deprecated: { spaces, post }` 说明。
- **Added — 能力握手**：`capabilities.stores` / `storesDelete` / `storesReason`，
  `spaces` / `spacesDelete` 继续镜像。`spacesDelete` 现在**如实为 false**——
  它以前意思是"旧宿主没有删除路由"，现在意思是"这个包根本没有删除路由"。
- **Tests — 7 个新用例（`test/v193.stores.test.js`）+ 受影响的断言按新契约更新**：
  工具列表里只有新名、两条路径都能 GET 且 payload 一致、
  POST 两条路径都 405 且**没有落盘**、capabilities 三个键如实、
  新拼写可用/旧拼写仍可用、两个 id 都缺时拒绝而非默认。

## [1.9.2] — 2026-11-30

**修 1.9.1 上线后暴露的真问题：宿主模型能调到了，但 20 次里只成功 1 次。**
19 次全都报 `dream LLM answer is not a JSON object`——根因不是提示词，是**算错了输出预算**。

- **Fixed — 输出预算（`dream.llm.maxTokens`，默认 1200）**。旧代码把预算从摘要长度推导
  （`maxSummaryChars*2+64` = 默认 **464** tokens），而推理型模型要先消耗预算推理、再输出 JSON，
  464 常在写出 `{` 之前就耗尽，于是答案里根本不含花括号 → 每次都被判「不是 JSON 对象」。
  现在预算是显式配置项：实际请求值 = `max(128, 配置值, 摘要长度*2+64)`，
  配置低于摘要下限时自动抬到下限（不会静默按小值发出）。范围 128–16000，fail-fast。
- **Fixed — 截断与格式错误分开报（`llm-truncated`）**。宿主接缝现在把 finish reason 一起返回
  （`{ text, finish, reasoningChars }`，同时兼容只回字符串的老接缝）。当 `finish === 'max-tokens'`
  且答案里没有 `{` 时抛 `phase:'truncated'`，`fallbackReason` 记为 **`llm-truncated`** 并附
  `hint: raise dream.llm.maxTokens`；而模型明明停笔却没给 JSON 的情况仍是 `llm-error`
  （`phase:'format'`，带 `chars` 与 `hasBrace`）。两种失败的修法不同，不该长得一样。
- **Fixed — 答案完整就照用**。`finish:'max-tokens'` 但答案已含 JSON 时正常采纳——
  模型写完答案后停在上限，没有理由丢弃。
- **Added — 诊断字段（不含正文）**。`dreamStatus().lastFallback.diagnostic` 携带
  `phase` / `transport` / `chars` / `hasBrace` / `maxTokens` / `timeoutMs`。
  **绝不记录模型返回的文本**——那是从记忆内容推导出来的，不能进面板或日志。
- **Added — 推理长度只计数不保留**。接缝统计 `reasoning-delta` 的字符数用于诊断
  （推理吃光预算正是截断的解释），但推理内容本身不入库、不入状态。
- **Changed — 一处旧隐藏行为被纠正**：`block-end` 文本块以前只在「没有任何 delta」时采纳，
  现在用 `sawDelta` 显式标记，避免适配器既发 delta 又发 block-end 时重复拼接。
- **Tests — 8 个新用例（`test/v192.dream.budget.test.js`）**：预算默认值/范围 fail-fast、
  引擎确实按配置值请求（不再是 464）、配置低于摘要下限时被抬升、
  截断→`llm-truncated` 且诊断齐全、`max-tokens` 但有 JSON 仍采纳、
  停笔但没 JSON→`llm-error` 且 `hasBrace:false`、
  **隐私**（`dreamStatus()` 里搜不到模型返回的正文片段）、老式字符串接缝仍可用。

## [1.9.1] — 2026-11-29

**Dream 真正接上 LLM：默认走宿主自己的模型，不再需要 endpoint 与 API key。**
此前 `dream.useLlm` 是 `true`，但 `dream.llm` 只能写在 profile（且 UI/HTTP 故意拒绝凭据字段），
于是全新安装的每一次 Dream 都在走确定性兜底——`llmConfigured:false`、每次 `llmFallback`。

- **Added — 宿主模型通道（`src/dream.js` + `index.js`）**。新增传输层 `llmPath()`：
  `host`（宿主模型）→ `http`（显式 endpoint）→ `null`（本地兜底），优先级固定。
  宿主侧把 `ctx.get('llm').stream()` 与 `ctx.get('agentDefaultModel').currentSelection()`
  适配成一个 `hostLlm` 接缝（`available` / `describe` / `chat`），逐块累积 `text-delta`，
  `finish.reason.kind === 'error'` 时抛出带原因的 `MEM_E_DREAM_LLM_FALLBACK`。
  **记忆引擎本身仍然不持有任何 LLM 客户端、也不自己开网络连接**——它只是多了一个可注入的接缝。
- **Added — `dream.llm.useHost`（默认 `true`）**。这是**传输开关**，不是凭据：
  关掉它，离线提炼就完全不碰宿主模型（不想让后台任务花配额的人需要这一条），
  此时才需要 `dream.llm.{baseUrl,model}`；环境变量 `DSH_DREAM_LLM_HOST=0/false/no/off` 同样可关。
  配置键优先于环境变量。
- **Changed — 失败纪律统一**。宿主的超时、抛错、空回答与 HTTP 走同一套：
  超时→`timeout`、抛错/空回答→`llm-error`、计入熔断计数器（`failureThreshold`）、
  写 `lastFallback`、并 warn `MEM_E_DREAM_LLM_FALLBACK`。熔断打开后不再调用模型。
- **Changed — `dreamStatus()` 说清是哪条通道**。新增 `llmPath`（`'host'` / `'http'` / `null`）
  与 `hostLlm`（接缝是否存在）；`llmConfigured` 改成「实际可用」而非「显式配置了 endpoint」，
  所以「没配 key」和「你关掉了宿主通道」不再长得一样。
- **Changed — 面板与配置面**。`/stats` 的 `config.dream.llm` **只**包含 `{ useHost }`
  （端点与凭据仍然绝不进浏览器）；`dream.llm.useHost` 可经 HTTP 编辑，设置页新增
  「用当前宿主模型做提炼」开关。
- **Tests — 10 个新用例（`test/v191.dream.host.test.js`）**：通道优先级与 `useHost:false`、
  宿主通道在**不调用 fetch** 的情况下完成一次真实提炼、`useHost:false` 时宿主模型零调用、
  无接缝无端点时报 not-configured 而非报错、宿主抛错→本地兜底并打开熔断、
  空回答算 format 失败、运行时真的接线（`dreamStatus().llmPath === 'host'`）、
  无 `llm` 服务时不抛错、模型选择坏掉时当作「没有宿主模型」。

## [1.9.0] — 2026-11-29

**「空间」改名为「分层」：配置主键换成 `features.layers`（`features.multiSpace` 降为弃用别名，
两者始终镜像），能力握手新增 `capabilities.layers` / `layerReason`，并新增只读路由
`GET /api/hippocampus/layers`。面板在宿主报告 `layers:true` 时显示「会话 / 项目 / 全局」三层目录，
否则保持原来的单一目录界面。**

- **Changed — 配置主键（`src/config.js`）**。`features.layers` 是规范名，`features.multiSpace`
  继续可用但只是别名：解析结果**同时**写两个键，值永远一致，所以已部署的 profile 不需要改配置就能升级。
  两个键同时出现且互相矛盾时报 `MEM_E_CONFIG_OUT_OF_RANGE` —— 不让「一个说开、一个说关」静默胜出。
  `crossSpaceTransfer` / `crossSpaceRecall` 的依赖错误信息同步改说 `features.layers`。
- **Added — `layersActive()` / `layersReason()`（`src/config.js`）**。原
  `multiSpaceActive()` / `multiSpaceReason()` 保留为 `@deprecated` 包装，转发到新函数，
  三态（`active` / `disabled-by-config` / `orchestrator-missing`）语义不变。
- **Added — 能力握手（`index.js`）**。`capabilities` 新增 `layers` 与 `layerReason`，
  同时**继续**输出 `spaces` / `multiSpace` / `multiSpaceReason`：新客户端读前者，
  旧客户端读后者，两者永远是同一个答案。
- **Added — `GET /api/hippocampus/layers`（`src/webRoutes.js`）**。只读（`POST` → 405），
  可选 `?sessionId=` / `?projectId=` 透传作用域；返回
  `{ ok, available, reason, scope, layers:[{layer,dir,exists}], capabilities }`。
  目录一律由 **orchestrator** 算（`orchestrator.layers.dirsFor()` + `bindingOf()`），
  海马体只转发、只 `fs.existsSync` 探存在性，**绝不自己推导 projectId、也不自己枚举层目录**。
  没有 orchestrator 或 `features.layers:false` 时返回 `available:false` + 空列表（**200 而非报错**），
  面板据此退回单一目录界面。
- **Added — 面板分层条（`ui/client.js`）**。`Payload.capabilities.layers === true` 时在状态栏下方
  渲染三张层卡片（层名 / 是否有数据 / 目录缩短显示），10s 轮询；
  `layerReason` 为 `orchestrator-missing` 或 `disabled-by-config` 时各说各的原因，不显示空框。
  **分层条是只读的**：会话属于哪一层由 orchestrator 的 `bindSession()` 决定，不在这个面板里切换。
  设置页开关改名为「启用分层（features.layers）」，保存时只写规范键。
- **Tests — 11 个新用例（`test/v181.layers.test.js`）**：别名镜像与冲突报错、两个函数名答案一致、
  路由 GET-only 与 405、作用域原样透传、三层顺序（会话 → 项目 → 全局）、
  无 sessionId 时没有会话层、projectId 回退到 orchestrator 绑定、
  无 orchestrator / 配置关闭 / orchestrator 抛错三种降级，以及两条边界断言
  （`index.js` 不出现 `projectIdFromWorkspace`、不自己 `readdir` 层目录）。
  路由表因此从 10 条增到 11 条，相关计数断言同步更新。
- **Unchanged — 存储语义**。写读仍按一个物理 `dataDir`；`?space=` 路由与
  `space_transfer` / `transfer_to_global` 工具名**本轮未改**，线格式 `target_space_id` 保持原样，
  以免破坏已部署 profile 与模型侧的工具调用。

## [1.8.0] — 2026-11-29

**新增「按物理路径寻址」的纯存储面与纯信箱面：`src/db/pureApi.js` 与 `src/db/dropbox.js`。
它们在语义上不识别空间 / 项目 / 会话，只认一个绝对 `dataDir` 加不透明 id，
把「这一切该落到哪个目录」的判断留给 `dsh-layers-orchestrator`。**

- **Added — 纯存储 API（`src/db/pureApi.js`）**。`write_event(dataDir, {content, ...})` 向
  `<dataDir>/log` 的当前世代段追加一条记录，随后自行 flush 并关闭句柄；`recall(dataDir, query, filter)`
  只扫这一个目录并返回简单排序切片。两个 `dataDir` **天然隔离**，不经过配置单例。
  记录仍用引擎同一套 `contentHashOf` / `eventIdFor` 构造，因此 `src/log/records.js#parseRecord`
  与 `LogStore#snapshot` 照样能读——它不是旁路格式。
- **Added — 纯信箱（`src/db/dropbox.js`）**。`append_to_dropbox` / `read_dropbox` / `clear_dropbox`，
  落在 `<dataDir>/state/dropbox.jsonl`，一行一个 JSON。**红线：只存取，不判重、不摘要、不蒸馏、
  不归档**；损坏行跳过而不中断，空文件读作空信箱。
- **Design — 边界声明**。这两个模块只被新增测试导入，`index.js` / `src/webRoutes.js` / `ui/client.js`
  都**没有接线**：v1.8.0 是「先把纯地层立起来」，业务路由的剥离与 UI 的 space → layers 改名
  留给下一个版本，不会在本版改变任何既有运行时行为。
- **Tests — 18 个新用例**：`test/v180.pureApi.test.js`（11）覆盖绝对路径校验、写入-召回往返、
  sessionId 过滤（含 meta 兼容）、双目录隔离、topK / since / until / kinds、同刻同文本仍得不同 id、
  文本排序，以及两条例行检查（插件可执行源码里不出现业务词、纯模块只按路径寻址）；
  `test/v180.dropbox.test.js`（7）覆盖缺失文件、损坏行、外部 id、双目录独立。

> 验证方式注意：`node --test <file>` 在受限沙箱下会以 `EPERM spawn` 失败（它要派生每个文件的子进程），
> **那不是测试失败**。本仓库自带 `node test/run.mjs` 的进程内运行器，正是为这种情况准备的。

## [1.7.4] — 2026-11-28

**图谱从「640×320 里挤沙子」变成可缩放的布局世界；节点按事件数自动收敛到 80；
recall 时命中的标签会真的亮起来。**

- **Fixed — 布局塌缩与画死边界（`ui/client.js`）**。旧实现把画布写死成 `640×320`，
  再在 640 宽里做力导向：向心力 `((width/2 - x)/width) * 2 * alpha` 在边缘处接近
  `0.9*alpha`，远强于 40–80px 距离上的斥力 `900/d²`，于是所有点被吸回中心；
  布局和拖拽又各自 `Math.max(24, Math.min(width - 24, ...))`，节点永远出不了那个框。
  现在：坐标系换成**布局世界**（`layoutWorld()` 按节点数放大，最多 3×），斥力按面积自适应
  （`0.9 * spacing²`），向心力改成温和弹簧（`0.02 * alpha`），最小距离 6px 防爆，
  标签留白 `GRAPH_LABEL_ROOM = 26`，最大速度收敛即早停；容器用 `ResizeObserver` 测量，
  `viewBox` 跟着容器走、节点与文字保持固定像素大小；初始 `fitView()` 一屏看全，
  拖拽节点时**画布不动**，节点跟随指针、可以停在 world 之外 `GRAPH_DRAG_GUTTER = 240` 的走廊里
  （「适应视图」或双击空白就能把它找回来）；画布只在拖空白处平移——
  **节点可以被拖出可见范围**；新增「适应视图」按钮与虚线世界边界，双击空白仍然重置。
  规划期曾试过「指针进边缘 28px 就自动平移视野」，实测在同一帧里先按旧视图换算指针坐标、
  再平移视图，节点与指针失配 ⇒ 每动一下就朝一个方向猛跳一段。该做法已删除，
  拖拽节点**永不**改动视图变换（回归测试直接断言这段代码里不出现 `applyView()`）。
- **Fixed — 光效永远不亮（活动环记错了实例）**。活动环的写入原本挂在
  `Memory#_recallLocal` 末尾，但多空间 profile 里 `memory.recall()` 会经
  `spaces.run()` 路由、跨空间读还会扇出到每个空间自己的 `Memory` 实例——真正
  执行的那一个不是路由读的那个，于是 `/api/hippocampus/activity` 永远是空数组，
  图谱一次都不会亮。现在改为在 `runtime.recall` 这一个边界统一记
  （`index.js#noteRecallActivity`，单空间 / 跨空间 / 指定 `targetSpaceId` 三条路
  都覆盖，按应答空间落到各自环里），并新增运行时级回归测试
  `test/v174.activity.test.js`「a real runtime recall feeds the ring the panel polls」。
- **Added — 节点上限 80（`src/graph.js#trimGraph`）**。`graphMaxNodes` 默认 80（10–2000），
  超出时按**事件数最少优先**隐藏（`events` ASC → `weight` ASC → `id` ASC），
  边同步过滤并按 weight 截断；payload 增加 `totalNodes` / `droppedNodes` / `droppedEdges`，
  面板显示「+N 节点未显示（按事件数从少到多隐藏）」。**事件多的节点是记忆里更扎实的那些**，
  所以先淘汰稀疏点而不是砍断主干。
- **Added — recall 光效（`src/activity.js` + `GET /api/hippocampus/activity`）**。
  `_recallLocal` 在读取成功后 best-effort 记一条活动（`kind: 'recall'`，附 tags / eventIds，
  `sensitive:` 与 `privacy:` 标签在入口就被剥离）；图谱每 1000ms 拉一次增量
  （页面不可见时跳过），命中的标签**强光呼吸**、1 跳邻居**弱光**，新写入的标签**脉冲 620ms**，
  2400ms 后自动熄灭。颜色默认跟随主题强调色（`ui.graphGlowPreset: 'accent'`），
  另有 `vivid` / `warm` 预设与 `ui.graphGlowCustom` 十六进制自定义；白底刺眼时可用
  `ui.graphCanvasTint` 给画布加一层极淡底色；`prefers-reduced-motion` 下只保留静态高亮不脉冲。
  活动流默认只在内存里（`ui.graphActivityPersist: false`），打开后才落 `state/activity.json`（5s 节流）。
  节点总开关 `ui.graphGlowEnabled`。
- **Added — 设置页新增「图谱与光效」组**：节点上限、最大边数、光效开关、预设色、
  自定义取色器（「恢复跟随预设」一键回到 accent）、画布底色、活动持久化。
- **Contract**：MEMORY 路由表 9 → **10 条**（新增 `/api/hippocampus/activity`，GET/HEAD）；
  新配置 `graphMaxNodes` 与 `ui.{graphGlowEnabled, graphGlowPreset, graphGlowCustom, graphCanvasTint, graphActivityPersist}`，
  全部可在设置 UI 改。
- **Tests**：`test/v174.ui.test.js`（几何纯函数真值断言 + 源码契约）、`test/v174.graph.test.js`、
  `test/v174.activity.test.js`；全量 **591 / 591 通过，92 个测试文件**。

## [1.7.3] — 2026-11-27

**上下文物理折叠、raw 墓碑移位、敏感标签硬拦截，以及交接标记随压力过期：
四件都不靠原生压缩，全部落在插件自己的存储与读取层。**

- **Added — 模块一：上下文物理裁剪（`src/context/smartPrune.js`）**。`guardRequest` 在
  fail-fast **之前**新增「2.5 physical pruning」一步：当 `context.smartPrune.enabled !== false`
  且 `projectedRatio >= threshold`（默认 0.85）时，把冗长的历史轮次**在原地替换**成折叠指针——
  `session.append('compaction/prune', {...})` 记录被遮蔽的 seq 区间，再以
  `surfaceOp: { op: 'replace', startSeq, endSeq }` 写回同类型事件，内容只剩一行：
  `[System: 此段包含 N 轮关于 [标签] 的细节，已折叠。原文 ID: ev_xxx。若需要，请使用 recall 工具检索。]`。
  `tool/call` 与 `tool/result` 成对保留（折叠只挑 user/assistant 长轮，跳过工具配对与已折叠节点），
  折叠后重新测量压力并把 `ratioAfter` 记进 `runtime.lastSmartPrune`。指针优先写事件 ID，
  没有事件 ID 时退化为 `raw:turn_<seq>_<role>` —— raw 存储的 turn_id 是确定性的，
  所以指针永远能被 `deep_raw` 反查回来。
- **Added — 模块二：raw 墓碑移出热路径（`src/tombstones.js` + `state/raw-tombstones.json`）**。
  此前 `forget` 往 `raw/*.jsonl` **追加**一行 `{type:'raw_tombstone'}`：raw 是追加日志，
  墓碑会让文件只增不减，而且每次 `deep_raw` 都要扫全部分片才能知道哪些内容已死。
  现在 tombstone 只写覆盖层 `state/raw-tombstones.json`，**双层键**——
  `turnIds`（整回合，O(1) 命中）与 `contentHashes`（片段级，覆盖同一句话在别处的复读）。
  `forget()` 先用 `raw.turnIdsForHashes()` 按 `sha256(content)` 反查 turn_id，双键一起写；
  `scan()` / 归档扫描 / `has()` 全部改走 `_isTombstoned()`。
  `maintain()` 里加了一次性迁移：`stripLegacyTombstoneLines()` 逐分片重写文件，
  把旧版 `raw_tombstone` 行搬进覆盖层（先 `add` 保住键，再 `.tmp-clean` + rename），
  所以老数据升级后 raw 字节数会**下降**而不是增长。
- **Added — 模块三：敏感标签与读时硬拦截（`src/sensitive.js`）**。`privacy:secret` 是「整条记录
  私密」的一刀切；实际上一条记录里往往只有一句是密钥。Pre-Ingest 现在按内容分类，命中就追加
  `sensitive:api_key` / `sensitive:pii` / `sensitive:credential` 标签（`meta.sensitive`
  同时留证据）。读取层默认**物理剔除**：`recall` 把这些记录从 hits 里拿掉并记
  `sensitive-withheld:<n>`，`deep_raw` 连 snippet 都不给（snippet 本身就是泄漏面），
  只有显式 `allow_sensitive: true` 才放行；工具侧参数同名 `allow_sensitive`。
  审计类场景需要「知道被拦了多少」但不该看到内容时，用 `memory_admin` 的计数。
  标签归一化对 `sensitive:` 家族开了例外（保留 `_`），因为它是**读取契约**，
  不能被 `normaliseTagToken` 改写成 `sensitive:api-key`。
- **Changed — 契约变更（旧测试同步更新）**：`test/v14.test.js` 的「deep_raw 返回脱敏片段」
  改为「默认拦截、放行后可见」；「forget 追加墓碑行」改为「写覆盖层、分片不增长」；
  `test/v162.nonlinear.test.js` 的 distill-prune 墓碑断言改查覆盖层。
- **Fixed — `pruneDistilled()` 仍在用旧的定位参数签名**（`tombstone([...hashes], {at})`），
  1.7.3 换成对象签名后它静默写不进键；测试把这条抓了出来，已改为
  `tombstone({ hashes: [...hashes], at: now })`。
- **Fixed — 交接标记永不过期（"总是提前交接上下文"）**。`state/handoff.json` 一旦
  `active: true`，`runtime.promptState()` 就**每一轮**把
  `[交接标记] 上下文已接近原生窗口上限…` 追加到提示词尾部。而唯一会清它的两条路径都不在
  prompt 上：① `checkHandoff()` 只在 `guardRequest` 的 `hardExceeded`（真塞不下）分支里被调用；
  ② 1.6.3 起同一会话内不再换 session id，`marker.sessionId === usage.sessionId`，
  stale-session 分支也不触发。于是外部压缩（host compaction / billion-context）把
  900k 压回 120k 之后，标记仍然字面为真地宣称"接近上限"，模型学到的行为就是**提前交接**。
- **Added — `src/context/windowGuard.js`：`relievedDecision()` + `HANDOFF_CLEAR_RATIO = 0.5`**。
  两条独立判据，任一成立即视为"压力已解除"：`projectedRatio <= context.handoffClearRatio`
  （绝对，默认 0.5）；或 `projectedRatio <= markerRatio - 0.3`（相对，即"这段对话被压缩过"，
  `RELIEF_COLLAPSE_DELTA = 0.3`）。
- **Added — `Memory#maintainHandoffMarker({ usage, ratio, threshold })`**（同步）：读标记 →
  用**宿主的真实测量**（经 `guardRequest` 传入的 `state.projectedRatio`）判压 →
  `clearHandoff({ reason: 'pressure-relieved:<reason>', consumedBy: '<session>:ratio=<r>' })`。
  这里有一条必须写死的保守规则：**"没有测量"不等于"压力为 0"**。真实宿主从不调用
  `observeSessionTokens()`，本地会话计数器通常是空的；把它读成 0 会把一条仍然真实的标记清掉，
  所以缺测量时返回 `reason: 'no-pressure'` 并保持标记不动。
- **Changed — 压力读数只有一个来源**：`guardRequest` 每次请求都记
  `runtime.lastPressure = { ratio, tokens, at }` 并在**所有**请求上跑一次 upkeep（原来只在
  fail-fast 上跑）；`promptState()` 只复用**新鲜**（`HANDOFF_PRESSURE_FRESH_MS = 5 分钟`）的读数，
  过期或缺失时保持标记——不会因为旧读数误杀。`onAgentCreated` 会重置 `lastPressure`，
  避免新会话继承上一个会话的读数。
- **Added — 配置项 `context.handoffClearRatio`**（默认 `0.5`，允许 `0.1–0.9`），
  可在设置页/配置补丁里直接改；`src/webRoutes.js` 白名单同步收录。
- **Tests**：新增 `test/v173.pipeline.test.js` 7 例（指针形状、surface-replace 后长文本变指针且
  tool 配对完整、保护窗口、forget 后分片字节不变/覆盖层有双键/deep_raw 扫不到、
  敏感分类、`recall` 与 `deep_raw` 双向拦截与放行、`filterSensitive` 计数）。
  另加 `test/v173.handoff.test.js` 9 例：两条解除判据的单元边界（含"小幅抖动不算解除"）、
  空计数器不清标记、低压力消耗标记并写明 reason、高压力保留、相对塌陷在绝对阈值之上也能清、
  **端到端复现原 bug**（86% 时注入、收到 12% 新鲜读数后不再注入且后续轮次保持干净）、
  读数过期/缺失时保持注入、配置范围校验。
  全量 **571/571**（88 个测试文件）。

## [1.7.2] — 2026-11-25

**设置页结构重构：17 张卡片按用途收进 5 个分组，左侧竖排目录导航；能力与配置一字未改。**

- **Changed — 设置页从「一条长滚动」变成「分组 + 目录」**：`ui/client.js` 里 17 个
  `Section` 按用途分成五组——`identity`（身份与行为）、`context`（上下文与注入）、
  `ingest`（摄入与蒸馏）、`retention`（留存与归档）、`space`（空间与存储）。
  每组由 `SettingsGroup` 渲染（组名 + 一句说明 + 卡片原样），卡片本身**逐字搬进**
  `SettingsIdentityGroup` / `SettingsContextGroup` / `SettingsIngestGroup` /
  `SettingsRetentionGroup` / `SettingsSpaceGroup`，控件、校验、跨字段联动一个字没改。
- **Changed — 左侧竖排目录**：`SettingsNav` 是**独立滚动的固定栏**——外面的 shell 高度在挂载时量一次
  （`window.innerHeight - shell.top - 24`，`resize` 时重量），目录与卡片各自拥有滚动条，
  点目录滚卡片、滚卡片目录不动。最初用 `position: sticky` 实现，实际**不生效**：宿主 shell
  的 overflow 包裹层不是滚动容器，sticky 子元素会随内容一起滚走。滚动高亮改用
  `IntersectionObserver`（`root` 指向卡片滚动容器，`rootMargin: '-8% 0px -70% 0px'`）。
- **Changed — 表单宽度**：`maxWidth` 720 → 980，目录 148px 固定、内容 `flex: 1 1 460px`，
  窄屏自动折行（`flexWrap: 'wrap'`）。
- **保持不变 — 简洁模式**：仍然只显示四组（`identity` / `context` / `retention` / `space`），
  `ingest` 整组不渲染；`hidden: simpleMode` 语义与 `SIMPLE_PATCH_KEYS` 白名单完全照旧。
- **Tests**：`test/v163.ui.test.js` 新增 `settingsBody()`，把 `MemorySettings` 与五个分组
  组件体拼起来断言卡片存在/被隐藏，避免结构重构后测试假绿或假红。全量 **555/555**（87 个测试文件）。

## [1.7.1] — 2026-11-24

**把注入面从“多给点信息”改成“只给还没过期的信息”：摘要卫生常开，提示标签单向静默，
任务模式补一行当前状态。三项都来自一次真实长会话的复盘，不是理论优化。**

- **Fixed — 注入摘要里的过期计数（常开，不受模式开关影响）**：交接摘要、L3 人格行、
  `[Active Task]` 都会带上写那一刻的簿记数字（`events 348`、`reviews total 346 due 337`、
  `version 1.6.9`）。它们**写入时是真的，几分钟后就假了**，模型要先读一遍再花 token 纠正。
  新增 `src/promptHygiene.js`：`stripVolatile()` 只删**簿记子句**（版本号、`key: N`、
  `gen-000131`、ISO 时间戳、`N 条/个/分片`），**刻意不删没有键名的裸数字**——否则
  `854,668 + 256,000 > 1,048,576` 这类教训会被一起删掉；带「是/为/需要/必须/禁止/不要」
  的句子不按计数量删除。`hygienicSummary()` 再补一个快照时间戳
  （`(snapshot … · counters stripped as stale)`），让读者知道这段文字有多旧。
  三个注入点（冷启动摘要、人格行、活动任务）全部走同一条路径。
- **Fixed — 冷启动尾部泄漏摘要事件**：`[Previous Context Tail]` 在缺少 `tailTurns` 时回退到
  「最近业务事件」，而交接摘要事件本身带 `folded_summary` 标签，于是**摘要被当成一轮对话**
  再注入一次（连同它的过期计数）。现在排除摘要事件，其余每行也过一遍卫生。
- **Added — 提示标签的单向静默（任务模式）**：`[Memory Hints]` 过去会一直展示同一个不相关
  标签，从不换来一次 `recall`（实测 2 次出现、0 次使用）。新增 `src/hintFeedback.js`
  （`state/hint-feedback.json`，schema 1）：每个标签记 `shown` / `recalled`；连续
  `context.hintsIdleSilenceAfter`（默认 **8**）次展示且 `recalled === 0` → **永久静默**。
  单向是关键：静默后即使偶然被 recall 也不会自动复活，只有 `revive()` 或删状态文件才能恢复
  —— 自动复活只会把同一个错误再学一遍。计数只在真的渲染出 hints 时才增加；召回路径
  （`injectRecall`）记录 `recalled`，这是唯一能让标签留下的信号。
- **Added — `[Task State]` 当前状态行（任务模式）**：记忆回答「去过哪里」，构建/调试会话
  还需要「现在在哪」。任务模式在 Prompt **最末**注入一行
  （`repo@branch · HEAD <sha7> · window 291k/1048k (host) · maintained 12m ago`）：
  HEAD 直接读 `.git/HEAD` + loose ref（**不 spawn git**，5 秒缓存），窗口压力取宿主上报值，
  硬上限 `context.statePointer.maxChars`（默认 300，超出截断加 `…`）。
  它排在所有易变段之后，前缀缓存不受影响。
- **Added — 任务 / 专家模式（`context.mode`）**：`task`（默认）启用上面两项；
  `expert` 保留全部提示、不注入状态行、不咨询提示闭环。设置页「上下文窗口」新增
  运行模式下拉、静默阈值数字框与状态行开关；`context.mode` 也进了简洁模式白名单
  （同一个开关在两种视图里都必须可改，否则等于骗人）。枚举校验：拼错直接 fail-fast。
- **Observability**：`capabilities.mode` 与 `capabilities.hints`（`tracked` / `silenced` /
  `silencedTags`）进入 `/stats`；`/memory status` 显示运行模式、提示反馈统计与被静默的标签
  ——「一个标签为什么不再出现」必须能从接口回答，而不是靠猜。
- **Tests**：`test/v171.mode.test.js`（7 例）锁定模式默认与枚举校验、8 次空手展示后的单向
  静默且 recall 不复活、静默跨重启持久、有 recall 的标签不被静默、专家模式不咨询闭环也不注入
  状态行、状态行硬上限与 HEAD 存在且排在最后、卫生剔除簿记却保留 854,668 那组教训数字、
  快照时间戳格式，以及真实交接下冷启动块既被清洗又保留结论半句。
  全量 **555/555**（87 个测试文件）。

## [1.7.0] — 2026-11-24

**全链路记忆的第二半：写入侧去重（实体）、检索侧联想（1 跳）、语义侧分层（六维人格）、
隐私侧闸门（secret）、以及“模型不知道自己有哪些工具”的可观测性。**

- **Added — 实体归并（M1 本地半，零 Token）**。新增 `src/entityAlias.js`：
  `entity:` 标签在**写入前**折向已有规范词——先查 `state/entity_alias.json` 字典，
  再判子串包含（已有 `entity:红薯` 时 `entity:烤红薯` 直接折向短词），最后是编辑距离
  （相似度 ≥0.8 且长度差 ≤2，专治拼写错误）。折名结果改写的是**写入形状**，raw 日志照旧
  append-only；同一批写入里连续出现的实体也互通（`_recentEntityWords` 兜住索引未跟上的窗口）。
  折名发生在 `stage()` 内、`_resolveTags()` 之前；早先传原始 tags 会让合并结果被整体覆盖。
- **Added — 别名字典落盘**。`state/entity_alias.json`（schema 1，`writeJsonAtomic`），
  词表可由 Dream 自动扩充，也可人工编辑。
- **Added — 离线同义词学习**。`DreamEngine.learnAliases()`：取过去 24h 新增 `entity:` 词
  （<2 个词直接 skip），走与蒸馏**同一套** fetch 超时/鉴权/熔断设施发一次小请求
  （`maxTokens = max(128, 词数×8+64)`），只接受 `{"aliases":{variant:canonical}}`；
  `sanitiseAliasPairs(..., {known})` 要求 canonical **必须已存在**，否则等于凭空造节点。
  学到新词后 `markDirty()` + `invalidateAdjacency()`，索引重建时旧事件自动折到新节点
  （日志不动，删空节点只是派生视图的事）。
- **Added — 1 跳联想召回（M2）**。新增 `src/tagGraph.js`：`buildAdjacency()` 把共现边编成
  `Map<tag, [{tag,weight}]>`（对称、去重、权重降序、每节点最多 8 个邻居），
  `expandOneHop()` 每条种子只做**一次** `Map.get`——没有队列、没有 visited 集，因此不存在图遍历。
  `recall()` 新增 `adjacency` / `maxAssociativeHops`（默认 1）/ `associativeLimit`（默认 2）：
  >1 直接抛 `MEM_E_INVALID_INPUT: maxAssociativeHops must be <= 1: associative recall is a single
  O(1) lookup, not a graph walk`（空索引也照样抛，参数错误不该被数据量掩盖）；
  0 则完全关闭联想。命中的邻居以 `ASSOCIATION_PENALTY`（0.5）参与打分，
  最相似的 1–2 条 L3 摘要以半权重返回，并在 `associative` 里说明“经由哪个标签、几跳”。
  种子来自三处：显式查询标签、文本分词命中的标签、以及**在查询文本里被点名的实体**
  （`entitySeedsMentioned()`，硬上限 200 次扫描）——所以“红薯怎么做”也能顺着图谱摸到 `topic:吃饭`。
- **Added — 时间窗加成**。`recall()` 的 `recentWindow`（`retrieval.recentWindowTurns`，默认 50 轮）：
  窗口内事件按“离窗口末尾多近”给 1.2×–1.5× 加成。因为上限从 1.3 抬到 1.5，
  剪枝硬上界同步从 `salience × 3.9` 改为 **`salience × 4.5`**（剪枝仍是精确的，测试逐位比对）。
- **Added — 自动指针注入（M3）**。`context.autoInjectIndex`（默认 `{enabled:true, everyNTurns:3,
  maxPointers:3, maxChars:300}`，也接受 `true`/`false` 简写）：每 N 个 user turn 在
  `[Memory Hints]` 之后追加 `[Memory Index]`，格式 `- [memory <eventId>] <tag> · <title>`，
  **绝不注入正文**；单次硬限 300 字符；注入过的 eventId 进入同一个 `injectedIds` 去重池；
  活跃标签签名没变就保持沉默（不重复刷同一批指针）；新会话 / 插件重启后立刻重新布防一次
  ——这正是“重启后上下文空白”那个缺口的补丁。`/memory status` 会报 `[Memory Index]` 状态。
- **Added — L3 六维人格（M2）**。新增 `src/semantic/dimensions.js`：persona / preferences /
  facts-rules / relationships / skills-patterns / boundaries；`upsert()` 接受 `dimension`
  并落 `dim:<dim>` 标签（**标签不变量仍按调用方原始 tags 校验**，`dim:` 不能当免标签后门）；
  未指定时按 tag → 标题 → 关键词推断。`personaTraitsText()` 按维度排序并**逐行剥离生理状态**
  （`PHYSIOLOGY_TERMS`：疲劳/心率/体温/激素…）——“不是人体，是人格”。
- **Added — 隐私闸门（M3）**。新增 `src/privacy.js`：带 `privacy:secret` 标签或
  `meta.privacy='secret'` 的记录，`recall` **默认过滤**并在 `notes` 记 `privacy-withheld:<n>`；
  只有显式 `includeSecret`（工具参数 `include_secret`）才返回；secret 既不进
  `[Memory Index]` 指针，也不做联想种子（不然隐私会从邻边漏出来）。
  判定与打标由调用方（情感插件）负责，本插件只提供接口与过滤。
- **Added — Dream 事实来源（M4）**。蒸馏输出契约扩展为
  `{"summary","confidence","facts":[{"text","source"}],"dimension"}`；`source` 只认
  `user`/`self`，**无主或非法的条目直接丢弃**（绝不默认成“用户说”），机械兜底
  `localDistillation()` 也按事件 role 标注。facts 与 dimension 落进该 L3 记录的 `meta`。
- **Added — 交接摘要结构化（M1）**。`getLatestHandoffSummary()` 在保留 `text` 的同时新增
  `activeTask` / `recentFacts` / `personaTraits` / `lastRawTurns`；`lastRawTurns` 条数由
  `context.handoffSummaryTurns`（默认 4，范围 3–5）控制，**每条都带 role**——不接受无主纯文本。
- **Added — 工具使用证据（M5）**。`runtime.toolUsage` 统计每个工具的真实调用次数，
  `/memory status` 新增「工具使用（本进程）」段；`remember/recall/capture/deep_raw`
  长期 0 次时直接建议 `/memory tools disable`。不新增任何模型请求。
- **Tests**：新增 `test/v170.dimensions.test.js`（7 例）。全量 **548/548**（86 个测试文件）。

## [1.6.9] — 2026-11-22

**全链路记忆机制：写入时归并、检索时联想、装配时只给指针。**
在 1.6.8 的「密文不写入」之后，这一版补上另外三处漏点——
**标签会分裂**（`entity:红薯` 与 `entity:烤红薯` 各自成节点）、
**联想靠自觉**（模型不主动 `recall` 就不会碰到相关记忆）、
**上下文靠运气**（同一件事从不跨轮次自动进入 Prompt）。

- **Added — 本地实体归并（零 Token，写侧）**：新增 `src/entityAlias.js`。`entity:` 标签在
  `stage()` 写入前先折名，三条判据按顺序：① 别名字典命中（`state/entity_alias.json`）；
  ② **子串包含**——已有 `entity:红薯` 时写入 `entity:烤红薯` 直接折向较短的既有词；
  ③ **编辑距离**——相似度 ≥0.8 且长度差 ≤2 时归并（收拾拼写错误）。
  折名记录写进事件的 `meta.entity_merged`（`{from,to,reason:'alias'|'substring'|'fuzzy'}`），
  `entity` 字段同步规范化。**修掉一个真根因**：`_resolveTags()` 原先用原始 tags 覆盖合并结果，
  导致合并看似生效、实际仍分裂出新标签。
- **Added — 别名字典（`state/entity_alias.json`，schema 1，原子写）**：`EntityAliasStore` 提供
  `load/map/list/resolve/learn/status`。索引构建期 `buildIndex()` 通过 `canonicalTag()` 再折一次，
  所以**日志永远不被改写**：所谓「转移旧节点事件、删除空节点」，是索引重建后自然收敛，
  原始记录仍在 `raw/` 与 `log/` 里可查。
- **Added — Dream 学同义词**：`DreamEngine.learnAliases()` 取过去 24h 新增的 `entity:` 词，
  发一个小的 JSON 请求让模型输出 `{"aliases":{"地瓜":"红薯"}}`，经
  `sanitiseAliasPairs(pairs, { known })` 过滤后写入字典——**只允许折向已存在的规范词**，
  否则等于让模型凭空造节点。学完置 `markDirty()` + `invalidateAdjacency()`，下轮读取即生效；
  它排在月记与 Dream **之后**，失败只记 `executeDream().entityAliasError`，绝不拖垮蒸馏。
- **Added — 1 跳共现联想（严格 O(1)）**：新增 `src/tagGraph.js`。`buildAdjacency()` 把
  `state/graph.json` 的共现边折成 `Map<tag,[{tag,weight}]>`（对称、权重降序、每点最多 8 邻居）；
  `recall()` 命中查询标签后只做一次 `Map.get()` 取最强邻居——**不建队列、不记 visited，没有 BFS/DFS**。
  联想语义条目按 `score × 0.5` 返回并标注 `association:{via,penalty,hops:1}`，
  `recall` 结果里的 `associative.{hops,tags,seeds,semantic}` 让「为什么带回了这条」可审计。
  `entitySeedsMentioned()` 会把**查询文本里直接出现的 entity 词**当种子，
  所以 `entity:红薯` 不需要用户显式写标签也能触发联想。
- **Added — `maxAssociativeHops` 硬上限 1**：`assertAssociativeHops()` 在 `recall()`、
  `_recallLocal()` 与工具入口**最先**执行（空索引也照样校验）；`>1` 直接抛
  `MEM_E_INVALID_INPUT`（「associative recall is a single O(1) lookup, not a graph walk」）；
  `0` 可关掉联想。**性能是契约，不是建议。**
- **Added — 时间窗加成**：`policy.retrieval.recentWindowTurns`（默认 50）取最近 N 个事件的时间范围，
  窗口内事件按贴近程度拿 **1.2x–1.5x**（`RECENT_BOOST_MIN/MAX`）。
  因为 `timeBoost` 上限由 1.3 提到 1.5，剪枝上界 `PRUNE_BOUND_FACTOR` 同步 **3.9 → 4.5**
  （否则 `salience × 3.9` 不再是硬上界，早停会剪错）。
- **Added — 自动指针注入（`context.autoInjectIndex`）**：默认
  `{ enabled: true, everyNTurns: 3, maxPointers: 3, maxChars: 300 }`（也接受布尔简写）。
  插件就绪 / 会话切换即布防，**第一轮就**输出 `[Memory Index]` 段；此后每 N 个 user turn 重新布防。
  行格式 `- [memory <eventId>] <tag> · <title>`——**只有指针，没有正文**，整段硬限 300 字符。
  注入过的 eventId 进 `runtime.injection.ids` 去重池；活跃标签签名没变就不再重复注入。
  这是「模型不会主动 recall 怎么办」的答案：不逼它调用工具，只把索引放到它眼前。
- **Changed — 可配置 / 可观测**：`context.autoInjectIndex.{enabled,everyNTurns,maxPointers,maxChars}`
  四个键进 `EDITABLE_CONFIG_KEYS`；`recall` 结果带 `associative` 与 `recentWindow`；
  `memory.status()` 暴露 `entityAliasStatus()` 与 `associativeStatus()`。
- **Tests**：新增 `test/v169.fullchain.test.js`（6 例）——`烤红薯` 因子串包含折进 `红薯`；
  Dream 识别 `地瓜 → 红薯` 且重定向到索引、日志未被改写；查 `红薯` 带回 `吃饭` 的联想摘要且仅 1 跳；
  近期记忆得分高于同权重旧记忆；`maxAssociativeHops > 1` 抛错、`0` 关闭；
  首轮即注入指针、同会话不重复、标签未变仍不重复。
  全量 **541/541**（85 个测试文件）。
## [1.6.8] — 2026-11-20

**写侧护栏：拒绝高熵密文 / 加密载荷。** raw 日志与 L1 事件日志是本插件承诺「永远保留」
的两样东西，而密文块恰恰是唯一无法被召回（没有可搜索的子串）、无法被蒸馏（没有可说的
语义）、也无法被打标的载荷——它只会永久占用保留期与存储预算。这是审计项 A4，自
1.5.7 起挂着「文档已规划但代码未实现」，本版补上。

- **Added — `src/entropy.js`**：纯函数检测器，零依赖。
  - `shannonEntropy(text)`：香农熵（保留 3 位小数）。
  - `detectCiphertext(text, { minRunChars })` → `null` 或
    `{ reason: 'pem'|'base64'|'hex', runLength, entropy, at, sample }`。
  - 三条判据各自有下限：base64 连续 ≥512 字符且熵 ≥4.5；hex 连续 ≥512 字符且熵 ≥3.5；
    PEM 甲壳（`-----BEGIN PGP MESSAGE-----` 等 5 种标记）**即使很短**也拒绝。
  - 保守优先：散文、源码、URL、Windows 路径、低熵长串、短 base64 data URI 全部放行。
- **Added — `MEM_E_ENCRYPTED_RAW_REJECTED`**（`src/errors.js`），details 带
  `{ reason, runLength, entropy, at }`，调用方不必解析消息文本。
- **Changed — 三条写路径统一护栏**：
  - `src/rawStore.js#capture`：在非空校验之后、门槛判定之前检测，**拒绝且零落盘**
    （不入队、不刷盘、分片里不会出现该载荷）。
  - `src/memory.js#remember`：同规则，且**先于**旧的 base64-media 守卫——对一个密文块，
    叫调用方「改用 media_url」是错误建议，正确诊断是「这是密文」。
  - `src/memory.js#captureSessionEvent`：auto-capture 遇到密文时返回
    `{ stored: false, skipped: 'encrypted-blob', reason }`，**不作为 capture 失败刷警告**
    （会话里粘一段密钥不该让日志被 warn 淹没），其他错误仍照旧上抛。
- **Tests**：新增 `test/v168.encrypted.test.js`（8 例）：熵函数基准、7 类正常内容零误判、
  base64/hex/PEM 三判据各自的拒绝理由、raw store 拒绝且磁盘无残留、auto-capture 的 skip
  语义、`remember()` 同规则且普通写入不受影响。全量 **541/541**（85 个测试文件）。
- **Fixed — `/memory maintain` 的计数全是空的**：该命令把 `report.rawArchive.archived`
  与 `report.rawPrune.removed` 当数字插值，而它们其实是**数组**，于是输出成了
  `维护完成：；L2 合并 0 组；冷归档  个。`（分段用空数组拼出来就是空串）。现在统一走
  `count()`（数组取 length、数字取原值），并且只推入有内容的分段；本轮真的什么都没做时
  明确回答「本轮无变更」。新增回归用例（`test/v165.micokernel.test.js` 第 9 例）锁住
  「无空分段 + 冷归档必须带数字」。
- **Docs**：`记忆插件-未完成表.md` 从「2026-11-05 待办审计」重写为「当前状态表」——
  A1–A21 逐项给出关闭依据，13 项关闭、2 项 superseded、2 项并入 M3/M6、4 项明确不做
  （并写明为什么不做），另列仍需外部动作的四项（npm 账号封控等）。

## [1.6.7] — 2026-11-17

**发布链完整性修正 + 索引式提示注入（M1）。1.6.6 在 npm 上的制品（`gitHead 99a07cb`）
是从一份**旧 checkout** 发布的，只带来 Live Compact 修复，**不含** M3（测试跨包解耦）
与 M5（错误码边界）。1.6.7 把这两项送往 npm，并让仓库历史与已发布标签不再分叉；
M1 则是本版的主线功能——每轮 Prompt 不再为记忆**正文**付费。**

- **Added — 外部价格 / 通知接缝（M2）**。`dsh-price-tip` / `dsh-peak-runner` /
  `dsh-notify-plugin` 在本机**并不存在**，因此没有「接线真实 API」可做——凭空猜服务名
  等于发明接口。本版只做**可验证的可选接缝**：
  - `HostBridge.setNotifier(sink)` + `notify({title,text,kind,at})`：没有 sink 时返回
    `{delivered:false, reason:'no-notifier'}` 并只记计数，**绝不发明投递通道、绝不抛错**；
    sink 抛错也只记 `sink-error`，不会污染维护流程。
  - `index.js` 探测一组**约定键**（`priceTip` / `notifier` / `peakRunner`，或 `notify` / `peak`），
    并接受多种方法形状（`isLowValley|lowValley|isLow|price`、`notify|send|post`、
    `isPeak|peak|isHigh`）。外部价格服务优先于内置时间窗；`DSH_DREAM_PRICE` 仍可强制覆盖。
  - `capabilities.externalSeams` 报告**哪条接缝真的接上了**（`{wired, source}`），
    所以「没装」是可见事实而不是静默降级。
  - 一旦通知接缝可用，「Dream 因高峰被推迟」会通过它播报（内含 `dueAt`）；没有接缝时
    这件事仍由持久化队列与 `dream-deferred` 事件表达，行为不变。
  - **排队本来就是实装的**：`index.js` 的 `tick()` 在高峰把 LLM 蒸馏写入 `dreamQueue`
    并在谷时唤醒（`reason: 'peak-hour'`），不是丢弃，本次未改动该逻辑。
- **Changed — 多空间开关的语义澄清（M6）**。`features.multiSpace` 默认 `true`，但只有注入了
  能创建空间适配器的 `orchestrator` 服务时才真正生效——以前这个差异是**静默**的：
  用户以为开了多空间，实际在跑单空间。现在新增 `multiSpaceReason()`，返回
  `'active'` / `'disabled-by-config'` / `'orchestrator-missing'` 三态，
  通过 `capabilities.multiSpaceReason` + `capabilities.multiSpaceRequested` 与
  `panel.spaces.{requested,reason}` 同时暴露，设置页在多空间卡片里直接写明
  「当前被配置关闭：features.multiSpace=false」，不再把「没装适配器」和「你关了它」
  混成一个 `spaces:false`。**开关本身没有改默认值**（改默认会静默改变已部署 profile 的行为），
  改的是可观测性与文档；并有用例锁住「布尔值与理由不可能互相矛盾」。
- **Changed — 索引式提示注入（M1）**。`context.injectMode` 新增两个取值：
  - `index`（**新默认**）：每个记忆块只注入一行指针
    `- [memory <eventId>] 标签 · 标签 · 标题`。正文不进 Prompt，需要细节时用
    `memory_recall` 按 eventId / 标签取。`[Memory Blocks]` 标记名保持不变，因此缓存前缀
    语义不变；规则段多一行「这些是索引指针，正文须调 recall」，**只在 index 模式下出现**。
  - `full`：沿用旧版渲染（正文前 200 字）与旧版计费（整段正文），一行代码即可回退。
  - **窗口计费随渲染形态走**：`ContextEngine.tokensOf()` 在 index 模式下只计指针行，
    在 full 模式下仍计整段正文（旧口径，不动既有调优）；调用方**显式传入的 `tokens`
    永远优先**，折叠与驱逐的排序不变。
  - `index` 模式下 `tokens()` 的实测差异是数量级的：8,000 字符的正文约 2,000 tokens，
    指针行通常 < 60 tokens。
  - `briefing` 块（运营方钉死的策略）**永不降级为指针**，始终整段渲染。
  - 可编辑键新增 `context.injectMode`（`index` / `full`，非法值 fail-fast），设置页
    「上下文窗口」卡片新增下拉；简洁模式下同样可见可存。
- **Changed — 测试与兄弟包解耦（M3）**。`test/orchestrator.js` 先按包名 `dsh-layers-orchestrator/src/*`
  解析、失败再退回同级 checkout（`via: 'package' | 'sibling'`）；22 个真正依赖多空间的用例改走
  `orchestratorTest()`，缺包时注册为 **skipped 并带原因**而不是 import 阶段崩掉整套测试。
  `makeMemory()` 的 `multiSpace` 默认值改为 `MULTI_SPACE_AVAILABLE`，杜绝 `new null()`。
  实测：两包在位 **510/510**（skipped 0）；单独 checkout 时 **454 pass / 0 fail / 56 skipped**。
- **Changed — 错误码边界（M5）**。`dsh-orchestrator` 内两套命名空间是**故意**并存的：
  `MEM_E_*`（从核心搬出去的引擎沿用，客户端 HTTP 映射依赖它）与 `ORCH_E_*`（路由器/去重/联邦/授权）。
  海马体侧新增单一边界 `src/errors.js#fromOrchestratorError()` + `ORCHESTRATOR_CODE_MAP`：
  `ORCH_E_CONSENT_*` → `MEM_E_REQUIRE_USER_CONSENT`（三个都映射到同一处，因为修法是去问人而不是重试）、
  `ORCH_E_SPACE_INVALID` → `MEM_E_SPACE_INVALID`、`ORCH_E_INVALID_INPUT` → `MEM_E_INVALID_INPUT`、
  `ORCH_E_NOT_READY` → `MEM_E_NOT_READY`、`ORCH_E_FEDERATION_CONFLICT` → `MEM_E_FEDERATION_FAILED`；
  **未列入的 `ORCH_E_*` 不会被拍平成 `MEM_E_IO`**，原始码保留在 `details.orchestratorCode` 里可审计。
  映射表同步写进 `dsh-orchestrator/README.md` 的「错误码边界」一节。
- **Tests**：新增 `test/v166.errorContract.test.js`（7 例）与 `test/v167.m1.test.js`（9 例：
  默认 index、指针行构成、index 计费 = 渲染行、full 保留旧渲染与旧计费、显式权重优先、
  briefing 不降级、标题截断与回退、`injectMode` 校验与可编辑、规则段只在 index 出现、
  recall 命中把标签与标题带进窗口且正文尾巴不出现）；
  `test/v156.features.test.js` 新增 M6 用例（`multiSpaceReason` 三态 + 显式关闭优先于
  缺适配器 + 「布尔值与理由不可能矛盾」的交叉断言）；
  `test/v167.m2.test.js`（6 例）锁住 M2 接缝：无 sink 时为 `no-notifier` 的记账型空操作、
  sink 收到 payload 且被计数、sink 抛错只记 `sink-error` 不外溢、`externalSeams()` 如实报告
  「通知与高峰缺席、价格回退本地时间窗」、注入 `notifier` 服务后被自动发现并可用、
  注入 `priceTip` 后外部价格**优先于**本地时钟窗口。
  全量 **541/541**（85 个测试文件）。

## [1.6.6] — 2026-11-16

**发布修正版：1.6.5 在 npm 上发布的是「每轮请求都裁剪工具结果」的版本——那个把上下文
从 10% 悄悄缩到 7% 的缺陷没有随任何已发布制品走出去。1.6.6 补上这条修复。**

> **发布实况（事后核对）**：1.6.6 的 npm 制品 `gitHead 99a07cb` 来自旧 checkout，
> **只含**下面的 Live Compact 修复——M3 与 M5 当时已在主线上、但没有进这个 tarball。
> 那两项随 **1.6.7** 发出。本地 `v1.6.6` tag 已指向 `99a07cb`，与 npm/GitHub 一致；
> `99a07cb` 也已并入 `main` 历史，发布可追溯。
> 1.6.5 同理不可覆盖（`gitHead 28776c7`），其 tag 亦指向该提交。

- **Fixed — 上下文在每轮请求里被悄悄缩水（"从 10% 直接掉到 7%"）**。
  `guardRequest` 曾在**每一次** `agent/request` 上调用宿主的 `toolResultPruner.pruneSession()`。
  宿主的 `pruneContent()` 用的是**预设预算**（ptc 预设 `thresholdChars: 8192` → 4k 头 + 1k 尾），
  而且它**只在 `compaction-basic` 的 `context-overflow` 分支里**才被调用——我们把「溢出时裁剪」
  变成了「每轮都裁剪」，一次 pass 就能掉约 80k tokens。
  现在 Live Compact **只跑本插件自己的保守策略**（`context.liveCompact`，默认 200,000 字符阈值 /
  4,000 头 / 2,000 尾 / 每请求最多 4 个节点），不再委托宿主 pruner；
  回归用例 `the guard never rewrites an ordinary tool result on a healthy request`
  断言宿主 pruner 在健康请求上**一次都不被调用**。
- **Tests**：`test/v164.windowGuard.test.js` 增加上述回归用例（12 例）。全量 **503/503**（79 个测试文件）。

## [1.6.5] — 2026-11-15

**回归微内核：引擎只负责存储、检索与蒸馏，绝不驱动对话；蒸馏只有一个总调度器；
面板的全部能力收进 `/memory` 指令集，且不花一分模型 Token。**

- **Added — `/memory` 指令集（0 Token）**。四条子命令通过宿主的 `commands` 服务注册，
  `commands.execute()` 的语义是「parse and execute a known command **without sending it
  to the model**」，因此不产生任何模型请求（测试用 `fetch` 计数断言为 0）：
  - `/memory resume`：拉取上一次交接摘要并**强制重新注入**当前上下文。它绕过「每会话
    每交接批次只注入一次」的去重（`armColdStartNow()` 先删掉该 `session|epoch` 的投递
    记录再布防），所以用户可以随时把摘要拉回来；没有交接时明确回「没有可恢复的交接摘要」。
  - `/memory maintain`：立即触发一次后台维护（索引重建 / 月记 / L2 合并 / Dream / 冷归档），
    回报各阶段计数；已在运行时直接拒绝而不是排队。
  - `/memory status`：事件数、L3 摘要数、活跃标签列表、会话 token 与窗口来源
    （`host`/`config`/`default`）、静默状态、冷启动队列长度。
    这些数字全部取自面板同一份契约（`panel.global.*` + 索引快照的活跃集合），
    不再各自拼字段——早期实现读错了契约，导致整行显示成 `?`。
  - `/memory mute` / `/memory unmute`：紧急静默 `[Memory Hints]`。静音时**不消费标签**，
    所以解除后提示会原样回来，而不是被会话级去重池吃掉。
- **Fixed — 月记与 Dream 重复咀嚼同一批日记**。L2.5 月记原本挂在 `maintain()` 上，与
  Dream 各走各的调度，同一条 L2 日记可能先被压进月记、再被按标签蒸馏一次。
  现在 **`executeDream()` 是唯一的蒸馏总调度器**：先跑月记（只处理已结束的自然月），
  再让 Dream 处理剩下的材料。被月记吸收的事件 id 记入 `state/months.json` 的
  `promoted` 映射（即 `promoted_to_monthly`），`DreamEngine.collectGroups()` 直接跳过，
  并在报告里给出 `skippedPromoted` 计数。
  **为什么不写进事件本身**：raw 日志是 append-only 的唯一真相源，永不改写；标记放在
  派生状态里，语义等价且可重建。
- **Added — 原子服务接口 `getLatestHandoffSummary()`**。`ctx.get('hippocampus')
  .getLatestHandoffSummary()` 返回 `{ active, state, at, sessionId, summaryEventId,
  agentPreset, tailTurns, text, found }`，纯读：不装配 prompt、不消费 marker、不产生副作用。
  外部路由插件想自己决定「什么时候续上、怎么展示」时用它，而不是去解析提示词。
- **Changed — 微内核边界**。引擎半侧（`index.js` + `src/**`）不含任何宿主 UI 或追加模式
  监听：`autoNewSession` 整链已在 1.6.3 删除，本次用测试把这条边界**锁死**——源码扫描
  禁止出现 `uiWorkspace` / `startSession(` / `sessionStorage` / `appendMode` /
  `onSlot(` / `slots.register(` / `ctx.slots =`。会话控制交给外部路由插件。
- **Fixed — 上下文在每轮请求里被悄悄缩水（“从 10% 直接掉到 7%”）**。1.6.4 的
  `guardRequest` 在**每一次** `agent/request` 上都把宿主 `toolResultPruner.pruneSession()`
  委托执行了一遍。两处都错：
  - 宿主用的预算是 **预设自己的**（ptc: `thresholdChars 8192` → 留 4k 头 + 1k 尾），
    于是一次普通的 20 KB 文件读取在下一次请求就被腰斩；
  - 宿主自己只在 compaction-basic 的 `context-overflow` 分支里调它
    （`this.ctx.get('toolResultPruner')?.pruneSession(agent.session)`），
    「溢出时裁剪」被我们变成了「每一轮都裁剪」。实测一次 pass 可掉 **~80k tokens**。
  现在 Live Compact **只跑我们自己的保守裁剪**：单条 `tool/result` 超过
  `context.liveCompact.thresholdChars`（默认 200,000 字符）才指针化，头部 4k / 尾部 2k
  原样保留、中间换成 `deep_raw` 可取回的指针行。健康的对话**永远不会被改写**——
  宿主压缩链路的裁剪仍由宿主在真溢出时负责。
  新增回归用例锁定：请求里即使注入了假 `toolResultPruner`，`pruneSession` 的调用次数也必须为 0，
  且一条 20k 字符的正常结果不产生任何 surface 改写。
- **Tests**：新增 `test/v165.micokernel.test.js`（8 例）：`/memory` 注册与全部子命令返回
  纯文本、**网络调用数为 0**、静默真的不注入提示、`resume` 在无交接时明确报错且服务接口
  与它同源、`executeDream()` 先跑月记并把日记标进 `promoted`、`maintain()` 不再产出月记、
  已晋升日记在下一轮仍被排除、以及上面那条「无 UI/追加模式监听」的源码扫描。
  `test/flow.test.js` 与 `test/v156.federation.test.js` 的月记断言随调度器迁移改为
  `executeDream()`。全量 **502/502**（80 个测试文件）。

> **发布说明**：1.6.5 发布到 npm 的制品（`gitHead 28776c7`）**不包含**上面那条 Live Compact
> 修复——它是在 1.6.5 发布之后才提交的。该修复进入 **1.6.6**；M3 与 M5 实际进入 **1.6.7**
> （1.6.6 的制品同样来自旧 checkout，只含 Live Compact）。

## [1.6.4] — 2026-11-14

**修复 1M 上下文溢出（`CONTEXT_WINDOW_EXCEEDED`）：交接判定的分母、分子与状态机三处
同时失效，外加单轮超大工具输出没有任何熔断。这是一次独立的安全发版——1.6.3 从未
发布过，它的全部内容已并入本版。**

- **Fixed — 分母错源：接入宿主真实模型窗口**。新增 `src/context/windowGuard.js` 的
  `resolveWindow()`：**宿主适配器上报的窗口优先**（`llm.resolveModelInfo().context.contextWindow`，
  也接受 `tokenMeter.contextPressure().contextWindow`），`context.nativeTokenLimit` 降级为
  用户覆盖，只在宿主不可用时兜底。`panel.session.windowSource` 暴露本次用的是
  `host` / `config` / `default`，事后可审计。此前本机 profile 写的 `8000` 被当成模型窗口，
  模型真实窗口是 **1,048,576**。
- **Fixed — 分子不再靠猜：`used + reserved` 公式**。判定改为
  `used_tokens + reserved_completion_tokens >= window × threshold`。
  已用优先取宿主 `tokenMeter` 的测量值（含系统提示、工具 schema、历史重放），
  `Math.ceil(字符数 ÷ 4)` 的自估降为下限；`reserved` 取本次请求真实的 `maxTokens`
  （默认 256,000）。事故数字 854,668 + 256,000 = 1,110,668 > 1,048,576 现在能直接判出来。
- **Fixed — Fail-Fast 兜底**。新增 `agent/request` 中间件：拿到最终请求配置后重新判定，
  **必定放不进窗口的请求在本地就被拦下**，抛 `MEM_E_CONTEXT_EXCEEDED`，details 里带
  `usedTokens / reservedTokens / projectedTokens / window / windowSource / ratio`，
  并明确写出 “Nothing was sent to the provider”。宿主缺少 `llm` / `tokenMeter` 服务时
  **绝不阻断**（降级为原有行为）。
- **Fixed — 交接状态机死锁（“80% 了却不交接”）**。`checkHandoff()` 里
  `if (marker.active) return base;` 会让首次交接后的同一会话**永远**不再交接
  （1.6.3 移除自动开新会话后，session id 不再变化，marker 就永久 active）。
  改为 `rehandoffDecision()`：同会话压力再涨 ≥5 个百分点（`pressure-growth`）或投影
  ≥95% 硬上限（`near-hard-limit`）时清掉旧 marker 重新蒸馏；不同会话仍走原有消费路径。
- **Added — Live Compact：单轮超大工具输出熔断**。新增 `src/context/liveCompact.js`：
  单个 `tool/result` 的文本超过 `context.liveCompact.thresholdChars`（默认 200,000 字符）时，
  保留头 4,000 / 尾 2,000 字符，中间压成一行指针
  （`[[hippocampus:live-compact: removed N chars … (seq=…, call=…, tool=…)]`），
  原文仍可用 `deep_raw` 取回。走宿主 surface 协议
  （`append('compaction/prune')` + `append('tool/result', { surfaceOp: { op: 'replace' } })`），
  宿主自带 `toolResultPruner` 时优先委托给它。指针化按 code point 切，不会劈开代理对。
- **Tests**：新增 `test/v164.windowGuard.test.js`（11 例）锁定本次修复：宿主窗口优先于配置覆盖、
  引擎 `windowSource` 可审计、`used + reserved` 判定（含那组真实数字 854,668 + 256,000）、
  `nativeState` 优先采用宿主测量值、`rehandoffDecision` 的四种判定、
  超大工具结果的指针化（含代理对不被劈开、`surfaceOp replace` 的实际形状）、
  同会话内 marker 仍 active 时 `checkHandoff` 会续交、以及
  `guardRequest` 在「必超限」时抛 `MEM_E_CONTEXT_EXCEEDED` / 在「放得下」时放行 /
  在没有宿主服务时绝不阻断（降级为原有行为）。
  全量 **494/494**（79 个测试文件）。

## [1.6.3] — 2026-11-13

**配置加载器加固：把 1.6.2 的“旧配置启动阻断”事故固化为引擎能力——先迁移、再严格校验、
必要时安全降级，绝不让 DSH 客户端卡在“正在启动…”。**

- **Added — 冷启动注入可观测性**：`/stats` 新增 `coldStart{ pending[], injected, lastSessionId }`，
  `panel.startup` / `panel.configVersion` / `panel.configWarnings` 与
  `CAPABILITIES.startup` 同源（此前 `toMemoryOptions()` 没把迁移结果传给引擎，panel 报
  `migrated:false` 而 capabilities 报 `true`）。
- **Fixed — 复习队列只报不消费（积压到 337 条）**：`maintain()` 现在按
  `review.consumeBatchSize`（默认 40，上限 200/轮）分批消费到期行，批间
  `await setImmediate` 让出主线程；每批一次 `reviews.advanceMany()` 落盘（不是每条一次写），
  并对该批做一次 `reinforce` 权重强化。`review.autoConsume` 可整体关闭。
- **Fixed — 1.6.2 遗留的两个启动/保留缺陷**：旧 profile（`retentionDays: 30` 且没有
  `archiveAfterDays`）由 `migrateConfig` 派生 `29` 而不是启动失败；`prune()` 现在也会按
  月清理过期的 `.jsonl.br/.zst/.gz` 冷归档（此前只删明文，归档变相突破保留期）。

- **Added — 配置 schema 版本与迁移机制**：`src/config.js` 新增
  `CONFIG_SCHEMA_VERSION = 3`；配置对象可携带 `configVersion`。加载顺序变为
  **`migrateConfig()` → 严格校验**：迁移阶段只做“补值 + 告警”，从不抛错，也绝不覆盖
  用户显式写下的值。缺少 `configVersion` 的旧配置被视为 legacy（`fromVersion: 0`）并
  升级到当前版本。
  - 首次落地的迁移规则：`raw.archiveAfterDays` 缺失且
    `raw.retentionDays <= 新默认值(90)` 时，派生为 `Math.max(1, retentionDays - 1)`
    （即 30 → 29），从而满足 `archiveAfterDays < retentionDays` 的硬约束。
  - 每条迁移都写入 `console.warn`（前缀 `hippocampus/config-migration:`）并携带在
    `config.warnings` 里，`apply()` 再经 `ctx.logger.warn` 输出一次——**迁移永不被静默**。
  - 空配置 `{}` 视为“使用默认值”，不算 legacy，因此内部调用不会产生噪声告警。
- **Added — `strictStartup`（默认 `true`）启动安全网**：显式设为 `false` 时，若严格校验
  抛出 `MEM_E_CONFIG_OUT_OF_RANGE`，引擎会丢弃该越界键、回退到安全值并继续启动，同时
  置 `config.startup.degraded = true`、记录 `degradedReason{code,key,message}`、
  输出 `hippocampus/config-degraded:` 警告，并在 `apply()` 里额外 warn
  `STARTED DEGRADED (strictStartup=false)`。
  - 降级**只**覆盖越界值：`MEM_E_CONFIG_INVALID_TYPE` / `MEM_E_CONFIG_UNKNOWN_KEY`
    仍然 fail-fast（拼写错误不该被宽容）。
  - `strictStartup` 自身必须是布尔值。
- **Added — 启动状态进入可观测面**：`CAPABILITIES.startup` / `CAPABILITIES.configVersion`
  与 `memory_admin action=status` 的 `panel.startup` / `panel.configVersion` /
  `panel.configWarnings`。设置页与运维方可以直接看到“这份配置来自哪个 schema 版本、
  是否迁移过、是否降级启动”。
- **Added — 设置页「简洁模式」（纯显示层）**：设置页顶部新增“简洁模式 / 专业模式”切换。
  简洁模式只渲染四块——**身份、上下文窗口、系统级存储位置迁移、原始回合留存（raw）**；
  raw 卡内再收敛为三项（`raw.mode`、`raw.maxTotalMb`、`raw.compressionEngine`），
  最小显著度 / 保留期 / 冷压缩阈值 / deep_raw 扫描上限全部隐藏。
  - 隐藏是**纯 UI 行为，不碰配置值**：保存时 patch 被过滤为
    `SIMPLE_PATCH_KEYS`（9 个可见键），文件里未显示的项保持原值；新装即默认值，
    专业模式下调过的不会被简洁模式覆盖。
  - 校验同步收敛：只检查可见数字键，隐藏项的越界值不会阻断保存，Cron 非空检查也跳过。
  - 模式偏好存浏览器 `localStorage`（键 `hippocampus:settings-mode`），不进插件配置、
    不影响引擎行为；读写失败一律退回专业模式。
- **Removed — 交接时“自动开启新会话”（`context.autoNewSession*`）**：交接就发生在对话
  中间，宿主会在标记后**继续同一个对话**；客户端再调 `uiWorkspace.startSession()` 只会
  额外弹出一个空对话，在“追加到原对话”的用法下毫无意义还打断体验。因此彻底移除：
  - 配置层：`autoNewSession` / `autoNewSessionPoll` / `autoNewSessionIntervalSeconds`
    三个键从 `DEFAULT_CONFIG`、校验、resolved 与 HTTP 可编辑白名单中删除。
  - `migrateConfig` 会**静默剥离**旧 profile 残留的这三个键并 warn（否则老用户会撞上
    未知键阻断启动）。
  - 可观测面：`CAPABILITIES.autoNewSession` 与 `handoffView().autoNewSession` 删除。
  - 客户端：三个设置控件、`startAutoNewSession()` 轮询器与其 `ctx.effect` 注册全部删除；
    设置页不再渲染任何“自动开新会话”开关。
- **Fixed — 新对话拿不到交接摘要与前几轮原话**（2026-11-13 用户报告）：
  - 根因：冷启动注入是一个**进程级一次性布尔** `coldStartPending`，被**第一个组装
    prompt 的 agent** 抢先消费（子代理、标题生成等），用户真正的新对话拿到的是空。
  - 改为**按会话幂等**：`runtime.coldStart = { pending: Map, injected: Set, lastSessionId }`，
    以 `session|handoffEpoch` 为键；`noteColdStart()` 在「新 session id 的首个
    `session/event`」与「`agent/created`」两处布防（同键复用、已被注入过的直接跳过、
    过期 5 分钟未消费自动丢弃、最多 8 条 pending 有界淘汰），
    `promptState(assemblyContext)` 用宿主传给 `systemPrompt.context` 的
    `assemblyContext.agent.id` 与当前 session id 做匹配，注入后写入 `injected` 集合并
    有界淘汰（64）。**兄弟 agent 先装配不会再吞掉用户的注入**——这是单槽位实现仍会
    踩的坑：标题生成器或子代理随后布防会覆盖并且消费掉用户的那一条。
  - `handoff.json` 标记新增 `tailTurns`：交接蒸馏时把最后 5 轮（role + 文本，每条
    ≤400 字，内存环形缓冲 12 条、跨会话自动清空）写进标记；
    `[Previous Context Tail]` 优先回放这些**原话**（`- user: …` / `- assistant: …`），
    没有 tailTurns 时才回退到最近业务事件。
  - `context.coldStartInjectRecentTurns` 默认由 `false` 改为 **`true`**：只给摘要会让
    新对话接不上具体语境。
  - 即使两个开关全关，匹配到的 pending 也会被消费掉，不会遗留到下一次无关会话。
  - **可观测**：`/stats` 新增 `coldStart{ pending[], injected, lastSessionId }`（`runtime.coldStartView()`），
    运维方不必读 prompt 就能区分“已布防未装配”与“已注入”。
  - **`panel.startup` / `panel.configVersion` / `panel.configWarnings` 与 `capabilities.startup`
    对齐**：此前 `toMemoryOptions()` 没有把迁移结果传给引擎，panel 报的是“未迁移”默认值，
    而 capabilities 报的是真相——同一个进程两处说法不一致，现由 `toMemoryOptions` 一并透传。
- **Fixed — 复习队列只报不消费（积压到 337 条）**：`maintain()` 里
  `ReviewSchedule.tick()` 的结果只被写进报告，**从来没有人推进它**，于是新装用户的
  `state/reviews.json` 里每条都是 `lastAt: null`、`dueAt` 停在初始间隔，队列只增不减
  （现场：`total 346 / due 337`）。两个后果：复习面板永远是“全到期”，且 recall 拿不到
  强化锚点——衰减曲线相当于“写下之后从未被碰过”。
  - 现在 `maintain()` 会真正消费到期行：`_consumeDueReviews()` 取出到期 id，
    **分批**（默认 30–50 条，`review.consumeBatchSize = 40`）调用批量 `reinforce()`
    （权重 1，日志即锚点，不改任何字段），再用 `ReviewSchedule.advanceMany()` 一次性
    推进 `lastAt` / `step` / `dueAt`。
  - **性能防线**：每批之间 `await new Promise(setImmediate)` 让出事件循环，HTTP 路由与
    prompt 组装不会被一个巨大积压卡住；单次维护总量上限 `review.consumeMaxPerRun = 200`，
    再多就跨多次维护轮次排空（报告里的 `remaining` 说明还剩多少）。
  - **一次文件写/批**：新增的 `advanceMany()` 把“逐条 advance = 每条一次读+一次原子写”
    变成“整批一次”，337 条积压不再是 337 次 fsync。
  - 开关：`review.autoConsume`（默认 `true`）可关；`review.enabled: false` 时不会消费。
    失败的批次不中断维护（`lastAt` 保持 null，下一轮自然重试），错误写进
    `report.reviewConsumeError`。三条新键均进入 HTTP 可编辑白名单。
- **Fixed — 1.6.2 遗留的两个启动/保留缺陷（随 1.6.3 一并锁定）**：
  - **旧 profile 启动阻断**：旧配置只写 `raw.retentionDays: 30`、没有 `archiveAfterDays`，
    而 1.6.2 的新默认值是 90，硬校验 `archiveAfterDays < retentionDays` 直接抛错，
    `apply()` 失败 → 插件整体不注册 → `/api/hippocampus/*` 全部 404，设置页永远停在
    “正在启动…”。现在 `migrateConfig()` 在**未显式配置**且冲突时自适应派生
    `Math.max(1, retentionDays - 1)`（30 → 29）并告警；**显式**写下越界值仍然 fail-fast。
  - **`.jsonl.br` 冷归档永不清理**：`prune()` 原先只删明文分片，Brotli/Gzip/Zstd 归档
    变成“保留期之外的永久副本”，等于变相突破 `retentionDays`。现在 `prune()` 按
    `cutoffMonth` 整月删除过期归档，并同步从 `state/raw-archive.json` 抹掉记录
    （返回 `removedArchives`）。
- **Tests**：`test/v163.migration.test.js`（9 例）锁定本次教训——旧配置（仅
  `retentionDays: 30`）可启动且 `archiveAfterDays` 派生为 29；显式冲突在
  `strictStartup: true` 下阻断、在 `false` 下降级启动；降级不吞类型错误与未知键；
  以及 1.6.2 生产 profile 的原始形状可被完整解析。`test/helpers.js` 的夹具改走同一
  迁移步骤，`test/status.test.js` 的 panel 形状契约同步新增三个字段。
  `test/v163.ui.test.js`（5 例）锁定简洁模式契约：`Section` 的 `hidden` 短路、
  14 个专业模式卡片全部带 `hidden: simpleMode`、raw 只剩三项、保存与校验按白名单收敛。
  `test/v163.reviewQueue.test.js`（5 例）锁定复习消费契约：到期行被消费且 `step`/`lastAt`
  前进、强化记录数 == 消费数、超出单轮预算的积压跨轮次排空、`autoConsume:false` 不动队列、
  整批只写一次 `reviews.json`。
  `test/v156.autoSession.test.js` 重写为「该功能已移除」契约（配置无该键、旧 profile
  迁移剥离、路由/能力面不暴露、客户端无轮询器）；
  `test/v160.coldStart.test.js` 重写为按会话注入契约（无标记不布防、摘要+尾部各一次、
  兄弟 agent 先装配不吞注入、两个会话各注入一次、**两条 pending 先布防后装配也各得其份**、
  双关不遗留 pending、tailTurns 优先、stats 暴露 coldStart 状态）。
  全量 **483/483**（78 个测试文件）。

## [1.6.2] — 2026-11-11

**补丁版：修复冷数据归档与保留期的时间冲突，并把“打破日志线性增长”的三层机制并入正式记录。**

- **Fixed — 设置页卡在“正在启动…”并报 `MEM_E_NETWORK: HTTP 404`**（2026-11-13）：
  1.6.2 的强校验 `archiveAfterDays < retentionDays` 与**旧 profile**（`raw.retentionDays: 30`、
     从未写过 `archiveAfterDays`）冲突，`apply()` 抛 `MEM_E_CONFIG_OUT_OF_RANGE`，插件根本没加载，
     所有 `/api/hippocampus/*` 路由缺失 → UI 永远 404。现在：
  - `archiveAfterDays` **未被显式配置**时按 `retentionDays - 1` 派生，并置
    `raw.archiveAfterDaysDerived: true`（旧 profile 可直接启动）；
  - **显式**给出越界的 `archiveAfterDays` 仍然 fail-fast（配置错误不该被静默原谅）。
- **Fixed — 归档文件不受 retention 约束**：`prune()` 原来只删 `.jsonl` 明文分片，`.jsonl.br`
  归档会永久堆积，等于变相突破保留期。现在整月归档的末日晚于 cutoff 才保留，否则连
  `state/raw-archive.json` 记录一起删除，返回 `removedArchives`。

- **修复冷数据归档时间冲突**：冷归档阈值与 TTL 保留期原本互相挤压（`archiveAfterDays` 与
  `retentionDays` 同为 30/90 量级，冷分片常在归档前就被 TTL 删除）。现在默认值上调为
  `archiveAfterDays: 90`、`retentionDays: 365`，并保留 fail-fast 校验
  （`archiveAfterDays` 必须严格小于 `retentionDays`），同时新增 `raw.coldAccessWindowDays: 90`，
  也就是“近 90 天零访问”才允许归档。
- **实施多档保留策略（含遗忘性保存与全保存）**：raw 层保留谱系落地为
  `raw.mode: off | salience | all` ——
  `off` 为不保存（遗忘性保存，仅保留 L1 之上的记忆）、`salience` 为默认的高价值保存、
  `all` 为全保存（受 `maxTurnKb` / `maxBytesPerDay` / `maxTotalMb` 预算约束）；
  另加 `raw.distillPrune`（默认 false）：蒸馏产物覆盖第 i 天、且该分片已出
  `raw.hotWindowDays` 热窗时，允许物理清理 raw 原文，**必经 Tombstone 防复活**。
  L2 继续走同类项合并（`l2Merge`），L3 增加硬熔断 `semantic.maxEntries`（默认 100）+ LRU 淘汰，
  语义层随“事件重要性”而非“对话条数”增长。
- **优化长窗口压缩与高频引用去重**：
  - 冷归档默认改用 **Brotli quality 11**（`.jsonl.br`，极限压缩），`gzip`(9) / `zstd` 仍可选，
    全部来自 Node 内置 `node:zlib`，零外部依赖；读取按扩展名流式解压、命中即停。
  - 高频重复的超长内容（工具 schema / 系统提示块，≥512 字符且出现 ≥2 次）在建索引时
    只存一份到 `templates.json`，事件侧改为 `contentRef` 引用（`src/index/templates.js`），
    索引加载时还原原文；**日志本体不参与替换**，raw 逐行真相、`deep_raw` 与行级游标不受影响。
  - 稀疏行索引（每 64 行采样）继续用于跳过时间窗不重叠的分片并复用 `lineCount`。

### 1.6.2 详细变更

- **Breaking the linear log curve — three layers** (`test/v162.nonlinear.test.js`, 9 cases):
  - **Compression layer**: cold classification is now MULTI-dimensional (age >
    `raw.archiveAfterDays` **AND** zero access for `raw.coldAccessWindowDays` **AND** no
    `pinned` / `status:handoff` / hot-tag record). Defaults move to
    `archiveAfterDays=90`, `coldAccessWindowDays=90`, `retentionDays=365`. Cold
    archives default to **Brotli quality 11** (`.jsonl.br`, "极限压缩") instead of
    gzip; `gzip`/`zstd` stay selectable and all three are Node built-ins.
    Recently-read old shards stay PLAINTEXT for O(1) cursor scans.
  - **Encoding layer (referential dedup, NOT columnar)**: repeated long content
    (tool schemas / system prompt blocks, ≥512 chars, ≥2 occurrences) is stored ONCE
    in `templates.json` at the INDEX layer; events carry `contentRef` instead of a
    duplicate copy. Index loads resolve refs, so readers always see exact content —
    the log itself is untouched (`src/index/templates.js`).
  - **Semantic layer**: raw stops being the only home of truth. `raw.distillPrune`
    (opt-in) lets `maintain()` physically clean raw shards that are outside
    `raw.hotWindowDays` **and** already covered by an L3 summary — always through the
    tombstone path, so nothing resurrects. L3 gains a hard capacity breaker
    (`semantic.maxEntries`, default 100) with LRU retirement recorded as append-only
    `semantic_retire` events.

## [1.6.1] — 2026-11-07

**Version fully un-frozen (user directive 2026-11-07): normal semantic versioning
resumes; 1.6.1 was the release that followed 1.6.0.**

- **Archive month detail UI**: the panel's raw section now shows `indexedShards` /
  `archiveCount` StatCards plus a **collapsible month table** (月份 / 引擎 / 归档大小 /
  归档时间, month-DESC, collapsed by default). `panel.raw` carries `archivedBytes`,
  `totalBytes`, `engines:{gzip,zstd}`, `savedBytes`, `compressionRatio` (null when
  unmeasured) and `archiveMonths[]` with `at`/`bytesBefore`/`bytesAfter`; older hosts
  degrade to “—” instead of breaking the panel.
- **Segment-token audit** (`docs/AUDIT-2026-11-07-segment-token.md`): no P0
  same-segment re-injection exists; the six injection surfaces are documented with
  their dedup mechanisms. Its two P3 items are now IMPLEMENTED:
  - **P3-1** the `[Active Task]` event id also joins the block dedup pool, so one
    event can never be injected both as Active Task and as a recall block;
  - **P3-2** `[Persona & Traits]` is memoized by the L3 shape (`summaryId` +
    `updatedAt` + count); unchanged L3 costs one signature, not a re-render.
- **Raw cold-tier archiving (zero external deps)**: on `maintain()`, daily shards
  older than `raw.archiveAfterDays` (default **7**) are merged per calendar month
  into one `raw-archive-YYYY-MM.jsonl.gz` via Node's built-in `zlib`, then the
  plaintext shard is removed. Archiving runs at most once per month and SKIPS any
  shard that is recently read (`state/raw-access.json`), `pinned`,
  `status:handoff`, or carries a hot active-set tag. `deep_raw` and hash restore
  stream the archive with `createGunzip()` line-by-line (no full read), report
  `archiveErrors`/`notes: archive-corrupt:<name>` for a corrupt archive, and keep
  plaintext `.jsonl` reads unchanged. `raw.retentionDays` default moves **30 → 90**
  and must stay strictly above `archiveAfterDays` (fail-fast otherwise).
- **`/stats` panel: archive + index visualization**: `panel.raw` now reports
  `archiveCount`, `archivedBytes`, `totalBytes`, `archiveMonths`, `engines`
  (`{gzip,zstd}`), `savedBytes` (sum of bytesBefore−bytesAfter), `compressionRatio`
  (null when no measured archive) and `indexedShards`. Each archive records
  `bytesBefore`/`bytesAfter` in `state/raw-archive.json`, so the ratio and saved
  bytes are real measurements, not estimates. The panel gains two StatCards
  (“raw 索引覆盖”, “raw 冷归档”) with graceful “—” for an older host, plus a
  collapsible **archive month table** (月份 / 引擎 / 归档大小 / 归档时间, month-DESC,
  collapsed by default); `archiveMonths` rows carry `at`/`bytesBefore`/`bytesAfter`.
  4 cases in `test/v161.stats.test.js` + 2 UI contract cases.
- **Sparse line index for raw shards** (performance audit item C): one
  `<day>.jsonl.idx.json` per shard, sampled every 64 lines with
  `{line, offset, timestamp}` plus `bytes/mtimeMs/lineCount/minTs/maxTs/sorted`.
  `deep_raw` uses it to SKIP a shard whose time range cannot overlap the window
  (without opening the file) and to reuse `lineCount` for absolute `hit.line`
  numbers (no second pass). Built offline by `maintain()` (50 shards/round,
  progressive), deleted with its shard by `prune()`, and silently bypassed when
  missing, stale (bytes/mtime mismatch), corrupt, or non-monotonic. `stats()`
  reports `indexedShards`. 6 cases in `test/v161.rawIndex.test.js`.
- **Compression-engine selection (zero install)**: `raw.compressionEngine`
  (`gzip` default | `zstd`) + a settings-page engine picker with an
  enable/disable button. Zstd uses Node's BUILT-IN `node:zlib` zstd — nothing is
  downloaded and there is no package to uninstall; "停用" switches back to gzip.
  Archives are `raw-archive-YYYY-MM.jsonl.gz` / `.jsonl.zst`, dispatch is by
  extension, and a legacy gzip archive stays readable after switching to zstd.
  When the runtime lacks zstd the config silently falls back to gzip and
  `capabilities.compression` reports `{engine, fallback, zstd, node}` for the UI.
- **Raw retention tiers documented**: the raw layer exposes exactly three modes —
  `off` (keep nothing), `salience` (default: high-value turns/code/stack/errors only),
  `all` (bounded by `maxTurnKb`/`maxBytesPerDay`/`maxTotalMb`) — plus
  `retentionDays` (default 90) and `pinned` never pruned. README/ARCHITECTURE now
  describe these implemented tiers only.
- **Fixed — settings page rendered blank**: the compression-engine card referenced a
  bare `payload` that only exists in other components' scopes; it now uses the local
  `statsPayload` and the shared `Select` component (not a fake `type:'select'` on
  `Field`). `test/v161.ui.test.js` pins the scope rule so the whole settings page
  cannot be taken down by one card again.

- **Recall bound-based early exit** (performance audit item A): every score is
  `salience × decay × tagAffinity(≤3) × lexicalBoost(≤1) × association(≤1) ×
  timeBoost(≤1.3) × handoff(≤1)`, so `salience × 3.9` is a hard upper bound.
  Candidates are visited salience-DESC and scoring stops as soon as that bound
  cannot beat the current k-th score. `pinned` hits bypass the cut, the best-k
  window keeps the bound exact (ties still visited), and the result reports
  `pruned` + `notes: pruned:<n>`. Complexity unchanged in the worst case
  (`O(K log K)` ordering) but the per-candidate decay/similarity work is skipped
  for the long low-salience tail.
- Regression: pinned decay stays exactly 1 (bypass path), monthly memos unchanged.
- **456 tests green** (64 files).

## [1.6.0] — 2026-11-06

> Version note: 1.6.0 was the FIRST release after the temporary 1.5.7 freeze; the
> 2026-11-07 directive removed all freeze language and resumed normal versioning.
Cold-start wake-up + user-controlled cold-start injection:

- **Anti-"customer service" wake-up** (static `memory:policy` prefix): the model is
  told it has continuous long-term memory, must not open with "how may I help you",
  and should recall the recent topic before replying.
- **`context.coldStartInjectSummary`** (default **true**): on the first prompt
  assembly of a brand-new conversation, inject `[Cold-Start Summary]` — the handoff
  summary event when present, else the top-3 L3 semantic summaries (≤800 chars).
- **`context.coldStartInjectRecentTurns`** (default **false**): inject
  `[Previous Context Tail]` with the last ≤5 business episodes (200 chars each).
- **`[Cold-Start Detected: Active Space=…, Recent Topic=…]`** header when either
  switch is on; the block is volatile-tail only (prompt-cache prefix untouched) and
  is consumed exactly once per new conversation.
- Both switches off → no historical blocks; the static wake-up policy still ships.
- UI: two independent toggles in the settings page's session group; HTTP-editable.
- **416 tests green** (64 files).

## [1.5.7] — 2026-11-04

> Historical note: 1.5.7 shipped under a temporary version freeze; the 2026-11-07
> directive removed ALL freeze language and resumed normal semantic versioning
> (current version: 1.6.2). The sentence below is the historical 1.5.7 statement.

**Version freeze (historical, superseded): 1.5.7 was the shipped release.**
This release folds in everything added after the 1.5.6 draft — Orchestrator
federation/dedupe wiring, read-time merge, cross-space recall aggregation (opt-in
`features.crossSpaceRecall`), durable Orchestrator state, the settings-page GitHub
installer, the verified automatic new-conversation handoff (with configurable
once/interval detection), low-valley Dream Phase 2, space deletion, graph
interaction, and the rest of the 1.5.6 section below. Annotations of the form
`v1.5.6:` below record the version in which a feature was introduced; they are
history, not the current version. **411 tests green** (64 files).

## [1.5.6] — 2026-11-03

**`deep_raw` now scans by line cursor: a huge day shard is never loaded whole.**
The black box is read newest-first in fixed chunks; peak memory is one chunk plus
one partial line (test-locked), not the file size. `hit.line` keeps its absolute
1-based semantics. **411 tests green** (was 303).

### Changed — raw scan / restore (zero-dependency, O(chunk) memory)

- **`readLinesReverse(file, {chunkSize, onBuffer})`** (`src/rawStore.js`): reads a
  file backwards in 64 KiB chunks, yielding one line at a time; the trailing
  newline does not produce a phantom empty line. `onBuffer` reports the live
  buffer size for tests.
- **`deep_raw` scan** rewrote the whole-shard `readFileSync + split` path:
  newest-first, one `JSON.parse` per line, line bytes counted as they are read,
  hit results collected per shard. `hit.line` is computed from the shard's line
  count via ONE extra bounded streaming pass, paid only when that shard produced
  a hit (so a miss costs no counting pass).
- **`restoreByHash`** streams forward via `readline`; **`_loadTombstones`** streams
  synchronously with a `StringDecoder` (multi-byte boundaries preserved);
  **`_hashesFor`** streams asynchronously (so `RawStore.capture()` is now async —
  only internal callers exist; the public `captureRaw()` contract is unchanged).
- **Engine-side result ceiling**: `MAX_SCAN_RESULTS = 500` caps one scan even if an
  embedder passes `limit: 5000`; `budget.maxHits` is reported, `truncated` is true
  when the cap is reached.
- **Observability**: `scanned.peakBufferBytes` exposes the largest buffer the
  scanner ever held (proves the memory bound).

### Added — stability hardening (same 1.5.6, no extra version bump)

- **Recall response cap**: `context.maxInjectTokens` (default 4000, 256–100 000,
  fail-fast) bounds the JSON one recall returns. `Memory.applyPayloadBudget()`
  keeps hits in rank order (the first is always kept), then semantic/temp summaries;
  a cut is loud: `truncated: true`, `payload: {maxTokens, estimatedTokens, dropped}`
  and a `payload-budget` note. Editable over HTTP and rendered in the settings page
  with a tooltip.
- **`Memory.close()` releases resources**: `RawStore.close()` clears the flush timer
  and synchronously persists queued turns before the log closes; `Memory.close()`
  then detaches the scheduler, clears oversized-tag hints and calls
  `IndexManager.release()` to drop the A/B views. Idempotent.
- **Event-loop lag monitoring**: `src/eventLoop.js` (`createLagMonitor`) wraps
  `perf_hooks.monitorEventLoopDelay`; `maintain()` yields 50ms between phases and
  `IndexManager.rebuild` yields between read/build/catch-up/swap once the measured
  max delay crosses 100ms. The report carries
  `eventLoop: {maxMs, p99Ms, meanMs, yields, thresholdMs}`. Honest boundary: a
  synchronous builder cannot be preempted, so the granularity is phase-level and the
  numbers expose an oversized phase.

### Added — pre-ingest tagging (same 1.5.6, no extra version bump)

- **`src/tagging.js` / `extractTags()`**: deterministic anchors derived from content
  shape — named error types (`error:typeerror`), Node errno codes
  (`error:econnrefused`), fenced-code language (`lang:python`), HTTP status
  (`http:500`), file path basename (`file:index.js`) and explicit task statements
  (`task:…`). No LLM, no dependencies, stable ordering.
- **Write gate** (`Memory.stage`): model-provided tags always win; only an untagged
  write runs the heuristic. Tags are deduplicated and capped by `tagging.maxTags`
  (1–5, default 2). Inferred anchors are recorded on `meta.auto_tagged` /
  `meta.auto_tags` (provenance, not a silent rewrite of what the caller asserted).
- **raw stays pure**: the black box still receives exactly
  `{turn_id, timestamp, role, content}` — the test locks the four-field shape.
- **Miss is a warning**: `MEM_E_AUTO_TAG_MISS` goes to the Host log via
  `Memory.setWarnHook` (wired in `index.js`) and increments
  `panel.autoTag.misses`; the write proceeds untagged.
- **Config**: `tagging.autoTag` (default true) and `tagging.maxTags` (1–5), both
  fail-fast, HTTP-editable and rendered in the settings page.

### Added — pinned memory (same 1.5.6, no extra version bump)

- **`remember({ pinned: true })`**: a lesson/experience that must survive time.
  It stores `meta.pinned = true` (provenance included in `content_hash`) and is
  refused with **`MEM_E_PINNED_TAG_REQUIRED`** unless the caller supplies at least
  one tag — an untriggerable lesson would be dead memory.
- **Never decays**: `projectEpisode` exposes `pinned`; `deriveTagTable` gives a
  pinned event `decay = 1`, keeps its tag un-archived, and protected from the
  `maxPostingsPerTag` drop; `deriveActiveSet` admits pinned tags regardless of
  score or the cap.
- **Ranks first**: recall gives every matching pinned record `decay = 1`, exempts
  it from `minScore`, and orders pinned hits ahead of all others
  (`pinned-first:N` note).
- **Observability**: `panel.global.pinned` counts pinned records.
- Tool surface: `memory_remember.pinned` (boolean) is documented and passed
  through; `bulk_ingest` items accept the same field.

### Changed — relevance-first prompt hints (same 1.5.6, no extra version bump)

- **Global "most active tags" map removed from the prompt.** `runtime.promptState()`
  now renders only tags that lexically overlap the CURRENT user turn (max 5), via
  `src/utils/memoryHints.js` (`selectRelevantTags` / `renderMemoryHints`).
  Internal bookkeeping tags (`status:*`, `month:*`, `context:*`, `active_task`)
  are never hinted; no match means the section is simply absent (no padding).
- **Cache-safe placement**: `[Memory Hints]` is rendered AFTER `[Memory Blocks]`,
  so a per-turn hint never disturbs the cacheable prefix (rules only).
- **Input source**: prompt assembly receives no message text, so the plugin tracks
  the last `user/message` from `session/event` (`runtime.lastUserText`); other
  surface events never overwrite it.
- The legacy `renderMemoryMap` / `composePrompt({map})` API remains for callers
  and is still unit-tested, but the plugin no longer injects the map.

### Added — capability flags & microkernel boundary (same 1.5.6, no extra version bump)

- **`features.multiSpace` (default true)** and **`features.crossSpaceTransfer`**
  (default mirrors multiSpace). Both are fail-fast, HTTP-editable and rendered in
  the settings page; turning multiSpace off implies crossSpaceTransfer off, and the
  explicit contradictory combination is refused.
- **Strict single-space mode**: with multiSpace off, every routed read/write whose
  `targetSpaceId` is not `default` answers **`MEM_E_FEATURE_DISABLED`** (before any
  I/O); `createSpace` / `ensureSpace` / `warmup` refuse too, and the `/spaces` route
  reports `['default']` with `capabilities.spaces=false` so the client hides
  create/selector affordances instead of 404-ing.
- **Tools follow the flags**: `space_transfer` / `transfer_to_global` are neither
  registered nor advertised in the prompt section when the capability is off.
- **`Memory.open('/abs/dir')`** is now the single-space form (the Orchestrator owns
  the multi-space walk); the options-object form stays supported.
- **`Memory.warmup({targetSpaceId?, dataDir?})`**: lazy, read-only index warm-up for
  the UI / Orchestrator — no maintenance, no writes; unknown/relative dataDir fails
  fast.

### Added — host lifecycle: compensating Dream (same 1.5.6, no extra version bump)

- **`src/hostBridge.js`** subscribes to the Host's process-local events
  `agent/created` and `session/created` (the "session start" signals) through a plain
  `{on, off}` bus seam, plus `agent/disposed` for teardown.
- **Compensation rule**: on a session start, if no Dream ran for
  `dream.compensateAfterHours` (default 24, 1–720, fail-fast) AND the price window
  permits, run exactly ONE compensating Dream through the shared
  `runtime.runMaintenance('compensate')` gate — never a second concurrent run, never
  a queue.
- **Price is injected, never guessed**: `setPriceProbe(fn)` / `DSH_DREAM_PRICE=low|high`.
  Unknown price + an LLM-backed Dream ⇒ skip (`price-unknown`); unknown + local-only
  Dream ⇒ allowed. A known peak ⇒ skip (`peak`).
- **Observability**: `runtime.hostStatus()` and `/stats`'s top-level `host` report
  `sessionStarts / compensations / skipped / lastSkipReason / dreamDue / lowValley`.
- `enableDream:false` disables compensation; `agent/created`/`session/created` do not
  otherwise affect memory writes (raw capture remains on `session/event`).

### Added — Dream tunables in the settings page (same 1.5.6, no extra version bump)

- The **safe** Dream subset is now exposed to `/stats` + `/config` and rendered in
  the settings page: `useLlm`, `minGroupSize`, `maxGroupsPerRun`, `maxSummaryChars`,
  `maxSourceChars`, `maxEventsPerGroup`, `llmTimeoutMs`, `failureThreshold`,
  `cooldownMinutes`, `compensateAfterHours` (all fail-fast validated).
- **Credentials stay private**: `dream.llm.{baseUrl,model,apiKey}` is neither exposed
  by the routes nor editable over HTTP nor rendered in the form; it comes only from
  the profile or `DSH_DREAM_LLM_*` env. A test asserts the key never appears in the
  `/stats` payload.

### Added — L2 multi-merge (`merged_into`, same 1.5.6, no extra version bump)

- **`src/l2Merge.js`** condenses duplicate same-tag L2 episodes into ONE durable
  record, offline at the end of `maintain()` (after monthly memos; a failure never
  fails maintenance).
- **Pinned and ordinary groups are strictly separated** — pinned merges only with
  pinned; ordinary only with ordinary. A pinned merge keeps `pinned: true` and
  inherits every tag.
- **Text**: earliest/latest time + deduplicated core text (each source capped), the
  whole line capped by `l2Merge.maxSummaryChars` (ASCII ellipsis so identity
  canonicalisation cannot make it longer).
- **Federated metadata**: `meta.global_tags` is copied into the merged record's
  `meta` and **never becomes a tag**, so it cannot enter the sub-space inverted index;
  `projectEpisode` exposes it as `event.globalTags` for the merge layer only.
- **Append-only marking**: sources are recorded as merged in
  `state/l2-merge.json` (`mergedSourceIds`); the log is untouched and originals stay
  recoverable. A second pass merges nothing (idempotent) and `status().panel.l2Merge`
  reports the bookkeeping.
- **Config `l2Merge`**: `enabled` (default true), `minGroupSize` (2–20, default 2),
  `maxGroupsPerRun` (1–50, default 5), `maxSummaryChars` (100–2000, default 400);
  fail-fast, HTTP-editable and rendered in the settings page.

### Added — L3 semantic tag invariant (same 1.5.6, no extra version bump)

- **`SemanticStore.upsert` is strict**: an L3 summary with zero usable tags is
  refused with **`MEM_E_SEMANTIC_TAG_REQUIRED`** — such a summary could never be
  reached by tag-driven retrieval (dead knowledge).
- **Offline paths degrade instead of failing**: delete-consolidation and trend
  promotion derive tags from content heuristics (`extractTags`) and, if even that
  yields nothing, write an explicit provenance anchor (`origin:unlabelled-episode` /
  `origin:unlabelled-trend`). Maintenance and the two-phase delete pipeline therefore
  never break on historical untagged events.
- **Historical data is read-only degraded**: summaries written before the invariant
  remain readable and are marked `degraded: true` in `list()` /
  `semanticSummaries()`; nothing is silently rewritten.

### Added — working mode survives a handoff (same 1.5.6, no extra version bump)

- **Handoff marker carries the Host agent preset** (the UI's “工作模式”): the marker
  written at rollover now records `agentPreset`, fed by the live adapter through
  `memory.setHandoffPresetProvider()`.
- **A new conversation restores it before its first turn**: `agent/created` is a
  serial Host event, so the bridge awaits `agentPresets.select(agent, preset)` for
  `source === 'startup'` from a different session. `resume`, the marker-owner session
  and markers without a preset are never overridden.
- **Never breaks agent creation**: a failed `select` is reported in
  `runtime.lastPresetInherit` and the log, then creation proceeds.
- **Tracking**: `agent-preset/selected` updates the mode; tool boundaries and prompt
  assembly opportunistically read `agents.currentInitiator()` + `agentPresets
  .composedPreset()` and **backfill an older marker** that predates this feature.
- **Observability**: `/stats` exposes `agentPreset` + `presetInherit`, and
  `hostStatus().presetSelections` counts observed selections.

### Changed — physical split: multi-space engine moved out (same 1.5.6)

- **`src/spaces/spaceRouter.js` and `src/spaces/transfer.js` are GONE from this
  package.** The full multi-space router (per-space FIFO chains, lazy child stores,
  `MEM_E_*` validation) and the cross-space transfer engine now live in
  `dsh-orchestrator` (`src/spaceRouter.js`, `src/transfer.js`).
- The core compiles only `src/spaces/singleSpace.js`: the `default` space is the
  owner handle; every named-space operation answers **`MEM_E_FEATURE_DISABLED`** with
  an explicit "install dsh-orchestrator" hint. No silent fallback to `default`.
- **Adapter injection is the wiring seam**: the Host's optional `orchestrator`
  service supplies `createSpaceAdapter({owner, dataDir, openChild})` and `transfer`;
  `Memory.open({spaces|spacesFactory, transfer})` accepts the same seam for embedders.
  Without the service the plugin advertises `capabilities.spaces=false`, registers
  only the eight single-space tools, and `/spaces` reports `default` only.
- A profile with `features.multiSpace:true` but no Orchestrator logs a loud warning
  and runs the strict single-space core (visible in `/stats.capabilities`), instead
  of pretending the capability exists.

### Added — first batch: orchestrator service + 3 experience fixes (same 1.5.6)

- **Orchestrator service registration**: `apply()` now installs a real Host service
  (`ctx.provide('orchestrator', …)` inside `ctx.effect`, so unloading removes it).
  It exposes `createSpaceAdapter`, `transfer`, `dirFor`, `status`, `federation`,
  `dedupe`, `consent` and `router`. The core decides the capability through
  `config.multiSpaceActive(config, hasOrchestrator)`.
- **Reserved system tags isolated from display**: `status:*`, `folded-summary` and
  `active_task` are filtered out of the knowledge graph (`buildGraph` + defensive
  `view`) and the L1.5 tag tree (`rebuildTree` + persisted-tree/ghost filtering).
  The inverted index still keeps them (handoff/recall internals need them).
- **`[Active Task]` injection**: prompt assembly prefers the active handoff summary,
  otherwise the newest event carrying a `task:` tag, and renders it as an
  unconditional top block (`[Active Task]`) once per session.
- **Fallback hints**: `selectRelevantTags` accepts `fallbackTags`; when the current
  input has no lexical overlap (e.g. “继续”), the previous turn's matched tags (max 2)
  are carried into `[Memory Hints]`.
- **Session-scoped injection dedup**: `runtime.injection` keeps per-session `ids` and
  `tags`; hints, `[Active Task]` and recall blocks already injected are filtered on
  later turns. SessionStart and rollover reset the pool, so the next session receives
  the handoff content again.
- **Space deletion (UI + engine)**: `SpaceRouter.deleteSpace(id, {confirm})` closes
  the child handle, evicts its queues/caches and removes the directory (refusing
  `default` and requiring `confirm:true`). `Memory.deleteSpace` / `runtime.deleteSpace`
  gate the same rules (named space only; `MEM_E_FEATURE_DISABLED` in the strict
  single-space core). The HTTP route reuses `POST /spaces` with
  `{action:'delete', space_id, confirm:true}`; an **unknown action is a 400** and
  never falls through to CREATE. The SpaceSelector renders `🗑 删除空间` only for a
  named space AND only when the new **`capabilities.spacesDelete`** handshake is
  true — an old/pre-delete host therefore hides the button instead of answering the
  misleading “空间已存在”. When `capabilities.spaces` is false the entire space UI
  (selector, create/delete, current-space chip) disappears silently.

### Added — local low-valley Dream scheduling (same 1.5.6)

- **No external price plugin required**: `src/priceWindow.js` computes Beijing-time
  peak/valley locally (weekday 09–12 / 14–18 peak; lunch, nights and weekends low).
  Chinese holidays are NOT modelled (the calendar moves yearly); `DSH_DREAM_PRICE=low|high`
  or a Host price probe still override it.
- **The Host bridge gets a default probe** from `isLowValley()`, so a compensating
  Dream skips peaks (`reason:'peak'`) and runs locally in the valley.
- **Idle LLM Dream defers instead of spending at peak**: `runtime.tick()` writes a
  durable `state/dream-queue.json` (`pending, dueAt, reason:'peak-hour'`), emits
  `dream-deferred`, and runs the queued Dream as soon as the valley opens — the queue
  survives a restart, so a missed window is not lost.
- **Config `dream.onlyLowValley`** (default true; fail-fast, HTTP-editable, settings
  toggle). A local-only Dream (no LLM) is never gated by price.
- `/stats` exposes `dreamWindow` (low/reason/nextLowAt), `dreamQueue` and `dreamTimer`.
- **Phase 2 — wake timer + sleep correction**: `src/dreamTimer.js` arms ONE wake-up
  at the queued due time / next valley (injectable timers, `unref`ed). On fire it
  re-reads the CLOCK and the WINDOW: a late wake after an OS sleep is reported
  (`lateMs`, `catchUp`) and runs; a wake that lands in a peak re-arms for the next
  valley instead of spending. Boot arms from the persisted queue, so a queue left by
  a previous run catches up with delay 0. Disposal cancels the timer.
  `dreamTimer` status (arms/wakes/lateWakes/reschedules/runs) is exposed on `/stats`.

### Added — Federation / cross-space dedupe wiring (same 1.5.6)

- **Federation on write**: after a successful write the engine reports the record's
  BUSINESS tags (never `status:*` / `month:*` / `active_task`) to the Orchestrator's
  global `FederationMap` with the space id; a tag seen in two spaces becomes ONE
  global node listing both. A missing/broken service can never fail the write.
- **Dedupe on monthly memos**: `generateMonthlyMemos()` claims `sha256(content)` in
  the Orchestrator's `ContentRegistry` as `monthly:<spaceId>`; a sibling space with
  the identical monthly workload skips its copy and reports
  `monthly.skipped`/`skippedEntries` (owner traceable). Same-space reruns are
  idempotent.
- Services arrive through the existing `orchestrator` adapter extras; spaces carry
  their own `spaceId` (`path.basename(childDir)`), the default space is `default`.
- **Read-time merge on recall**: monthly memos now persist `meta.source_event_ids`,
  and `projectEpisode` exposes `sourceEventIds`. `Memory.mergeRecallHits()` feeds the
  recalled hits through `ContentRegistry.mergeForRead()`: a memo wins over the events
  it owns, duplicate `contentHash` collapses monthly-first, and the payload reports
  `merge: {space,monthly,droppedOwnedByMonthly,droppedDuplicateContent,total}`. Only
  when the Orchestrator dedupe service is present; the pure core payload shape is
  unchanged.
- **Cross-space recall aggregation**: `Memory.recallAcrossSpaces()` queries every open
  space under its own lock, tags each hit with `spaceId`, and folds the union through
  the same `mergeForRead()` (raw hits are requested with `mergeRecall:false` so the
  aggregation sees owned events before the memo hides them). It is **opt-in**:
  `features.crossSpaceRecall` defaults to **false**, is fail-fast (true without
  multiSpace is a contradiction), HTTP-editable and rendered in the settings page.
  Only when `crossSpaceRecall:true` does `runtime.recall()` use this path; otherwise
  the single-space payload is unchanged (`mode` is never `cross-space`).
  `mode:'cross-space'`, `spaces`, `merge` and per-hit `spaceId` are reported.

### Tests

- New `test/v156.rawscan.test.js` (5 cases): newest-first + absolute line number
  (5000-line shard), turn-budget truncation without reading the head, engine result
  ceiling, `readLinesReverse` peak buffer ≤ chunk + one line over a 20k-line file,
  and `restoreByHash` over the streaming path.
- New `test/v156.hardening.test.js` (5 cases): recall payload truncation and
  under-budget pass-through, `maxInjectTokens` fail-fast, `close()` resource release
  and idempotency, lag monitor yield after a 120ms block, maintenance `eventLoop`.
- New `test/v156.tagging.test.js` (7 cases): extraction matrix, untagged write gets
  an anchor and becomes recallable, raw purity (four fields), manual tags win +
  dedupe, miss warning + panel counter, `autoTag:false`, config fail-fast.
- New `test/v156.pinned.test.js` (3 cases): pinned without tags refused and no
  write, one-year decay still `decay=1` + index/tag flags + pinned-first ranking,
  pinned tag stays in the active set after a 400-day maintenance.
- New `test/v156.hints.test.js` (4 cases): selector matrix (match/unrelated/internal/
  empty), hint rendering, prompt tail contains only matching tags after the block
  marker with a stable prefix, `session/event` user turn tracking.
- New `test/v156.features.test.js` (5 cases): flag fail-fast + implied transfer-off,
  strict single-space engine + capabilities/tools absent, transfer-only-off,
  defaults unchanged, `Memory.open(string)` + lazy `warmup()`.
- New `test/v156.host.test.js` (6 cases): price normalisation; session start runs one
  compensating Dream; unknown price + LLM skipped; peak skipped; not-due / disabled /
  in-flight refused; MockHostEnvironment integration through `apply()` + `hostStatus`
  surfaced on `/stats`; `dream.compensateAfterHours` fail-fast.
- New `test/v156.dreamui.test.js` (3 cases): safe Dream subset exposed / credentials
  absent from the payload; tunables editable over HTTP while `dream.llm.*` is not;
  settings page renders the section and offers no credential field.
- New `test/v156.l2merge.test.js` (4 cases): pinned/ordinary strict separation with
  global-tag metadata preserved as meta (never a tag); a lone ordinary record is not
  dragged into the pinned group; `maxSummaryChars` cap + `enabled:false`; config
  fail-fast. Older fixtures disable `l2Merge` so their exact index-count assertions
  stay deterministic.
- New `test/v156.l3tag.test.js` (4 cases): strict upsert refusal; delete-consolidation
  derives `error:typeerror` / `origin:unlabelled-episode` instead of dead knowledge;
  trend promotion derives tags before writing L3; historical untagged summaries are
  readable but `degraded`.
- New `test/v156.preset.test.js` (6 cases): marker records the working mode; a new
  conversation restores it through `agentPresets.select`; older markers are
  backfilled from the live agent; resume / same-session / marker-without-preset never
  override; a failed select does not fail creation; `agent-preset/selected` keeps the
  tracked mode current.
- New `test/v156.singleSpace.test.js` (3 cases): the core works for `default` and
  refuses named read/write/create/ensure/transfer; without the Orchestrator the plugin
  advertises `spaces:false`, registers eight tools and never advertises a dead tool in
  the prompt; injecting the adapter restores ten tools and `spaces:true`.
- Updated: manifest 1.5.5 → 1.5.6; settings page gains `context.maxInjectTokens`,
  the pre-ingest tagging section, Dream tunables and the L2-merge section; editable
  contract gains `tagging`, `features`, `dream` and `l2Merge`; panel contract gains
  `global.pinned`, `autoTag` and `l2Merge`; `plugin.test` prompt contract now asserts
  relevance hints instead of the removed global map.
- New `test/v156.firstBatch.test.js` (5 cases): reserved status tags never reach the
  graph/tag tree; `[Active Task]` from the handoff summary and from a `task:` event;
  fallback hints reuse the previous turn's tags; session dedup blocks the second
  injection and resets on a new session.
- New `test/v156.spaceDelete.test.js` (5 cases): engine deletion with confirm/default/
  missing rules; strict single-space refusal; **`capabilities.spacesDelete` versioned
  handshake** (an old host hides the button, so a delete request can never be
  misread as CREATE); `POST /spaces {action:'delete'}` removes the store and returns
  the refreshed list; unknown actions answer 400 instead of falling through to
  CREATE; the UI source carries the capability guard, the button, the human confirm
  and the default-space guard.
- **Graph interaction layer** (`test/v156.graph.test.js`, 4 cases): Ctrl/Cmd+drag
  pans the canvas (plain drag still moves a node), Ctrl/Cmd+wheel zooms around the
  cursor via a non-passive native listener (plain wheel keeps page scroll),
  double-click on blank space resets the view, and the frozen initial layout runs
  through `separateOverlaps()` so nodes never start piled on top of each other.
  The header/footer advertise the interaction.
- New `test/v156.lowValley.test.js` (4 cases): Beijing peak/valley boundaries and
  next-low computation; `dream.onlyLowValley` fail-fast + editable; a peak-hour idle
  Dream is deferred durably and runs at the valley; the Host bridge probe follows the
  window while `DSH_DREAM_PRICE` remains an override.
- New `test/v156.federation.test.js` (2 cases): business tags federate into one
  global node across spaces while internal tags are skipped; the first space claims a
  cross-space monthly memo and the sibling reports `skipped` with the owner.
- New `test/v156.lowValley2.test.js` (4 cases): peak wake re-arms (never runs); a
  sleep-delayed wake reports `lateMs`/`catchUp`; a past-due queue in the valley arms
  delay 0; runtime integration: peak deferral -> timer fire -> queue cleared and
  `dreamTimer.runs === 1`.
- New `test/v156.readMerge.test.js` (2 cases): a recalled monthly memo drops the
  events it owns and reports merge stats; without the dedupe service the recall
  payload is unchanged.
- New `test/v156.crossSpaceRecall.test.js` (2 cases): a recall returns hits from every
  open space with provenance; a monthly memo hides its owned event even when recorder
  in another space, while the other space still contributes.
- New `test/v156.crossSpaceRecallFlag.test.js` (3 cases): default false + fail-fast
  (`true` without multiSpace is a contradiction, non-boolean rejected); flag true
  aggregates open spaces; flag false keeps the single-space payload.
- **Settings-page GitHub installer**: new `POST /api/hippocampus/orchestrator/install`
  (requires `{confirm:true}`) delegates to the Host's
  `pluginManager.installBundle('git+https://github.com/382quaii/dsh-Layers-Orchestrator.git', {enabled:true})`,
  short-circuits when the service is already present, and reports
  `applied | restart-required | manual | failed`. The settings page ships a
  “从 GitHub 安装 dsh-orchestrator” button (human confirm dialog) plus the repo link;
  without `pluginManager` it shows the exact manual steps instead of failing silently.
- **Automatic new conversation on handoff (verified feasible)**: the Host exposes
  `agents.create/resume` and, decisively, the CLIENT service
  `uiWorkspace.startSession()` — the same action the “+” button uses. A client-half
  controller polls `/stats`, and when `handoff.active && handoff.autoNewSession` it
  calls `uiWorkspace.startSession(undefined, {agentPreset})` once per handoff marker
  (sessionStorage guard, lifecycle-owned interval, capability-guarded no-op on old
  hosts). New config `context.autoNewSession` (default **true**, fail-fast,
  HTTP-editable, settings toggle), plus `context.autoNewSessionPoll`
  (`interval` | `once`, default `interval`) and
  `context.autoNewSessionIntervalSeconds` (5–3600, default 15): the settings page
  now exposes a “按间隔轮询 / 只检查一次” select and an interval slider; the client
  configures its timer from the FIRST stats response (`once` clears the recurring
  timer). The workspace-file handoff scheme is no longer needed and stays documented
  only as a fallback.
- **Fixed — new-conversation failure `tool "subagent" is already registered`**:
  handoff preset inheritance no longer calls `agentPresets.select()` when the new
  session is ALREADY composed with the marker's preset. A redundant recompose
  re-mounted the preset's `@deepseek-ai/dsh-tool-subagent` row and aborted session
  creation; the skip is recorded as `presetInherit.reason='already-composed'` and
  locked by a regression test in `test/v156.preset.test.js`.
- **Persona section + generic custom decay (v1.5.7)**:
  - `[Persona & Traits]` is its own prompt section (`name:'persona'`, **order 100**),
    rendering the ≤10 highest-confidence L3 semantic summaries (live store read, not
    the recall cache). The memory block/policy/reflection sections keep 2450/2455/2460.
  - `service.remember()` accepts **`customDecayRate`** (finite, 0 < rate ≤ 10) OR
    **`customHalfLifeDays`** (integer 1–36500), never both. The value is normalised to
    `meta.decay_rate`, projected as `decayRate`, and applied as
    `effectiveHalfLife = policyHalfLife / decayRate` for THAT record only. No
    tag-prefix logic exists anywhere in the engine — an emotion plugin decides the
    semantics by passing the parameter.
- **Cross-plugin `ctx.provide('hippocampus', service)`** (user decision 2026-11-05:
  in-process service only, NO HTTP write surface): `apiVersion=1`, `ready()`,
  `capabilities()` (declares `l3Traits:10` plus per-method support), `remember()`
  (L2-only; non-L2 layers are redirected with a warning; returns
  `{status,eventId,eventTime,duplicate}`), `recall()`, `runMaintenance(source)`
  (never queues: a running pass answers `MEM_E_MAINTENANCE_RUNNING`; manual passes
  are rate-limited to 30 s while `cron` bypasses), `stats()/handoffView()/
  promptState()` read-only snapshots and `onDispose()` hooks. The service disappears
  with its plugin fiber; later calls answer `MEM_E_SERVICE_DISPOSED`. New codes
  `MEM_E_MAINTENANCE_RUNNING`, `MEM_E_SERVICE_DISPOSED`, `MEM_E_FEDERATION_FAILED`
  are registered append-only (8 cases in `test/v157.service.test.js`).
- **Durable Orchestrator state**: `<root>/state/orchestrator.json` now persists the
  global federation map and the monthly-memo claims (atomic tmp+rename on every
  mutation); it is loaded before the services become observable, and a corrupt file
  is treated as empty instead of failing activation — a restart no longer forgets
  cross-space dedupe.
- Full suite: **411 tests / 411 pass / 0 fail**, 64 test files. Orchestrator:
  **31/31** (`service` + `spaces` deletion + `persistence` round-trip/corrupt state).
  **Installed locally**: desktop profile gets a `link:` dependency + an ordered patch
  insert BEFORE the hippocampus entries, so the service exists at activation. Two
  Cordis constraints were fixed on the way: `apply()` must return **undefined**
  (the return value is treated as an effect → `TypeError: Invalid effect`), and the
  service is registered directly with `ctx.provide` (itself an effect). The market
  catalog still does **not** list it: that needs an npm publish / catalog submission.
- Added `docs/RELEASE-1.5.6.md`: release notes + the exact push/tag/npm/market
  commands that require the operator's credentials (none executed here).

## [1.5.5] — 2026-11-03

**Offline Dream distillation: an optional LLM pass that can never take Dream down.**
Same-tag L2 records are distilled into one durable, provenance-carrying record.
The LLM leg uses **Node's built-in `fetch` only** (charter v2.0 #1: still zero
dependencies); endpoint / model / key are injected through config or
`DSH_DREAM_LLM_*` env and are never hard-coded, logged, or returned by HTTP.
Every failure — no config, network down, timeout, non-JSON — silently degrades to
the deterministic local merge and records `MEM_E_DREAM_LLM_FALLBACK`. **303 tests
green** (was 295).

### Added — Dream LLM distillation (`src/dream.js`, `Memory.executeDream`)

- **Structured output**: the model must answer JSON `{"summary","confidence"}`;
  `summary` is capped at `dream.maxSummaryChars` (default 200). Fenced code,
  non-JSON, missing fields and over-long summaries are all treated as LLM failure.
- **Zero-dependency transport**: Node's global `fetch` against an
  OpenAI-compatible `/chat/completions`; `Authorization: Bearer` only when a key is
  configured. No SDK, no `node-fetch`, no new `package.json` dependency (test-locked).
- **Absolute timeout**: `AbortController` + `Promise.race` under
  `dream.llmTimeoutMs` (default 15s); the timer is always cleared in `finally`.
- **Local fallback**: earliest/latest time + deduplicated core text, capped to
  `maxSummaryChars`. Degradation warns `MEM_E_DREAM_LLM_FALLBACK` and is visible in
  `status().panel.dream.lastFallback`.
- **Provenance**: the distilled record always carries
  `meta.source_event_ids` (deduped, sorted) and `meta.distilled_by` (`llm|local`);
  a re-run never merges the same source twice (`state/dream.json` bookkeeping).
- **Circuit breaker**: `failureThreshold` (default 3) consecutive failures open the
  breaker for `cooldownMinutes` (default 60); afterwards a half-open state allows
  exactly one probe — success closes it, failure re-opens. Exposed as
  `panel.dream.circuit`.
- **Single-flight + serial**: a concurrent `executeDream()` is refused
  (`dream-in-flight`); within one run groups are processed strictly serially, so a
  slow provider can never exhaust connections or accumulate queued work.
- **Offline only**: `executeDream()` is called exclusively from the `dream` branch
  of the maintenance gate, after `maintain()` converged; the online
  `recall`/`remember` paths never touch the network.

### Config

- New `dream` group (fail-fast validated): `useLlm`, `minGroupSize` (2–50),
  `maxGroupsPerRun` (1–50), `maxSummaryChars` (40–2000), `maxSourceChars`
  (80–4000), `maxEventsPerGroup` (2–50), `llmTimeoutMs` (500–120000),
  `failureThreshold` (1–20), `cooldownMinutes` (1–1440), and
  `llm.{baseUrl,model,apiKey}`. The `llm` block is deliberately **not** part of the
  UI/HTTP config projection, so a credential can never leak through the panel.

### Tests

- New `test/v155.dream.test.js` (8 cases): no-config local fallback with full
  provenance; LLM success (URL/header/body/JSON parse); non-JSON degradation;
  fetch timeout degradation; single-flight refusal; circuit open → no fetch →
  half-open single probe → close; `dream` config fail-fast matrix; `package.json`
  dependency red line.
- Updated: status-panel contract gains `dream`; manifest 1.5.4 → 1.5.5.
- Full suite: **303 tests / 303 pass / 0 fail**, 41 test files.

## [1.5.4] — 2026-11-02

**Hotfix: the automatic handoff state machine can no longer wedge a session, and
recursive handoff summaries are cut off at the source.** Incident: recursive
`交接摘要` generations inflated the ratio past the native window and a handoff that
failed could leave the machine stuck, blocking new sessions. **295 tests green**
(was 286).

### Fixed — state machine (no deadlock, Fail-Fast with graceful degradation)

- **`checkHandoff()` never rejects**: a distillation error, a timeout (default 5s,
  injectable per call) or a marker-write failure degrade to a `state:"failed"`
  marker carrying `summaryError` and return immediately. The next session starts
  regardless.
- **New-session transition resets everything**: `observeSessionTokens()` always
  establishes the new session's own baseline, consumes a marker belonging to a
  different session, and **releases `_handoffInFlight`**, so a hung handoff guard
  can never own the next session. A same-key restart (estimate halved after reset)
  is treated as a new baseline too.
- **Stale marker consumption happens before early returns**, so a fresh session
  cannot inherit "handoff active" forever.
- **Outer watchdog in `_maybeAutoHandoff()`** in addition to the inner one: even if
  `checkHandoff` itself hangs, the in-flight flag is released in `finally`.

### Fixed — recursion

- **`_distillHandoffTail()` refuses handoff content** by tag (`status:handoff`) and
  by the `交接摘要` text prefix, in both the live-context path and the indexed
  fallback. Output is hard-capped at 1200 characters; the idempotency key includes
  the timestamp so distinct epochs never collide. (No more summary-of-summary.)
- **`status:handoff` is internal**: 2% weight in normal recall and excluded from the
  recent-memory list, so real facts always outrank handoff bookkeeping.

### Added — escape hatches and cleanup

- **`Memory.resetSessionState()` / `memory_admin action=reset_session` /
  `POST /api/hippocampus/session/reset` / settings-page 「强制重置交接状态（逃生舱）」**:
  clears the live token baseline, the in-flight guard and the active marker. It
  rewrites only `state/`; durable memories are untouched.
- **`Memory.repairHandoffSummaries()` + `scripts/repair-handoff.mjs`
  (`npm run repair-handoff`)**: finds recursive/excess handoff generations
  (recursive = >=2 `交接摘要` markers) and parks them in the two-phase
  `pending_delete` queue. Dry-run by default; `--reset-marker` consumes a stuck
  marker.
- Panel session status now exposes `handoffState` / `handoffDegraded` /
  `handoffErrorCode`; a degraded handoff is visible in the status bar instead of
  silently locking.
- New error code **`MEM_E_HANDOFF_FAILED`**.

### Tests

- New `test/v156.handoff.test.js` (9 tests): recursion refused by tag/prefix and
  fallback path; throwing/hanging distillation degrades without rejecting; new
  session resets ratio and releases the stuck guard; handoff summary ranking and
  list isolation; `resetSessionState` preserves memories; repair dry-run + pending
  delete; admin tool + HTTP escape hatch (route table 8).
- Route contract 7 → 8, manifest 1.5.4.
- Full suite: **295 tests / 295 pass / 0 fail**, 40 test files.

## [1.5.3] — 2026-11-02

**Hotfix: space creation no longer exposes a raw `MEM_E_SPACES: HTTP 404`, and
invalid/conflicting space names are rejected by the ENGINE with
`MEM_E_SPACE_INVALID`.** Incident: a new client bundle called
`/api/hippocampus/spaces` against a host process that predated the route (the same
process also 404s `/memories`). Fixed on three layers plus a route-drift test.
**286 tests green** (was 270).

### Added — release hygiene

- **Benchmark Protocol v1 (`scripts/bench-protocol.mjs`, `npm run bench`)**: the only
  sanctioned way to publish a throughput number. Each measured run gets a fresh
  `os.tmpdir()` store, one discarded same-process warmup precedes 5 measured runs,
  and the report carries MEDIAN + min/max/spread. It makes no speed assertions
  (a shared/AV-scanned machine must report, not fail), so single-run noise cannot
  become an architecture conclusion again. Replaces the deleted single-run
  `scripts/confidence-ab.mjs`.
- **Multi-space fixed-overhead coverage (`test/v154.release.test.js`)**: N=10
  physical spaces — bounded per-space boot (<500ms median), lazy root boot
  (`spaces.open=[]`, children never eagerly opened), uniform per-space storage
  (max/min ≤1.35), linear total bytes (≤1.3×N), per-space fixed overhead <256KB.
- **Dead config removal**: `context.minInjectConfidence` is gone end-to-end
  (default/validation/projection, HTTP-editable key,
  `applyConfidence`/`MIN_INJECT_CONFIDENCE` retrieval pass, recall
  `confidence`/`lowConfidence` annotations and low-confidence notes, obsolete A/B
  script). Supplying the old key fails fast with `MEM_E_CONFIG_UNKNOWN_KEY`
  (`details.removedIn = "1.5.3"`), so a profile cannot keep believing it works.
- Test watchdog default 30s → 60s (the in-process suite boots real stores/spaces and
  legitimately takes ~15–25s; the watchdog now only fires on real hangs).

### Added — tool schema pruning

- **`tools.disabled` config (default `[]`)**: every registered tool definition costs its
  JSON schema in prompt tokens on EVERY turn (~1.1–1.2k tokens of baseline tax). A
  closed suffix vocabulary (`remember/checkpoint/recall/capture/bulk_ingest/reinforce/forget/space_transfer/transfer_to_global/admin`)
  lets an operator prune low-frequency tools; `remember`/`recall`/`admin` are CORE
  and cannot be disabled. A typo/prefix/full name, a core tool, or a duplicate aborts
  config resolution with **`MEM_E_INVALID_TOOL_NAME`** (fail-fast, never silently
  ignored). The register wrapper skips disabled suffixes AND the `memory` prompt
  section stops advertising them, so the schema prune cannot lie to the model.
  Editable over HTTP (`tools.disabled`) and rendered in the settings page as a
  checkbox catalog with core-不可关闭 / low-frequency tooltips. Takes effect on the
  next host start/reload (tool registration happens at activation).

### Fixed

- **Route-drift lock**: a new test parses the client `API` constant table and
  proves every path equals the backend `MEMORY_API` value verbatim, and that the
  registered route table contains them all. Adding a route on one side without the
  other now fails CI instead of 404-ing in production.
- **Capability handshake**: `/stats` (ready AND booting) and `GET /spaces` now carry
  `capabilities: { version, spaces, memories, transferConsent, multiSpace }`.
  The client checks `capabilities.spaces` BEFORE calling `POST /spaces`; if the
  host is older it shows a version hint and disables the action instead of firing a
  request that 404s. `memories` is gated the same way (old host → "当前宿主版本不
  支持记忆列表", not `MEM_E_MEMORIES`).
- **Human error copy**: every space-create failure now renders a complete sentence.
  404 / route-missing / network → `创建失败：底层引擎未响应，请检查版本或联系架构师`;
  invalid name → `创建失败：空间名称无效——需以小写字母/数字开头，只能含 a-z 0-9 . _ -（最长 64）`;
  duplicate → `创建失败：空间「33」已存在，请换一个名称`; reserved → `创建失败：该名称是
  系统保留名，请换一个`. The `MEM_E_SPACES: HTTP 404` template is gone from the bundle.
- **`MEM_E_SPACE_INVALID` (400)**: `validateNewSpaceId` + `Memory.createSpace` reject,
  before any directory/JSONL write: empty/whitespace, wrong charset (`Bad`, `bad id!`,
  path separators, `..`, `.`), >64 chars, trailing dot (Windows alias), Windows
  device names (`con`, `nul`, `com1`, …), `default` (always exists), an existing
  space (conflict), and a non-directory path collision. Creation returns `201`,
  conflicts/invalid ids `400 MEM_E_SPACE_INVALID`.
- Fresh spaces are created from `POST /spaces` with a strict non-idempotent
  `runtime.createSpace`; the lazy `ensureSpace` used by transfer keeps its
  idempotent semantics.

### Tests

- New `test/v153.spaces.test.js` (7 tests): client↔backend route-path equality
  (the anti-404 lock), a real dispatch through the CLIENT path against the
  registered host route table (handler answers 201, never a router 404),
  invalid/reserved matrix, engine conflict-before-write, HTTP 201/400 + capability
  handshake, human-copy mapper (no raw 404), capability gating for old hosts.
- Updated: `POST /spaces` assertions 200 → 201 strict creation; manifest 1.5.3.
- Full suite: **286 tests / 286 pass / 0 fail**, 39 test files (includes
  `v154.release.test.js`).
- **Note (deployment)**: the live host process observed during the incident still
  404s `/spaces` and `/memories` — it must be restarted/reloaded for the new routes
  to serve; until then the new client degrades with the version hint above instead
  of a naked 404.

## [1.5.2] — 2026-11-02

**Architecture correction: physical storage migration vs. business-data transfer
are now physically decoupled, and the UI has a real global SpaceSelector.** The
v1.5.0/v1.5.1 UI mixed two unrelated concerns and let the user type
`target_space_id`/`event_ids` by hand. Fixed and locked by tests. **270 tests
green** (was 263).

### Changed — UI (module decoupling)

- **Physical dataDir migration extracted** into `StorageMigratorUI`, a SYSTEM/DATA
  MANAGEMENT section at the bottom of the settings page. It owns only the A/B
  double-buffer state machine: `POST { dataDir }` → `202 state=migrating` → copy →
  verify → swap, old directory kept as a backup. No event ids, no spaces.
- **Business cross-space transfer removed from the settings form**: the manual
  `event_ids` / `target_space_id` text inputs, the copy/cut buttons and the
  inline confirmation are gone. Business transfer now exists ONLY in the panel's
  regulated flow (below).
- **Global `SpaceSelector`** in the panel header: a dropdown of the physical spaces
  (friendly labels: 默认空间 / 工作空间 / 私人空间 / 全局空间, unknown ids verbatim)
  with `＋ 新建空间` (creates an EMPTY space — never a copy). The selection is
  app-global (`spaceStore` + `space-changed` bus event), so the panel and the
  settings page follow it.
- **Every UI read follows the selected space**: `useMemoryStats`, `useGraph` and
  `useRecentMemories` append `?space=<id>`; the backend routes `stats`, `graph` and
  `memories` to that physical store. Memory list, graph, L1 log/index counts, L2.5
  quarantine, L3 semantic count, L1.5 tag tree and the session status bar are all
  that space's only — switching spaces cannot blend views or contexts.
- **Regulated cross-space flow (UI_TASK_3)**: check memories in the current space →
  `移动到…` → dialog step 1 states `即将向 [目标空间] 发起迁移请求` → step 2 is the
  SECOND explicit consent (`二次确认 · 安全红线`, with the cut warning when 剪切) →
  only then is `user_approved: true` sent. Target is a dropdown of known spaces,
  never a free-text id.
- `h(StorageMigratorUI)` is a separate component, so the two state machines can no
  longer share draft state or validation.

### Added — backend routing

- **`GET/POST /api/hippocampus/spaces`**: list the router's spaces / create an empty
  one (`space_id`). The selector and `＋ 新建空间` use it.
- **`?space=<id>` on `/api/hippocampus/stats` and `/api/hippocampus/graph`**:
  `runtime.uiPayload(spaceId)` / `runtime.graphPayload(spaceId)` return that space's
  panel/graph via `Memory.status({ targetSpaceId })` and
  `Memory.graphForSpace({ targetSpaceId })`; a new space reports zeros (empty), so a
  switched view is never a fallback to the default store.
- `Memory.ensureSpace()` (root router) and `runtime.spaceList()`.
- Panel status `panel.spaces.current` now reports the SELECTED space (was always
  `default`), and `stats`/`graph` responses carry a top-level `spaceId`.

### Security (unchanged red line, stricter transport)

- The HTTP transfer route no longer fabricates consent: it forwards
  `user_approved` from the request and the ENGINE gate rejects a request that lacks
  it with `MEM_E_REQUIRE_USER_CONSENT`. The UI only sets the flag after step 2. An
  agent tool call and a raw POST that "bypasses the UI" therefore hit the same
  wall.
- `dataDir` migration Fail-Fast strengthened: `validateMigrationPaths` now also
  rejects an existing non-empty target (`MEM_E_MIGRATION_TARGET_BUSY`) and a
  non-directory target (`MEM_E_MIGRATION_PATH`) synchronously, before a 202/job.
  The old store remains authoritative on any rejection.

### Tests

- New `test/v152.refactor.test.js` (7 tests): dataDir validation matrix
  (missing/relative/same/inside/root/non-empty/non-dir) + `startMigration`
  fail-fast with the old dir intact; space isolation for stats/graph/memories/
  session/recall with `?space=`; `ensureSpace` empty space + spaces route;
  unauthorized transfer blocked at engine AND HTTP, authorized passes; UI wiring
  (SpaceSelector header mount, checkbox flow, no manual inputs, isolated
  StorageMigratorUI).
- Updated contract assertions: HTTP routes 6 → 7 (spaces), transfer route requires
  explicit `user_approved`, settings order now context → space/session → system
  storage, cut second-confirmation now lives in the panel dialog, manifest 1.5.2.
- Full suite: **270 tests, 270 pass, 0 fail**.

## [1.5.1] — 2026-11-02

**Security patch: cross-space transfer now requires EXPLICIT user consent.** Moving
memories between spaces is a data-egress action, not a memory optimisation. Two
independent locks (prompt + engine), plus a human-only UI path. **263 tests green**
(was 254).

### Added

- **Prompt red line (`memory:policy`)**: a static `【🚨最高安全红线】` block forbids
  the model from calling `memory_space_transfer` / `memory_transfer_to_global` on
  its own judgement, sympathy, or "better cross-device sharing". The only allowed
  trigger is a direct user command in the current conversation; when unsure the
  model must ask `您需要我把这条信息同步到其他空间吗？`. It also documents the
  `user_approved: true` retry protocol for `MEM_E_REQUIRE_USER_CONSENT` and states
  that the intercept is never a one-off obstacle to bypass.
- **`memory_transfer_to_global` tool**: copy/move memories from a space into the
  canonical `global` space, with the same privacy screen, raw_turn stripping, fresh
  target ids and consent gate as `memory_space_transfer`. Both tool schemas expose
  `user_approved` and their descriptions carry the security warning.
- **`context.requireExplicitConsentForTransfer`** (default **true**, validated
  boolean, HTTP-editable and exposed in the settings page): the operator's master
  switch for the engine gate. The settings toggle explains the risk.
- **`GET /api/hippocampus/memories`** (`limit`, `space`): bounded recent-memory
  projection (`eventId`, `day`, `tags`, `snippet`) used by the panel's per-memory
  detail rows. `Memory.recentMemories()` is read-only and index-snapshot based.
- **UI per-memory 分享/转移 button**: the panel now lists the 20 most recent
  memories with a human-initiated transfer dialog (target space, copy/cut toggle,
  second confirmation for cut). It calls the transfer route directly — **bypassing
  the model entirely** — and the browser request is the consenting human.

### Fixed / Security

- `Memory.transferEvents()` now throws
  **`MEM_E_REQUIRE_USER_CONSENT`** with the fixed message
  `[系统拦截] 跨空间传递需要用户明确授权。请向用户确认后再试。` when
  `context.requireExplicitConsentForTransfer` is true and the call does not carry
  `userApproved === true`. The gate runs **before** space ids are validated, before
  any store is opened, before content is read and before any pending-delete record
  is written, so a refused call is provably side-effect free.
- `POST /api/hippocampus/transfer` is documented and implemented as the **human
  channel**: it marks `userApproved: true` itself (same-origin authenticated
  browser request). The agent half cannot reach HTTP routes, so a UI click needs no
  model involvement and a model call still hits the gate.
- The consent gate is strict: `userApproved` must be the boolean `true`; the
  config value must be a boolean (a string like `"yes"` fails fast).

### Tests

- New `test/v151.consent.test.js` (9 tests): default-on config + fail-fast type
  check; engine gate fires before validation/IO (invalid target still answers
  CONSENT, nothing parked, source untouched); agent tool blocked then succeeds only
  with `user_approved: true`; `memory_transfer_to_global` same contract; explicit
  config opt-out; engine-level facade contract; prompt red-line markers; HTTP route
  marks consent; UI 分享/转移 + direct-API contract.
- Intentional contract growth updates: tools 9 → 10, HTTP routes 5 → 6, v150 UI
  route/transfer assertions extended with `userApproved`, manifest 1.5.1.
- Full suite: **263 tests, 263 pass, 0 fail**.

## [1.5.0] — 2026-11-02

Tag-explosion defence, physical multi-space routing, session handoff and the
cross-space transfer API. The plugin stays deliberately permission-free: the
complex permission choreography belongs to the future Orchestrator plugin, while
this engine owns only physical memory. **253 tests green** (was 200).

### Added — module 1: tag-explosion defence (P0)

- **`index.maxPostingsPerTag` (default 500, 1–100000)**: derives the inverted index
  with a hard physical cap per tag. When a tag exceeds it, the retained pointers are
  chosen by `salience desc -> eventTime desc -> eventId asc` and re-sorted for
  retrieval (`eventTime desc`, then id). `eventCount`, `mass` and `lastSeen` are
  still aggregated over **all** events, so the counts the degradation layer reports
  are honest; only the in-memory posting pointers are dropped (the JSONL log is
  untouched and rebuildable). Tags expose `postingsLimit` / `postingsTruncated` /
  `postingsDropped`; index stats expose `postingsTruncated` / `postingsDropped`.
- **Recall degradation for oversized tags**: an EXPLICIT query tag holding more than
  50 memories (`TAG_OVERFLOW_THRESHOLD`) is not expanded into the candidate pool.
  The response carries `oversizedTagHints: [{ tag, total, code:
  'MEM_E_TAG_OVERFLOW', hint: '[系统提示] 发现关于 [tag] 的记忆共 N 条，数据量过大。
  请提供更精确的 startTime/endTime 或使用 deep_raw 查阅。', window }]` and the
  course-block fallback is suppressed so the flood cannot re-enter through the back
  door. If the caller insists (a second recall on the same tag), only the **3 most
  recent** summaries are returned (`oversizedRecent: true`,
  `oversized-tag-recent:3`). Graph neighbours of an oversized tag are never woken.
- **`deep_raw` super-tag gate**: a query touching a tag with more than 500
  associations (`SUPER_TAG_THRESHOLD`) without `start_time`/`end_time` now throws
  **`MEM_E_TIME_RANGE_REQUIRED`** (narrow queries keep the old
  `MEM_E_INVALID_INPUT` contract). One authority decides: the tool no longer
  pre-validates the window.

### Added — module 2: multi-space routing & session handoff (physical layer)

- **Config** `context.autoSpaceFollow` (false), `context.autoRolloverEnabled`
  (true), `context.autoRolloverThreshold` (0.85, 0.5–0.99),
  `context.nativeTokenLimit` (8000, 512–1000000) — validated fail-fast, editable
  over HTTP and in the UI.
- **`SpaceRouter`** (`src/spaces/spaceRouter.js`): `targetSpaceId` on
  `remember`/`recall` routes to an isolated physical store
  (`<dataDir>/spaces/<id>`, `default` = the existing store, so every old path is
  byte-identical). One FIFO promise chain **per space**: same-space operations are
  serialised, different spaces run concurrently (a single global lock would
  reintroduce the cross-space stalls spaces exist to remove). Ids become directory
  names, so `^[a-z0-9][a-z0-9._-]{0,63}$` is enforced and a typo fails with
  `MEM_E_INVALID_INPUT` instead of silently writing into the default space.
  `runMany` acquires in sorted order (no ABBA deadlock).
- **Qwen native fidelity**: `ContextEngine.nativeState()` reports
  `mode: 'native' | 'layered'`; below `nativeTokenLimit` nothing is folded (folding
  is a layered-mode operation), above it the L1.5 layered fold runs. The legacy
  `maxTokens` paging threshold is untouched.
- **Automatic handoff (转生)**: when the session reaches
  `autoRolloverThreshold x nativeTokenLimit`, the tail is distilled into ONE durable
  L1.5 summary (`status:handoff`), `state/handoff.json` is marked active and the
  `memory-state` prompt appends `[交接标记] … 本插件不能保证一个会话永生不死，只能
  保证人格不死。`. A new session consumes the marker. Handoffs are idempotent (one
  summary per handoff) and self-trigger from the `session/event` stream and from
  tool boundaries. With `autoRolloverEnabled: false` no marker is written and
  ContextEngine force-evicts at 95% (`reason: 'native-force'`, down to
  `target x nativeTokenLimit`).
- **Panel/status**: `panel.session` (`mode`, `tokens`, `nativeTokenLimit`,
  `threshold`, `remainingTokens`, `rolloverEnabled`, `handoffActive`, …) and
  `panel.spaces` (`current`, `ids`, `open`) are part of the UI contract.

### Added — module 3: atomic cross-space transfer

- **`memory_space_transfer` tool** (`event_ids`, `target_space_id`,
  `transfer_mode: 'copy' | 'move'` default copy, optional `source_space_id`) and
  `Memory.transferEvents()`.
- **Safety rails enforced by the engine, not the caller**: privacy screening aborts
  the whole batch with **`MEM_E_PRIVACY_BLOCKED`** (ID cards, CN phones, bank cards,
  emails, credential assignments, PEM private keys; matched bytes never leave the
  scanner) before any write; `raw_turn` / `rawTurn` / `raw_*` pointers are stripped
  from meta at every depth; the TARGET space regenerates `event_id`s
  (`dedupe:false`, never reuses the source identity) and tags copies
  `transferred:from:<source>` + `transferred:to:<target>`.
- **State difference**: `copy` leaves the source untouched (`state: 'retained'`);
  `move` parks the source ids in the **two-phase pending_delete queue**
  (`state: 'pending_delete'`, `dueAt`, cancellable with `restore`) only after every
  target write succeeded — never a direct physical delete, and a partial target
  failure leaves the source untouched.
- **HTTP**: `POST /api/hippocampus/transfer` (same-origin, validated body) for the
  UI migration button.

### Added — module 4: UI

- **Space panel**: soft-follow toggle (`context.autoSpaceFollow`), auto-rollover
  toggle, trigger-ratio slider, native-window field, single-tag index cap control,
  and a live status bar: `[当前: 原生模式 | 剩余 X Tokens 触发交接]` (also
  `分层折叠` / `已交接` variants).
- **Migration interaction**: copy/cut (复制/剪切) toggle next to the transfer button;
  choosing 剪切 requires a **second confirmation warning** before any request is
  sent.
- **Philosophy footer** (bold, bottom of the settings page): **本插件不能保证一个
  会话永生不死，只能保证人格不死。**
- **Subtraction**: the tag search box uses the host-native Enter key only — no
  debounce, no timer, no effect. `filterGraphByQuery` is pure and testable; the
  force layout is not re-run by filtering.

### Changed

- `uiConfig` exposes `index`; `Memory.applyLiveConfig()` projects a validated config
  onto the facade **and every open child space**, including the context engine's
  native/rollover overrides.
- `Memory` opens child spaces lazily with the same policy input; `close()` closes
  children first; a child failure never blocks the rest.
- The `memory-state` prompt only gains the handoff block when a marker is active,
  so the cache-stable prefix is unchanged in the common case.

### Tests

- New files: `v150.index.test.js` (truncation/degradation/super-tag gate),
  `v150.space.test.js` (per-space concurrency, native boundary, forced eviction),
  `v150.transfer.test.js` (copy/move state difference, privacy, raw_turn strip,
  fresh ids), `v150.ui.test.js` (bundle contract, helpers, no debounce, footer,
  transfer route), `v150.lifecycle.test.js` (Qwen mode, threshold handoff, marker
  consumption, `targetSpaceId` isolation, ninth tool surface),
  `v150.config.test.js` (new groups, ranges, HTTP editability).
- Intentional contract updates in old tests: 8 -> 9 tools, 4 -> 5 routes,
  `panel.session`/`panel.spaces` added to the panel snapshot, manifest 1.5.0.
- Full suite: **253 tests, 253 pass, 0 fail** (old 200 cases included unchanged).

## [1.4.3] — 2026-11-02

Two measured blockers from the 2026-11-02 handoff, both fixed and locked by tests.

### Added

- **`raw.maxScanTurns` config (500–50000, default 5000)**: `deep_raw`'s scan budget
  was a hidden constant and is now a validated, UI-editable knob (`raw.maxScanTurns`).
- **`stage()` / `commitMany()`**: remember is now a `stage -> commitMany` composition.
  `stage()` validates and builds a record (identity + idempotency, no log/index I/O);
  `commitMany()` performs ONE durable append, ONE ledger checkpoint and ONE index
  delta for a whole batch. `bulkIngest` uses it, so a 50-item chunk is one write
  instead of 50.
- **`memory-state` prompt is now composed** via `composePrompt`: stable rules →
  `[Memory Map]` (active tags + counts) → `[Memory Blocks]` (the only per-turn
  volatile tail). The old single-line `briefing()` is no longer the prompt body
  (it changed on every write and broke the prefix cache). Full-chain tests lock the
  prefix to be byte-identical before/after a recall injects a block.
- **`scripts/confidence-ab.mjs`**: local A/B benchmark for `context.minInjectConfidence`
  (100 noise + 10/3 relevant; characters, hits, low-confidence hints, mis-degraded
  relevant memories). Run it with `node scripts/confidence-ab.mjs`.
- **Crash-restart test**: kills the process inside the 200ms checkpoint window
  (cancelled timer, no `close()`), reopens the same directory, and asserts the fresh
  instance reports `stale` (`unflushed-bytes`), rebuilds the index and can recall the
  unflushed tail.

### Fixed

- **`injectRecall()` crashed on any L3 semantic hit**: it used `summary.id` while
  `rankSemantic()` returns `summaryId`, so a recall with a distilled summary and
  `context.injectPrompt` failed with `MEM_E_IO: ContextEngine.inject requires an id`.
  Now it uses `summaryId ?? id` and skips invalid summaries. Found by the new
  prompt/tag-tree full-chain test.
- `logStore.status()` now exposes `unflushedBytes` (shard size minus manifest bytes)
  so an unclean shutdown cannot hide the uncheckpointed tail behind equal counters.

### Changed

- **`deep_raw` scans NEWEST-FIRST** (per shard, tail to head). The old head-first
  scan burned its whole budget on the oldest 5000 turns of a day file — in a 10k
  shard the newest turn could never be found. A hit beyond the window now returns
  `truncated: true` with a note instead of pretending the turn does not exist.
- **Buffered log append**: the hot path keeps one append handle without fsync +
  manifest rewrite per record. A 200ms checkpoint (and `close()`, and any
  rewrite/compaction) fsyncs and publishes the manifest; `status().unflushedBytes`
  plus the boot check make a mid-burst crash visible as stale instead of silently
  "up to date".
- **Identity ledger checkpoint is debounced** (500ms / `close()`): it is a derived
  startup hint rebuilt from the log, so rewriting it per append was pure O(n²) cost.
- **Index appends are lazy**: `applyRecords` records the delta and marks the view
  dirty; the next `snapshot()` folds it once. N writes cost one index build, and
  read-your-writes still holds because the fold happens on the read path.
- **Briefing is dirty-driven**: a write marks the prompt-state line stale; the next
  `briefing()` / panel poll rebuilds it once instead of every append.

### Measured

- Sequential `memory.remember` x1000: **119/s -> 9104/s** (8.4s -> 110ms).
- 10,000-line raw shard, newest query: **0 hits -> 1 hit** (`deep_raw` now starts at
  the tail; hash restore and redaction regression-guarded).
- **`deep_raw` tail-scan bias documented**: beyond `raw.maxScanTurns` (default 5000)
  per shard, only the newest N turns are covered; older history needs a larger budget
  or time-window pagination (`end_time` moved backwards). `truncated: true` + notes
  always say so.
- **Confidence A/B (measured)**: `minInjectConfidence=0.6` cuts the tool payload by
  **49.7%** (10 relevant / 100 noise) and **75.8%** (3 relevant / 100 noise), with
  **0 relevant hits mis-degraded**; the prompt window only shrinks when the top-8
  contains noise (0% vs 59.7% in the two scenarios), so the honest claim is
  "long-tail payload + anti-hallucination", not "always fewer prompt tokens".
- 197 tests green (was 189); after the prompt/tag-tree full-chain wiring and the
  crash-restart test: **200**.

## [1.4.2] — 2026-11-01

### Added

- **L1.5 标签层级树**: hierarchical tags (`tech/frontend/vue3`) now have a
  three-level lifecycle — immortal roots, leaves that die when their reference
  count reaches zero, and mids that enter a grace window when they lose their last
  child. A mid inside that window is a **ghost**: it can be revived by a new leaf,
  and it is what the UI's history view shows. The tree is a **derived cache**
  (`state/tag-tree.json`) built by `maintain()` from the converged index; the
  previous cache is carried forward (`refCount = 0`, orphans dropped) so the
  lifecycle is observable across maintenance runs. Deleting the file loses only
  ghost history.
- **Bounded prune queue**: dead leaves are queued and consumed one
  `tagTree.pruneBatchSize` batch per maintenance run; the remaining queue is
  persisted in the same atomic write, so a 10k-leaf storm drains across runs
  instead of causing a maintenance storm.
- **Anti-hallucination recall degradation**: a `memory_recall` hit reached only
  through a fading mid is **removed from `hits` entirely** (body, snippet and score
  never reach the model or the prompt window) and replaced by one metadata hint per
  mid: path, count, remaining grace days and the exact `deep_raw` time window. A
  query that names a fading mid with no live episode returns a `count: 0` hint
  instead of silence.
- **`panel.tagTree`**: node/root/mid/leaf/ghost/queue counts for the Web panel, and
  `GET /api/hippocampus/graph` now returns `tagTree.ghosts` in the same response as
  the cached graph.
- **UI**: `tagTree.*` sliders with numeric boxes and hover tooltips in the settings
  section; ghost nodes rendered in the force graph as translucent dashed circles
  hanging under their parent root, with a `仅活跃 / 历史全貌` toggle that cross-fades
  them via CSS opacity (the force layout does not re-run when toggling).
- **Config `tagTree` group** (fail-fast, editable over HTTP and in the UI):
  `midHalfLifeMultiplier` (1–10), `midGracePeriodDays` (7–180),
  `pruneBatchSize` (10–500), `leafDecayFloor` (0–1). `midHalfLifeMultiplier` is the
  only source of the mid half-life — no silent hard-coded lifetime.

### Changed

- `maintain()` now rebuilds/prunes/persists the tag tree after the index
  generation converges; a tag-tree failure is reported as `report.tagTreeError`
  and can never fail maintenance or block recall.
- `applyConfig` now projects the validated config onto the running `Memory` facade,
  so live UI edits (raw limits, tagTree lifetimes, …) actually reach the running
  objects instead of waiting for a reload.
- `pruneBatch` re-derives decay against the pass's `now` (a frozen build-time score
  made grace windows meaningless), rejects `O(mids × nodes)` rescans, and keeps
  parent child counts truthful when a mid dies.

## [1.4.1] — 2026-11-01

### Added

- **Prompt discipline (soft interception)**: a static `memory:policy` section tells
  the model to prefer `memory_recall` for history/files/system facts, and to treat
  a `[Slimmed]` response as an invitation to answer from the summary unless the
  `recovery_hash` must be dereferenced.
- **Own-tool output slimming**: `memory_recall`/`memory_admin` responses over the
  budget (default 2000 tokens) are captured to raw first, then returned as
  `{slimmed, summary, topics, key_entities, recovery_hash, hint}`; the hint points
  at `memory_recall(mode="deep_raw", hash=…)`, which restores the exact payload.
- **Retrieval confidence**: hits below `context.minInjectConfidence` (default 0.6)
  carry a short hint instead of their full body, plus a `low-confidence-hints:N` note.
- **Write flood guard**: writes above 80% of `storageBudgetMb` throw
  `MEM_E_WRITE_FLOOD`; `memory.bulkIngest` chunks 50 items per await and ships as
  `memory_bulk_ingest`.
- **raw.captureRatio** (0 | 0.5 | 1): deterministic sampling by content hash;
  ratio 0 disables capture and `deep_raw` returns an explicit warning.

### Changed

- `memory_recall` gains `hash` (exact raw restore) and confidence fields; deep_raw
  results honour the token budget before returning.
- `promptLayout` composes stable rules → memory map → `[Memory Blocks]` tail.

## [1.4.0] — 2026-10-31

### Added

- **Raw-turn forensics (`memory_capture`, `memory_recall mode:"deep_raw"`)**: a
  separate day-sharded JSONL store (`raw/`) that is never indexed, never loaded at
  boot, and never touched by normal recall. Gated by `raw.mode` (default
  `salience`: high-salience, code, stack traces, tool output, or `force`), deduped
  by content hash, secret-redacted, and capped by `maxTurnKb` (head+tail
  truncation), `maxBytesPerDay`, `maxTotalMb`, and `retentionDays` (pruned by
  maintenance; code shards keep 90 days). `deep_raw` scans newest→oldest under a
  byte/turn budget and reports `truncated: true` instead of pretending it saw
  everything.
- **Spaced repetition**: engine-owned schedule (`1,2,4,7,15,30` days) persisted in
  `state/reviews.json`; `maintain()` reconciles due items and `reinforce` advances
  the step. Exposed as `memory_admin action="reviews"`.
- **Two-phase delete**: `forget` parks the event for `delete.graceHours`
  (default 24) in `pending_deletes`; `restore` cancels it, and `maintain()`
  promotes expired requests into the 4-phase pipeline. Unknown ids now fail
  immediately, before parking.
- **UI data-dir migration**: `dataDir` is editable in the settings page. Saving it
  takes `.migration.lock`, returns HTTP 202 with `state=migrating`, copies with
  `fs.promises.cp` in the background, verifies `recordCount` on both sides, and
  only then switches and reloads the store. A mismatch removes the target and
  keeps the old store authoritative; the source is never deleted.
- New config groups: `raw.*`, `delete.graceHours`, `review.enabled`,
  `migration.timeoutMs` (all fail-fast validators, UI tooltips included).
- **Raw-turn black box (minimal schema)**: each line is exactly
  `{turn_id, timestamp, role, content}` — no tags, salience, decay, event ids,
  graph links, session ids or metadata. Addressing is by `(day file, line number)`;
  append-only keeps lines stable (the one lawful line-pointer exception).
  Writes are queued and flushed in batches (10 records / 1s), never sync.
- **Read-side redaction**: the shard keeps 100% plaintext (forensic integrity);
  secrets are redacted when `deep_raw` returns snippets, before any text reaches a
  model prompt. README states local storage is plaintext.
- **Tombstones**: a committed purge appends `raw_tombstone {hash, timestamp}`;
  scans skip tombstoned content hashes (no resurrection).
- **deep_raw constraints**: `start_time` and `end_time` are mandatory (missing →
  `MEM_E_INVALID_INPUT`), results are capped by `raw.maxResultTokens` (default
  1000) and carry the truncation notice when cut.
- **TTL**: maintenance deletes whole day files strictly older than
  `today - raw.retentionDays`; today's shard is never touched. Raw bytes are
  surfaced as `panel.storage.rawBytes` and counted in the dashboard ring.
- **Automatic raw capture**: the plugin subscribes to `dsh-session`'s
  `session/event` and stores every user/assistant surface message verbatim
  (`raw.autoCapture: true`). The Host-injected `Current runtime context.` block is
  stripped out of `content` and kept (truncated) in `metadata.runtimeContext`, so
  `deep_raw` stays signal-clean. Tool output is opt-in (`raw.captureTools: false`),
  **except failed tool results** (`isError`), which are always captured as
  `kind: "error"`. Budgets, dedupe and retention still apply.

### Changed

- Panel adds `raw`, `reviews`, and `pendingDeletes`; the settings page renders a
  migration progress card while `state=migrating`.
- `Memory._scheduler` cron now reads `runtime.config` per tick, so a hot config
  update changes the schedule without a restart.

## [1.3.1] — 2026-10-30

### Fixed

- **Cold-start 404 (root cause)**: `webServer` is provided by the web-app row, which
  activates *after* this plugin's `apply()`. The old code called
  `ctx.get('webServer')` once and silently skipped registration when it was
  absent — every cold start had no routes, while a warm reload worked. Route
  registration now lives in `ctx.inject(['webServer'], child => …)`, so the child
  fiber activates the moment the service appears and the routes are always
  mounted. Verified live (404 → 200) and covered by a deferred-inject test.
- **Front-end death spiral**: a bodiless 404 used to be synthesized into a JSON
  error, which the old retry counter treated as a protocol failure and gave up
  after six attempts. `getJson` now keeps "no JSON" distinct, and the pure
  `decideRetry` policy retries bodiless 404s with exponential backoff (capped at
  5s) for up to 10 minutes before surfacing `MEM_E_BOOT_TIMEOUT` with a manual
  reconnect button.
- **Diagnostics**: `apply()` prints `[Hippocampus] Route registered at <iso>
  (<paths>) phase=<phase>` when the routes are mounted, and
  `[Hippocampus] Route registration FAILED: <reason>` if the service never
  provides one.

## [1.3.0] — 2026-10-30

### Added

- **Context folding (推币机)**: blocks evicted from the context window are no longer
  dropped. A light rule folds the most recent batch into one `folded_summary`
  episode tagged `status:folded` — extracting names, task statements and core
  conclusions — and writes it back to the L1 log.
- **Graph association (在线联想)**: when a query touches a tag, retrieval reads the
  cached graph and pulls that tag's three strongest neighbours into the candidate
  pool with an explicit `penalty: 0.5`; such hits are marked `association.via` and
  can never outrank a direct hit.
- **Monthly memos (月记)**: `maintain()` condenses a finished natural month into one
  `status:monthly` episode. Memos do not decay (`decay = 1`) and are pulled in
  first for fuzzy historical queries ("上个月", "2023-10", "去年" …).

### Changed

- HTTP routes are now registered **before** tools, prompts and scheduling inside
  `apply()`, so a page that wins the boot race hits a live handler answering
  `state=pending` instead of a 404. The Host-side assumption is documented in the
  code: `apply()` awaits nothing, and route service is expected once it returns.

## [1.2.0] — 2026-10-30

### Added

- **`memory_checkpoint`** (`task_id`, `progress`, `updated_at`): exactly one active
  heavy task. A new checkpoint demotes the previous one, one not refreshed for
  seven days is demoted by `maintain()`, and `memory_admin action="active_task"`
  reads it straight from the index — the active-set cap of 200 does not apply.
- **Multimodal pointers**: `memory_remember` accepts `media_url` (absolute path or
  http(s) URL) plus `media_type` (`image|video|document|audio`). Inline base64 in
  `content` is rejected with `MEM_E_INVALID_MEDIA` from 256 consecutive base64
  characters; 200 characters is still ordinary text.
- **`decay.halfLifeDays`** (default 30, 7–365) and **`activeSet.cap`** (default 200,
  100–1000): both declared in `DEFAULT_CONFIG`, validated fail-fast by
  `resolveConfig`, projected into `policy`, and editable from the settings page.
- **State handshake**: every route response now carries `state`
  (`pending|in_progress|ready|failed`), and the UI retries on `state` rather than
  on the HTTP status. A bodiless 404 during boot is treated as `pending` for a
  120s grace window (the routes are only mounted once the Host runs `apply()`).

### Changed

- Writes before READY are refused loudly: `POST /api/hippocampus/config` answers
  `409` with `MEM_E_NOT_READY` and the current state; tools already answered
  `MEM_E_NOT_READY`, and their error details now include `state` and `retryable`.
- The settings page covers the full editable surface (18 keys), with the documented
  hints for `storageBudgetMb`, `context.maxTokens`, `decay.halfLifeDays` and
  `activeSet.cap`; saving before READY is disabled in the UI and rejected by the API.

## [1.1.0] — 2026-10-29

### Added

- **Graph dragging**: nodes are movable with pointer events. The dragged node is
  pinned for the duration, coordinates are mutated in a ref and painted straight
  to the DOM (no `setState` per frame), and release unpins it and runs a short
  alpha relaxation over its 1-hop neighbourhood. A pointer travel under 4px is
  still a click, so selecting a label can never move the node by accident.
- **`storageBudgetMb`** (integer, default 50, range 10–1000): the storage ring's
  budget is now configurable instead of hard-coded, and the ring recomputes the
  moment the value is saved.
- **Full settings UI**: every editable config key is in the settings section —
  switches for booleans, bounded number inputs, a select for
  `identity.eventTimePolicy`, and a text field for the maintenance cron. Saving
  posts one dotted-path patch through the same fail-fast validator as startup;
  a rejected value shows a red banner with the `MEM_E_CONFIG_*` code and nothing
  is applied. A successful save broadcasts `config-changed` so the panel
  refetches stats and graph immediately.

### Fixed

- Dotted config paths deeper than one level (`identity.eventTimePolicy`,
  `retrieval.topK`) now nest correctly instead of producing a literal key.

## [1.0.0] — 2026-10-29

First public release. The package was previously developed under the working
names `@local/dsh-memory` / `Layers-Hippocampus`; the data directory is
unchanged and legacy folders are migrated automatically.

### Added

- **Layers**: append-only event log, rebuildable tag index (A/B generations),
  day diaries, independent semantic layer, L2.5 trend quarantine with promotion
  and burst detection.
- **Identity discipline**: canonical `content_hash`, `event_id =
  hash(content_hash + event_time + occurrence_index)`, separate idempotency
  index, tombstones that survive log compaction.
- **Context paging**: token budget, eviction thresholds, cumulative saved-token
  accounting persisted in `state/context.json`.
- **Maintenance**: one gate for cron and Dream (`runtime.runMaintenance`), no
  queueing and no backfill; a missed window is skipped, not replayed.
- **Config fail-fast**: `enableDream`, `dreamIdleMinutes`, `enableReflection`,
  `graphMaxEdges` (100–2000, default 500), cron, context and temp ranges are
  validated by `resolveConfig`; HTTP hot updates go through the same validator.
- **Async startup state machine** `pending → in_progress → ready | failed`, with
  `POST /api/hippocampus/retry` and a UI retry banner.
- **Offline knowledge graph**: built at the end of `maintain()` from the index
  (log minus tombstones), per-node Top-N neighbours, global weight order, cached
  at `state/graph.json`, hard cap 2000 edges.
- **Web UI**: sidebar icon, main panel (SVG storage ring, stats, force-directed
  graph with progressive reveal), and a settings section.
- **HTTP API** (same-origin, behind the Host's browser auth):
  `GET /api/hippocampus/stats`, `GET|POST /api/hippocampus/config`,
  `GET /api/hippocampus/graph`, `POST /api/hippocampus/retry`.
- **Tests**: 106 in-process cases (Node `node:test`) covering identity,
  retrieval, L2.5, maintenance, migration, routes, graph and the client bundle
  contract.

### Security

- The UI never receives credentials and never calls agent tools; every number is
  read through the Host's authenticated JSON routes.
- The graph route returns at most `graphMaxEdges` edges from a cached file — no
  query language, no path input.

[1.0.0]: https://github.com/382quaii/dsh-Layers-Hippocampus/releases/tag/v1.0.0
