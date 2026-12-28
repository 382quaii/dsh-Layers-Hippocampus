/**
 * HTTP surface for the memory panel.
 *
 * The client half (`ui/client.js`) runs in the browser and cannot call agent
 * tools, so the panel talks to these two routes instead. They are thin: every
 * number comes from `runtime.uiPayload()` — the exact same call
 * `memory_admin action=status` uses — so the panel and the tool can never
 * disagree.
 *
 *   GET  /api/hippocampus/stats    -> { ok, phase, panel, briefing, config }
 *   GET  /api/hippocampus/config   -> { ok, config }
 *   POST /api/hippocampus/config   -> { ok, config, persisted, note? }
 *   GET  /api/hippocampus/graph    -> { ok, graph, tagTree }
 *   POST /api/hippocampus/retry    -> { ok, ... }
 *   POST /api/hippocampus/transfer -> { ok, ...transferResult }
 *
 * Contract notes:
 *   - Not ready is a `503`, not a `200` with zeros: the UI must be able to tell
 *     "migrating" from "empty".
 *   - A rejected write keeps the previous config and answers `400` with the
 *     MEM_E_CONFIG_* code from resolveConfig's fail-fast validation.
 *   - No per-route auth: the routes are same-origin inside the local web UI and
 *     expose nothing a signed-in user of that UI could not already read from
 *     `memory_admin`.
 */

import { ErrorCodes, MemoryError, asMemoryError, invalidInput } from './errors.js';
import { listSessions } from './sessionIngest.js';
import { getWorkDoc, updateWorkDoc, removeWorkDoc, renderWorkOutline } from './workMode.js';

export const MEMORY_API = Object.freeze({
  stats: '/api/hippocampus/stats',
  config: '/api/hippocampus/config',
  // v1.11.14 (P8.2): one machine-readable description of every editable key. The client
  // stops hand-maintaining its own list (the "same key written in six places" problem).
  configSchema: '/api/hippocampus/config/schema',
  graph: '/api/hippocampus/graph',
  // v1.7.4: bounded recent recall/capture ring (tags only, never bodies).
  activity: '/api/hippocampus/activity',
  retry: '/api/hippocampus/retry',
  transfer: '/api/hippocampus/transfer',
  // Per-memory projection for the panel's human-initiated 分享/转移 button.
  memories: '/api/hippocampus/memories',
  trust: '/api/hippocampus/trust',
  // Global store selector: list the physical STORES the UI may switch to.
  // v1.9.3: `stores` is the canonical name (`space` was the physical-directory word
  // that kept getting confused with the business `layer`); `spaces` stays as a
  // deprecated alias for one release so an older client bundle still works.
  stores: '/api/hippocampus/stores',
  spaces: '/api/hippocampus/spaces',
  // v1.9.0: the layered view of the same surface. Read-only: the layer a
  // conversation belongs to is the orchestrator's decision, never a POST here.
  layers: '/api/hippocampus/layers',
  // Escape hatch (v1.5.4): clear a wedged rollover/handoff state from the UI.
  sessionReset: '/api/hippocampus/session/reset',
  // v1.9.15: the 「续接」 button's read model. Tiny on purpose — the sidebar polls
  // it, and /stats (the whole panel payload) is far too heavy for that.
  handoff: '/api/hippocampus/handoff',
  // Settings-page button: install the GitHub Orchestrator through the Host manager.
  orchestratorInstall: '/api/hippocampus/orchestrator/install',
  // v1.13.0: first-run "收录本会话" — choose layers and import an existing session.
  ingestSession: '/api/hippocampus/ingest-session',
  ingestSessions: '/api/hippocampus/ingest-sessions',
  // v1.17.1: work mode dossier (UI switch + display).
  work: '/api/hippocampus/work',
  // v1.19.1 (P2 M1): human conflict-review list / scan / reject / apply.
  conflictReview: '/api/hippocampus/conflict-review',
});

/** Only these keys may change over HTTP; anything else is rejected, not dropped. */
export const EDITABLE_CONFIG_KEYS = Object.freeze([
  'dataDir',
  'maintenanceCron',
  'briefing',
  'promptSection',
  'diaryTool',
  'autoMaintainOnBoot',
  'enableDream',
  'enableReflection',
  'dreamIdleMinutes',
  'graphMaxEdges',
  'graphMaxNodes',
  // v1.7.4 graph presentation (glow / canvas tint) + activity-ring persistence.
  'ui.graphGlowEnabled',
  'ui.graphGlowPreset',
  'ui.graphGlowCustom',
  'ui.graphCanvasTint',
  'ui.graphActivityPersist',
  'storageBudgetMb',
  'maxRecallTopK',
  'retrieval.topK',
  // v1.12.0 (P14): layered cold-tier compression, editable via PATCH /config.
  'raw.compressionTiers',
  // v1.11.25: optional dictionary segmenter (interface only; dictionary is user-supplied).
  'retrieval.segmenter',
  'retrieval.segmenterPath',
  // v1.12.1 (P13.2): ranking mode (weighted | rrf).
  'retrieval.fusion',
  'context.maxTokens',
  // v1.5.6: one recall's response cap (JSON payload handed to the caller).
  'context.maxInjectTokens',
  'context.threshold',
  'context.target',
  'context.injectPrompt',
  // v1.6.7 M1: `index` (pointer lines) vs `full` (legacy bodies). Editable so an
  // operator can fall back without editing the profile by hand.
  'context.injectMode',
  // REMOVED v1.5.3: 'context.minInjectConfidence' (dead token knob). It is no
  // longer editable — the config validator rejects it loudly on profile load.
  // v1.5.0 multi-space routing + session handoff. Pure physical layer: these
  // only move data between spaces and track the native context window.
  'context.autoSpaceFollow',
  'context.autoRolloverEnabled',
    'context.handoffClearRatio',
  'context.autoRolloverThreshold',
  'context.nativeTokenLimit',
  // Security red line (v1.5.1): the operator decides whether model-initiated
  // cross-space transfer needs an explicit per-call user approval. Default true.
  'context.requireExplicitConsentForTransfer',
  'index.maxPostingsPerTag',
  // Tool schema pruning (v1.5.3): array of suffixes; the engine validates names
  // fail-fast (core tools are rejected), the UI renders a checkbox catalog.
  'tools.disabled',
  // Pre-ingest tagging (v1.5.6): engine-side anchors for untagged writes.
  'tagging.autoTag',
  'tagging.maxTags',
  // v1.5.6 capability flags: switching these off removes the space/layer tools and
  // makes the transfer routes answer MEM_E_FEATURE_DISABLED.
  // v1.9.0: `features.layers` is the canonical switch; `features.multiSpace` stays
  // editable as the deprecated alias (the resolver keeps the two mirrored).
  'features.layers',
  'features.multiSpace',
  'features.crossSpaceTransfer',
  'features.crossSpaceRecall',
  // v1.6.3: `context.autoNewSession*` was REMOVED (a handoff continues the same
  // conversation; opening a second one wasted the user's context). The keys are no
  // longer editable — a stale client sending them gets the normal unknown-key error.
  // v1.6.9 auto pointer injection (module 3).
  'context.autoInjectIndex.enabled',
  'context.autoInjectIndex.everyNTurns',
  'context.autoInjectIndex.maxPointers',
  'context.autoInjectIndex.maxChars',
  // v1.6.0 cold-start injection switches (independent; both default on since 1.6.3).
  'context.handoffSummaryTurns',
  // v1.7.1: the task/expert contract switch and the two task-mode behaviours it gates.
  'context.hintsIdleSilenceAfter',
  'context.statePointer.enabled',
  // A/B 批 (2026-12-02): the governance switches, writable from the settings page so an
  // operator can stop folding / stop auto-handoff without editing the profile file.
  'context.inlineFold.enabled',
  'context.inlineFold.thresholdChars',
  // C 批 (2026-12-02): the anchor is the HOST compaction service. Parked by default;
  // an operator turns it on from the settings page and can turn it off again.
  'context.anchor.enabled',
  'features.enableAutoHandoff',
  // v1.7.3 physical pruning (module 1).
  'context.smartPrune.enabled',
  'context.smartPrune.threshold',
  // v1.10.7 (A2-3): the hard stop is an explicit risk decision, so it belongs here —
  // an operator must be able to raise/lower it without editing the profile by hand.
  'context.smartPrune.hardStopRatio',
  'context.smartPrune.keepRecentTurns',
  'context.smartPrune.minChars',
  'context.smartPrune.maxNodes',
  // v1.10.36 (settings audit): the A-batch knobs were added to the resolver but never to
  // this list, so the settings page could not save them — validatePatch rejected them.
  'context.smartPrune.includeAssistant',
  'context.compaction.mode',
  'context.liveCompact.toolResultChars',
  'context.liveCompact.protectTurns',
  'handoff.mode',
  // v1.9.13 — the 1.9.8–1.9.11 knobs become the operator's. All of them are bounded,
  // reversible, and have a visible effect in the status card; keeping them file-only
  // meant the four most confusing behaviours of this plugin had no switch in the UI.
  'context.ownership',
  'context.smartPrune.onceFoldAt',
  'context.liveCompact.enabled',
  'handoff.minIntervalMs',
  'handoff.requestBudgetMs',
  'handoff.failFastBudgetMs',
  'handoff.commandBudgetMs',
  'handoff.maxRunMs',
  'context.statePointer.maxChars',
  'context.coldStartInjectSummary',
  'context.coldStartInjectRecentTurns',
  // v1.5.6 L2 multi-merge tunables (offline maintain phase).
  'l2Merge.enabled',
  'l2Merge.minGroupSize',
  'l2Merge.maxGroupsPerRun',
  'l2Merge.maxSummaryChars',
  // v1.6.1 L3 capacity breaker.
  'semantic.maxEntries',
  'semantic.lruOnCap',
  // v1.5.6 offline Dream tunables. CREDENTIALS ARE NOT EDITABLE: `dream.llm.*`
  // (baseUrl/model/apiKey) stays in the profile / DSH_DREAM_LLM_* env.
  'dream.useLlm',
  'dream.minGroupSize',
  'dream.maxGroupsPerRun',
  'dream.maxSummaryChars',
  'dream.maxSourceChars',
  'dream.maxEventsPerGroup',
  'dream.llmTimeoutMs',
  // v1.9.1: the TRANSPORT switch, not a credential — "let offline Dream use the
  // Host's own model" is a policy a person may legitimately flip from the panel.
  // The endpoint keys stay un-editable on purpose.
  'dream.llm.useHost',
  // v1.9.2: the OUTPUT budget for one distillation (the first knob to raise when
  // Dream reports `llm-truncated`). Not a credential either.
  'dream.llm.maxTokens',
  'dream.failureThreshold',
  'dream.cooldownMinutes',
  'dream.compensateAfterHours',
  'dream.onlyLowValley',
  'temp.ttlDays',
  'temp.promotionWindowDays',
  'decay.halfLifeDays',
  'activeSet.cap',
  'raw.mode',
  'raw.autoCapture',
  'raw.captureTools',
  'raw.minSalience',
  'raw.maxTurnKb',
  'raw.maxBytesPerDay',
  'raw.maxTotalMb',
  'raw.retentionDays',
  'raw.archiveAfterDays',
  'raw.compressionEngine',
  'raw.coldAccessWindowDays',
  'raw.hotWindowDays',
  'raw.distillPrune',
  'raw.maxScanMb',
  'raw.maxScanTurns',
  'raw.maxResultTokens',
  'raw.captureRatio',
  'delete.graceHours',
  'review.enabled',
  // v1.6.3: maintenance CONSUMES due review rows (it used to only report them, so
  // the queue grew forever). Batching is bounded on purpose; an operator with a huge
  // backlog can shrink `consumeMaxPerRun` to spread the drain over more passes.
  'review.autoConsume',
  'review.consumeBatchSize',
  'review.consumeMaxPerRun',
  // L1.5 tag-tree lifecycle. Rebuildable derived state, so a change is applied by
  // the next maintenance pass, never by rewriting anything on the request path.
  'tagTree.midHalfLifeMultiplier',
  'tagTree.midGracePeriodDays',
  'tagTree.pruneBatchSize',
  'tagTree.leafDecayFloor',
  // v1.10.42: how colon namespaces are read in the L1.5 tree ('slash' | 'slash+colon').
  'tagTree.hierarchy',
  'identity.eventTimePolicy',
]);

/**
 * v1.11.14 (P8.2): the editable surface as DATA.
 *
 * The settings page used to keep its own list of keys next to this one, so a key could be
 * visible but unsaveable (or saveable but invisible). This endpoint publishes the single
 * source of truth: path + inferred type + top-level group. Ranges/labels stay client-side
 * until the next slice; the important part is that "what can be saved" is one list.
 */
export function buildConfigSchema(config = {}) {
  const read = (path) => path.split('.').reduce((node, key) => (node === null || node === undefined ? undefined : node[key]), config);
  return EDITABLE_CONFIG_KEYS.map((path) => {
    const value = read(path);
    const type = Array.isArray(value) ? 'array' : value === null || value === undefined ? 'unknown' : typeof value;
    return { path, type, group: path.split('.')[0], editable: true };
  });
}

const MAX_BODY_BYTES = 16 * 1024;
const JSON_HEADERS = Object.freeze({
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
});

/**
 * Write a dotted path into a nested patch. Depth is arbitrary, but the caller has
 * already checked the path against EDITABLE_CONFIG_KEYS, so no path can invent a
 * group (`identity.eventTimePolicy` and `retrieval.topK` both need this).
 */
function nestPatch(target, dotted, value) {
  const parts = String(dotted).split('.');
  let cursor = target;
  for (const part of parts.slice(0, -1)) {
    if (!cursor[part] || typeof cursor[part] !== 'object' || Array.isArray(cursor[part])) cursor[part] = {};
    cursor = cursor[part];
  }
  cursor[parts.at(-1)] = value;
  return target;
}

/**
 * Reject unknown keys instead of filtering them: a UI that sends `ttlDays`
 * instead of `temp.ttlDays` must get an error, otherwise the toggle silently
 * appears to work while nothing changes.
 */
export function validatePatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw configError('patch must be an object', { got: patch === null ? 'null' : typeof patch });
  }
  const out = {};
  for (const [key, value] of Object.entries(patch)) {
    if (key === '_') continue;
    if (!EDITABLE_CONFIG_KEYS.includes(key)) {
      throw configError(`config key "${key}" is not editable over HTTP`, {
        key,
        editable: EDITABLE_CONFIG_KEYS,
      });
    }
    nestPatch(out, key, value);
  }
  return out;
}

function configError(message, details) {
  return new MemoryError(ErrorCodes.CONFIG_UNKNOWN_KEY, message, details);
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { ...JSON_HEADERS, 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw invalidInput(`request body exceeds ${MAX_BODY_BYTES} bytes`);
    chunks.push(chunk);
  }
  if (size === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    throw invalidInput('request body is not valid JSON');
  }
}

/**
 * The one field the UI branches on. Every response carries it — including 400,
 * 405, 409 and 500 — so a client never has to infer the engine's state from an
 * HTTP status code. A bare 404 (route not mounted yet, or a stale bundle calling
 * an old prefix) has no body and is treated as `pending` by the client, with a
 * long window; that is the only case the protocol cannot carry a state.
 */
export function stateOf(runtime) {
  const phase = runtime?.phase;
  return phase === 'in_progress' || phase === 'ready' || phase === 'failed' || phase === 'migrating' ? phase : 'pending';
}

function sendState(res, status, runtime, body) {
  const state = stateOf(runtime);
  sendJson(res, status, { ...body, state, phase: state });
}

function fail(res, status, error, runtime) {
  sendState(res, status, runtime, { ok: false, error: asMemoryError(error).toJSON() });
}

/**
 * Transfer body -> the exact shape `runtime.transferEvents()` expects.
 *
 * The wire uses snake_case (`event_ids`, `target_space_id`, `transfer_mode`,
 * `source_space_id`) because this is also the agent-tool boundary; inside the
 * plugin it is camelCase. Validation is deliberately strict: an empty id list or
 * an unknown mode is a 400 with MEM_E_INVALID_INPUT, never a silent no-op, so a
 * UI that renders "已转移" always corresponds to a real engine call.
 */
function normaliseTransferInput(body) {
  const raw = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const input = raw.patch ?? raw;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw invalidInput('transfer body must be an object', { got: input === null ? 'null' : typeof input });
  }

  if (!Array.isArray(input.event_ids) || input.event_ids.length === 0) {
    throw invalidInput('event_ids must be a non-empty array of event ids', { field: 'event_ids' });
  }
  const eventIds = input.event_ids.map((id) => (typeof id === 'string' ? id.trim() : ''));
  if (eventIds.some((id) => id === '')) {
    throw invalidInput('event_ids must contain only non-empty strings', { field: 'event_ids' });
  }

  if (typeof input.target_space_id !== 'string' || input.target_space_id.trim() === '') {
    throw invalidInput('target_space_id must be a non-empty string', { field: 'target_space_id' });
  }

  // Default is the safe one: a copy never removes anything from the source space.
  const transferMode = input.transfer_mode === undefined || input.transfer_mode === null ? 'copy' : input.transfer_mode;
  if (transferMode !== 'copy' && transferMode !== 'move') {
    throw invalidInput("transfer_mode must be 'copy' or 'move'", { field: 'transfer_mode', got: transferMode });
  }

  let sourceSpaceId;
  if (input.source_space_id !== undefined && input.source_space_id !== null) {
    if (typeof input.source_space_id !== 'string' || input.source_space_id.trim() === '') {
      throw invalidInput('source_space_id must be a non-empty string when provided', { field: 'source_space_id' });
    }
    sourceSpaceId = input.source_space_id.trim();
  }

  return {
    eventIds,
    targetSpaceId: input.target_space_id.trim(),
    transferMode,
    sourceSpaceId,
    // SECURITY (v1.5.2): the browser must state the human approval explicitly.
    // A request that omits it is refused by the ENGINE gate
    // (MEM_E_REQUIRE_USER_CONSENT), exactly like the agent tool path. The HTTP
    // route is not a consent-granting master key.
    userApproved: input.user_approved === true,
  };
}

/**
 * @param {object} options
 * @param {object} options.runtime        createRuntime() result
 * @param {Function|null} options.persist async (patch) => {persisted, note?}
 * @param {object|null} options.logger    optional ctx.logger
 * @returns {Array<{kind:'exact', path:string, handler:Function}>}
 */
export function createMemoryRoutes({ runtime, persist = null, logger = null }) {
  const log = (message) => {
    try {
      logger?.warn?.(`hippocampus: ${message}`);
    } catch {
      // A failing logger must not fail the request.
    }
  };

  /**
   * The SpaceSelector routing hook: every read route accepts `?space=<id>` and the
   * runtime resolves it to that physical store. A missing/blank value means the
   * default space (single-space behaviour stays byte-identical).
   */
  const requestedSpace = (req) => {
    try {
      const value = new URL(String(req.url ?? '/'), 'http://localhost').searchParams.get('space');
      return value && value.trim() ? value.trim() : null;
    } catch {
      return null;
    }
  };

  const statsHandler = async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendState(res, 405, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'use GET' } });
      return;
    }
    try {
      const payload = await runtime.uiPayload(requestedSpace(req));
      sendState(res, payload.ok ? 200 : 503, runtime, payload);
    } catch (error) {
      log(`stats failed: ${error?.message ?? error}`);
      fail(res, 500, error, runtime);
    }
  };

const configHandler = async (req, res) => {
    try {
      if (req.method === 'GET' || req.method === 'HEAD') {
        // Reads are always allowed: the form must be fillable while the store
        // is still loading (otherwise the settings page would be blank on boot).
        sendState(res, 200, runtime, { ok: true, config: runtime.uiConfig() });
        return;
      }
      if (req.method !== 'POST') {
        sendState(res, 405, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'use GET or POST' } });
        return;
      }
      // WRITE ISOLATION: a config write before READY is rejected loudly, never
      // swallowed — the runtime cannot apply it to a store that is not open.
      if (stateOf(runtime) !== 'ready') {
        const state = stateOf(runtime);
        sendState(res, 409, runtime, {
          ok: false,
          error: {
            code: ErrorCodes.NOT_READY,
            message: `memory is not ready (state=${state}); config write rejected, retry after READY`,
            details: { state, retryable: state !== 'failed', operation: 'config-write' },
          },
        });
        return;
      }
      const body = await readJsonBody(req);
      const patch = validatePatch(body.patch ?? body);
      // dataDir is not a live config value: it starts a background migration and
      // returns 202 immediately. The request never waits on the copy.
      if (patch.dataDir !== undefined) {
        if (Object.keys(patch).length !== 1) {
          sendState(res, 400, runtime, {
            ok: false,
            error: {
              code: ErrorCodes.INVALID_INPUT,
              message: 'dataDir must be migrated on its own: send only { dataDir } in this request',
            },
          });
          return;
        }
        const descriptor = runtime.startMigration(patch.dataDir);
        sendState(res, 202, runtime, { ok: true, migration: descriptor, state: 'migrating' });
        return;
      }
      const next = await runtime.updateConfig(patch);
      let persisted = { persisted: false, note: 'config applied for this process only' };
      if (persist) {
        try {
          persisted = await persist(patch);
        } catch (error) {
          // The live config already changed; persistence failure is reported,
          // never rolled back silently, so the UI can show a warning.
          log(`config persist failed: ${error?.message ?? error}`);
          persisted = { persisted: false, note: asMemoryError(error).message };
        }
      }
      sendState(res, 200, runtime, { ok: true, config: runtime.uiConfig(), ...persisted, applied: next });
    } catch (error) {
      fail(res, 400, error, runtime);
    }
  };

  // Graph: cached projection, sliced to config.graphMaxEdges. The handler does
  // no sorting and touches no log — `view()` is a slice of an in-memory array.
  const graphHandler = async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendState(res, 405, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'use GET' } });
      return;
    }
    try {
      const view = await runtime.graphPayload(requestedSpace(req));
      sendState(res, view.ok ? 200 : 503, runtime, view);
    } catch (error) {
      log(`graph failed: ${error?.message ?? error}`);
      fail(res, 500, error, runtime);
    }
  };

  // Activity (v1.7.4): the recent recall/capture ring the panel flashes tags from.
  // Read-only and independent of the memory phase: it is a hint, not stored truth.
  const activityHandler = async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendState(res, 405, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'use GET' } });
      return;
    }
    try {
      const url = new URL(String(req.url ?? MEMORY_API.activity), 'http://localhost');
      const sinceRaw = Number(url.searchParams.get('since'));
      const since = Number.isFinite(sinceRaw) && sinceRaw > 0 ? Math.trunc(sinceRaw) : 0;
      // A missing `limit` must mean 64, not 0 (Number(null) === 0 would clamp to 1).
      const limitParam = url.searchParams.get('limit');
      const limitRaw = Number(limitParam);
      const limit = limitParam !== null && Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 64) : 64;
      const payload = runtime.activityPayload({ spaceId: requestedSpace(req), since, limit });
      sendState(res, 200, runtime, payload);
    } catch (error) {
      log(`activity failed: ${error?.message ?? error}`);
      fail(res, 500, error, runtime);
    }
  };

  // Retry: only meaningful while the phase is `failed`; the runtime owns the
  // state machine, so this handler never starts a second bootstrap by itself.
  const retryHandler = async (req, res) => {
    if (req.method !== 'POST') {
      sendState(res, 405, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'use POST' } });
      return;
    }
    try {
      const result = await runtime.retry();
      sendState(res, result.ok ? 202 : 409, runtime, result);
    } catch (error) {
      log(`retry failed: ${error?.message ?? error}`);
      fail(res, 500, error, runtime);
    }
  };

  // Recent memories: bounded read-only projection. This is what the panel's
  // per-memory detail rows render before the human clicks 分享/转移. No writes, no
  // log scan: `Memory.recentMemories` sorts the live index snapshot.
  const memoriesHandler = async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendState(res, 405, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'use GET' } });
      return;
    }
    try {
      const url = new URL(String(req.url ?? MEMORY_API.memories), 'http://localhost');
      const limitRaw = Number(url.searchParams.get('limit'));
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.round(limitRaw), 200) : 20;
      const space = url.searchParams.get('space') || undefined;
      if (stateOf(runtime) !== 'ready') {
        sendState(res, 503, runtime, { ok: false, error: asMemoryError(runtime.notReady('memories')).toJSON() });
        return;
      }
      const result = await runtime.recentMemories({ limit, targetSpaceId: space });
      sendState(res, 200, runtime, { ok: true, ...result });
    } catch (error) {
      log(`memories failed: ${error?.message ?? error}`);
      fail(res, 400, error, runtime);
    }
  };

  // v1.18.16 (P1-4): human trust action from the advanced panel — 记错了 (quarantine) / 恢复 (restore).
  const trustHandler = async (req, res) => {
    if (req.method !== 'POST') {
      sendState(res, 405, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'use POST' } });
      return;
    }
    try {
      if (stateOf(runtime) !== 'ready') {
        sendState(res, 503, runtime, { ok: false, error: asMemoryError(runtime.notReady('trust')).toJSON() });
        return;
      }
      const body = (await readJsonBody(req)) ?? {};
      const eventId = typeof body.eventId === 'string' ? body.eventId.trim() : '';
      const action = body.action === 'restore' ? 'restore' : body.action === 'quarantine' ? 'quarantine' : null;
      const reason = typeof body.reason === 'string' ? body.reason.slice(0, 200) : '';
      if (!eventId || !action) {
        sendState(res, 400, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'trust needs eventId and action quarantine|restore' } });
        return;
      }
      const result = runtime.setTrustStatus({ eventId, action, reason });
      sendState(res, 200, runtime, { ok: true, ...result });
    } catch (error) {
      log(`trust failed: ${error?.message ?? error}`);
      fail(res, 400, error, runtime);
    }
  };

  // Global SpaceSelector data source. GET lists every physical space (root router);
  // POST creates a NEW empty space (201). A missing route is exactly what produced
  // `MEM_E_SPACES: HTTP 404` in the field (new client bundle + old host process):
  // the stats payload now carries `capabilities.spaces`, so the client checks the
  // handshake BEFORE calling this route and degrades with human-readable copy if
  // the host is stale.
  // Store selector data source. v1.9.3: READ-ONLY, by design.
  //
  // A store is a PHYSICAL directory. Creating and deleting one is lifecycle, not
  // storage: the orchestrator owns it (it is the component that decides which
  // directories exist and what each one means). The hippocampus used to create and
  // delete them through this route; that was the last piece of business routing
  // living in the wrong package.
  //
  // Backwards compatibility costs nothing here: GET still answers under the old
  // `/spaces` path and reports BOTH key names, so an older client bundle keeps
  // rendering. POST answers 405 with the replacement spelled out — a client that
  // tries to create or delete gets told where that lives instead of a silent
  // 404 that reads like a stale host.
  const storesHandler = async (req, res) => {
    if (req.method === 'GET' || req.method === 'HEAD') {
      const ids = runtime.spaceList();
      sendState(res, 200, runtime, {
        ok: true,
        // canonical
        stores: ids,
        defaultStoreId: 'default',
        // deprecated mirror, for one release
        spaces: ids,
        defaultSpaceId: 'default',
        deprecated: { spaces: 'use `stores`', post: 'store lifecycle belongs to dsh-layers-orchestrator' },
        capabilities: runtime.capabilities?.() ?? null,
      });
      return;
    }
    sendState(res, 405, runtime, {
      ok: false,
      error: {
        code: ErrorCodes.FEATURE_DISABLED,
        message:
          'the hippocampus no longer creates or deletes physical stores; that lifecycle belongs to ' +
          'dsh-layers-orchestrator (this route is read-only: GET lists stores)',
        details: {
          substitutedBy: 'dsh-layers-orchestrator',
          route: 'GET /api/hippocampus/stores',
          deprecated: req.method === 'POST' ? 'POST /api/hippocampus/spaces' : null,
        },
      },
    });
  };

  /**
   * v1.9.0: the layered read surface.
   *
   * GET only, by design. The hippocampus can SAY which directories the layers mean
   * (the orchestrator computed that) but it cannot move a conversation between
   * layers — that is the orchestrator's call (`bindSession`) and its own route.
   * A profile without the orchestrator, or with `features.layers: false`, answers
   * 200 with `available:false` and an empty list: the panel then keeps the plain
   * directory selector instead of showing three layers that mean nothing.
   *
   * `sessionId` / `projectId` narrow the scope; both are optional and both are
   * opaque ids here (the store never learns what "project" means).
   */
  const layersHandler = async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendState(res, 405, runtime, {
        ok: false,
        error: { code: 'MEM_E_INVALID_INPUT', message: 'layers is read-only: use GET' },
      });
      return;
    }
    try {
      const url = new URL(String(req.url ?? '/'), 'http://localhost');
      const pick = (key) => {
        const value = url.searchParams.get(key);
        return value && value.trim() ? value.trim() : null;
      };
      sendState(res, 200, runtime, runtime.layersPayload({ sessionId: pick('sessionId'), projectId: pick('projectId') }));
    } catch (error) {
      log(`layers failed: ${error?.message ?? error}`);
      fail(res, 500, error, runtime);
    }
  };

  // Transfer: copy/move events between spaces. The runtime owns the engine
  // (privacy screen, fresh target ids, two-phase pending-delete queue for move);
  // this handler only normalises the wire shape and maps every failure to 400.
  //
  // SECURITY (v1.5.2): the route FORWARDS the browser's explicit user_approved
  // flag; it does NOT fabricate consent. A request that skips the UI's second
  // confirmation (no `user_approved:true`) hits the same engine gate as an agent
  // tool call and answers MEM_E_REQUIRE_USER_CONSENT. The agent half cannot reach
  // HTTP routes at all, so "bottom API bypasses the UI" is blocked twice.
  const transferHandler = async (req, res) => {
    if (req.method !== 'POST') {
      sendState(res, 405, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'use POST' } });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const payload = normaliseTransferInput(body);
      const result = await runtime.transferEvents(payload);
      sendState(res, 200, runtime, { ok: true, ...(result && typeof result === 'object' ? result : {}) });
    } catch (error) {
      log(`transfer failed: ${error?.message ?? error}`);
      fail(res, 400, error, runtime);
    }
  };

  // Escape hatch (v1.5.4): a user whose session is wedged by a handoff can POST
  // here (settings page button) to clear the token baseline, in-flight guard and
  // marker. It touches only state/, never durable memories.
  const sessionResetHandler = async (req, res) => {
    if (req.method !== 'POST') {
      sendState(res, 405, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'use POST' } });
      return;
    }
    try {
      if (stateOf(runtime) !== 'ready') {
        sendState(res, 409, runtime, { ok: false, error: asMemoryError(runtime.notReady('reset_session')).toJSON() });
        return;
      }
      let reason = 'ui_escape_hatch';
      try {
        const body = await readJsonBody(req);
        if (body && typeof body.reason === 'string' && body.reason.trim()) reason = body.reason.trim().slice(0, 120);
      } catch {
        /* an empty/invalid body still resets: this is the recovery path */
      }
      const result = await runtime.resetSessionState({ reason });
      sendState(res, 200, runtime, { ok: true, ...result });
    } catch (error) {
      log(`session reset failed: ${error?.message ?? error}`);
      fail(res, 500, error, runtime);
    }
  };

  /**
   * v1.9.15: handoff → "continue in a new conversation".
   *
   * READ-ONLY and GET-only. It answers the exact questions the client half cannot
   * answer for itself: is there a handoff summary worth continuing, which preset
   * did it inherit, and will the Host inject the cold-start block on its own (in
   * which case the client must NOT seed the draft with the same text).
   *
   * Not-ready is 409 with a body like every other route: a poller learns "the
   * engine is migrating" instead of mistaking it for an empty handoff.
   */
  const handoffHandler = async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendState(res, 405, runtime, {
        ok: false,
        error: { code: 'MEM_E_INVALID_INPUT', message: 'handoff is read-only: use GET' },
      });
      return;
    }
    try {
      if (stateOf(runtime) !== 'ready') {
        sendState(res, 409, runtime, { ok: false, error: asMemoryError(runtime.notReady('handoff')).toJSON() });
        return;
      }
      sendState(res, 200, runtime, { ok: true, handoff: runtime.handoffResume() });
    } catch (error) {
      log(`handoff view failed: ${error?.message ?? error}`);
      fail(res, 500, error, runtime);
    }
  };

  const orchestratorInstallHandler = async (req, res) => {
    if (req.method !== 'POST') {
      sendState(res, 405, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'use POST' } });
      return;
    }
    try {
      if (stateOf(runtime) !== 'ready') {
        sendState(res, 409, runtime, { ok: false, error: asMemoryError(runtime.notReady('install_orchestrator')).toJSON() });
        return;
      }
      let body = {};
      try {
        body = (await readJsonBody(req)) ?? {};
      } catch {
        body = {};
      }
      if (!body || body.confirm !== true) {
        sendState(res, 400, runtime, {
          ok: false,
          error: {
            code: 'MEM_E_INVALID_INPUT',
            message: 'installing dsh-orchestrator mutates the profile; send {confirm:true} after the user confirms',
          },
        });
        return;
      }
      const result = await runtime.installOrchestrator({ confirm: true, repo: typeof body.repo === 'string' ? body.repo : undefined });
      const status = result.ok || result.state === 'already-installed' ? 200 : result.state === 'manual' ? 501 : 400;
      // `state` is the runtime phase in every payload; keep the install verdict in
      // its own field instead of overwriting it.
      sendState(res, status, runtime, { ...result, installState: result.state });
    } catch (error) {
      log(`orchestrator install failed: ${error?.message ?? error}`);
      fail(res, 400, error, runtime);
    }
  };

  // v1.13.4: list candidate sessions for the picker.
  const ingestSessionsHandler = async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendState(res, 405, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'use GET' } });
      return;
    }
    const sessions = listSessions({ limit: 100 }).map((session) => ({
      id: session.id,
      workspace: session.workspace,
      updatedAt: session.updatedAt,
      sizeBytes: session.sizeBytes,
    }));
    sendState(res, 200, runtime, { ok: true, sessions });
  };

  // v1.13.0: first-run manual ingestion. POST { sessionId, targets: ['raw','tags','diary','monthly','dream'] }.
  const ingestSessionHandler = async (req, res) => {
    if (req.method !== 'POST') {
      sendState(res, 405, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'use POST' } });
      return;
    }
    try {
      if (stateOf(runtime) !== 'ready') {
        sendState(res, 503, runtime, { ok: false, error: asMemoryError(runtime.notReady('ingest')).toJSON() });
        return;
      }
      const body = (await readJsonBody(req)) ?? {};
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
      if (!sessionId) {
        sendState(res, 400, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'sessionId is required' } });
        return;
      }
      const result = await runtime.memory.ingestSession({ sessionId, targets: body.targets });
      sendState(res, result.ok ? 200 : 422, runtime, result);
    } catch (error) {
      log(`ingest-session failed: ${error?.message ?? error}`);
      fail(res, 400, error, runtime);
    }
  };

  // v1.17.1: work mode (task dossier) UI switch + display + edit.
  // GET  ?sessionId=...            → { ok, mode: 'work'|'off', doc, outline }
  // POST { sessionId, action: 'on'|'off'|'update', patch? } → same shape
  const workHandler = async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'POST') {
      sendState(res, 405, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'use GET or POST' } });
      return;
    }
    try {
      if (stateOf(runtime) !== 'ready') {
        sendState(res, 503, runtime, { ok: false, error: asMemoryError(runtime.notReady('work')).toJSON() });
        return;
      }
      const dataDir = runtime.memory.dataDir;
      let sessionId = '';
      let action = null;
      let patch = null;
      if (req.method === 'GET') {
        let url = null;
        try { url = new URL(req.url ?? '/', 'http://localhost'); } catch { url = null; }
        sessionId = String(url?.searchParams?.get('sessionId') ?? '').trim();
      } else {
        const body = (await readJsonBody(req)) ?? {};
        sessionId = String(body.sessionId ?? '').trim();
        action = typeof body.action === 'string' ? body.action : 'get';
        patch = body.patch && typeof body.patch === 'object' ? body.patch : body;
      }
      if (!sessionId) {
        sendState(res, 400, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'sessionId is required' } });
        return;
      }
      if (req.method === 'POST') {
        if (action === 'off') {
          removeWorkDoc(dataDir, sessionId);
        } else if (action === 'on') {
          if (!getWorkDoc(dataDir, sessionId)) updateWorkDoc(dataDir, sessionId, {});
        } else if (action === 'update') {
          updateWorkDoc(dataDir, sessionId, patch ?? {});
        } else if (action !== 'get') {
          sendState(res, 400, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'action must be on | off | update | get' } });
          return;
        }
      }
      const doc = getWorkDoc(dataDir, sessionId);
      sendState(res, 200, runtime, { ok: true, mode: doc ? 'work' : 'off', doc: doc || null, outline: doc ? renderWorkOutline(doc) : null });
    } catch (error) {
      log(`work route failed: ${error?.message ?? error}`);
      fail(res, 400, error, runtime);
    }
  };

  // v1.19.1 (P2 M1): human conflict-review list.
  // GET  ?state=pending|rejected|resolved|all → { ok, counts, pairs }
  // POST { action:'scan'|'reject'|'reopen'|'apply', key?, wrongEventId?, note? }
  const conflictReviewHandler = async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'POST') {
      sendState(res, 405, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'use GET or POST' } });
      return;
    }
    try {
      if (stateOf(runtime) !== 'ready') {
        sendState(res, 503, runtime, { ok: false, error: asMemoryError(runtime.notReady('conflictReview')).toJSON() });
        return;
      }
      if (req.method === 'GET') {
        let url = null;
        try { url = new URL(req.url ?? '/', 'http://localhost'); } catch { url = null; }
        const state = String(url?.searchParams?.get('state') || 'pending');
        sendState(res, 200, runtime, { ok: true, ...runtime.conflictReview.list({ state }) });
        return;
      }
      const body = (await readJsonBody(req)) ?? {};
      const action = typeof body.action === 'string' ? body.action : '';
      if (action === 'reject-weak') { sendState(res, 200, runtime, runtime.conflictReview.rejectWeak()); return; }
      if (action === 'llm-setting') { sendState(res, 200, runtime, { ok: true, ...runtime.conflictReview.setLlmSetting(body.enabled === true) }); return; }
      if (action === 'llm-review') { sendState(res, 200, runtime, await runtime.conflictReview.llmReview({ limit: body.limit })); return; }
      if (action === 'scan') {
        const limit = Math.min(80, Math.max(1, Number(body.limit) || 40));
        sendState(res, 200, runtime, runtime.conflictReview.scan({ limit }));
        return;
      }
      const key = typeof body.key === 'string' ? body.key.trim() : '';
      if (!key) {
        sendState(res, 400, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'conflict review action needs key' } });
        return;
      }
      if (action === 'reject') { sendState(res, 200, runtime, { ok: true, ...runtime.conflictReview.reject(key, typeof body.note === 'string' ? body.note : '') }); return; }
      if (action === 'reopen') { sendState(res, 200, runtime, { ok: true, ...runtime.conflictReview.reopen(key) }); return; }
      if (action === 'apply') {
        const wrongEventId = typeof body.wrongEventId === 'string' ? body.wrongEventId.trim() : '';
        if (!wrongEventId) {
          sendState(res, 400, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'apply needs wrongEventId (one side of the pair)' } });
          return;
        }
        sendState(res, 200, runtime, runtime.conflictReview.apply(key, wrongEventId));
        return;
      }
      sendState(res, 400, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'action must be scan | reject | reopen | apply' } });
    } catch (error) {
      log(`conflict-review failed: ${error?.message ?? error}`);
      fail(res, 400, error, runtime);
    }
  };

  const configSchemaHandler = async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendState(res, 405, runtime, { ok: false, error: { code: 'MEM_E_INVALID_INPUT', message: 'config schema is read-only; use GET' } });
        return;
      }
      sendState(res, 200, runtime, { ok: true, schema: buildConfigSchema(runtime.uiConfig()) });
    } catch (error) {
      fail(res, 400, error, runtime);
    }
  };

  return [
    { kind: 'exact', path: MEMORY_API.stats, handler: statsHandler },
    { kind: 'exact', path: MEMORY_API.config, handler: configHandler },
    { kind: 'exact', path: MEMORY_API.configSchema, handler: configSchemaHandler },
    { kind: 'exact', path: MEMORY_API.graph, handler: graphHandler },
    { kind: 'exact', path: MEMORY_API.activity, handler: activityHandler },
    { kind: 'exact', path: MEMORY_API.retry, handler: retryHandler },
    { kind: 'exact', path: MEMORY_API.transfer, handler: transferHandler },
    { kind: 'exact', path: MEMORY_API.memories, handler: memoriesHandler },
    { kind: 'exact', path: MEMORY_API.trust, handler: trustHandler },
    { kind: 'exact', path: MEMORY_API.stores, handler: storesHandler },
    { kind: 'exact', path: MEMORY_API.spaces, handler: storesHandler },
    { kind: 'exact', path: MEMORY_API.layers, handler: layersHandler },
    { kind: 'exact', path: MEMORY_API.sessionReset, handler: sessionResetHandler },
    { kind: 'exact', path: MEMORY_API.handoff, handler: handoffHandler },
    { kind: 'exact', path: MEMORY_API.orchestratorInstall, handler: orchestratorInstallHandler },
    { kind: 'exact', path: MEMORY_API.ingestSession, handler: ingestSessionHandler },
    { kind: 'exact', path: MEMORY_API.ingestSessions, handler: ingestSessionsHandler },
    { kind: 'exact', path: MEMORY_API.work, handler: workHandler },
    { kind: 'exact', path: MEMORY_API.conflictReview, handler: conflictReviewHandler },
  ];
}

/** Registers the routes on the host web server; returns a disposer. */
export function registerMemoryRoutes(ctx, options) {
  const webServer = ctx?.get?.('webServer') ?? ctx?.webServer ?? null;
  if (!webServer || typeof webServer.register !== 'function') {
    return { registered: false, reason: 'webServer service unavailable', paths: [] };
  }
  const disposers = [];
  const routes = createMemoryRoutes(options);
  for (const route of routes) {
    disposers.push(webServer.register(route));
  }
  return {
    registered: true,
    paths: routes.map((route) => route.path),
    dispose: () => {
      for (const dispose of disposers) {
        try {
          dispose();
        } catch {
          // Already disposed by the host; disposal must stay idempotent.
        }
      }
    },
  };
}
