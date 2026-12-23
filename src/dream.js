/**
 * Dream — LLM semantic distillation with an absolute local fallback.
 *
 * Charter v2.0 #1 (zero dependencies) is load-bearing here:
 *   - no SDK is imported; the only network primitive is Node's built-in `fetch`;
 *   - endpoint / model / key are injected through plugin config (or the
 *     `DSH_DREAM_LLM_*` environment), never hard-coded and never logged;
 *   - the call happens ONLY inside `executeDream()` (offline Dream), never on the
 *     online `recall`/`remember` path.
 *
 * The engine is fail-safe by construction: every LLM failure (missing config,
 * network error, timeout, non-JSON output) degrades to a deterministic local
 * merge and records `MEM_E_DREAM_LLM_FALLBACK`. A Dream run can therefore never
 * deadlock and never loses data — the merged record always carries
 * `meta.source_event_ids` pointing back at the exact records it was built from.
 *
 * State is engine-owned (`state/dream.json`): merged source ids (idempotency),
 * per-tag results, and the circuit breaker. It is a cache: deleting it costs a
 * possible re-merge, never the log (the append-only log stays the truth source).
 */

import path from 'node:path';
import { ensureDir, isPlainObject, readJson, snippet, writeJsonAtomic } from './util.js';
import { ErrorCodes, MemoryError } from './errors.js';
import { aliasPrompt, parseAliasReply, sanitiseAliasPairs, isEntityTag, entityWord } from './entityAlias.js';

/** Tag carried by every distilled record; also the re-merge guard. */
export const DREAM_TAG = 'status:dream';
export const DREAM_STATE_SCHEMA = 1;
/** Logged whenever an LLM attempt degrades to the local heuristic. */
export const DREAM_FALLBACK_CODE = ErrorCodes.DREAM_LLM_FALLBACK;

/** Tags that must never become distillation groups (bookkeeping, not experience). */
const INTERNAL_TAG_PREFIXES = Object.freeze(['status:', 'month:']);
const INTERNAL_TAGS = Object.freeze(['active_task']);

export const DEFAULT_DREAM_CONFIG = Object.freeze({
  useLlm: true,
  minGroupSize: 3,
  maxGroupsPerRun: 5,
  maxSummaryChars: 200,
  maxSourceChars: 400,
  maxEventsPerGroup: 8,
  llmTimeoutMs: 15_000,
  failureThreshold: 3,
  cooldownMinutes: 60,
  // v1.9.1: `useHost` selects the LLM TRANSPORT, not the feature. The Host already
  // runs a model (`ctx.get('llm')` + the default model selection), so Dream works
  // out of the box with no endpoint and no credential to copy; `baseUrl`/`model`/
  // `apiKey` stay as an explicit override for a deployment that wants a separate
  // endpoint for offline work.
  //
  // v1.9.2: `maxTokens` is the OUTPUT budget for one distillation. Deriving it from
  // `maxSummaryChars` alone produced 464 tokens by default; a reasoning model
  // spends that on reasoning and never reaches the closing brace, so EVERY run
  // degraded with "answer is not a JSON object". 1200 leaves room for a short
  // summary plus reasoning.
  llm: Object.freeze({ useHost: true, maxTokens: 1200, baseUrl: null, model: null, apiKey: null }),
});


function pickString(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function finiteInt(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

/**
 * Resolve the Dream options. Config wins, environment is the injection seam for a
 * deployment that keeps secrets out of the profile file, defaults are last. No
 * value is ever clamped silently by the caller — this helper is only reached with
 * an already fail-fast-validated config; direct embedders get bounded defaults.
 */
export function resolveDreamConfig(input = {}, env = process.env) {
  const raw = isPlainObject(input) ? input : {};
  const llmIn = isPlainObject(raw.llm) ? raw.llm : {};
  return {
    useLlm: raw.useLlm === undefined ? DEFAULT_DREAM_CONFIG.useLlm : raw.useLlm === true,
    minGroupSize: finiteInt(raw.minGroupSize, DEFAULT_DREAM_CONFIG.minGroupSize, 2, 50),
    maxGroupsPerRun: finiteInt(raw.maxGroupsPerRun, DEFAULT_DREAM_CONFIG.maxGroupsPerRun, 1, 50),
    maxSummaryChars: finiteInt(raw.maxSummaryChars, DEFAULT_DREAM_CONFIG.maxSummaryChars, 40, 2000),
    maxSourceChars: finiteInt(raw.maxSourceChars, DEFAULT_DREAM_CONFIG.maxSourceChars, 80, 4000),
    maxEventsPerGroup: finiteInt(raw.maxEventsPerGroup, DEFAULT_DREAM_CONFIG.maxEventsPerGroup, 2, 50),
    llmTimeoutMs: finiteInt(raw.llmTimeoutMs, DEFAULT_DREAM_CONFIG.llmTimeoutMs, 500, 120_000),
    failureThreshold: finiteInt(raw.failureThreshold, DEFAULT_DREAM_CONFIG.failureThreshold, 1, 20),
    cooldownMinutes: finiteInt(raw.cooldownMinutes, DEFAULT_DREAM_CONFIG.cooldownMinutes, 1, 1440),
    llm: {
      useHost: resolveUseHost(llmIn.useHost, env),
      // v1.9.2: output budget for one distillation (see DEFAULT_DREAM_CONFIG).
      maxTokens: finiteInt(llmIn.maxTokens, DEFAULT_DREAM_CONFIG.llm.maxTokens, 128, 16_000),
      baseUrl: pickString(llmIn.baseUrl) ?? pickString(env?.DSH_DREAM_LLM_BASE_URL),
      model: pickString(llmIn.model) ?? pickString(env?.DSH_DREAM_LLM_MODEL),
      apiKey: pickString(llmIn.apiKey) ?? pickString(env?.DSH_DREAM_LLM_API_KEY),
    },
  };
}

export function isLlmConfigured(llm = {}) {
  return Boolean(pickString(llm.baseUrl) && pickString(llm.model));
}

/**
 * v1.9.1: is the HOST transport allowed? `llm.useHost` defaults to true and
 * `DSH_DREAM_LLM_HOST=0` is the deployment switch for "never call the host's
 * model from offline maintenance" (a user who does not want a background job to
 * spend their quota can turn it off without touching the endpoint keys).
 */
export function resolveUseHost(configured, env = process.env) {
  if (configured !== undefined) return configured !== false;
  const fromEnv = pickString(env?.DSH_DREAM_LLM_HOST);
  if (fromEnv === null) return DEFAULT_DREAM_CONFIG.llm.useHost;
  return !['0', 'false', 'no', 'off'].includes(fromEnv.toLowerCase());
}

/**
 * v1.9.1: WHICH transport Dream will actually use, in priority order.
 *
 *   'host'  the Host's own model (`ctx.get('llm')`), no endpoint and no credential
 *   'http'  an explicitly configured OpenAI-compatible endpoint
 *   null    neither is available — the deterministic local distillation runs and
 *           the run is reported as `llm-not-configured` rather than as an error
 *
 * The Host wins when both are available: it is the model the user is already
 * paying for and already signed in to, and an endpoint override exists precisely
 * for deployments that want to move offline work OFF that model.
 */
export function llmPath(config = {}, hostAvailable = false) {
  if (config?.useLlm === false) return null;
  if (config?.llm?.useHost !== false && hostAvailable === true) return 'host';
  if (isLlmConfigured(config?.llm)) return 'http';
  return null;
}

/** OpenAI-compatible endpoint; a base URL that already names it is left alone. */
export function chatEndpoint(baseUrl) {
  const base = String(baseUrl).replace(/\/+$/, '');
  return /\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`;
}

function tagName(entry) {
  return typeof entry === 'string' ? entry : entry?.tag;
}

function isInternalTag(tag) {
  return INTERNAL_TAGS.includes(tag) || INTERNAL_TAG_PREFIXES.some((prefix) => tag.startsWith(prefix));
}

function formatDay(epochMs) {
  const date = new Date(epochMs);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : '?';
}

function cleanText(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Parse the model's structured reply. Strict on purpose: a free-form answer is an
 * LLM failure and must degrade, not slip into the memory log as "experience".
 */
export function parseDistillation(text, { maxSummaryChars = 200 } = {}) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new MemoryError(DREAM_FALLBACK_CODE, 'dream LLM returned an empty answer', { phase: 'format' });
  }
  const fenced = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start < 0 || end <= start) {
    // v1.9.2: an answer with no braces is almost always a CUT-OFF answer, so the
    // error carries what is needed to tell the two apart later: how long it was
    // and whether a brace appeared at all. The TEXT itself is never recorded —
    // it is derived from memory sources and must not reach a panel or a log.
    throw new MemoryError(DREAM_FALLBACK_CODE, 'dream LLM answer is not a JSON object', {
      phase: 'format',
      chars: text.length,
      hasBrace: start >= 0,
    });
  }
  let parsed;
  try {
    parsed = JSON.parse(fenced.slice(start, end + 1));
  } catch (error) {
    throw new MemoryError(DREAM_FALLBACK_CODE, `dream LLM answer is not valid JSON: ${error.message}`, { phase: 'format' });
  }
  const summary = typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
  if (!summary) {
    throw new MemoryError(DREAM_FALLBACK_CODE, 'dream LLM answer has no non-empty `summary`', { phase: 'format' });
  }
  if (summary.length > maxSummaryChars) {
    throw new MemoryError(DREAM_FALLBACK_CODE, `dream LLM summary exceeds ${maxSummaryChars} characters`, {
      phase: 'format',
      chars: summary.length,
      limit: maxSummaryChars,
    });
  }
  const confidence = Number(parsed.confidence);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw new MemoryError(DREAM_FALLBACK_CODE, 'dream LLM answer has no valid `confidence` in [0,1]', {
      phase: 'format',
      got: parsed.confidence ?? null,
    });
  }
  return { summary, confidence, facts: parseFacts(parsed.facts), dimension: parseDimension(parsed.dimension) };
}

const FACT_SOURCES = Object.freeze(['user', 'self']);

/**
 * v1.7.0 (M4): validate the fact list. A fact without a valid `source` is DROPPED,
 * not assumed to be the user's — "unattributed" is exactly the failure this fixes.
 */
export function parseFacts(value, { limit = 5, maxChars = 200 } = {}) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const entry of value) {
    const text = typeof entry?.text === 'string' ? entry.text.trim() : '';
    const source = typeof entry?.source === 'string' ? entry.source.trim().toLowerCase() : '';
    if (!text || !FACT_SOURCES.includes(source)) continue;
    out.push({ text: text.slice(0, maxChars), source });
    if (out.length >= limit) break;
  }
  return out;
}

/** v1.7.0 (M2): the model may name the dimension; anything else falls back to null. */
export function parseDimension(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase();
  const allowed = ['persona', 'preferences', 'facts-rules', 'relationships', 'skills-patterns', 'boundaries'];
  return allowed.includes(key) ? key : null;
}

/**
 * Deterministic local merge: the absolute fallback. Earliest/latest time plus the
 * deduplicated core text of each source (each capped), then the whole line is
 * capped to `maxSummaryChars` so the log can never be flooded by a fallback.
 */
export function localDistillation(tag, events = [], { maxSummaryChars = 200 } = {}) {
  const ordered = events.slice().sort((a, b) => (a.eventTime ?? 0) - (b.eventTime ?? 0));
  if (ordered.length === 0) {
    throw new MemoryError(ErrorCodes.INVALID_INPUT, 'local dream merge requires at least one source event', { tag });
  }
  const first = formatDay(ordered[0].eventTime ?? 0);
  const last = formatDay(ordered[ordered.length - 1].eventTime ?? 0);
  const seen = new Set();
  const cores = [];
  for (const event of ordered) {
    const core = cleanText(snippet(event.content, 120));
    if (!core) continue;
    const key = core.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cores.push(core);
    if (cores.length >= 3) break;
  }
  let text = `经验·${tag}（${ordered.length} 条 / ${first}~${last}）：${cores.join('；') || '（无可用文本）'}`;
  if (text.length > maxSummaryChars) text = `${text.slice(0, Math.max(1, maxSummaryChars - 1))}…`;
  // v1.7.0 (M4): the mechanical fallback still attributes provenance from the
  // recorded role, so a local merge never produces an unattributed fact either.
  const facts = [];
  for (const event of ordered) {
    const role = event.role === 'assistant' ? 'self' : event.role === 'user' ? 'user' : null;
    if (!role) continue;
    const text = cleanText(snippet(event.content, 120));
    if (!text) continue;
    if (facts.some((fact) => fact.text === text && fact.source === role)) continue;
    facts.push({ text, source: role });
    if (facts.length >= 3) break;
  }
  return { summary: text, confidence: 0.5, mode: 'local', facts };
}

function systemPrompt(config) {
  return [
    '你是长期记忆蒸馏器。只输出一个 JSON 对象，不要 Markdown 代码块，不要任何解释。',
    '输出格式：{"summary":"...","confidence":0.0,"facts":[{"text":"...","source":"user"}],"dimension":"facts-rules"}',
    // v1.7.0 (M4): provenance is a first-class field. "用户说过" and "我说过" are not
    // the same knowledge: one is a preference to honour, the other is a claim to keep.
    '3) facts 最多 5 条，每条必须写 source："user"（用户说过的事实/偏好）或 "self"（我自己的结论/习惯），禁止无主陈述；',
    '4) dimension 必须取 persona / preferences / facts-rules / relationships / skills-patterns / boundaries 之一；',
    '5) 严禁输出生理或身体状态（疲劳、情绪、体温、心率等）——这里记录的是人格，不是人体；',
    `规则：1) summary 必须是 <= ${config.maxSummaryChars} 个字符的中文经验结论，只压缩可复用的根因/做法/教训，严禁编造；`,
    '2) confidence 是 0..1 的数字，表示结论的可信度；',
    '6) 不要输出事件 id、时间戳或来源信息；7) 信息不足时仍输出 JSON，summary 写“经验不足，待补充”。',
  ].join('\n');
}

function userPrompt(tag, sources, config) {
  const lines = sources.map(
    (event, index) => `#${index + 1} (${formatDay(event.eventTime ?? 0)}) ${cleanText(snippet(event.content, config.maxSourceChars))}`,
  );
  return [`标签：${tag}`, `记录（按时间升序，共 ${sources.length} 条）：`, ...lines, '', '请输出 JSON。'].join('\n');
}

/**
 * The offline distillation engine. One instance per Memory (per physical space);
 * `run()` is single-flight: a second concurrent Dream is refused, never queued.
 */
export class DreamEngine {
  constructor({ memory, clock, getConfig, logger = null, fetchImpl = null, hostLlm = null } = {}) {
    if (!memory) throw new MemoryError(ErrorCodes.INVALID_CONFIG, 'DreamEngine requires a Memory instance');
    this.memory = memory;
    this.clock = clock ?? memory.clock;
    this.getConfig = getConfig ?? (() => ({}));
    this.logger = logger;
    this.fetchImpl = fetchImpl;
    // v1.9.1: the Host's own model, injected by the runtime. `null` means this
    // build has no host seam at all (a direct embedder / a test), which is a
    // normal state: Dream then falls back to an explicit endpoint or to local.
    this.hostLlm = hostLlm ?? null;
    this.file = path.join(memory.paths.state, 'dream.json');
    this.state = null;
    this._running = false;
  }

  config() {
    return resolveDreamConfig(this.getConfig?.() ?? {});
  }

  _load() {
    if (this.state) return this.state;
    const raw = readJson(this.file, null);
    const base = {
      schema: DREAM_STATE_SCHEMA,
      mergedEventIds: [],
      groups: {},
      circuit: { state: 'closed', consecutiveFailures: 0, openUntil: 0 },
      stats: { runs: 0, merged: 0, llmSuccess: 0, llmFallback: 0, lastRunAt: null },
      lastFallback: null,
    };
    if (!isPlainObject(raw) || raw.schema !== DREAM_STATE_SCHEMA) {
      this.state = base;
      return this.state;
    }
    this.state = {
      ...base,
      ...raw,
      mergedEventIds: [...new Set((Array.isArray(raw.mergedEventIds) ? raw.mergedEventIds : []).filter((id) => typeof id === 'string'))],
      groups: isPlainObject(raw.groups) ? { ...raw.groups } : {},
      circuit: { ...base.circuit, ...(isPlainObject(raw.circuit) ? raw.circuit : {}) },
      stats: { ...base.stats, ...(isPlainObject(raw.stats) ? raw.stats : {}) },
    };
    return this.state;
  }

  _persist() {
    ensureDir(path.dirname(this.file));
    writeJsonAtomic(this.file, this._load());
  }

  _circuitView() {
    const circuit = this._load().circuit;
    return {
      state: circuit.state,
      consecutiveFailures: circuit.consecutiveFailures ?? 0,
      openUntil: circuit.openUntil ?? 0,
    };
  }

  /** True when one LLM attempt is allowed right now (half-open allows exactly one). */
  _circuitAllows(now) {
    const circuit = this._load().circuit;
    if (circuit.state === 'closed') return true;
    if (circuit.state === 'half-open') return true;
    if (now >= (circuit.openUntil ?? 0)) {
      circuit.state = 'half-open';
      return true;
    }
    return false;
  }

  _recordLlmSuccess() {
    const circuit = this._load().circuit;
    circuit.state = 'closed';
    circuit.consecutiveFailures = 0;
    circuit.openUntil = 0;
  }

  _recordLlmFailure(now, config) {
    const circuit = this._load().circuit;
    circuit.consecutiveFailures = (circuit.consecutiveFailures ?? 0) + 1;
    if (circuit.consecutiveFailures >= config.failureThreshold) {
      circuit.state = 'open';
      circuit.openUntil = now + config.cooldownMinutes * 60_000;
    }
  }

  _warn(logger, { tag, reason, at, error }) {
    const message = `[${DREAM_FALLBACK_CODE}] dream LLM fallback: ${reason} (tag=${tag})`;
    // v1.9.2: keep the cheap, non-content diagnostics (phase, chars, hasBrace,
    // maxTokens). They are what turns "not a JSON object" into an actionable
    // answer without ever storing the model's text — which is derived from memory.
    const details = error?.details ?? null;
    const diagnostic = details
      ? Object.fromEntries(
          ['phase', 'transport', 'chars', 'hasBrace', 'maxTokens', 'timeoutMs']
            .filter((key) => details[key] !== undefined)
            .map((key) => [key, details[key]]),
        )
      : null;
    this._load().lastFallback = {
      code: DREAM_FALLBACK_CODE,
      reason,
      tag,
      at,
      error: error ? { code: error.code ?? null, message: error.message ?? String(error) } : null,
      ...(diagnostic && Object.keys(diagnostic).length > 0 ? { diagnostic } : {}),
    };
    logger?.warn?.(message);
  }

  status() {
    const config = this.config();
    const state = this._load();
    return {
      schema: DREAM_STATE_SCHEMA,
      llmConfigured: this.llmPath(config) !== null,
      // v1.9.1: WHICH transport, and whether the host seam exists at all. Without
      // this a user cannot tell "no key configured" from "you turned host off".
      llmPath: this.llmPath(config),
      hostLlm: this.hostLlmAvailable(),
      circuit: this._circuitView(),
      stats: { ...state.stats },
      groups: Object.keys(state.groups).length,
      mergedSourceIds: state.mergedEventIds.length,
      lastFallback: state.lastFallback ?? null,
    };
  }

  /** Escape hatch: force the breaker closed (used by tests / operator recovery). */
  resetCircuit() {
    this._recordLlmSuccess();
    this._persist();
    return this._circuitView();
  }

  /** Groups of same-tag events that are not yet distilled and not bookkeeping. */
  collectGroups(config) {
    const view = this.memory.indexManager?.snapshot?.();
    const rawEvents = view?.events;
    const events = rawEvents instanceof Map ? [...rawEvents.values()] : Array.isArray(rawEvents) ? rawEvents : [];
    const merged = new Set(this._load().mergedEventIds);
    // v1.6.5: monthly memos are condensed FIRST by `executeDream()`, so anything they
    // already absorbed is off-limits here — otherwise the same L2 diaries would be
    // paid for twice (one memo write plus one per-tag LLM distillation).
    const promotedMonthly =
      typeof this.memory.promotedToMonthly === 'function' ? this.memory.promotedToMonthly() : new Set();
    const byTag = new Map();
    let skippedPromoted = 0;
    for (const event of events) {
      if (!event || typeof event.eventId !== 'string' || merged.has(event.eventId)) continue;
      if (promotedMonthly.has(event.eventId)) {
        skippedPromoted += 1;
        continue;
      }
      const names = (event.tags ?? []).map(tagName).filter(Boolean);
      if (names.includes(DREAM_TAG) || names.some(isInternalTag)) continue;
      for (const tag of new Set(names)) {
        if (!byTag.has(tag)) byTag.set(tag, []);
        byTag.get(tag).push(event);
      }
    }
    // `skippedPromoted` rides along on the array so `run()` can report it without a
    // second pass over the whole event set.
    const groups = [...byTag.entries()]
      .filter(([, list]) => list.length >= config.minGroupSize)
      .map(([tag, list]) => ({ tag, events: list }))
      .sort((a, b) => b.events.length - a.events.length || a.tag.localeCompare(b.tag));
    Object.defineProperty(groups, 'skippedPromoted', { value: skippedPromoted, enumerable: false });
    return groups;
  }

  /**
   * v1.6.9: one JSON chat completion. Extracted from `_callLlm` so the entity-alias
   * pass reuses the SAME timeout, abort, auth and fallback code instead of growing
   * a second network path that would drift.
   *
   * v1.9.1: the transport is chosen ONCE here (`llmPath`) and the two
   * implementations share the timeout/abort discipline below, so "host" cannot
   * quietly grow a different idea of what a failed call is.
   */
  async _chat({ system, user, config, maxTokens }) {
    const path = this.llmPath(config);
    if (path === 'host') return this._chatViaHost({ system, user, config, maxTokens });
    if (path === 'http') return this._chatViaHttp({ system, user, config, maxTokens });
    throw new MemoryError(DREAM_FALLBACK_CODE, 'dream LLM is not configured (no host model and no baseUrl/model)', {
      phase: 'config',
      useHost: config?.llm?.useHost !== false,
      hostLlm: this.hostLlmAvailable(),
    });
  }

  /** Which transport this engine would use right now (see `llmPath`). */
  llmPath(config = this.config()) {
    return llmPath(config, this.hostLlmAvailable());
  }

  /** Is a Host model actually reachable? Never throws: a missing seam is `false`. */
  hostLlmAvailable() {
    try {
      return typeof this.hostLlm?.chat === 'function' && this.hostLlm.available?.() !== false;
    } catch {
      return false;
    }
  }

  /**
   * v1.9.1: the Host's own model.
   *
   * This is the path that makes Dream work on a fresh install: DSH already has a
   * signed-in model, so there is no endpoint to configure and no API key to copy
   * into a profile. The seam (`hostLlm.chat`) is injected — this module still owns
   * no LLM client and still opens no network connection of its own.
   */
  async _chatViaHost({ system, user, config, maxTokens }) {
    const controller = new AbortController();
    let timer = null;
    const timeout = new Promise((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(
          new MemoryError(DREAM_FALLBACK_CODE, `dream LLM timed out after ${config.llmTimeoutMs}ms`, {
            phase: 'timeout',
            timeoutMs: config.llmTimeoutMs,
            transport: 'host',
          }),
        );
      }, config.llmTimeoutMs);
      timer.unref?.();
    });
    const request = (async () => {
      const answer = await this.hostLlm.chat({
        system,
        user,
        maxTokens,
        signal: controller.signal,
      });
      // v1.9.2: the seam may hand back the finish reason with the text. A model
      // that ran out of OUTPUT budget has not answered badly — it was cut off, and
      // saying so is the difference between "check your prompt" and "raise
      // dream.llm.maxTokens".
      const content = typeof answer === 'string' ? answer : answer?.text;
      const finish = typeof answer === 'string' ? null : (answer?.finish ?? null);
      if (typeof content !== 'string' || content.trim().length === 0) {
        throw new MemoryError(DREAM_FALLBACK_CODE, 'host model returned no text', { phase: 'format', transport: 'host' });
      }
      if (finish === 'max-tokens' && !content.includes('{')) {
        throw new MemoryError(
          DREAM_FALLBACK_CODE,
          `host model ran out of output budget at ${maxTokens} tokens before emitting JSON`,
          {
            phase: 'truncated',
            transport: 'host',
            maxTokens,
            chars: content.length,
            hint: 'raise dream.llm.maxTokens (or let the model answer shorter)',
          },
        );
      }
      return content;
    })();
    try {
      return await Promise.race([request, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** The explicit OpenAI-compatible endpoint (the pre-1.9.1 path, unchanged). */
  async _chatViaHttp({ system, user, config, maxTokens }) {
    const llm = config.llm;
    if (!isLlmConfigured(llm)) {
      throw new MemoryError(DREAM_FALLBACK_CODE, 'dream LLM is not configured (baseUrl/model missing)', {
        phase: 'config',
        transport: 'http',
      });
    }
    const doFetch = this.fetchImpl ?? globalThis.fetch;
    if (typeof doFetch !== 'function') {
      throw new MemoryError(DREAM_FALLBACK_CODE, 'no fetch implementation is available (Node >= 18 required)', {
        phase: 'fetch',
        transport: 'http',
      });
    }
    const controller = new AbortController();
    let timer = null;
    const timeout = new Promise((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(
          new MemoryError(DREAM_FALLBACK_CODE, `dream LLM timed out after ${config.llmTimeoutMs}ms`, {
            phase: 'timeout',
            timeoutMs: config.llmTimeoutMs,
          }),
        );
      }, config.llmTimeoutMs);
      timer.unref?.();
    });
    const request = (async () => {
      const response = await doFetch(chatEndpoint(llm.baseUrl), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(llm.apiKey ? { authorization: `Bearer ${llm.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: llm.model,
          temperature: 0,
          max_tokens: maxTokens,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
        }),
        signal: controller.signal,
      });
      if (!response || response.ok !== true) {
        throw new MemoryError(DREAM_FALLBACK_CODE, `dream LLM HTTP ${response?.status ?? 'unknown'}`, {
          phase: 'http',
          status: response?.status ?? null,
        });
      }
      const data = await response.json();
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== 'string') {
        throw new MemoryError(DREAM_FALLBACK_CODE, 'dream LLM response carries no message content', { phase: 'format' });
      }
      return content;
    })();
    try {
      return await Promise.race([request, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Distil one tag group through the shared chat call. */
  async _callLlm({ tag, sources, config }) {
    // v1.9.2: `dream.llm.maxTokens` is the OUTPUT budget; the summary length is a
    // floor, not the whole answer. A reasoning model needs room for both.
    const maxTokens = Math.max(128, Number(config.llm?.maxTokens) || 0, Math.ceil(config.maxSummaryChars * 2) + 64);
    const system = systemPrompt(config);
    const user = userPrompt(tag, sources, config);
    const content = await this._chat({ system, user, config, maxTokens });
    try {
      return parseDistillation(content, { maxSummaryChars: config.maxSummaryChars });
    } catch (error) {
      // v1.10.41: one corrective retry when the model answered with prose instead of
      // JSON (the field error was "dream LLM answer is not a JSON object" on 19 of 117
      // runs). Only format failures are retried — transport/timeout failures keep the
      // existing circuit-breaker path.
      if (!error || error.code !== DREAM_FALLBACK_CODE) throw error;
      const retryContent = await this._chat({
        system: `${system}\n上一次的回复不是合法 JSON。只输出一个 JSON 对象，不要任何解释、不要 Markdown。`,
        user,
        config,
        maxTokens,
      });
      return parseDistillation(retryContent, { maxSummaryChars: config.maxSummaryChars });
    }
  }

  async _distillGroup({ tag, events }, { config, now, logger }) {
    const sources = events
      .slice()
      .sort((a, b) => (a.eventTime ?? 0) - (b.eventTime ?? 0))
      .slice(-config.maxEventsPerGroup);
    const sourceEventIds = [...new Set(sources.map((event) => event.eventId))].sort();
    if (sourceEventIds.length === 0) {
      return { tag, eventId: null, distilledBy: 'local', sourceEventIds, fallbackReason: 'no-sources' };
    }

    let summary = null;
    let confidence = 0.5;
    let distilledBy = 'local';
    let fallbackReason = null;
    let failure = null;
    // v1.7.0 (M4): provenance travels with the summary. `facts` is only ever filled
    // from a source that names its owner (parseFacts drops the rest); `dimension` may
    // stay null and is then inferred by the L3 store from the text.
    let facts = [];
    let dimension = null;

    if (config.useLlm && this.llmPath(config) !== null && this._circuitAllows(now)) {
      try {
        const result = await this._callLlm({ tag, sources, config, now });
        summary = result.summary;
        confidence = result.confidence;
        facts = result.facts ?? [];
        dimension = result.dimension ?? null;
        distilledBy = 'llm';
        this._recordLlmSuccess();
      } catch (error) {
        failure = error;
        fallbackReason =
          error?.details?.phase === 'timeout'
            ? 'timeout'
            : error?.details?.phase === 'truncated'
              ? 'llm-truncated'
              : 'llm-error';
        this._recordLlmFailure(now, config);
        this._warn(logger, { tag, reason: fallbackReason, at: now, error });
      }
    } else if (config.useLlm && this.llmPath(config) === null) {
      fallbackReason = 'llm-not-configured';
      this._warn(logger, { tag, reason: fallbackReason, at: now });
    } else if (config.useLlm && !this._circuitAllows(now)) {
      fallbackReason = 'circuit-open';
      this._warn(logger, { tag, reason: fallbackReason, at: now });
    }

    if (summary === null) {
      const local = localDistillation(tag, sources, { maxSummaryChars: config.maxSummaryChars });
      summary = local.summary;
      confidence = local.confidence;
      facts = local.facts ?? [];
      distilledBy = 'local';
    }

    const salience = Math.min(1, Math.max(0.8, ...sources.map((event) => Number(event.salience) || 0)));
    const result = await this.memory.remember({
      content: summary,
      tags: [tag, DREAM_TAG],
      salience,
      eventTime: now,
      meta: {
        dream: true,
        distilled_by: distilledBy,
        source_event_ids: sourceEventIds,
        confidence,
        ...(facts.length > 0 ? { facts } : {}),
        ...(dimension ? { dimension } : {}),
      },
    });
    const eventId = result?.eventId ?? null;
    // v1.18.6 (P0-3): auto derived_from — a Dream summary is derived from the episodes it distilled.
    if (eventId) {
      try {
        this.memory.trustLedger?.record(eventId, {
          provenance: distilledBy === 'llm' ? 'model_summary' : 'inference',
          derivedFrom: sourceEventIds,
        });
      } catch { /* advisory */ }
    }
    const state = this._load();
    const merged = new Set(state.mergedEventIds);
    for (const id of sourceEventIds) merged.add(id);
    state.mergedEventIds = [...merged].sort();
    state.groups[tag] = {
      at: now,
      eventId,
      distilledBy,
      confidence,
      sourceEventIds,
      fallbackReason,
    };
    state.stats.merged = (state.stats.merged ?? 0) + 1;
    if (distilledBy === 'llm') state.stats.llmSuccess = (state.stats.llmSuccess ?? 0) + 1;
    else state.stats.llmFallback = (state.stats.llmFallback ?? 0) + 1;

    return {
      tag,
      eventId,
      status: result?.status ?? null,
      distilledBy,
      confidence,
      sourceEventIds,
      fallbackReason,
      errorCode: failure?.code ?? null,
      // v1.10.40: the distilled text travels with the result so the L2.5 observer
      // (memory.executeDream) can quarantine it instead of losing it.
      summary,
    };
  }

  /**
   * v1.6.9 (module 1.3): learn entity synonyms from the last 24h of writes.
   *
   * This is a SMALL request by design: only entity words, only those written today,
   * and only when there are at least two of them (a single word has nothing to be
   * merged with). Failure is not an error: the local substring/edit-distance merge
   * already ran at write time, so nothing is lost by skipping the LLM pass.
   *
   * @returns {Promise<{skipped?: string, checked: number, added: object, total: number}>}
   */
  async learnAliases({ now = this.clock.now(), logger = undefined, windowMs = 24 * 60 * 60 * 1000, fetchImpl = null } = {}) {
    const config = this.config();
    const store = this.memory?.entityAliases;
    if (!store) return { skipped: 'no-store', checked: 0, added: {}, total: 0 };
    if (config.useLlm !== true || this.llmPath(config) === null || !this._circuitAllows(now)) {
      return { skipped: 'llm-unavailable', checked: 0, added: {}, total: store.map().size };
    }
    const cutoff = now - Math.max(1, Number(windowMs) || 0);
    const words = new Set();
    const view = this.memory.indexManager?.snapshot?.();
    for (const event of view?.events ?? []) {
      const anchor = Number(event.anchorTime ?? event.eventTime) || 0;
      if (anchor < cutoff) continue;
      for (const tag of event.tags ?? []) {
        const name = typeof tag === 'string' ? tag : tag?.tag;
        if (isEntityTag(name)) words.add(entityWord(name));
      }
    }
    const known = [...words].filter(Boolean).sort();
    // Nothing to compare against: one word cannot be a synonym of anything.
    if (known.length < 2) return { skipped: 'not-enough-words', checked: known.length, added: {}, total: store.map().size };
    const prompt = aliasPrompt(known);
    const previousFetch = this.fetchImpl;
    if (fetchImpl) this.fetchImpl = fetchImpl;
    try {
      const content = await this._chat({
        system: prompt.system,
        user: prompt.user,
        config,
        maxTokens: Math.max(128, Math.ceil(known.length * 8) + 64),
      });
      const pairs = sanitiseAliasPairs(parseAliasReply(content), { known });
      const learned = store.learn(pairs);
      this._recordLlmSuccess();
      return { checked: known.length, added: learned.added, changed: learned.changed, total: learned.total };
    } catch (error) {
      this._recordLlmFailure(now, config);
      this._warn(logger ?? this.logger, { tag: 'entity-alias', reason: 'llm-error', at: now, error });
      return { skipped: 'llm-error', checked: known.length, added: {}, total: store.map().size, errorCode: error?.code ?? null };
    } finally {
      this.fetchImpl = previousFetch;
    }
  }

  /**
   * Run one offline Dream pass. LLM calls are strictly serial (one group at a
   * time) and the whole run is single-flight: a concurrent call is refused, not
   * queued, so a slow provider can never exhaust connections or pile up work.
   */
  async run({ now = this.clock.now(), fetchImpl = null, logger = undefined } = {}) {
    if (this._running) return { status: 'skipped', reason: 'dream-in-flight', now };
    this._running = true;
    const effectiveLogger = logger ?? this.logger;
    const previousFetch = this.fetchImpl;
    if (fetchImpl) this.fetchImpl = fetchImpl;
    try {
      const config = this.config();
      const groups = this.collectGroups(config);
      const report = {
        status: 'ok',
        now,
        groups: groups.length,
        // v1.6.5: how many events the monthly memo already absorbed (they are NOT in
        // any group here). Non-zero is healthy: it means the scheduler ran monthly
        // first and Dream was spared a second pass over the same material.
        skippedPromoted: groups.skippedPromoted ?? 0,
        merged: 0,
        llmSuccess: 0,
        llmFallback: 0,
        circuit: this._circuitView(),
        results: [],
        fallbacks: [],
      };
      for (const group of groups.slice(0, config.maxGroupsPerRun)) {
        const result = await this._distillGroup(group, { config, now, logger: effectiveLogger });
        report.results.push(result);
        if (result.eventId) report.merged += 1;
        if (result.distilledBy === 'llm') report.llmSuccess += 1;
        else report.llmFallback += 1;
        if (result.fallbackReason) {
          report.fallbacks.push({ tag: result.tag, reason: result.fallbackReason, code: DREAM_FALLBACK_CODE });
        }
      }
      const state = this._load();
      state.stats.runs = (state.stats.runs ?? 0) + 1;
      state.stats.lastRunAt = now;
      this._persist();
      report.circuit = this._circuitView();
      if (report.merged === 0) report.status = 'idle';
      return report;
    } finally {
      this.fetchImpl = previousFetch;
      this._running = false;
    }
  }
}
