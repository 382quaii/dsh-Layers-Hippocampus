/**
 * Configuration: one schema, strict validation, fail-fast.
 *
 * Rules enforced here (and nowhere else — a second, laxer validator is how
 * "silently clamped" bugs get in):
 *
 *   - Unknown keys are rejected. A typo must not be ignored.
 *   - Deprecated keys are rejected with a migration hint, never mapped silently.
 *   - Enumerations accept only their listed values (`CONFIG_UNKNOWN_ENUM`).
 *   - Numbers are range-checked (`CONFIG_OUT_OF_RANGE`); nothing is clamped.
 *   - `maintenanceCron` must parse AND be able to fire (`CONFIG_INVALID_CRON`).
 *
 * Canonical shape is nested (`retrieval.topK`, `context.maxTokens`, `temp.ttlDays`,
 * `identity.eventTimePolicy`). Flat aliases (`retrievalTopK`, `contextMaxTokens`, …)
 * are accepted for convenience, but supplying both forms is a conflict, not a
 * precedence puzzle.
 */

import { MemoryError, ErrorCodes } from './errors.js';
// v1.10.10 (audit P1-C): one isPlainObject for the whole package (see util.js).
import { isPlainObject } from './util.js';
// v1.10.0: the fold gate and the fold threshold must agree on ONE hard stop. Importing
// the constant instead of re-typing 0.85 is what makes the B2 validation meaningful —
// a second literal would drift the moment the guard changes.
import { FOLD_HARD_STOP_RATIO } from './context/windowGuard.js';
import os from 'node:os';
import { validateCron } from './cron.js';

/** Deprecated key -> what replaces it. Anything here fails fast with a hint. */
export const DEPRECATED_KEYS = Object.freeze({
  maintenanceIntervalMinutes: {
    replacement: 'maintenanceCron',
    hint: 'express the interval as a 5-field cron expression, e.g. "0 */6 * * *" for every 6 hours',
  },
});

/** Flat alias -> canonical dotted path. */
export const FLAT_ALIASES = Object.freeze({
  retrievalTopK: 'retrieval.topK',
  contextMaxTokens: 'context.maxTokens',
  contextThreshold: 'context.threshold',
  contextTarget: 'context.target',
  contextInjectPrompt: 'context.injectPrompt',
  tempTtlDays: 'temp.ttlDays',
  tempPromotionWindowDays: 'temp.promotionWindowDays',
  eventTimePolicy: 'identity.eventTimePolicy',
});

export const EVENT_TIME_POLICIES = Object.freeze(['content', 'explicit', 'ingest']);
/** Raw-turn retention modes: off / gated by value / everything. */
export const RAW_MODES = Object.freeze(['off', 'salience', 'all']);
/** v1.7.4 graph glow presets: named palettes the panel can render without a custom colour. */
export const GRAPH_GLOW_PRESETS = Object.freeze(['accent', 'vivid', 'warm']);
/** v1.7.4 canvas tint modes: follow the theme / force a tint / stay neutral. */
export const GRAPH_CANVAS_TINTS = Object.freeze(['auto', 'tint', 'none']);

/**
 * Tool suffixes this plugin registers (`${toolPrefix}_<suffix>`). This is the
 * closed vocabulary of `tools.disabled`: a typo must fail config resolution, not
 * silently leave a tool enabled.
 */
export const TOOL_SUFFIXES = Object.freeze([
  'remember',
  'checkpoint',
  'recall',
  'decompress',
  'capture',
  'bulk_ingest',
  'reinforce',
  'forget',
  'store_transfer',
  'transfer_to_global',
  'admin',
  'work',
]);

/**
 * Tools that may NEVER be disabled: without them the memory system cannot be
 * written to, read from, or observed, so an operator could brick the plugin from
 * a config file. The UI renders them as checked+disabled with a tooltip.
 */
export const CORE_TOOL_SUFFIXES = Object.freeze(['remember', 'recall', 'admin']);

/** Every accepted top-level key (nested groups are validated separately). */
/**
 * Schema version of the CONFIG OBJECT itself (not of the plugin).
 *
 * v1.6.3: introduced after the 1.6.2 incident — a profile written for an older
 * schema (no `archiveAfterDays`) was validated against NEW defaults and threw
 * MEM_E_CONFIG_OUT_OF_RANGE before the plugin could even register its routes.
 * From now on the loader MIGRATES first and validates second.
 */
export const CONFIG_SCHEMA_VERSION = 4;

export const CONFIG_KEYS = Object.freeze([
  'configVersion',
  'strictStartup',
  'dataDir',
  'migrateFrom',
  'maintenanceCron',
  'toolPrefix',
  'briefing',
  'briefingTags',
  'promptSection',
  'contactTag',
  'autoMaintainOnBoot',
  'enableDream',
  'dreamIdleMinutes',
  // Offline LLM distillation (v1.5.5). The endpoint/model/key are injected here or
  // through DSH_DREAM_LLM_* env; the plugin itself never hard-codes a credential.
  'dream',
  'enableReflection',
  'graphMaxEdges',
  // v1.7.4: read-time node ceiling, applied next to graphMaxEdges.
  'graphMaxNodes',
  'ui',
  'storageBudgetMb',
  'maxRecallTopK',
  'retrieval',
  'context',
  // Inverted-index physical limits (v1.5.0). Kept as their own group because they
  // bound the read model's memory footprint, not retrieval semantics.
  'index',
  'temp',
  'decay',
  'activeSet',
  'raw',
  'delete',
  'review',
  'migration',
  'tagTree',
  'identity',
  // Tool schema pruning (v1.5.3): every registered tool costs prompt tokens on
  // every turn through its JSON schema, so low-frequency tools are opt-out.
  'tools',
  // Pre-ingest tagging (v1.5.6): engine-side tag extraction for untagged writes.
  'tagging',
  // Optional capabilities (v1.5.6): the microkernel boundary. Turning these off
  // removes the space tools and makes the space/transfer routes answer
  // MEM_E_FEATURE_DISABLED instead of silently doing nothing.
  'features',
  // L2 multi-merge (v1.5.6): offline condensation of duplicate same-tag episodes.
  'l2Merge',
  // v1.10.0: the L3 capacity resolver (DEFAULT_CONFIG.semantic / EDITABLE_CONFIG_KEYS
  // semantic.maxEntries|lruOnCap) has always READ this group — it was simply missing
  // from the whitelist, so a profile carrying it failed fast with CONFIG_UNKNOWN_KEY
  // and took the whole plugin (`strictStartup`) with it.
  'semantic',
  // v1.9.13: handoff coordinator budgets. A top-level group of its own because it
  // bounds ONE mechanism (the handoff), not the memory model.
  'handoff',
  'policy',
]);

export function defaultDataDir(env = process.env) {
  const home = env.DSH_HOME && String(env.DSH_HOME).trim();
  if (home) return `${home.replace(/[\\/]+$/, '')}/memory`;
  // Never return a RELATIVE path: the host's cwd is the profile directory, so
  // ".dsh/memory" silently lands inside the profile and drifts per launch. Fall
  // back to the user's home directory, which is absolute on every platform.
  return `${os.homedir().replace(/[\\/]+$/, '')}/.dsh/memory`;
}

export const DEFAULT_CONFIG = Object.freeze({
  dataDir: null, // resolved below: <DSH_HOME>/memory
  migrateFrom: null,
  // v1.6.3: schema version of the config object itself (see CONFIG_SCHEMA_VERSION).
  configVersion: CONFIG_SCHEMA_VERSION,
  // v1.6.3 startup safety net. `true` (default) = fail fast on a bad value;
  // `false` = degrade to the safe default and keep the plugin registered, because
  // a boot abort leaves every /api/hippocampus/* route missing (1.6.2 incident).
  strictStartup: true,
  maintenanceCron: '0 */6 * * *',
  toolPrefix: 'memory',
  briefing: true,
  briefingTags: [],
  promptSection: true,
  contactTag: 'context:conversation',
  autoMaintainOnBoot: true,
  enableDream: true,
  dreamIdleMinutes: 180,
  // v1.5.5: offline semantic distillation. The LLM leg is optional.
  // v1.9.1: the DEFAULT leg is now the Host's own model (`dream.llm.useHost`), so a
  // fresh install distils with the model the user already signed in to and never
  // needs an endpoint or a copied API key. An explicit `dream.llm.{baseUrl,model,
  // apiKey}` remains the override; with neither available the deterministic local
  // merge runs and MEM_E_DREAM_LLM_FALLBACK is logged, so Dream always completes.
  dream: Object.freeze({
    useLlm: true,
    minGroupSize: 3,
    maxGroupsPerRun: 5,
    maxSummaryChars: 200,
    maxSourceChars: 400,
    maxEventsPerGroup: 8,
    llmTimeoutMs: 15_000,
    failureThreshold: 3,
    cooldownMinutes: 60,
    // Host lifecycle compensation (P1-7): on a session start, if no Dream ran for
    // this many hours AND the price window permits, run one compensating Dream.
    compensateAfterHours: 24,
    // v1.5.6 local scheduler: LLM Dream waits for the DeepSeek low-valley window
    // (Beijing 09–12 / 14–18 are peak) instead of requiring an external price plugin.
    onlyLowValley: true,
    llm: Object.freeze({ useHost: true, maxTokens: 1200, baseUrl: null, model: null, apiKey: null }),
  }),
  enableReflection: true,
  // Edges returned by /api/memory/graph. The offline cache may hold up to
  // GRAPH_HARD_CAP; this is the read-time ceiling, so changing it is cheap.
  graphMaxEdges: 500,
  // Nodes returned by the same route (v1.7.4): trimming is a pure projection over
  // the cached graph, so the ceiling is independent from graphMaxEdges.
  graphMaxNodes: 80,
  // v1.7.4 graph presentation only. None of these values changes what is stored;
  // they are read by the Web panel (and the activity route) and never by recall.
  ui: Object.freeze({
    graphGlowEnabled: true,
    graphGlowPreset: 'accent',
    // `null` = follow the preset; `#rrggbb` = an explicit glow colour.
    graphGlowCustom: null,
    graphCanvasTint: 'auto',
    // Opt-in persistence of the recent-activity ring (state/activity.json).
    graphActivityPersist: false,
  }),
  // Display threshold for the storage ring (MB). Never evicts anything.
  storageBudgetMb: 50,
  maxRecallTopK: 100,
  retrieval: Object.freeze({ topK: 20, segmenter: 'off', segmenterPath: null, fusion: 'weighted' }),
  // Tag-explosion defence (v1.5.0): a single tag may keep at most this many
  // postings in the in-memory inverted index. Older/lower-salience events are
  // dropped from the index only — the JSONL log itself is never touched.
  index: Object.freeze({ maxPostingsPerTag: 500 }),
  context: Object.freeze({
    maxTokens: 4000,
    // v1.5.6: hard ceiling on the JSON payload ONE recall may hand back. Distinct
    // from the window budget: this bounds the response itself, so a broad query
    // cannot flood the caller's context before the window engine ever sees it.
    maxInjectTokens: 4000,
    threshold: 0.85,
    target: 0.7,
    injectPrompt: true,
    // v1.6.7 M1 `index` (default) emits ONE pointer line per memory block —
    // `- [memory <eventId>] tag · tag · title` — instead of the block body; the body
    // is fetched on demand with the recall tool. `full` restores the legacy rendering
    // for anyone who wants the old prompt shape back.
    injectMode: 'index',
    // v1.6.3 REMOVED: `autoNewSession` / `autoNewSessionPoll` /
    // `autoNewSessionIntervalSeconds`. Handing off is an in-conversation event; the
    // host now CONTINUES the same conversation after the marker instead of opening a
    // second one, so a client-side "start a fresh session" controller only spawned a
    // useless empty conversation. Legacy keys are stripped by `migrateConfig`.
    // v1.6.9 (module 3): automatically point the model at the hottest memories.
    // This is an INDEX injection (eventId + tags + title), never a body, and it is
    // rate-limited by user turns so a long session cannot accumulate hundreds of
    // lines. `true`/`false` is accepted as a shorthand for `{ enabled }`.
    autoInjectIndex: { enabled: true, everyNTurns: 3, maxPointers: 3, maxChars: 300 },
    // v1.6.0 cold-start injection switches (user request 2026-11-06):
    //  - summary: inject the previous handoff summary so the first turn inherits context
    //  - recentTurns: inject the last few turns of the handed-off conversation
    //    (v1.6.3 default ON: a new conversation must not start "blind")
    coldStartInjectSummary: true,
    // v1.7.0 (M1): how many raw tail turns `getLatestHandoffSummary()` carries.
    // Bounded 3..5: fewer loses the thread, more is a second transcript.
    handoffSummaryTurns: 4,
    // v1.7.1: which of the two prompt contracts this engine serves.
    //  - `task`  (default): the model is doing a build/debug task. It needs the
    //    CURRENT state (repo HEAD, window pressure), not a stream of memory hints —
    //    so hints that never earn a recall go quiet after N showings, and a compact
    //    `[Task State]` line is injected instead.
    //  - `expert`: the model is meant to use memory actively. Every hint stays on and
    //    no task-state line is added.
    mode: 'task',
    // Shown N times with zero recalls → one-way silence (task mode only).
    hintsIdleSilenceAfter: 8,
    // The `[Task State]` line (task mode only). `maxChars` is a hard cap: this line
    // sits in the volatile tail and must never grow into a status dump.
    statePointer: { enabled: false, maxChars: 300 },
    // A 批 (2026-12-02): event-driven inline folding. PARKED on purpose: the engine
    // wiring lands first, `enabled:false` keeps every existing conversation exactly as
    // it behaves today until an operator opts in.
    inlineFold: { enabled: false, thresholdChars: 8000 },
    // C 批 (2026-12-02) —— 模块五 v2「逻辑接力」的锚点。
    //
    // DSH 把 compaction 暴露成可选的 Capability Seam（`ctx.get('compaction')`，
    // `compactNow/compactIfNeeded/compactRegion`）：一次成功的 compaction 会把选中的
    // surface 区间替换成 ONE summary node，日志仍然 append-only（旧区间只是被
    // shadowed），sessionId 不变。这正是"锚点"，不需要也不允许插件去物理重写 transcript。
    //
    // 默认 false：它要花钱（摘要模型）且会改写当前会话的可见历史，必须先经人同意。
    anchor: { enabled: false, mode: 'compaction' },
    coldStartInjectRecentTurns: true,
    // REMOVED in v1.5.3: `minInjectConfidence`. It never demonstrably saved tokens
    // (0.6 vs 0 produced byte-identical payloads) and every hit-shaping pass is a
    // permanent token tax; keeping a misleading knob is worse than having none.
    // Supplying it now fails fast (CONFIG_UNKNOWN_KEY) so no profile believes it
    // still does something.
    // Multi-space routing + session handoff (v1.5.0). Pure physical layer: no
    // permission rules here, only routing and context-window bookkeeping.
    autoSpaceFollow: false,
    autoRolloverEnabled: true,
    // v1.7.4: a handoff marker is a claim about pressure. Below this ratio the claim is
    // no longer true, so the marker is consumed and the [交接标记] block stops being
    // injected (otherwise the model reads "context almost full" at 10% usage forever).
    handoffClearRatio: 0.5,
    autoRolloverThreshold: 0.85,
    // v1.6.3: USER OVERRIDE ONLY. The model's real context window comes from the host
    // adapter (`llm.resolveModelInfo().context.contextWindow`); this value is used only
    // when the host cannot report one (headless/legacy host). Treating it as the model
    // window is what made every pressure ratio meaningless (8000 vs 1,048,576).
    nativeTokenLimit: 8000,
    // v1.6.3 Live Compact: pointerize ONE oversized tool result before the request goes
    // out. A single turn can otherwise add hundreds of thousands of tokens with no
    // maintenance tick in between. `thresholdChars` is deliberately large so ordinary
    // tool output is untouched; the host's own `tool-result-pruner` (ptc preset,
    // 8192/4096/1024) stays the first line of defence when it exists.
    liveCompact: {
      enabled: true,
      thresholdChars: 200_000,
      // v1.10.23 (A 批模块二): a tool/result whose text exceeds this is pointerized on the
      // NEXT request boundary, without waiting for pressure (the old 200k gate meant a
      // giant output could sit in the context for many turns). 0 = use thresholdChars only.
      toolResultChars: 8_000,
      // Newest N turns keep their tool output verbatim: the model must be able to read
      // what it just executed.
      protectTurns: 2,
      headChars: 4_000,
      tailChars: 2_000,
      maxNodesPerRequest: 4,
    },
    // v1.10.19 —— compaction 通道的三态开关（模块五的两条路线）。
    //   pointer（默认）：走**自家折叠**（逐节点 surface replace + 指针）。不依赖宿主后端，
    //     v1.10.18 起可覆盖 user/tool/assistant（≈96%），也是 recall 共享上下文的那条路。
    //   host：把「就地压缩」让给官方 compaction 后端（`ctx.get('compaction')`，典型是
    //     dsh-compaction-basic 在 0.8 用摘要替换整段）。我们只保留阈值之上的交接兜底；
    //     后端没挂载时记一条 warn 并回落 pointer —— 不做“静默什么都不发生”。
    //   off：完全不折。
    // `acp` 保留为 `host` 的旧别名（v1.10.16 的预留值），行为与 host 相同。
    compaction: {
      mode: 'pointer',
    },
    // v1.7.3 (module 1): physical pruning of the conversation surface. This is the
    // replacement for "hope the host compacts": at `threshold` of the REAL window the
    // oldest verbose turns are rewritten into `[System: …已折叠。原文 ID: ev_x]` pointers.
    // The log itself is untouched — only the surface the model reads.
    // v1.9.5: ONE fold, then hand over. `onceFoldAt` is the point where a session
    // folds ONCE (to actually get smaller) and is then handed off; 0 disables it.
    // The hard stop (0.85) stays the ceiling where folding is refused outright.
    smartPrune: {
      enabled: true,
      // v1.16.0: allow assistant content to be folded. DSH 0.3 forbids a lone
      // assistant/message replace (sourceEventSeqs must cite every shadowed seq,
      // yet assistant/message may not carry that field), so this folds WHOLE user
      // turns — user message + assistant reasoning / tool-call / paired tool-result
      // chain — as one user/message pointer range. Default off; assistant is the
      // biggest share of a long conversation, so this is the knob that decides
      // whether folding can cover "most of the context".
      includeAssistant: false,
      // v1.10.0: 0.80, NOT 0.85. The gate refuses to fold at/above the hard stop
      // (0.85), so a threshold of 0.85 could never be satisfied: `ratio >= 0.85` and
      // `ratio < 0.85` are mutually exclusive and the knob was dead. The one-shot
      // `onceFoldAt: 0.65` was the only path that ever fired.
      threshold: 0.8,
      // v1.10.7 (audit P1-A / A2-3): the hard stop is now an OPERATOR SWITCH. 0.85 is
      // the shipped default; raising it means "I accept that folding near the ceiling is
      // a fake release, cap the cost instead of the risk". Lowering it makes folding
      // stop earlier. `threshold` must always stay below it.
      hardStopRatio: 0.85,
      keepRecentTurns: 3,
      minChars: 1200,
      maxNodes: 8,
      onceFoldAt: 0.65,
    },
    // Security (v1.5.1): moving memories across spaces is NEVER an autonomous
    // decision. While true, the engine refuses a model-initiated transfer unless
    // the tool call carries `user_approved: true`; the UI route is the human
    // channel and marks consent itself.
    requireExplicitConsentForTransfer: true,
  }),
  temp: Object.freeze({ ttlDays: 30, promotionWindowDays: 20 }),
  // Decay curve and active-set size are policy knobs, but they are also first-class
  // config: the UI edits them, so they must be declared and validated here.
  decay: Object.freeze({ halfLifeDays: 30 }),
  activeSet: Object.freeze({ cap: 200 }),
  // Raw-turn retention: gated, capped, pruned by maintenance. Off by default
  // would lose the forensic trail, so the default keeps high-value turns only.
  raw: Object.freeze({
    mode: 'salience',
    autoCapture: true,
    captureTools: false,
    // 0 = never, 0.5 = deterministic half sampling, 1 = every surface turn.
    captureRatio: 1,
    minSalience: 0.6,
    maxTurnKb: 64,
    maxBytesPerDay: 8,
    maxTotalMb: 256,
    retentionDays: 365,
    // v1.6.1 cold-tier: a shard becomes an archive CANDIDATE only when it is older
    // than this AND has had zero access for `coldAccessWindowDays` AND carries no
    // pinned / status:handoff / hot-tag record. Must stay strictly below retentionDays.
    archiveAfterDays: 90,
    // How long "no access" must hold before a cold shard may be archived.
    coldAccessWindowDays: 90,
    // Monthly archive compressor. `brotli` (quality 11) is the default极限压缩;
    // `zstd` / `gzip` remain selectable. All three are Node built-ins — no installs.
    compressionEngine: 'brotli',
    // v1.12.0 (P14): layered cold-tier compression. Each month archive picks the engine
    // of the tier with the largest `minAgeDays` <= the month's age. Times are configurable.
    compressionTiers: Object.freeze([{ minAgeDays: 0, engine: 'brotli' }]),
    // v1.6.1 semantic-layer evolution: once a shard falls outside the hot window AND
    // its distillation has produced L2/L3 output, the raw bytes may be physically
    // cleaned (always through the tombstone path, so nothing can resurrect).
    // Default OFF: raw stays the absolute truth unless an operator opts in.
    hotWindowDays: 30,
    distillPrune: false,
    maxScanMb: 16,
    // Deep-scan turn budget. The scanner walks each shard NEWEST-FIRST, so this is
    // "how far back from the tail a single deep_raw may look" — a knob, not a
    // hard-coded constant (the old hidden 5000 made the newest turns unreachable).
    maxScanTurns: 5000,
    // Result token budget: deep_raw truncates and says so instead of flooding
    // the model's context with raw records.
    maxResultTokens: 1000,
  }),
  // Two-phase delete: forget parks the event for this long before the pipeline runs.
  delete: Object.freeze({ graceHours: 24 }),
  // Spaced repetition schedule (days between reviews).
  // v1.6.3: `autoConsume` makes maintenance actually CONSUME the due queue instead
  // of only reporting it. Without it a fresh install accumulated hundreds of
  // "due" rows that nobody ever cleared (every `lastAt` stayed null), so the queue
  // grew monotonically and pinned decay anchors at creation time forever.
  review: Object.freeze({
    enabled: true,
    intervals: [1, 2, 4, 7, 15, 30],
    autoConsume: true,
    // Bounded work per maintenance pass: batch size is the setImmediate yield point,
    // maxPerRun is the total budget (a huge backlog drains over several passes
    // instead of blocking one).
    consumeBatchSize: 40,
    consumeMaxPerRun: 200,
  }),
  migration: Object.freeze({ timeoutMs: 600_000 }),
  // L1.5 lifecycle knobs are user-facing on purpose (charter v3.0): no silent
  // hard-coded half-lives. leafDecayFloor 0 keeps the strict forget-driven mode.
  tagTree: Object.freeze({ midHalfLifeMultiplier: 3.0, midGracePeriodDays: 30, pruneBatchSize: 100, leafDecayFloor: 0, hierarchy: 'slash' }),
  identity: Object.freeze({ eventTimePolicy: 'content' }),
  // Tool schema pruning: each registered tool's JSON schema is paid on EVERY turn.
  // Default is "everything on" so behaviour is unchanged unless an operator opts
  // out; core tools (remember/recall/admin) can never be listed here.
  tools: Object.freeze({ disabled: [] }),
  // Pre-ingest tagging (v1.5.6): model tags win; when a write carries none, the
  // engine derives up to `maxTags` anchors from content shape (error type, errno,
  // code fence, HTTP status, file path, task statement). `autoTag:false` disables
  // the heuristic entirely (manual behaviour stays unchanged either way).
  tagging: Object.freeze({ autoTag: true, maxTags: 2 }),
  // v1.5.6 microkernel boundary. Default ON so behaviour is unchanged.
  // v1.9.0: `layers` is the canonical name — the three physical directories the
  // orchestrator fills (session / project / public). `multiSpace` is the older
  // name for the SAME switch and stays accepted as a deprecated alias so a
  // deployed profile keeps booting. Turning it off makes the engine a strict
  // single-directory core (targetSpaceId must be "default"), and
  // crossSpaceTransfer requires it.
  features: Object.freeze({
    layers: true,
    multiSpace: true,
    crossSpaceTransfer: true,
    crossSpaceRecall: false,
    // A 批 (2026-12-02): the ONE switch for AUTOMATIC handoffs. Manual paths
    // (`/memory handoff`, the resume command) and the fail-fast guard are not
    // "automatic" and keep working with this off.
    enableAutoHandoff: true,
  }),
  // v1.5.6 L2 multi-merge: condense duplicate same-tag episodes into one record,
  // pinned and ordinary groups strictly separated. Offline (maintain) only.
  l2Merge: Object.freeze({ enabled: true, minGroupSize: 2, maxGroupsPerRun: 5, maxSummaryChars: 400 }),
  // v1.6.1 L3 capacity breaker: the semantic layer grows with EVENT IMPORTANCE, not
  // with conversation count. At the cap, the least-recently-used summary is retired
  // (LRU), never appended forever.
  semantic: Object.freeze({ maxEntries: 100, lruOnCap: true }),
  policy: Object.freeze({}),
});

function configError(code, message, details) {
  return new MemoryError(code, message, details);
}

/**
 * Spaced-repetition intervals: a non-empty, strictly ascending list of whole days.
 * Sortedness is validated rather than repaired — a descending schedule is a bug.
 */
function requireIntervals(value, key) {
  if (!Array.isArray(value) || value.length === 0) {
    throw configError(ErrorCodes.CONFIG_INVALID_TYPE, `config.${key} must be a non-empty array of day counts`, {
      key,
      got: Array.isArray(value) ? 'array' : typeof value,
    });
  }
  if (value.length > 12) {
    throw configError(ErrorCodes.CONFIG_OUT_OF_RANGE, `config.${key} accepts at most 12 intervals`, { key, got: value.length });
  }
  const out = value.map((entry, index) => requireInteger(entry, `${key}[${index}]`, { min: 1, max: 365 }));
  for (let index = 1; index < out.length; index += 1) {
    if (out[index] <= out[index - 1]) {
      throw configError(ErrorCodes.CONFIG_OUT_OF_RANGE, `config.${key} must be strictly ascending`, {
        key,
        got: out,
        at: index,
      });
    }
  }
  return out;
}

function getPath(object, dotted) {
  let cursor = object;
  for (const part of dotted.split('.')) {
    if (!isPlainObject(cursor) || !(part in cursor)) return { found: false, value: undefined };
    cursor = cursor[part];
  }
  return { found: true, value: cursor };
}

function setPath(object, dotted, value) {
  const parts = dotted.split('.');
  let cursor = object;
  for (const part of parts.slice(0, -1)) {
    if (!isPlainObject(cursor[part])) cursor[part] = {};
    cursor = cursor[part];
  }
  cursor[parts.at(-1)] = value;
}

function requireString(value, key, { allowEmpty = false } = {}) {
  if (typeof value !== 'string') {
    throw configError(ErrorCodes.CONFIG_INVALID_TYPE, `config.${key} must be a string, got ${typeof value}`, {
      key,
      expected: 'string',
      got: typeof value,
    });
  }
  if (!allowEmpty && !value.trim()) {
    throw configError(ErrorCodes.CONFIG_OUT_OF_RANGE, `config.${key} must not be empty`, { key });
  }
  return value;
}

function requireBoolean(value, key) {
  if (typeof value !== 'boolean') {
    throw configError(ErrorCodes.CONFIG_INVALID_TYPE, `config.${key} must be a boolean, got ${typeof value}`, {
      key,
      expected: 'boolean',
      got: typeof value,
    });
  }
  return value;
}

function requireInteger(value, key, { min, max }) {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw configError(ErrorCodes.CONFIG_INVALID_TYPE, `config.${key} must be an integer, got ${typeof value}`, {
      key,
      expected: 'integer',
      got: typeof value,
    });
  }
  if (value < min || value > max) {
    throw configError(ErrorCodes.CONFIG_OUT_OF_RANGE, `config.${key} must be within [${min}, ${max}], got ${value}`, {
      key,
      min,
      max,
      got: value,
    });
  }
  return value;
}

function requireNumberInRange(value, key, { min, max, exclusiveMin = false }) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw configError(ErrorCodes.CONFIG_INVALID_TYPE, `config.${key} must be a finite number, got ${typeof value}`, {
      key,
      expected: 'number',
      got: typeof value,
    });
  }
  const belowMin = exclusiveMin ? value <= min : value < min;
  if (belowMin || value > max) {
    throw configError(
      ErrorCodes.CONFIG_OUT_OF_RANGE,
      `config.${key} must be within ${exclusiveMin ? '(' : '['}${min}, ${max}], got ${value}`,
      { key, min, max, got: value },
    );
  }
  return value;
}

function requireEnum(value, key, allowed) {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw configError(
      ErrorCodes.CONFIG_UNKNOWN_ENUM,
      `config.${key} must be one of ${allowed.join('|')}, got ${JSON.stringify(value)}`,
      { key, allowed: [...allowed], got: value },
    );
  }
  return value;
}

/**
 * v1.12.0 (P14): layered cold-tier compression tiers.
 *
 * `[{ minAgeDays, engine }, ...]`, sorted ascending and unique by age. The first tier is
 * forced to 0 days so every month has a defined engine; `raw.compressionEngine` is only
 * the fallback when tiers are absent.
 */
function resolveCompressionTiers(value, fallback = [{ minAgeDays: 0, engine: 'brotli' }]) {
  if (value === undefined) return fallback.map((tier) => ({ ...tier }));
  if (!Array.isArray(value) || value.length === 0) {
    throw configError(
      ErrorCodes.CONFIG_INVALID_TYPE,
      'config.raw.compressionTiers must be a non-empty array of { minAgeDays, engine }',
      { key: 'raw.compressionTiers', got: value },
    );
  }
  const seen = new Set();
  const tiers = value.map((tier, index) => {
    if (!isPlainObject(tier)) {
      throw configError(
        ErrorCodes.CONFIG_INVALID_TYPE,
        `config.raw.compressionTiers[${index}] must be an object`,
        { key: `raw.compressionTiers[${index}]`, got: tier },
      );
    }
    const minAgeDays = requireInteger(tier.minAgeDays, `raw.compressionTiers[${index}].minAgeDays`, {
      min: 0,
      max: 36500,
    });
    const engine = requireEnum(tier.engine, `raw.compressionTiers[${index}].engine`, ['brotli', 'gzip', 'zstd']);
    if (seen.has(minAgeDays)) {
      throw configError(
        ErrorCodes.CONFIG_CONFLICT,
        `config.raw.compressionTiers has duplicate minAgeDays=${minAgeDays}`,
        { key: 'raw.compressionTiers', minAgeDays },
      );
    }
    seen.add(minAgeDays);
    return { minAgeDays, engine };
  });
  tiers.sort((a, b) => a.minAgeDays - b.minAgeDays);
  if (tiers[0].minAgeDays !== 0) tiers.unshift({ minAgeDays: 0, engine: tiers[0].engine });
  return tiers;
}

/**
 * v1.7.4: `null` (follow the preset) or an explicit `#rrggbb` colour. Anything
 * else is a config error carrying the key path — a typo must not silently render
 * an invisible glow.
 */
function requireHexColorOrNull(value, key) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) {
    throw configError(
      ErrorCodes.CONFIG_INVALID_TYPE,
      `config.${key} must be null or a #rrggbb colour, got ${JSON.stringify(value)}`,
      { key, expected: 'null | #rrggbb', got: value },
    );
  }
  return value;
}

function requireStringArray(value, key) {
  if (!Array.isArray(value)) {
    throw configError(ErrorCodes.CONFIG_INVALID_TYPE, `config.${key} must be an array of strings`, {
      key,
      expected: 'string[]',
    });
  }
  value.forEach((item, index) => requireString(item, `${key}[${index}]`));
  return [...value];
}

/**
 * Normalise raw config: alias expansion, unknown-key rejection, deprecated-key
 * rejection. Returns a plain object in canonical nested shape (no validation of
 * value semantics yet — that is `validateConfig`).
 */
function normaliseRaw(raw) {
  if (raw === undefined || raw === null) raw = {};
  if (!isPlainObject(raw)) {
    throw configError(ErrorCodes.CONFIG_INVALID_TYPE, 'config must be an object', { got: typeof raw });
  }

  for (const key of Object.keys(raw)) {
    if (DEPRECATED_KEYS[key]) {
      const dep = DEPRECATED_KEYS[key];
      throw configError(
        ErrorCodes.CONFIG_DEPRECATED,
        `config.${key} is deprecated; use config.${dep.replacement} — ${dep.hint}`,
        { key, replacement: dep.replacement, hint: dep.hint },
      );
    }
  }

  const nested = {};
  const flat = {};
  for (const [key, value] of Object.entries(raw)) {
    if (FLAT_ALIASES[key]) flat[key] = value;
    else if (CONFIG_KEYS.includes(key)) nested[key] = value;
    else if (!key.startsWith('_')) {
      throw configError(ErrorCodes.CONFIG_UNKNOWN_KEY, `config.${key} is not a recognised key`, {
        key,
        known: [...CONFIG_KEYS, ...Object.keys(FLAT_ALIASES)],
      });
    }
  }

  const out = { ...nested };
  for (const group of ['retrieval', 'context', 'index', 'temp', 'decay', 'activeSet', 'raw', 'delete', 'review', 'migration', 'identity', 'tools', 'dream', 'tagging', 'features', 'l2Merge', 'ui', 'handoff']) {
    if (isPlainObject(nested[group])) out[group] = { ...nested[group] };
  }
  for (const [alias, path] of Object.entries(FLAT_ALIASES)) {
    if (!(alias in flat)) continue;
    const current = getPath(out, path);
    if (current.found) {
      throw configError(
        ErrorCodes.CONFIG_CONFLICT,
        `config.${alias} and config.${path} are the same setting; keep only one`,
        { alias, canonical: path },
      );
    }
    setPath(out, path, flat[alias]);
  }
  return out;
}

/**
 * v1.9.0: the layered world is a CAPABILITY, not a config promise. It is active only
 * when the Host provides the Orchestrator service AND the profile has not turned
 * `features.layers` off; otherwise the engine runs the strict single-directory core.
 *
 * `features.multiSpace` is the deprecated alias for the same switch; the resolver
 * keeps both keys in sync, so either name reads the same effective value.
 */
export function layersActive(config, hasOrchestrator) {
  return hasOrchestrator === true && config?.features?.layers !== false;
}

/**
 * v1.6.7 (M6): WHY the layered world is on or off, so a caller never has to guess
 * whether `features.layers: true` was honoured.
 *
 * The default is `true`, but the effective answer is false whenever no adapter was
 * injected — a user who explicitly enabled the feature would otherwise silently get
 * single-directory behaviour with no explanation. The flag reports one of three
 * states instead of a bare boolean.
 *
 * @param {object} config resolved config
 * @param {boolean} hasOrchestrator true when an injected `orchestrator` service can
 *   actually create a layer adapter
 * @returns {'active'|'disabled-by-config'|'orchestrator-missing'}
 */
export function layersReason(config, hasOrchestrator) {
  if (config?.features?.layers === false) return 'disabled-by-config';
  if (hasOrchestrator !== true) return 'orchestrator-missing';
  return 'active';
}

/** @deprecated v1.9.0 — use `layersActive`. Kept so older callers keep working. */
export function multiSpaceActive(config, hasOrchestrator) {
  return layersActive(config, hasOrchestrator);
}

/** @deprecated v1.9.0 — use `layersReason`. Kept so older callers keep working. */
export function multiSpaceReason(config, hasOrchestrator) {
  return layersReason(config, hasOrchestrator);
}

/**
 * Migrate a config object from any older schema to the current one.
 *
 * This runs BEFORE `normaliseRaw`/strict validation on purpose: it is the only
 * place allowed to invent values, and every invention is reported (warn + the
 * returned `warnings` array). It never throws — an unknown/missing version is
 * treated as "oldest", because refusing to boot is exactly the bug we are fixing.
 *
 * @param {object} raw caller/config-file values
 * @param {{logger?: object}} [opts]
 * @returns {{input: object, warnings: string[], migrated: boolean, fromVersion: number}}
 */
export function migrateConfig(raw, { logger = console } = {}) {
  if (!isPlainObject(raw)) return { input: raw, warnings: [], migrated: false, fromVersion: CONFIG_SCHEMA_VERSION };
  const warnings = [];
  const input = { ...raw };
  // An EMPTY config carries no legacy shape: it is simply "use the defaults".
  // Treating it as current keeps `resolveConfig({})` silent instead of warning on
  // every internal call that has nothing to migrate.
  const isEmpty = Object.keys(raw).length === 0;
  const fromVersion = isEmpty
    ? CONFIG_SCHEMA_VERSION
    : Number.isInteger(raw.configVersion)
      ? raw.configVersion
      : 0;
  let migrated = false;

  const warn = (message) => {
    warnings.push(message);
    try {
      logger?.warn?.(`hippocampus/config-migration: ${message}`);
    } catch {
      /* a broken logger must never block a boot */
    }
  };

  if (fromVersion < CONFIG_SCHEMA_VERSION) {
    input.configVersion = CONFIG_SCHEMA_VERSION;
    if (fromVersion === 0) {
      warn(`config.configVersion was missing; treated as legacy schema and migrated to ${CONFIG_SCHEMA_VERSION}`);
    } else {
      warn(`config.configVersion ${fromVersion} -> ${CONFIG_SCHEMA_VERSION}`);
    }
    migrated = true;
  }

  // v1.10.0 (audit P0-1): a profile that pinned the OLD default 0.85 is CLAMPED, not
  // rejected. Strict startup plus a throw would leave the plugin dead because of a
  // value the previous release itself recommended — the opposite of a migration.
  if (fromVersion < 4) {
    const contextGroup = isPlainObject(input.context) ? { ...input.context } : null;
    const pruneGroup =
      contextGroup && isPlainObject(contextGroup.smartPrune) ? { ...contextGroup.smartPrune } : null;
    if (pruneGroup && Number(pruneGroup.threshold) >= FOLD_HARD_STOP_RATIO) {
      const next = DEFAULT_CONFIG.context.smartPrune.threshold;
      const previous = Number(pruneGroup.threshold);
      pruneGroup.threshold = next;
      contextGroup.smartPrune = pruneGroup;
      input.context = contextGroup;
      warn(
        `config.context.smartPrune.threshold ${previous} is at or above the fold hard stop ` +
          `${FOLD_HARD_STOP_RATIO} and could never fire; clamped to ${next}. Set it below ${FOLD_HARD_STOP_RATIO} explicitly to silence this.`,
      );
      migrated = true;
    }
  }

  // The exact 1.6.2 breakage: `retentionDays` pinned by an old profile, while
  // `archiveAfterDays` did not exist yet and its new default (90) exceeded it.
  const rawGroup = isPlainObject(input.raw) ? { ...input.raw } : null;
  if (rawGroup && rawGroup.archiveAfterDays === undefined) {
    const retention = Number.isInteger(rawGroup.retentionDays) ? rawGroup.retentionDays : null;
    if (retention !== null && retention <= DEFAULT_CONFIG.raw.archiveAfterDays) {
      const derived = Math.max(1, retention - 1);
      rawGroup.archiveAfterDays = derived;
      input.raw = rawGroup;
      warn(
        `config.raw.archiveAfterDays was missing and retentionDays=${retention} is not above the new default ${DEFAULT_CONFIG.raw.archiveAfterDays}; derived archiveAfterDays=${derived}. Set raw.archiveAfterDays explicitly to silence this.`,
      );
      migrated = true;
    }
  }

  // v1.6.3: the client-side "open a new conversation on handoff" controller is gone
  // (a handoff now continues the SAME conversation). Strip the three legacy keys so a
  // profile written by an older HA does not keep advertising a knob that no longer
  // exists — otherwise the settings page would render a switch that does nothing.
  const REMOVED_CONTEXT_KEYS = ['autoNewSession', 'autoNewSessionPoll', 'autoNewSessionIntervalSeconds'];
  if (isPlainObject(input.context)) {
    const legacy = REMOVED_CONTEXT_KEYS.filter((key) => input.context[key] !== undefined);
    if (legacy.length > 0) {
      const contextGroup = { ...input.context };
      for (const key of legacy) delete contextGroup[key];
      input.context = contextGroup;
      warn(
        `config.context.${legacy.join('/')} removed in 1.6.3 (a handoff continues the same conversation); the key(s) were dropped.`,
      );
      migrated = true;
    }
  }

  // `strictStartup` did not exist before 1.6.3; default it explicitly so the
  // resolved config always states the behaviour it will use.
  if (input.strictStartup === undefined) {
    input.strictStartup = DEFAULT_CONFIG.strictStartup;
  }

  return { input, warnings, migrated, fromVersion };
}

/**
 * Validate and resolve. Throws `MemoryError` with a `MEM_E_CONFIG_*` code; never
 * clamps, never defaults a bad value.
 *
 * v1.6.3 startup safety net: when `strictStartup: false`, an out-of-range value
 * degrades to the safe default instead of aborting activation (the 1.6.2 incident
 * left the whole plugin unregistered, so the UI polled 404 forever). The strict
 * path remains the default and the ONLY path when `strictStartup` is unset/true.
 *
 * @param {object} [raw] caller/config-file values
 * @param {{env?: object}} [opts]
 */
export function resolveConfig(raw = {}, { env = process.env } = {}) {
  const migration = migrateConfig(raw);
  const input = migration.input;
  const strictStartup = input?.strictStartup !== false;

  try {
    return attachConfigMeta(buildResolvedConfig(input, { env }), migration);
  } catch (error) {
    if (strictStartup || error?.code !== ErrorCodes.CONFIG_OUT_OF_RANGE) throw error;
    // Degraded boot: drop the offending key (details.key is the dotted path) and
    // retry once. Everything else — invalid types, unknown keys — still throws.
    const offendingKey = error?.details?.key;
    const relaxed = dropDottedKey(input, offendingKey);
    const fallback = attachConfigMeta(buildResolvedConfig(relaxed, { env }), migration);
    fallback.startup = {
      ...fallback.startup,
      degraded: true,
      degradedReason: {
        code: error.code,
        key: offendingKey ?? null,
        message: error.message,
      },
    };
    fallback.warnings = [
      ...fallback.warnings,
      `strictStartup=false: ${error.message} — fell back to the safe default and continued starting.`,
    ];
    try {
      console.warn(`hippocampus/config-degraded: ${error.message} — started anyway (strictStartup=false)`);
    } catch {
      /* ignore */
    }
    return fallback;
  }
}

/** Copy the dotted key out of the input so the next pass validates cleanly. */
function dropDottedKey(input, dotted) {
  if (!dotted || typeof dotted !== 'string') return input;
  const parts = dotted.split('.');
  const clone = { ...input };
  let cursor = clone;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const key = parts[index];
    if (!isPlainObject(cursor[key])) return clone;
    cursor[key] = { ...cursor[key] };
    cursor = cursor[key];
  }
  delete cursor[parts[parts.length - 1]];
  return clone;
}

/**
 * v1.10.12: 阈值之间的**顺序**也要被检查，它不是两个独立旋钮。
 *
 * `context.autoRolloverThreshold` 是「交出去」的点；`context.smartPrune.threshold`
 * 与 `onceFoldAt` 是「先折一下」的点。交接低于任一折叠点时，顺序被装反：会话在
 * 还没被折过的尺寸上就被交接，两个折叠旋钮虽然各自合法，却永远轮不到
 * （现场 2026-12-02：交接 0.60 对折叠 0.80，会话在 60% 直接交出去，55 万 token 的
 * surface 一次都没折过 —— 这正是那次「会话卡死」现场里最长的一条链）。
 *
 * 只警告、不抛错：现有 profile 里的这种数值是既成事实，硬错误会让整个插件起不来
 * （1.6.2 的 404 事故），而这台机器恰恰需要一个能打开的设置页来看到这条警告。
 * 数值本身仍然原样保留（config.js 从不 clamp），所以警告必须把「该恢复成什么关系」写清楚。
 *
 * @param {object} config resolved config (already validated field by field)
 * @param {string[]} warnings the list being assembled for `config.warnings`
 */
function thresholdOrderWarnings(config, warnings) {
  const context = config?.context;
  const prune = context?.smartPrune;
  if (!isPlainObject(context) || !isPlainObject(prune)) return;
  // Folding off on purpose is not a mis-ordering: there is no fold point to skip.
  if (prune.enabled !== true) return;
  const handoff = context.autoRolloverThreshold;
  if (!Number.isFinite(handoff)) return;
  const dead = [];
  if (Number.isFinite(prune.threshold) && prune.threshold >= handoff) {
    dead.push(`context.smartPrune.threshold (${prune.threshold})`);
  }
  if (Number.isFinite(prune.onceFoldAt) && prune.onceFoldAt > 0 && prune.onceFoldAt >= handoff) {
    dead.push(`context.smartPrune.onceFoldAt (${prune.onceFoldAt})`);
  }
  if (dead.length === 0) return;
  warnings.push(
    `config ordering: context.autoRolloverThreshold (${handoff}) is not above ${dead.join(' and ')}, ` +
      `so the handoff fires first and folding never gets a chance — the session is handed off at ` +
      `${Math.round(handoff * 100)}% while still holding its unfolded surface. Keep the handoff above every ` +
      `fold point (defaults: autoRolloverThreshold 0.85 > smartPrune.threshold 0.80 > smartPrune.onceFoldAt 0.65), ` +
      `or lower the fold point(s).`,
  );
}

/** Stable, non-frozen observability block for migrations/degradation. */
function attachConfigMeta(config, migration) {
  const warnings = [...migration.warnings];
  thresholdOrderWarnings(config, warnings);
  return {
    ...config,
    configVersion: CONFIG_SCHEMA_VERSION,
    startup: {
      strict: config.strictStartup !== false,
      degraded: false,
      migrated: migration.migrated,
      fromVersion: migration.fromVersion,
    },
    warnings,
  };
}

function buildResolvedConfig(raw = {}, { env = process.env } = {}) {
  const input = normaliseRaw(raw);

  for (const group of ['retrieval', 'context', 'index', 'temp', 'decay', 'activeSet', 'raw', 'delete', 'review', 'migration', 'identity', 'tools', 'dream', 'tagging', 'features', 'l2Merge', 'ui', 'handoff']) {
    if (group in input && input[group] !== undefined && !isPlainObject(input[group])) {
      throw configError(ErrorCodes.CONFIG_INVALID_TYPE, `config.${group} must be an object`, { key: group });
    }
  }

  const defaults = DEFAULT_CONFIG;
  const dataDir = input.dataDir === undefined ? defaultDataDir(env) : requireString(input.dataDir, 'dataDir');
  const migrateFrom =
    input.migrateFrom === undefined || input.migrateFrom === null
      ? null
      : requireString(input.migrateFrom, 'migrateFrom');

  const maintenanceCron = requireString(
    input.maintenanceCron === undefined ? defaults.maintenanceCron : input.maintenanceCron,
    'maintenanceCron',
  );
  // v1.6.3: validated like any other boolean; the degradation path lives in
  // resolveConfig() and reads the RAW value before validation on purpose.
  const strictStartup = requireBoolean(
    input.strictStartup === undefined ? defaults.strictStartup : input.strictStartup,
    'strictStartup',
  );
  // Parse + prove it can fire. The error carries MEM_E_CONFIG_INVALID_CRON.
  validateCron(maintenanceCron);

  const toolPrefix = requireString(input.toolPrefix === undefined ? defaults.toolPrefix : input.toolPrefix, 'toolPrefix');
  if (!/^[a-z][a-z0-9_]{0,31}$/.test(toolPrefix)) {
    throw configError(
      ErrorCodes.CONFIG_OUT_OF_RANGE,
      'config.toolPrefix must match /^[a-z][a-z0-9_]{0,31}$/ (it becomes a tool-name prefix)',
      { key: 'toolPrefix', got: toolPrefix },
    );
  }

  const maxRecallTopK = requireInteger(
    input.maxRecallTopK === undefined ? defaults.maxRecallTopK : input.maxRecallTopK,
    'maxRecallTopK',
    { min: 1, max: 1000 },
  );

  const retrievalIn = input.retrieval ?? {};
  const retrievalTopK = requireInteger(
    retrievalIn.topK === undefined ? defaults.retrieval.topK : retrievalIn.topK,
    'retrieval.topK',
    { min: 1, max: 1000 },
  );
  if (retrievalTopK > maxRecallTopK) {
    throw configError(
      ErrorCodes.CONFIG_OUT_OF_RANGE,
      `config.retrieval.topK (${retrievalTopK}) must not exceed config.maxRecallTopK (${maxRecallTopK})`,
      { key: 'retrieval.topK', got: retrievalTopK, max: maxRecallTopK },
    );
  }
  // v1.11.25: optional Chinese dictionary segmentation. The dictionary is NOT shipped;
  // `segmenterPath` points at a user-provided word list. 'off' keeps the bigram scorer.
  const retrievalSegmenter = requireEnum(
    retrievalIn.segmenter ?? defaults.retrieval.segmenter,
    'retrieval.segmenter',
    ['off', 'dictionary'],
  );
  const retrievalSegmenterPath =
    retrievalIn.segmenterPath === undefined || retrievalIn.segmenterPath === null
      ? null
      : String(retrievalIn.segmenterPath).trim();
  if (retrievalSegmenterPath !== null && retrievalSegmenterPath.length === 0) {
    throw configError(ErrorCodes.CONFIG_INVALID, 'config.retrieval.segmenterPath must be a non-empty path or null', {
      key: 'retrieval.segmenterPath',
      got: retrievalIn.segmenterPath,
    });
  }
  const retrievalFusion = requireEnum(
    retrievalIn.fusion ?? defaults.retrieval.fusion,
    'retrieval.fusion',
    ['weighted', 'rrf'],
  );

  const contextIn = input.context ?? {};
  const contextMaxTokens = requireInteger(
    contextIn.maxTokens === undefined ? defaults.context.maxTokens : contextIn.maxTokens,
    'context.maxTokens',
    { min: 256, max: 1_000_000 },
  );
  const contextThreshold = requireNumberInRange(
    contextIn.threshold === undefined ? defaults.context.threshold : contextIn.threshold,
    'context.threshold',
    { min: 0, max: 1, exclusiveMin: true },
  );
  // One recall's response cap (v1.5.6). Fail-fast, never clamped: a sub-256-token
  // budget would make every recall a single hit, and a >100k budget is a bug.
  const contextMaxInjectTokens = requireInteger(
    contextIn.maxInjectTokens === undefined ? defaults.context.maxInjectTokens : contextIn.maxInjectTokens,
    'context.maxInjectTokens',
    { min: 256, max: 100_000 },
  );
  const contextTarget = requireNumberInRange(
    contextIn.target === undefined ? defaults.context.target : contextIn.target,
    'context.target',
    { min: 0, max: 1 },
  );
  if (contextTarget >= contextThreshold) {
    throw configError(
      ErrorCodes.CONFIG_OUT_OF_RANGE,
      `config.context.target (${contextTarget}) must be strictly below config.context.threshold (${contextThreshold})`,
      { key: 'context.target', got: contextTarget, threshold: contextThreshold },
    );
  }
  const contextInjectPrompt =
    contextIn.injectPrompt === undefined ? defaults.context.injectPrompt : requireBoolean(contextIn.injectPrompt, 'context.injectPrompt');
  // v1.6.7 M1: an enum, not a boolean — `index` is the new default, `full` is the
  // legacy body rendering, and a typo must fail fast rather than silently pick one.
  const contextInjectMode = requireEnum(
    contextIn.injectMode === undefined ? defaults.context.injectMode : contextIn.injectMode,
    'context.injectMode',
    ['index', 'full'],
  );
  const contextColdStartInjectSummary = requireBoolean(
    contextIn.coldStartInjectSummary === undefined
      ? defaults.context.coldStartInjectSummary
      : contextIn.coldStartInjectSummary,
    'context.coldStartInjectSummary',
  );
  const contextHandoffSummaryTurns = requireInteger(
    contextIn.handoffSummaryTurns === undefined ? defaults.context.handoffSummaryTurns : contextIn.handoffSummaryTurns,
    'context.handoffSummaryTurns',
    { min: 3, max: 5 },
  );
  const contextColdStartInjectRecentTurns = requireBoolean(
    contextIn.coldStartInjectRecentTurns === undefined
      ? defaults.context.coldStartInjectRecentTurns
      : contextIn.coldStartInjectRecentTurns,
    'context.coldStartInjectRecentTurns',
  );
  // v1.7.1: task vs expert is a CONTRACT choice, so it is an enum (a typo must fail
  // fast, not silently default to "task" and mute hints the user wanted).
  const contextMode = requireEnum(
    contextIn.mode === undefined ? defaults.context.mode : contextIn.mode,
    'context.mode',
    ['task', 'expert'],
  );
  const contextHintsIdleSilenceAfter = requireInteger(
    contextIn.hintsIdleSilenceAfter === undefined
      ? defaults.context.hintsIdleSilenceAfter
      : contextIn.hintsIdleSilenceAfter,
    'context.hintsIdleSilenceAfter',
    { min: 1, max: 100 },
  );
  const statePointerIn = contextIn.statePointer ?? {};
  const statePointerEnabled = requireBoolean(
    statePointerIn.enabled === undefined ? defaults.context.statePointer.enabled : statePointerIn.enabled,
    'context.statePointer.enabled',
  );
  // A 批: inline folding is parked by default (see DEFAULT_CONFIG.context.inlineFold).
  const inlineFoldIn = isPlainObject(contextIn.inlineFold) ? contextIn.inlineFold : {};
  const inlineFoldEnabled = requireBoolean(
    inlineFoldIn.enabled === undefined ? defaults.context.inlineFold.enabled : inlineFoldIn.enabled,
    'context.inlineFold.enabled',
  );
  const inlineFoldThresholdChars = requireInteger(
    inlineFoldIn.thresholdChars === undefined
      ? defaults.context.inlineFold.thresholdChars
      : inlineFoldIn.thresholdChars,
    'context.inlineFold.thresholdChars',
    { min: 500, max: 200_000 },
  );
  const statePointerMaxChars = requireInteger(
    statePointerIn.maxChars === undefined ? defaults.context.statePointer.maxChars : statePointerIn.maxChars,
    'context.statePointer.maxChars',
    { min: 60, max: 2000 },
  );
  // C 批: the anchor is the host's own compaction service (see DEFAULT_CONFIG).
  const anchorIn = isPlainObject(contextIn.anchor) ? contextIn.anchor : {};
  const anchorEnabled = requireBoolean(
    anchorIn.enabled === undefined ? defaults.context.anchor.enabled : anchorIn.enabled,
    'context.anchor.enabled',
  );
  const anchorMode = requireEnum(
    anchorIn.mode === undefined ? defaults.context.anchor.mode : anchorIn.mode,
    'context.anchor.mode',
    ['compaction'],
  );
  // REMOVED KEY (v1.5.3), loud on purpose: nested groups normally ignore unknown
  // keys, but silently ignoring a removed confidence knob would let a profile run
  // with a false belief about token behaviour. Fail fast with the exact path.
  if (contextIn.minInjectConfidence !== undefined) {
    throw configError(
      ErrorCodes.CONFIG_UNKNOWN_KEY,
      'config.context.minInjectConfidence was removed in v1.5.3 (it never demonstrably saved tokens); delete the key from the profile',
      { key: 'context.minInjectConfidence', removedIn: '1.5.3', replacement: null },
    );
  }
  // ---- multi-space routing + session handoff (v1.5.0) ----------------------
  const contextAutoSpaceFollow = requireBoolean(
    contextIn.autoSpaceFollow === undefined ? defaults.context.autoSpaceFollow : contextIn.autoSpaceFollow,
    'context.autoSpaceFollow',
  );
  const contextHandoffClearRatio = requireNumberInRange(
    contextIn.handoffClearRatio === undefined ? defaults.context.handoffClearRatio : contextIn.handoffClearRatio,
    'context.handoffClearRatio',
    { min: 0.1, max: 0.9 },
  );
  const contextAutoRolloverEnabled = requireBoolean(
    contextIn.autoRolloverEnabled === undefined ? defaults.context.autoRolloverEnabled : contextIn.autoRolloverEnabled,
    'context.autoRolloverEnabled',
  );
  // 0.85 by default. Below 0.5 a handoff would fire on every short session; at 1.0
  // it could never fire (the native window is already exhausted), so both ends are
  // rejected instead of silently clamped.
  const contextAutoRolloverThreshold = requireNumberInRange(
    contextIn.autoRolloverThreshold === undefined ? defaults.context.autoRolloverThreshold : contextIn.autoRolloverThreshold,
    'context.autoRolloverThreshold',
    { min: 0.5, max: 0.99 },
  );
  const contextNativeTokenLimit = requireInteger(
    contextIn.nativeTokenLimit === undefined ? defaults.context.nativeTokenLimit : contextIn.nativeTokenLimit,
    'context.nativeTokenLimit',
    { min: 512, max: 1_000_000 },
  );
  // v1.6.3 Live Compact tunables. `thresholdChars` is compared against the total
  // characters of ONE tool result's text blocks.
  // v1.7.3 physical pruning (module 1).
  // v1.10.16 —— compaction 后端选择（见 context.compaction 注释）。`acp` 是预留值，
  // 校验上先放行，语义由引擎降级并 warn；这样“切过去”不会把 profile 卡死。
  const compactionIn = contextIn.compaction ?? {};
  if (!isPlainObject(compactionIn)) {
    throw configError(ErrorCodes.CONFIG_INVALID_TYPE, 'config.context.compaction must be an object', {
      got: typeof compactionIn,
    });
  }
  const compactionMode = requireEnum(compactionIn.mode ?? defaults.context.compaction.mode, 'context.compaction.mode', [
    'pointer',
    'off',
    'host',
    'acp',
  ]);
  const smartPruneIn = contextIn.smartPrune ?? {};
  const smartPruneEnabled = requireBoolean(
    smartPruneIn.enabled === undefined ? defaults.context.smartPrune.enabled : smartPruneIn.enabled,
    'context.smartPrune.enabled',
  );
  const smartPruneIncludeAssistant = requireBoolean(
    smartPruneIn.includeAssistant === undefined
      ? defaults.context.smartPrune.includeAssistant
      : smartPruneIn.includeAssistant,
    'context.smartPrune.includeAssistant',
  );
  const smartPruneThreshold = requireNumberInRange(
    smartPruneIn.threshold === undefined ? defaults.context.smartPrune.threshold : smartPruneIn.threshold,
    'context.smartPrune.threshold',
    { min: 0.5, max: 0.99 },
  );
  // v1.10.7 (audit P1-A / A2-3): the hard stop is configurable, so the "threshold must be
  // reachable" check has to compare against the CONFIGURED stop, not the old constant.
  const smartPruneHardStop = requireNumberInRange(
    smartPruneIn.hardStopRatio === undefined
      ? defaults.context.smartPrune.hardStopRatio
      : smartPruneIn.hardStopRatio,
    'context.smartPrune.hardStopRatio',
    { min: 0.5, max: 0.99 },
  );
  if (smartPruneThreshold >= smartPruneHardStop) {
    throw configError(
      ErrorCodes.CONFIG_OUT_OF_RANGE,
      `config.context.smartPrune.threshold must be < context.smartPrune.hardStopRatio ` +
        `(${smartPruneHardStop}), got ${smartPruneThreshold}: a threshold at or above the hard stop ` +
        `can never fire because folding is refused there`,
      { key: 'context.smartPrune.threshold', got: smartPruneThreshold, hardStop: smartPruneHardStop },
    );
  }
  const smartPruneKeepRecentTurns = requireInteger(
    smartPruneIn.keepRecentTurns === undefined ? defaults.context.smartPrune.keepRecentTurns : smartPruneIn.keepRecentTurns,
    'context.smartPrune.keepRecentTurns',
    { min: 0, max: 50 },
  );
  const smartPruneMinChars = requireInteger(
    smartPruneIn.minChars === undefined ? defaults.context.smartPrune.minChars : smartPruneIn.minChars,
    'context.smartPrune.minChars',
    { min: 200, max: 1_000_000 },
  );
  const smartPruneMaxNodes = requireInteger(
    smartPruneIn.maxNodes === undefined ? defaults.context.smartPrune.maxNodes : smartPruneIn.maxNodes,
    'context.smartPrune.maxNodes',
    { min: 1, max: 64 },
  );
  // v1.9.5: the one-shot fold point. 0 means "never fold early" (the old 1.9.4
  // behaviour); anything in (0, 1] is a ratio.
  const smartPruneOnceFoldAt = requireNumberInRange(
    smartPruneIn.onceFoldAt === undefined ? defaults.context.smartPrune.onceFoldAt : smartPruneIn.onceFoldAt,
    'context.smartPrune.onceFoldAt',
    { min: 0, max: 1 },
  );
  const liveCompactIn = contextIn.liveCompact ?? {};
  const liveCompactEnabled = requireBoolean(
    liveCompactIn.enabled === undefined ? defaults.context.liveCompact.enabled : liveCompactIn.enabled,
    'context.liveCompact.enabled',
  );
  const liveCompactThresholdChars = requireInteger(
    liveCompactIn.thresholdChars === undefined ? defaults.context.liveCompact.thresholdChars : liveCompactIn.thresholdChars,
    'context.liveCompact.thresholdChars',
    { min: 1000, max: 50_000_000 },
  );
  // v1.10.23 (A 批模块二): the small tool-result threshold and the live-turn protection.
  const liveCompactToolResultChars = requireInteger(
    liveCompactIn.toolResultChars === undefined
      ? defaults.context.liveCompact.toolResultChars
      : liveCompactIn.toolResultChars,
    'context.liveCompact.toolResultChars',
    { min: 0, max: 50_000_000 },
  );
  const liveCompactProtectTurns = requireInteger(
    liveCompactIn.protectTurns === undefined ? defaults.context.liveCompact.protectTurns : liveCompactIn.protectTurns,
    'context.liveCompact.protectTurns',
    { min: 0, max: 50 },
  );
  const liveCompactHeadChars = requireInteger(
    liveCompactIn.headChars === undefined ? defaults.context.liveCompact.headChars : liveCompactIn.headChars,
    'context.liveCompact.headChars',
    { min: 0, max: 1_000_000 },
  );
  const liveCompactTailChars = requireInteger(
    liveCompactIn.tailChars === undefined ? defaults.context.liveCompact.tailChars : liveCompactIn.tailChars,
    'context.liveCompact.tailChars',
    { min: 0, max: 1_000_000 },
  );
  const liveCompactMaxNodesPerRequest = requireInteger(
    liveCompactIn.maxNodesPerRequest === undefined ? defaults.context.liveCompact.maxNodesPerRequest : liveCompactIn.maxNodesPerRequest,
    'context.liveCompact.maxNodesPerRequest',
    { min: 1, max: 64 },
  );
  // v1.9.13: folding ownership is a CONTRACT choice (who may fold this surface), so it
  // is an enum with three named answers — a typo must fail fast instead of silently
  // picking `auto` and yielding folding the user did not ask to yield.
  const contextOwnership = requireEnum(
    contextIn.ownership === undefined ? 'auto' : contextIn.ownership,
    'context.ownership',
    ['auto', 'lone', 'shared'],
  );
  // v1.9.13: the handoff coordinator's budgets. They used to live as constants inside
  // src/handoff/coordinator.js; the settings page may edit them now, so `resolveConfig`
  // MUST produce them — a saved value the resolver ignores is the exact "silently does
  // nothing" failure this batch exists to prevent.
  const handoffIn = input.handoff ?? {};
  const handoffMinIntervalMs = requireInteger(
    handoffIn.minIntervalMs === undefined ? 0 : handoffIn.minIntervalMs,
    'handoff.minIntervalMs',
    { min: 0, max: 600_000 },
  );
  const handoffRequestBudgetMs = requireInteger(
    handoffIn.requestBudgetMs === undefined ? 1500 : handoffIn.requestBudgetMs,
    'handoff.requestBudgetMs',
    { min: 200, max: 30_000 },
  );
  // v1.10.21 (A 批模块五，逻辑接力) —— 交接之后怎么继续：
  //   new-session（默认，旧行为）：marker 置 nextSessionRequired，提示新建对话续接。
  //   relay：**不换会话**，摘要落库后把骨架注入当前 agent 的下一轮。
  // ⚠️ 2026-12-05 20:47/20:49 两次宿主崩溃发生在 relay 注入上线之后（写路径
  // `format v4 message requires a producer-owned source kind`，磁盘上无坏行），
  // 因此在查清那条注入消息的来源之前，relay 只做**显式开启**，默认不走。
  // v1.11.5（P1 转正）：relay 成为默认交接继续方式。
  // 历史顾虑是"注入消息用插件 source kind 会让宿主的 appendLines 崩"，这条已经查清并有
  // 回归测试守着：`buildNoticeMessage` 写的是 `source: { kind: 'user' }`（不是 plugin），
  // 与 v1.10.15 事故里的第三方插件消息不是同一形状。relay 让折叠型长会话不必再新开对话。
  const handoffMode = requireEnum(handoffIn.mode ?? 'relay', 'handoff.mode', ['relay', 'new-session']);
  const handoffFailFastBudgetMs = requireInteger(
    handoffIn.failFastBudgetMs === undefined ? 800 : handoffIn.failFastBudgetMs,
    'handoff.failFastBudgetMs',
    { min: 100, max: 5_000 },
  );
  const handoffCommandBudgetMs = requireInteger(
    handoffIn.commandBudgetMs === undefined ? 10_000 : handoffIn.commandBudgetMs,
    'handoff.commandBudgetMs',
    { min: 500, max: 120_000 },
  );
  const handoffMaxRunMs = requireInteger(
    handoffIn.maxRunMs === undefined ? 15_000 : handoffIn.maxRunMs,
    'handoff.maxRunMs',
    { min: 1_000, max: 300_000 },
  );

  const contextRequireExplicitConsentForTransfer = requireBoolean(
    contextIn.requireExplicitConsentForTransfer === undefined
      ? defaults.context.requireExplicitConsentForTransfer
      : contextIn.requireExplicitConsentForTransfer,
    'context.requireExplicitConsentForTransfer',
  );

  // v1.6.9 (module 3): auto pointer injection. Boolean shorthand first, because
  // the most common override is a plain on/off, then the three bounds.
  const autoInjectRaw = contextIn.autoInjectIndex === undefined ? defaults.context.autoInjectIndex : contextIn.autoInjectIndex;
  let autoInjectGroup;
  if (typeof autoInjectRaw === 'boolean') {
    autoInjectGroup = { ...defaults.context.autoInjectIndex, enabled: autoInjectRaw };
  } else if (autoInjectRaw && typeof autoInjectRaw === 'object' && !Array.isArray(autoInjectRaw)) {
    autoInjectGroup = autoInjectRaw;
  } else {
    throw configError(ErrorCodes.CONFIG_INVALID_TYPE, 'config.context.autoInjectIndex must be a boolean or an object', {
      key: 'context.autoInjectIndex',
      got: autoInjectRaw,
    });
  }
  const autoInjectEnabled = requireBoolean(
    autoInjectGroup.enabled === undefined ? defaults.context.autoInjectIndex.enabled : autoInjectGroup.enabled,
    'context.autoInjectIndex.enabled',
  );
  const autoInjectEveryNTurns = requireInteger(
    autoInjectGroup.everyNTurns === undefined
      ? defaults.context.autoInjectIndex.everyNTurns
      : autoInjectGroup.everyNTurns,
    'context.autoInjectIndex.everyNTurns',
    { min: 1, max: 100 },
  );
  const autoInjectMaxPointers = requireInteger(
    autoInjectGroup.maxPointers === undefined ? defaults.context.autoInjectIndex.maxPointers : autoInjectGroup.maxPointers,
    'context.autoInjectIndex.maxPointers',
    { min: 1, max: 10 },
  );
  const autoInjectMaxChars = requireInteger(
    autoInjectGroup.maxChars === undefined ? defaults.context.autoInjectIndex.maxChars : autoInjectGroup.maxChars,
    'context.autoInjectIndex.maxChars',
    { min: 40, max: 2000 },
  );

  // ---- inverted-index physical limits (v1.5.0) -----------------------------
  const indexIn = input.index ?? {};
  const indexMaxPostingsPerTag = requireInteger(
    indexIn.maxPostingsPerTag === undefined ? defaults.index.maxPostingsPerTag : indexIn.maxPostingsPerTag,
    'index.maxPostingsPerTag',
    { min: 1, max: 100_000 },
  );

  const tempIn = input.temp ?? {};
  const tempTtlDays = requireInteger(
    tempIn.ttlDays === undefined ? defaults.temp.ttlDays : tempIn.ttlDays,
    'temp.ttlDays',
    { min: 1, max: 3650 },
  );
  const tempPromotionWindowDays = requireInteger(
    tempIn.promotionWindowDays === undefined ? defaults.temp.promotionWindowDays : tempIn.promotionWindowDays,
    'temp.promotionWindowDays',
    { min: 0, max: 3650 },
  );
  if (tempPromotionWindowDays > tempTtlDays) {
    throw configError(
      ErrorCodes.CONFIG_OUT_OF_RANGE,
      `config.temp.promotionWindowDays (${tempPromotionWindowDays}) must not exceed config.temp.ttlDays (${tempTtlDays})`,
      { key: 'temp.promotionWindowDays', got: tempPromotionWindowDays, ttlDays: tempTtlDays },
    );
  }

  // Decay half-life and the active-set ceiling are policy values with config
  // names: one declaration, one validator, and they land in `policy` below.
  const decayIn = input.decay ?? {};
  const decayHalfLifeDays = requireInteger(
    decayIn.halfLifeDays === undefined ? defaults.decay.halfLifeDays : decayIn.halfLifeDays,
    'decay.halfLifeDays',
    { min: 7, max: 365 },
  );
  const activeSetIn = input.activeSet ?? {};
  const activeSetCap = requireInteger(
    activeSetIn.cap === undefined ? defaults.activeSet.cap : activeSetIn.cap,
    'activeSet.cap',
    { min: 100, max: 1000 },
  );

  // ---- raw-turn retention (forensic trail, gated + capped) ------------------
  const rawIn = input.raw ?? {};
  const rawMode = requireEnum(rawIn.mode ?? defaults.raw.mode, 'raw.mode', RAW_MODES);
  const rawCaptureRatio = (() => {
    const value = rawIn.captureRatio === undefined ? defaults.raw.captureRatio : Number(rawIn.captureRatio);
    if (value !== 0 && value !== 0.5 && value !== 1) {
      throw configError(ErrorCodes.CONFIG_OUT_OF_RANGE, 'config.raw.captureRatio must be 0, 0.5 or 1', {
        key: 'raw.captureRatio',
        got: rawIn.captureRatio,
      });
    }
    return value;
  })();
  const rawMinSalience = requireNumberInRange(
    rawIn.minSalience === undefined ? defaults.raw.minSalience : rawIn.minSalience,
    'raw.minSalience',
    { min: 0, max: 1 },
  );
  const rawMaxTurnKb = requireInteger(
    rawIn.maxTurnKb === undefined ? defaults.raw.maxTurnKb : rawIn.maxTurnKb,
    'raw.maxTurnKb',
    { min: 8, max: 1024 },
  );
  const rawMaxBytesPerDay = requireInteger(
    rawIn.maxBytesPerDay === undefined ? defaults.raw.maxBytesPerDay : rawIn.maxBytesPerDay,
    'raw.maxBytesPerDay',
    { min: 1, max: 128 },
  );
  const rawMaxTotalMb = requireInteger(
    rawIn.maxTotalMb === undefined ? defaults.raw.maxTotalMb : rawIn.maxTotalMb,
    'raw.maxTotalMb',
    { min: 16, max: 4096 },
  );
  const rawRetentionDays = requireInteger(
    rawIn.retentionDays === undefined ? defaults.raw.retentionDays : rawIn.retentionDays,
    'raw.retentionDays',
    { min: 1, max: 365 },
  );
  // v1.6.2 compat: profiles written before 1.6.2 usually pin `retentionDays: 30`
  // while `archiveAfterDays` did not exist yet. Failing fast there would leave the
  // plugin unloaded (routes 404) for every existing install, so when the caller did
  // NOT state `archiveAfterDays` explicitly we derive a valid one instead of throwing.
  // An EXPLICIT archiveAfterDays that is out of range still fails fast.
  const archiveAfterDaysExplicit = rawIn.archiveAfterDays !== undefined;
  let rawArchiveAfterDays = requireInteger(
    archiveAfterDaysExplicit ? rawIn.archiveAfterDays : defaults.raw.archiveAfterDays,
    'raw.archiveAfterDays',
    { min: 1, max: 3650 },
  );
  let rawArchiveAfterDaysDerived = false;
  if (rawArchiveAfterDays >= rawRetentionDays) {
    if (archiveAfterDaysExplicit) {
      throw configError(
        ErrorCodes.CONFIG_OUT_OF_RANGE,
        `config.raw.archiveAfterDays (${rawArchiveAfterDays}) must be strictly below config.raw.retentionDays (${rawRetentionDays}); otherwise there is nothing to archive`,
        { key: 'raw.archiveAfterDays', got: rawArchiveAfterDays, retentionDays: rawRetentionDays },
      );
    }
    rawArchiveAfterDays = Math.max(1, rawRetentionDays - 1);
    rawArchiveAfterDaysDerived = true;
  }
  const rawColdAccessWindowDays = requireInteger(
    rawIn.coldAccessWindowDays === undefined ? defaults.raw.coldAccessWindowDays : rawIn.coldAccessWindowDays,
    'raw.coldAccessWindowDays',
    { min: 1, max: 3650 },
  );
  const rawCompressionEngine = requireEnum(
    rawIn.compressionEngine === undefined ? defaults.raw.compressionEngine : rawIn.compressionEngine,
    'raw.compressionEngine',
    ['brotli', 'gzip', 'zstd'],
  );
  const rawCompressionTiers = resolveCompressionTiers(rawIn.compressionTiers, defaults.raw.compressionTiers);
  const rawHotWindowDays = requireInteger(
    rawIn.hotWindowDays === undefined ? defaults.raw.hotWindowDays : rawIn.hotWindowDays,
    'raw.hotWindowDays',
    { min: 1, max: 3650 },
  );
  const rawDistillPrune = requireBoolean(
    rawIn.distillPrune === undefined ? defaults.raw.distillPrune : rawIn.distillPrune,
    'raw.distillPrune',
  );
  const rawMaxScanMb = requireInteger(
    rawIn.maxScanMb === undefined ? defaults.raw.maxScanMb : rawIn.maxScanMb,
    'raw.maxScanMb',
    { min: 1, max: 256 },
  );
  const rawMaxScanTurns = requireInteger(
    rawIn.maxScanTurns === undefined ? defaults.raw.maxScanTurns : rawIn.maxScanTurns,
    'raw.maxScanTurns',
    { min: 500, max: 50_000 },
  );
  const rawMaxResultTokens = requireInteger(
    rawIn.maxResultTokens === undefined ? defaults.raw.maxResultTokens : rawIn.maxResultTokens,
    'raw.maxResultTokens',
    { min: 50, max: 20_000 },
  );
  // Automatic capture: subscribe to `session/event` so every surface message is
  // offered to the raw store (still gated and budgeted per turn).
  const rawAutoCapture = requireBoolean(
    rawIn.autoCapture === undefined ? defaults.raw.autoCapture : rawIn.autoCapture,
    'raw.autoCapture',
  );
  // Tool output is the noisiest stream: off by default, opt-in per deployment.
  const rawCaptureTools = requireBoolean(
    rawIn.captureTools === undefined ? defaults.raw.captureTools : rawIn.captureTools,
    'raw.captureTools',
  );
  // ---- two-phase delete ----------------------------------------------------
  const deleteIn = input.delete ?? {};
  const deleteGraceHours = requireInteger(
    deleteIn.graceHours === undefined ? defaults.delete.graceHours : deleteIn.graceHours,
    'delete.graceHours',
    { min: 0, max: 168 },
  );

  // ---- spaced repetition ---------------------------------------------------
  const reviewIn = input.review ?? {};
  const reviewEnabled = requireBoolean(
    reviewIn.enabled === undefined ? defaults.review.enabled : reviewIn.enabled,
    'review.enabled',
  );
  const reviewIntervals = requireIntervals(
    reviewIn.intervals === undefined ? defaults.review.intervals : reviewIn.intervals,
    'review.intervals',
  );
  const reviewAutoConsume = requireBoolean(
    reviewIn.autoConsume === undefined ? defaults.review.autoConsume : reviewIn.autoConsume,
    'review.autoConsume',
  );
  const reviewConsumeBatchSize = requireInteger(
    reviewIn.consumeBatchSize === undefined ? defaults.review.consumeBatchSize : reviewIn.consumeBatchSize,
    'review.consumeBatchSize',
    { min: 1, max: 500 },
  );
  const reviewConsumeMaxPerRun = requireInteger(
    reviewIn.consumeMaxPerRun === undefined ? defaults.review.consumeMaxPerRun : reviewIn.consumeMaxPerRun,
    'review.consumeMaxPerRun',
    { min: 1, max: 10_000 },
  );

  // ---- migration -----------------------------------------------------------
  const migrationIn = input.migration ?? {};
  const migrationTimeoutMs = requireInteger(
    migrationIn.timeoutMs === undefined ? defaults.migration.timeoutMs : migrationIn.timeoutMs,
    'migration.timeoutMs',
    { min: 10_000, max: 3_600_000 },
  );

  const treeIn = input.tagTree ?? {};
  const treeNumber = (key, fallback, min, max) => {
    const value = treeIn[key] === undefined ? fallback : Number(treeIn[key]);
    if (!Number.isFinite(value) || value < min || value > max) {
      throw configError(ErrorCodes.CONFIG_OUT_OF_RANGE, `config.tagTree.${key} must be in [${min}, ${max}]`, {
        key: `tagTree.${key}`,
        got: treeIn[key],
        min,
        max,
      });
    }
    return value;
  };
  // v1.10.42: how the L1.5 tree reads a tag path.
  //   'slash'       — only `root/mid/leaf`; colon tags (`project:dsh`) stay flat roots.
  //   'slash+colon' — ALSO read `namespace:name` as root/mid, so an operator whose
  //                   conventions use colon namespaces gets a real mid level.
  // Default 'slash' keeps every existing tree byte-identical.
  const tagTreeHierarchy = requireEnum(
    treeIn.hierarchy ?? defaults.tagTree.hierarchy,
    'tagTree.hierarchy',
    ['slash', 'slash+colon'],
  );
  const tagTreeConfig = {
    midHalfLifeMultiplier: treeNumber('midHalfLifeMultiplier', defaults.tagTree.midHalfLifeMultiplier, 1, 10),
    midGracePeriodDays: treeNumber('midGracePeriodDays', defaults.tagTree.midGracePeriodDays, 7, 180),
    pruneBatchSize: treeNumber('pruneBatchSize', defaults.tagTree.pruneBatchSize, 10, 500),
    leafDecayFloor: treeNumber('leafDecayFloor', defaults.tagTree.leafDecayFloor, 0, 1),
    hierarchy: tagTreeHierarchy,
  };

  // ---- tool schema pruning (v1.5.3) ---------------------------------------
  // Fail-fast, with NO clamping and NO silent ignore: an unknown name (typo),
  // a full prefixed name, a duplicate, or an attempt to disable a core tool all
  // abort activation with MEM_E_INVALID_TOOL_NAME. A profile is either honest or
  // it does not boot.
  const toolsIn = input.tools ?? {};
  if (!isPlainObject(toolsIn)) {
    throw configError(ErrorCodes.CONFIG_INVALID_TYPE, 'config.tools must be an object', { key: 'tools' });
  }
  const disabledIn = toolsIn.disabled === undefined ? defaults.tools.disabled : toolsIn.disabled;
  if (!Array.isArray(disabledIn)) {
    throw configError(ErrorCodes.CONFIG_INVALID_TYPE, 'config.tools.disabled must be an array of tool suffixes', {
      key: 'tools.disabled',
      expected: 'string[]',
      got: Array.isArray(disabledIn) ? 'array' : typeof disabledIn,
    });
  }
  const disabledTools = [];
  for (const [index, rawName] of disabledIn.entries()) {
    if (typeof rawName !== 'string') {
      throw configError(ErrorCodes.CONFIG_INVALID_TYPE, `config.tools.disabled[${index}] must be a string`, {
        key: `tools.disabled[${index}]`,
        got: typeof rawName,
      });
    }
    const name = rawName;
    if (!TOOL_SUFFIXES.includes(name)) {
      throw configError(
        ErrorCodes.INVALID_TOOL_NAME,
        `config.tools.disabled contains unknown tool "${name}"; use the suffix without the toolPrefix`,
        { key: 'tools.disabled', name, known: [...TOOL_SUFFIXES], hint: 'suffixes only, e.g. "capture" (not "memory_capture")' },
      );
    }
    if (CORE_TOOL_SUFFIXES.includes(name)) {
      throw configError(
        ErrorCodes.INVALID_TOOL_NAME,
        `config.tools.disabled cannot disable core tool "${name}" (remember/recall/admin are required to operate the plugin)`,
        { key: 'tools.disabled', name, reason: 'core', core: [...CORE_TOOL_SUFFIXES] },
      );
    }
    if (disabledTools.includes(name)) {
      throw configError(ErrorCodes.INVALID_TOOL_NAME, `config.tools.disabled lists "${name}" twice`, {
        key: 'tools.disabled',
        name,
        reason: 'duplicate',
      });
    }
    disabledTools.push(name);
  }
  const toolsConfig = Object.freeze({ disabled: Object.freeze([...disabledTools]) });

  // ---- pre-ingest tagging (v1.5.6) ---------------------------------------
  // Fail-fast: this changes what lands in the index, so a wrong value must abort
  // activation rather than silently disable tagging or ask for 100 tags.
  const taggingIn = input.tagging ?? {};
  if (!isPlainObject(taggingIn)) {
    throw configError(ErrorCodes.CONFIG_INVALID_TYPE, 'config.tagging must be an object', { key: 'tagging' });
  }
  const taggingAutoTag = requireBoolean(
    taggingIn.autoTag === undefined ? defaults.tagging.autoTag : taggingIn.autoTag,
    'tagging.autoTag',
  );
  const taggingMaxTags = requireInteger(
    taggingIn.maxTags === undefined ? defaults.tagging.maxTags : taggingIn.maxTags,
    'tagging.maxTags',
    { min: 1, max: 5 },
  );
  const taggingConfig = Object.freeze({ autoTag: taggingAutoTag, maxTags: taggingMaxTags });

  // ---- optional capabilities / microkernel boundary (v1.5.6) --------------
  const featuresIn = input.features ?? {};
  if (!isPlainObject(featuresIn)) {
    throw configError(ErrorCodes.CONFIG_INVALID_TYPE, 'config.features must be an object', { key: 'features' });
  }
  // v1.9.0: `layers` is canonical and `multiSpace` is its deprecated alias. When
  // BOTH are written they must agree — silently preferring one would let a profile
  // say "off" in one key and "on" in the other, which is exactly the kind of
  // unexplained capability flip this config layer refuses to allow.
  const featuresLayersWanted =
    featuresIn.layers === undefined
      ? featuresIn.multiSpace === undefined
        ? defaults.features.layers
        : featuresIn.multiSpace
      : featuresIn.layers;
  const featureLayers = requireBoolean(featuresLayersWanted, 'features.layers');
  if (
    featuresIn.layers !== undefined &&
    featuresIn.multiSpace !== undefined &&
    featuresIn.layers !== featuresIn.multiSpace
  ) {
    throw configError(
      ErrorCodes.CONFIG_OUT_OF_RANGE,
      'config.features.layers and the deprecated config.features.multiSpace disagree; set only features.layers',
      { key: 'features.layers', layers: featuresIn.layers, multiSpace: featuresIn.multiSpace },
    );
  }
  // Kept as a mirror of `layers` (not an independent switch) so every existing
  // reader — UI, tests, a deployed profile's own tooling — keeps seeing the value
  // it already understands.
  const featureMultiSpace = featureLayers;
  const featureCrossSpaceTransfer = requireBoolean(
    featuresIn.crossSpaceTransfer === undefined
      ? // Turning the layered world off implies no cross-space transfer: require the
        // operator to opt back IN explicitly, never the other way around.
        featureLayers
        ? defaults.features.crossSpaceTransfer
        : false
      : featuresIn.crossSpaceTransfer,
    'features.crossSpaceTransfer',
  );
  if (featureCrossSpaceTransfer && !featureLayers) {
    throw configError(
      ErrorCodes.CONFIG_OUT_OF_RANGE,
      'config.features.crossSpaceTransfer requires features.layers (a single-directory core has no target space)',
      { key: 'features.crossSpaceTransfer', layers: false },
    );
  }
  // v1.5.6: cross-space recall aggregation is OPT-IN (and off by default): it
  // queries every open space on each recall, so an operator must ask for it.
  const featureCrossSpaceRecall = requireBoolean(
    featuresIn.crossSpaceRecall === undefined ? defaults.features.crossSpaceRecall : featuresIn.crossSpaceRecall,
    'features.crossSpaceRecall',
  );
  if (featureCrossSpaceRecall && !featureLayers) {
    throw configError(
      ErrorCodes.CONFIG_OUT_OF_RANGE,
      'config.features.crossSpaceRecall requires features.layers (a single-directory core has only one space)',
      { key: 'features.crossSpaceRecall', layers: false },
    );
  }
  const featuresConfig = Object.freeze({
    layers: featureLayers,
    multiSpace: featureMultiSpace,
    crossSpaceTransfer: featureCrossSpaceTransfer,
    crossSpaceRecall: featureCrossSpaceRecall,
    // A 批: default ON; `false` is the ecosystem opt-out from automatic handing over.
    enableAutoHandoff: featuresIn.enableAutoHandoff === undefined ? defaults.features.enableAutoHandoff : requireBoolean(featuresIn.enableAutoHandoff, 'features.enableAutoHandoff'),
  });

  // ---- L2 multi-merge (v1.5.6) -------------------------------------------
  const l2In = input.l2Merge === undefined ? {} : input.l2Merge;
  if (!isPlainObject(l2In)) {
    throw configError(ErrorCodes.CONFIG_INVALID_TYPE, 'config.l2Merge must be an object', { key: 'l2Merge' });
  }
  const l2MergeConfig = Object.freeze({
    enabled: requireBoolean(l2In.enabled === undefined ? defaults.l2Merge.enabled : l2In.enabled, 'l2Merge.enabled'),
    minGroupSize: requireInteger(
      l2In.minGroupSize === undefined ? defaults.l2Merge.minGroupSize : l2In.minGroupSize,
      'l2Merge.minGroupSize',
      { min: 2, max: 20 },
    ),
    maxGroupsPerRun: requireInteger(
      l2In.maxGroupsPerRun === undefined ? defaults.l2Merge.maxGroupsPerRun : l2In.maxGroupsPerRun,
      'l2Merge.maxGroupsPerRun',
      { min: 1, max: 50 },
    ),
    maxSummaryChars: requireInteger(
      l2In.maxSummaryChars === undefined ? defaults.l2Merge.maxSummaryChars : l2In.maxSummaryChars,
      'l2Merge.maxSummaryChars',
      { min: 100, max: 2000 },
    ),
  });

  // ---- L3 capacity breaker (v1.6.1) --------------------------------------
  const semanticIn = input.semantic === undefined ? {} : input.semantic;
  if (!isPlainObject(semanticIn)) {
    throw configError(ErrorCodes.CONFIG_INVALID_TYPE, 'config.semantic must be an object', { key: 'semantic' });
  }
  const semanticConfig = Object.freeze({
    maxEntries: requireInteger(
      semanticIn.maxEntries === undefined ? defaults.semantic.maxEntries : semanticIn.maxEntries,
      'semantic.maxEntries',
      { min: 1, max: 100_000 },
    ),
    lruOnCap: requireBoolean(
      semanticIn.lruOnCap === undefined ? defaults.semantic.lruOnCap : semanticIn.lruOnCap,
      'semantic.lruOnCap',
    ),
  });

  const policyIn = input.policy === undefined ? {} : input.policy;  if (!isPlainObject(policyIn)) {
    throw configError(ErrorCodes.CONFIG_INVALID_TYPE, 'config.policy must be an object', { key: 'policy' });
  }
  const identityIn = input.identity ?? {};
  if (identityIn.eventTimePolicy !== undefined && policyIn.identity?.eventTimePolicy !== undefined) {
    throw configError(
      ErrorCodes.CONFIG_CONFLICT,
      'eventTimePolicy is set in both config.identity and config.policy.identity; keep only one',
      { canonical: 'identity.eventTimePolicy' },
    );
  }
  const eventTimePolicy = requireEnum(
    identityIn.eventTimePolicy ?? policyIn.identity?.eventTimePolicy ?? defaults.identity.eventTimePolicy,
    'identity.eventTimePolicy',
    EVENT_TIME_POLICIES,
  );

  const enableDream = requireBoolean(
    input.enableDream === undefined ? defaults.enableDream : input.enableDream,
    'enableDream',
  );
  // Fail-fast, never clamp: a sub-minute idle window is a config bug, not a style.
  const dreamIdleMinutes = requireNumberInRange(
    input.dreamIdleMinutes === undefined ? defaults.dreamIdleMinutes : input.dreamIdleMinutes,
    'dreamIdleMinutes',
    { min: 1, max: 525_600 },
  );

  // ---- offline Dream distillation (v1.5.5) --------------------------------
  // Every tunable is bounded and fail-fast. The LLM leg itself is OPTIONAL: an
  // unconfigured endpoint is a legal state (the engine degrades to the local merge
  // and records MEM_E_DREAM_LLM_FALLBACK), so only a malformed value is rejected.
  // Credentials live in this config (or DSH_DREAM_LLM_* env) and are never
  // hard-coded in the plugin, never logged, and never returned by the HTTP routes.
  const dreamIn = input.dream === undefined ? {} : input.dream;
  if (!isPlainObject(dreamIn)) {
    throw configError(ErrorCodes.CONFIG_INVALID_TYPE, 'config.dream must be an object', { key: 'dream' });
  }
  const dreamLlmIn = dreamIn.llm === undefined ? {} : dreamIn.llm;
  if (!isPlainObject(dreamLlmIn)) {
    throw configError(ErrorCodes.CONFIG_INVALID_TYPE, 'config.dream.llm must be an object', { key: 'dream.llm' });
  }
  const optionalString = (value, key) => {
    if (value === undefined || value === null || value === '') return null;
    return requireString(value, key);
  };
  const dreamConfig = {
    useLlm: requireBoolean(dreamIn.useLlm === undefined ? defaults.dream.useLlm : dreamIn.useLlm, 'dream.useLlm'),
    minGroupSize: requireInteger(
      dreamIn.minGroupSize === undefined ? defaults.dream.minGroupSize : dreamIn.minGroupSize,
      'dream.minGroupSize',
      { min: 2, max: 50 },
    ),
    maxGroupsPerRun: requireInteger(
      dreamIn.maxGroupsPerRun === undefined ? defaults.dream.maxGroupsPerRun : dreamIn.maxGroupsPerRun,
      'dream.maxGroupsPerRun',
      { min: 1, max: 50 },
    ),
    maxSummaryChars: requireInteger(
      dreamIn.maxSummaryChars === undefined ? defaults.dream.maxSummaryChars : dreamIn.maxSummaryChars,
      'dream.maxSummaryChars',
      { min: 40, max: 2000 },
    ),
    maxSourceChars: requireInteger(
      dreamIn.maxSourceChars === undefined ? defaults.dream.maxSourceChars : dreamIn.maxSourceChars,
      'dream.maxSourceChars',
      { min: 80, max: 4000 },
    ),
    maxEventsPerGroup: requireInteger(
      dreamIn.maxEventsPerGroup === undefined ? defaults.dream.maxEventsPerGroup : dreamIn.maxEventsPerGroup,
      'dream.maxEventsPerGroup',
      { min: 2, max: 50 },
    ),
    llmTimeoutMs: requireInteger(
      dreamIn.llmTimeoutMs === undefined ? defaults.dream.llmTimeoutMs : dreamIn.llmTimeoutMs,
      'dream.llmTimeoutMs',
      { min: 500, max: 120_000 },
    ),
    failureThreshold: requireInteger(
      dreamIn.failureThreshold === undefined ? defaults.dream.failureThreshold : dreamIn.failureThreshold,
      'dream.failureThreshold',
      { min: 1, max: 20 },
    ),
    cooldownMinutes: requireInteger(
      dreamIn.cooldownMinutes === undefined ? defaults.dream.cooldownMinutes : dreamIn.cooldownMinutes,
      'dream.cooldownMinutes',
      { min: 1, max: 1440 },
    ),
    compensateAfterHours: requireInteger(
      dreamIn.compensateAfterHours === undefined ? defaults.dream.compensateAfterHours : dreamIn.compensateAfterHours,
      'dream.compensateAfterHours',
      { min: 1, max: 720 },
    ),
    onlyLowValley: requireBoolean(
      dreamIn.onlyLowValley === undefined ? defaults.dream.onlyLowValley : dreamIn.onlyLowValley,
      'dream.onlyLowValley',
    ),
    llm: {
      // v1.9.1: which TRANSPORT offline Dream uses. `useHost` (default on) calls
      // the Host's own model, so Dream works with no endpoint and no credential;
      // the three keys below are the explicit override for a separate endpoint.
      useHost: requireBoolean(
        dreamLlmIn.useHost === undefined ? defaults.dream.llm.useHost : dreamLlmIn.useHost,
        'dream.llm.useHost',
      ),
      // v1.9.2: the OUTPUT budget for one distillation. The engine used to derive
      // it from `maxSummaryChars` alone (`chars*2+64` = 464 by default), which a
      // reasoning model spends on reasoning and then runs out of room before the
      // closing brace — the answer arrives with no `{` and every run fell back.
      maxTokens: requireInteger(
        dreamLlmIn.maxTokens === undefined ? defaults.dream.llm.maxTokens : dreamLlmIn.maxTokens,
        'dream.llm.maxTokens',
        { min: 128, max: 16_000 },
      ),
      baseUrl: optionalString(dreamLlmIn.baseUrl, 'dream.llm.baseUrl'),
      model: optionalString(dreamLlmIn.model, 'dream.llm.model'),
      apiKey: optionalString(dreamLlmIn.apiKey, 'dream.llm.apiKey'),
    },
  };
  const enableReflection = requireBoolean(
    input.enableReflection === undefined ? defaults.enableReflection : input.enableReflection,
    'enableReflection',
  );
  // Graph rendering budget: one integer, fail-fast, never clamped. The offline
  // cache tops out at GRAPH_HARD_CAP (2000); asking for more would be a config bug.
  const graphMaxEdges = requireInteger(
    input.graphMaxEdges === undefined ? defaults.graphMaxEdges : input.graphMaxEdges,
    'graphMaxEdges',
    { min: 100, max: 2000 },
  );
  // v1.7.4 node ceiling: same fail-fast contract, independent from the edge limit.
  const graphMaxNodes = requireInteger(
    input.graphMaxNodes === undefined ? defaults.graphMaxNodes : input.graphMaxNodes,
    'graphMaxNodes',
    { min: 10, max: 2000 },
  );
  // v1.7.4 UI-only presentation settings. They never change stored data, but a
  // typo must still fail fast instead of silently rendering an invisible graph.
  const uiIn = input.ui ?? {};
  const uiConfig = Object.freeze({
    graphGlowEnabled: requireBoolean(
      uiIn.graphGlowEnabled === undefined ? defaults.ui.graphGlowEnabled : uiIn.graphGlowEnabled,
      'ui.graphGlowEnabled',
    ),
    graphGlowPreset: requireEnum(
      uiIn.graphGlowPreset === undefined ? defaults.ui.graphGlowPreset : uiIn.graphGlowPreset,
      'ui.graphGlowPreset',
      GRAPH_GLOW_PRESETS,
    ),
    graphGlowCustom: requireHexColorOrNull(
      uiIn.graphGlowCustom === undefined ? defaults.ui.graphGlowCustom : uiIn.graphGlowCustom,
      'ui.graphGlowCustom',
    ),
    graphCanvasTint: requireEnum(
      uiIn.graphCanvasTint === undefined ? defaults.ui.graphCanvasTint : uiIn.graphCanvasTint,
      'ui.graphCanvasTint',
      GRAPH_CANVAS_TINTS,
    ),
    graphActivityPersist: requireBoolean(
      uiIn.graphActivityPersist === undefined ? defaults.ui.graphActivityPersist : uiIn.graphActivityPersist,
      'ui.graphActivityPersist',
    ),
  });
  // Ring budget: integer MB, fail-fast. The UI recomputes the ring from this
  // value, so an out-of-range number is a config bug, not something to clamp.
  const storageBudgetMb = requireInteger(
    input.storageBudgetMb === undefined ? defaults.storageBudgetMb : input.storageBudgetMb,
    'storageBudgetMb',
    { min: 10, max: 1000 },
  );

  const resolved = {
    dataDir,
    migrateFrom,
    configVersion: CONFIG_SCHEMA_VERSION,
    strictStartup,
    maintenanceCron,
    toolPrefix,
    briefing: requireBoolean(input.briefing === undefined ? defaults.briefing : input.briefing, 'briefing'),
    briefingTags: requireStringArray(input.briefingTags === undefined ? defaults.briefingTags : input.briefingTags, 'briefingTags'),
    promptSection: requireBoolean(input.promptSection === undefined ? defaults.promptSection : input.promptSection, 'promptSection'),
    contactTag: requireString(input.contactTag === undefined ? defaults.contactTag : input.contactTag, 'contactTag'),
    autoMaintainOnBoot: requireBoolean(
      input.autoMaintainOnBoot === undefined ? defaults.autoMaintainOnBoot : input.autoMaintainOnBoot,
      'autoMaintainOnBoot',
    ),
    enableDream,
    dreamIdleMinutes,
    dream: dreamConfig,
    enableReflection,
    graphMaxEdges,
    graphMaxNodes,
    ui: uiConfig,
    storageBudgetMb,
    maxRecallTopK,
    retrieval: { topK: retrievalTopK, segmenter: retrievalSegmenter, segmenterPath: retrievalSegmenterPath, fusion: retrievalFusion },
    index: { maxPostingsPerTag: indexMaxPostingsPerTag },
    context: {
      // v1.9.13: who may fold. Resolved here so a settings-page save is not ignored.
      ownership: contextOwnership,
      maxTokens: contextMaxTokens,
      maxInjectTokens: contextMaxInjectTokens,
      threshold: contextThreshold,
      target: contextTarget,
      injectPrompt: contextInjectPrompt,
      injectMode: contextInjectMode,
      // v1.6.9 auto pointer injection (module 3).
      autoInjectIndex: {
        enabled: autoInjectEnabled,
        everyNTurns: autoInjectEveryNTurns,
        maxPointers: autoInjectMaxPointers,
        maxChars: autoInjectMaxChars,
      },
      // v1.6.3 cold-start injection switches (independent booleans).
      coldStartInjectSummary: contextColdStartInjectSummary,
      handoffSummaryTurns: contextHandoffSummaryTurns,
      // v1.7.1 task/expert contract + the two task-mode behaviours it gates.
      mode: contextMode,
      hintsIdleSilenceAfter: contextHintsIdleSilenceAfter,
      statePointer: { enabled: statePointerEnabled, maxChars: statePointerMaxChars },
      inlineFold: { enabled: inlineFoldEnabled, thresholdChars: inlineFoldThresholdChars },
      anchor: { enabled: anchorEnabled, mode: anchorMode },
      coldStartInjectRecentTurns: contextColdStartInjectRecentTurns,
      // v1.5.0 routing knobs below; v1.5.3 removed minInjectConfidence entirely.
      autoSpaceFollow: contextAutoSpaceFollow,
      autoRolloverEnabled: contextAutoRolloverEnabled,
      handoffClearRatio: contextHandoffClearRatio,
      autoRolloverThreshold: contextAutoRolloverThreshold,
      nativeTokenLimit: contextNativeTokenLimit,
      liveCompact: {
        enabled: liveCompactEnabled,
        thresholdChars: liveCompactThresholdChars,
        toolResultChars: liveCompactToolResultChars,
        protectTurns: liveCompactProtectTurns,
        headChars: liveCompactHeadChars,
        tailChars: liveCompactTailChars,
        maxNodesPerRequest: liveCompactMaxNodesPerRequest,
      },
      smartPrune: {
        enabled: smartPruneEnabled,
        includeAssistant: smartPruneIncludeAssistant,
        threshold: smartPruneThreshold,
        hardStopRatio: smartPruneHardStop,
        onceFoldAt: smartPruneOnceFoldAt,
        keepRecentTurns: smartPruneKeepRecentTurns,
        minChars: smartPruneMinChars,
        maxNodes: smartPruneMaxNodes,
      },
      compaction: { mode: compactionMode },
      requireExplicitConsentForTransfer: contextRequireExplicitConsentForTransfer,
    },
    temp: { ttlDays: tempTtlDays, promotionWindowDays: tempPromotionWindowDays },
    decay: { halfLifeDays: decayHalfLifeDays },
    activeSet: { cap: activeSetCap },
    raw: {
      mode: rawMode,
      autoCapture: rawAutoCapture,
      captureTools: rawCaptureTools,
      captureRatio: rawCaptureRatio,
      minSalience: rawMinSalience,
      maxTurnKb: rawMaxTurnKb,
      maxBytesPerDay: rawMaxBytesPerDay,
      maxTotalMb: rawMaxTotalMb,
      retentionDays: rawRetentionDays,
      archiveAfterDays: rawArchiveAfterDays,
      // True when archiveAfterDays was DERIVED to stay below an older profile's
      // retentionDays; surfaced so the settings page can explain the value.
      archiveAfterDaysDerived: rawArchiveAfterDaysDerived,
      coldAccessWindowDays: rawColdAccessWindowDays,
      compressionEngine: rawCompressionEngine,
      compressionTiers: rawCompressionTiers,
      hotWindowDays: rawHotWindowDays,
      distillPrune: rawDistillPrune,
      maxScanMb: rawMaxScanMb,
      maxScanTurns: rawMaxScanTurns,
      maxResultTokens: rawMaxResultTokens,
    },
    delete: { graceHours: deleteGraceHours },
    review: {
      enabled: reviewEnabled,
      intervals: reviewIntervals,
      autoConsume: reviewAutoConsume,
      consumeBatchSize: reviewConsumeBatchSize,
      consumeMaxPerRun: reviewConsumeMaxPerRun,
    },
    migration: { timeoutMs: migrationTimeoutMs },
    tagTree: tagTreeConfig,
    // v1.9.13: coordinator budgets are settings now, so they must exist on the resolved
    // config the runtime reads. Defaults match DEFAULT_HANDOFF_POLICY.
    handoff: {
      minIntervalMs: handoffMinIntervalMs,
      requestBudgetMs: handoffRequestBudgetMs,
      failFastBudgetMs: handoffFailFastBudgetMs,
      commandBudgetMs: handoffCommandBudgetMs,
      maxRunMs: handoffMaxRunMs,
      mode: handoffMode,
    },
    identity: { eventTimePolicy },
    tools: toolsConfig,
    tagging: taggingConfig,
    features: featuresConfig,
    l2Merge: l2MergeConfig,
    semantic: semanticConfig,
    policy: policyIn,
  };
  return resolved;
}

/**
 * Config + policy projection that `Memory` consumes. Keeping this in one place is
 * what stops the config namespace and the policy namespace from drifting apart:
 * every override has exactly one home below.
 */
export function toMemoryOptions(config) {
  const policy = { ...config.policy };
  policy.identity = { ...(policy.identity ?? {}), eventTimePolicy: config.identity.eventTimePolicy };
  policy.temp = { ...(policy.temp ?? {}), ttlDays: config.temp.ttlDays, promotionWindowDays: config.temp.promotionWindowDays };
  policy.decay = { ...(policy.decay ?? {}), halfLifeDays: config.decay.halfLifeDays };
  policy.activeSet = { ...(policy.activeSet ?? {}), cap: config.activeSet.cap };
  // v1.12.1 (P13.2): ranking mode rides along with the other policy overrides.
  policy.retrieval = { ...(policy.retrieval ?? {}), fusion: config.retrieval.fusion };
  // Two-phase delete + review schedule are policy values with config names.
  policy.delete = { ...(policy.delete ?? {}), graceHours: config.delete.graceHours };
  policy.review = {
    ...(policy.review ?? {}),
    enabled: config.review.enabled,
    intervals: config.review.intervals,
    autoConsume: config.review.autoConsume,
    consumeBatchSize: config.review.consumeBatchSize,
    consumeMaxPerRun: config.review.consumeMaxPerRun,
  };
  return {
    dataDir: config.dataDir,
    policy,
    config: {
      context: config.context,
      index: config.index,
      maintenanceCron: config.maintenanceCron,
      temp: config.temp,
      identity: config.identity,
      graphMaxEdges: config.graphMaxEdges,
      raw: config.raw,
      delete: config.delete,
      review: config.review,
      migration: config.migration,
      tagTree: config.tagTree,
      // v1.5.5: Dream options are engine config, not policy. The llm block can hold
      // an injected credential; it is never projected into the HTTP/UI config.
      dream: config.dream,
      // v1.5.6: pre-ingest tagging knobs (read at the write gate).
      tagging: config.tagging,
      // v1.5.6: capability flags gate the space tools/routes at their use sites.
      features: config.features,
      // v1.5.6: L2 multi-merge tunables (offline maintain phase).
      l2Merge: config.l2Merge,
      // v1.6.3: the engine's own `panel` is what /stats and memory_admin read, so the
      // config-load outcome must reach it — otherwise `panel.startup` reported the
      // "unknown" default while `capabilities.startup` reported the truth.
      configVersion: config.configVersion,
      startup: config.startup,
      warnings: config.warnings,
    },
  };
}
