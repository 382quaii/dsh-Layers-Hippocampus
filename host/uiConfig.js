/**
 * v1.12.3 (P8.4): the browser/config projection, split out of the plugin entry.
 *
 * Pure projection: no runtime, no I/O — safe to unit-test and to import from the
 * HTTP layer without dragging the whole plugin body in.
 */
export function uiConfig(config) {
  return {
    dataDir: config.dataDir,
    maintenanceCron: config.maintenanceCron,
    briefing: config.briefing,
    promptSection: config.promptSection,
    diaryTool: config.diaryTool,
    autoMaintainOnBoot: config.autoMaintainOnBoot,
    enableDream: config.enableDream,
    dreamIdleMinutes: config.dreamIdleMinutes,
    enableReflection: config.enableReflection,
    graphMaxEdges: config.graphMaxEdges,
    graphMaxNodes: config.graphMaxNodes,
    // v1.7.4 presentation knobs (glow / canvas tint) + optional activity persistence.
    ui: config.ui,
    storageBudgetMb: config.storageBudgetMb,
    maxRecallTopK: config.maxRecallTopK,
    retrieval: {
      topK: config.retrieval.topK,
      segmenter: config.retrieval.segmenter,
      segmenterPath: config.retrieval.segmenterPath,
      fusion: config.retrieval.fusion,
    },
    // v1.5.0 index cap: the settings form edits index.maxPostingsPerTag.
    index: config.index,
    context: config.context,
    temp: config.temp,
    decay: config.decay,
    activeSet: config.activeSet,
    raw: config.raw,
    delete: config.delete,
    review: config.review,
    migration: config.migration,
    identity: { eventTimePolicy: config.identity.eventTimePolicy },
    // L1.5: the four editable knobs are nested so the form's dotted keys map 1:1.
    tagTree: config.tagTree,
    // Tool schema pruning: the settings page renders a checkbox catalog from this.
    tools: config.tools,
    // Pre-ingest tagging (v1.5.6): toggle + maxTags.
    tagging: config.tagging,
    // v1.5.6 capability flags (microkernel boundary).
    features: config.features,
    // v1.5.6 L2 multi-merge tunables.
    l2Merge: config.l2Merge,
    // v1.9.27: the coordinator budgets must round-trip through THIS view. Omitting the
    // group made the settings page fall back to defaults, so the next Save wrote
    // 0/1500/800 over whatever the profile actually had — a silent write, not a read.
    handoff: config.handoff,
    // v1.6.1 L3 capacity breaker (semantic layer must not grow with conversation count).
    semantic: config.semantic,
    // v1.5.6: offline Dream tunables — SAFE SUBSET ONLY. `dream.llm` is deliberately
    // absent: the endpoint/credential live in the profile or DSH_DREAM_LLM_* env and
    // must never round-trip through the browser.
    dream: {
      useLlm: config.dream.useLlm,
      minGroupSize: config.dream.minGroupSize,
      maxGroupsPerRun: config.dream.maxGroupsPerRun,
      maxSummaryChars: config.dream.maxSummaryChars,
      maxSourceChars: config.dream.maxSourceChars,
      maxEventsPerGroup: config.dream.maxEventsPerGroup,
      llmTimeoutMs: config.dream.llmTimeoutMs,
      failureThreshold: config.dream.failureThreshold,
      cooldownMinutes: config.dream.cooldownMinutes,
      compensateAfterHours: config.dream.compensateAfterHours,
      onlyLowValley: config.dream.onlyLowValley,
      // v1.9.1: the transport policy only. The endpoint/credential below it stays
      // out of this view — it must never round-trip through the browser.
      // v1.9.2: plus the output budget, which is the knob that fixes `llm-truncated`.
      llm: {
        useHost: config.dream.llm.useHost !== false,
        maxTokens: config.dream.llm.maxTokens,
      },
    },
    // Convenience mirrors kept for older clients; the form uses the nested form.
    eventTimePolicy: config.identity.eventTimePolicy,
    retrievalTopK: config.retrieval.topK,
  };
}

/**
 * Folder names this plugin has used for its store. The package was renamed, and a
 * rename must never look like data loss: when `migrateFrom` is unset and the
 * target has no data of its own, the first legacy directory that exists wins.
 */
