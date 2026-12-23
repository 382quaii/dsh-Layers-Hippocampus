/**
 * Memory facade — the seam between the DSH plugin adapter and the storage layers.
 *
 *   const memory = await Memory.open({ dataDir, clock: new FakeClock(t0), policy });
 *   await memory.remember({ content: '...', tags: ['topic'], eventTime: t0 });
 *   await memory.recall({ text: '...' });
 *
 * Identity discipline enforced here, in one place:
 *   - `remember` resolves content_hash -> event_time -> DEDUPE -> occurrence_index
 *     -> event_id (see log/ingest.js). A replay returns the existing event id and
 *     writes nothing; a genuine repeat at the same instant gets the next index.
 *   - control records (reinforce/forget/restore) derive their ids from
 *     (type, target, time, log position), so replaying the log reproduces them.
 *
 * Layering budget (what each layer may touch):
 *   log      truth source, append-only; rewritten only by compaction/purge
 *   index    derived, rebuildable, A/B double-buffered; never authoritative
 *   semantic separate truth stream; unaffected by episode deletion
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { assertClock, SystemClock } from './clock.js';
import { DeletePipeline } from './deletePipeline.js';
import { MemoryError, ErrorCodes, asMemoryError, invalidInput } from './errors.js';
import { buildAliasMap, hashPolicy, normaliseTagToken, resolvePolicy } from './policy.js';
import { controlIdFor } from './identity.js';
import { canonicaliseString } from './util.js';
import { makeForget, makeReinforce, makeRestore } from './log/records.js';
import { ingestEpisode } from './log/ingest.js';
import { LogStore } from './log/logStore.js';
import { DeadLetterQueue, IdentityLedger, TombstoneStore } from './log/identityLedger.js';
import { IndexStore } from './index/indexStore.js';
import { IndexManager } from './index/indexManager.js';
import { GraphCache, GRAPH_HARD_CAP, GRAPH_TOP_NEIGHBORS } from './graph.js';
import { RawStore } from './rawStore.js';
import { DreamEngine } from './dream.js';
import { L2MergeEngine } from './l2Merge.js';
import { extractTags } from './tagging.js';
import { EntityAliasStore, ENTITY_PREFIX, isEntityTag, mergeEntityTags, entityWord } from './entityAlias.js';
import { TrustLedger } from './trust.js';
import { assertAssociativeHops, buildAdjacency, adjacencyStatus } from './tagGraph.js';
import { ReviewSchedule } from './schedule.js';
import { PendingDeletes } from './pendingDelete.js';
import { foldRecords } from './index/buildIndex.js';
import { Maintenance } from './maintenance.js';
import { TagTreeCache, eventsFromIndex } from './tagTreeCache.js';
import { inspectIndexHealth } from './health.js';
import { buildLessonLedgerFromDir, renderHardLessons } from './lessons.js';
import { exportTo7z, find7z } from './export7z.js';
import { INGEST_TARGETS, loadSessionTurns } from './sessionIngest.js';import {
  SUPER_TAG_THRESHOLD,
  degradeGhostHits,
  recall as runRecall,
  superTagAssociations,
  tokenize,
} from './retrieval.js';
import { SemanticStore } from './semantic/semanticStore.js';
import { TempSemanticStore } from './semantic/tempSemantic.js';
import { ContextEngine } from './context/contextEngine.js';
import { HANDOFF_CLEAR_RATIO, relievedDecision, rehandoffDecision } from './context/windowGuard.js';
import { FOLD_MARKER, stripFoldPointers } from './context/smartPrune.js';
import { composeHandoffSummary, extractConstraints } from './context/constraints.js';
import { DEFAULT_SPACE_ID, SpaceRouter, normaliseSpaceId, validateNewSpaceId } from './spaces/singleSpace.js';
import { nextRun, parseCron } from './cron.js';

// ---------------------------------------------------------------------------
// Multi-space input validation. These rules used to live in the router; they stay
// in the core as pure VALIDATION (no routing), applied only when the Orchestrator
// adapter is injected. The single-space core's own `normaliseSpaceId` refuses named
// spaces with MEM_E_FEATURE_DISABLED instead.
// ---------------------------------------------------------------------------
const ROUTED_SPACE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ROUTED_WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function normaliseRoutedSpaceId(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_SPACE_ID;
  if (typeof value !== 'string') {
    throw new MemoryError(ErrorCodes.INVALID_INPUT, 'space id must be a string', { got: typeof value });
  }
  if (value === DEFAULT_SPACE_ID) return DEFAULT_SPACE_ID;
  if (!ROUTED_SPACE_ID.test(value) || value === '..' || value.includes('/') || value.includes('\\')) {
    throw new MemoryError(ErrorCodes.INVALID_INPUT, `invalid space id: ${JSON.stringify(value)}`, {
      pattern: ROUTED_SPACE_ID.source,
    });
  }
  return value;
}

function validateRoutedNewSpaceId(value) {
  if (typeof value !== 'string') {
    throw new MemoryError(ErrorCodes.SPACE_INVALID, 'space id must be a string', { got: typeof value });
  }
  const id = value.trim();
  if (!id) throw new MemoryError(ErrorCodes.SPACE_INVALID, 'space id must not be empty');
  if (id === DEFAULT_SPACE_ID) {
    throw new MemoryError(ErrorCodes.SPACE_INVALID, 'the default space always exists and cannot be created', {
      spaceId: id,
      reason: 'conflict',
    });
  }
  if (!ROUTED_SPACE_ID.test(id)) {
    throw new MemoryError(ErrorCodes.SPACE_INVALID, `invalid space id: ${JSON.stringify(id)}`, {
      spaceId: id,
      pattern: ROUTED_SPACE_ID.source,
      hint: 'lowercase letter/digit start; only a-z 0-9 . _ -; max 64 chars',
    });
  }
  if (id.endsWith('.')) {
    throw new MemoryError(ErrorCodes.SPACE_INVALID, 'space id must not end with a dot (Windows alias)', {
      spaceId: id,
      reason: 'reserved',
    });
  }
  if (ROUTED_WINDOWS_DEVICE.test(id.split('.')[0])) {
    throw new MemoryError(ErrorCodes.SPACE_INVALID, `space id is a reserved device name: ${JSON.stringify(id)}`, {
      spaceId: id,
      reason: 'reserved',
    });
  }
  return id;
}
import { ensureDir, dayKey, genNumber, sha256, readJson, writeJsonAtomic, snippet } from './util.js';
import { detectCiphertext } from './entropy.js';
import { filterSecret, isSecretRecord, privacyMetaFor } from './privacy.js';
// v1.7.3 (module 3): fine-grained `sensitive:*` categories replace the coarse
// `privacy:secret` marker on the WRITE path (the old tag keeps filtering reads).
import { detectSensitive, filterSensitive, filterSensitiveText, sensitiveMetaFor, sensitiveTag } from './sensitive.js';

/** Recursive byte size of a directory tree (symlinks count as their target size). */
function diskUsage(dir) {
  let total = 0;
  const walk = (current) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      try {
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) total += fs.statSync(full).size;
      } catch {
        /* a file removed mid-walk simply does not count */
      }
    }
  };
  walk(dir);
  return total;
}

/** Accepted media kinds for `media_url` attachments. */
export const MEDIA_TYPES = Object.freeze(['image', 'video', 'document', 'audio']);
/** A run this long of base64 alphabet characters means the bytes were pasted into `content`. */
export const BASE64_RUN_LIMIT = 256;
/** Snapshot shape for state/active-task.json. */
export const ACTIVE_TASK_SCHEMA = 1;
/** A checkpoint nobody refreshed for this long is demoted by maintenance. */
export const ACTIVE_TASK_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Neighbours of a query tag that enter the candidate pool. */
export const GRAPH_ASSOCIATIONS = 3;
/** Score multiplier for an event reached only through a graph neighbour. */
export const ASSOCIATION_PENALTY = 0.5;
/** Evicted blocks folded into one episode per batch. */
export const FOLD_BATCH = 5;
/** Tag written on a folded-context episode. */
export const FOLDED_TAG = 'status:folded';
/** Tag written on a monthly memo. */
export const MONTHLY_TAG = 'status:monthly';
/**
 * Snapshot shape for state/handoff.json (v1.5.0 session rollover).
 *
 * v1.9.10 -> 2: the marker now states whether the conversation is EXPECTED to move to a
 * new session (`nextSessionRequired`), which pressure band it belongs to
 * (`handoffEpoch`) and whether the person was actually told (`visibleNotice`). A v1
 * marker is still readable — `handoffState()` defaults the missing fields instead of
 * letting every caller invent a meaning for `undefined`.
 */
export const HANDOFF_SCHEMA = 2;
/** Tag written on the L1.5 tail summary produced by an automatic handoff. */
export const HANDOFF_TAG = 'status:handoff';
/** Session-key used when the host does not publish a session id. */
export const DEFAULT_SESSION_KEY = 'default-session';
/** Bounded session map: old session ids are forgotten, never persisted. */
export const SESSION_TRACK_LIMIT = 16;
/**
 * Handoff watchdog (v1.5.4). A distillation that hangs (lock, IO, pathological
 * payload) must NOT keep the state machine in `_handoffInFlight` forever: after
 * this budget the engine degrades to a `failed` marker and lets the next session
 * proceed. Configurable per call for tests.
 */
export const HANDOFF_TIMEOUT_MS = 5000;
/**
 * v1.6.3 handoff tail: how many verbatim-ish turns travel with the marker, and how
 * long each one may be. The marker is written to state/handoff.json AND re-injected
 * into the next conversation's prompt, so both bounds are prompt-budget decisions,
 * not storage decisions (raw keeps the full text).
 */
export const HANDOFF_TAIL_TURNS = 5;
export const RECENT_TURN_LIMIT = 12;
export const RECENT_TURN_MAX_CHARS = 400;
export const HANDOFF_STATES = Object.freeze({
  ACTIVE: 'active',
  FAILED: 'failed',
  CONSUMED: 'consumed',
  // C batch (2026-12-02): "consumed" was a lie whenever the block never reached a
  // prompt — the marker disappeared while the next conversation started blank.
  // A marker whose skeleton was actually injected is DELIVERED; a marker that was
  // merely superseded by another session id keeps its own state (see Memory#deferHandoff).
  DELIVERED: 'delivered',
});
/** Any summary whose text starts with this is a handoff summary, never evidence. */
export const HANDOFF_TEXT_PREFIX = '交接摘要';
const HANDOFF_TEXT_RE = /^\s*交接摘要/;

/**
 * Bound an async handoff step. The timer is cleared in `finally` so a resolved
 * distillation cannot keep the process alive; on expiry it rejects with
 * MEM_E_HANDOFF_FAILED, which checkHandoff converts into a degraded marker.
 */
function withTimeout(promise, ms) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new MemoryError(ErrorCodes.HANDOFF_FAILED, `handoff distillation exceeded ${ms}ms`, { timeoutMs: ms, reason: 'timeout' })),
      ms,
    );
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

const BASE64_RUN = /[A-Za-z0-9+/]{256,}={0,2}/;
const ABSOLUTE_MEDIA = /^([A-Za-z]:[\\/]|\\\\|\/)/;

/**
 * Reject embedded base64 payloads past the documented threshold. The rule is
 * length-only (>= 256 consecutive base64 characters), so a 200-character run is
 * ordinary text and passes: false positives here would reject real prose.
 */
export function ensureNoEmbeddedBase64(content) {
  if (typeof content !== 'string') return;
  const match = BASE64_RUN.exec(content);
  if (!match) return;
  throw new MemoryError(
    ErrorCodes.INVALID_MEDIA,
    `content embeds a base64 payload of ${match[0].length} characters (limit ${BASE64_RUN_LIMIT}); store it as a file and pass media_url instead`,
    { key: 'content', runLength: match[0].length, limit: BASE64_RUN_LIMIT, hint: 'use media_url + media_type' },
  );
}

/** `media_url` is a pointer, never inline bytes. */
export function validateMedia(mediaUrl, mediaType) {
  if (mediaUrl === null || mediaUrl === undefined || mediaUrl === '') {
    if (mediaType !== null && mediaType !== undefined) {
      throw new MemoryError(ErrorCodes.INVALID_MEDIA, 'media_type requires media_url', { key: 'media_type' });
    }
    return null;
  }
  if (typeof mediaUrl !== 'string') {
    throw new MemoryError(ErrorCodes.INVALID_MEDIA, 'media_url must be a string', { key: 'media_url' });
  }
  const isHttp = /^https?:\/\//i.test(mediaUrl);
  const isAbsolutePath = ABSOLUTE_MEDIA.test(mediaUrl);
  if (!isHttp && !isAbsolutePath) {
    throw new MemoryError(
      ErrorCodes.INVALID_MEDIA,
      'media_url must be an http(s) URL or an absolute file path',
      { key: 'media_url', got: mediaUrl.slice(0, 80) },
    );
  }
  if (mediaType === null || mediaType === undefined) {
    throw new MemoryError(ErrorCodes.INVALID_MEDIA, 'media_type is required when media_url is set', {
      key: 'media_type',
      allowed: MEDIA_TYPES,
    });
  }
  if (!MEDIA_TYPES.includes(mediaType)) {
    throw new MemoryError(ErrorCodes.INVALID_MEDIA, `media_type must be one of ${MEDIA_TYPES.join(' | ')}`, {
      key: 'media_type',
      got: mediaType,
      allowed: MEDIA_TYPES,
    });
  }
  return { url: mediaUrl, type: mediaType };
}

/** Names mentioned as @handle or Capitalised-Latin runs — cheap, deterministic. */
/**
 * Project one `session/event` payload onto a raw turn. Only the three surface
 * message types carry user/assistant/tool text; everything else is ignored.
 *
 * The Host injects a `Current runtime context.` block into user messages (cwd,
 * policy, model, …). Those parts are REPEATED every turn, so they are dropped —
 * they are neither user speech nor useful forensic content. A message that
 * carries nothing but that block yields a `contextOnly` marker and is skipped.
 */
export function turnFromSessionEvent(event) {
  const type = event?.type;
  // v1.12.5: files the agent produced are attachments too. They arrive as a separate
  // `deliverables/presented` event, not inside a message; keep a searchable descriptor.
  if (type === 'deliverables/presented') {
    const files = Array.isArray(event?.data?.files) ? event.data.files : [];
    const lines = files
      .map((file) => {
        const path = typeof file?.path === 'string' ? file.path : '';
        const name = path.split(/[\\/]/).pop() || file?.description || 'file';
        const description = typeof file?.description === 'string' ? file.description.slice(0, 80) : '';
        return `[附件:file, name=${name}${path ? `, src=${path.slice(0, 160)}` : ''}${description ? `, desc=${description}` : ''}]`;
      })
      .filter(Boolean);
    if (lines.length === 0) return null;
    return { role: 'assistant', kind: 'tool_output', text: lines.join('\n') };
  }
  if (type !== 'user/message' && type !== 'assistant/message' && type !== 'tool/result') return null;
  const extracted = extractEventText(event?.data ?? {});
  if (!extracted) return null;
  const text = extracted.text.trim();
  if (!text) return { role: 'user', kind: 'chat', text: '', contextOnly: extracted.context === true };
  if (type === 'user/message') return { role: 'user', kind: 'chat', text };
  if (type === 'tool/result') return { role: 'tool', kind: 'tool_output', text };
  return { role: 'assistant', kind: /```|(^|\n)\s{4}\S/.test(text) ? 'code' : 'chat', text };
}

const RUNTIME_CONTEXT_MARKER = /^Current runtime context\./i;

/**
 * v1.12.5: attachments are not only images — files the agent wrote, Office documents,
 * audio/video (even when the host cannot render them) still describe what a turn was
 * about. We persist a short DESCRIPTOR line instead of bytes, so a later search for
 * "那张架构图 / 报告.docx / demo.mp4" can find the turn.
 */
const NON_ATTACHMENT_BLOCKS = new Set([
  'text',
  'tool_use',
  'tool_result',
  'thinking',
  'reasoning',
  'redacted_thinking',
]);

function describeAttachment(part) {
  const type = String(part?.type ?? 'attachment');
  if (NON_ATTACHMENT_BLOCKS.has(type)) return null;
  const name =
    part?.filename ?? part?.name ?? part?.fileName ?? part?.file_name ?? part?.title ?? null;
  const mime =
    part?.mimeType ?? part?.mime_type ?? part?.mime ?? part?.contentType ?? part?.media_type ?? null;
  const source = part?.url ?? part?.path ?? part?.fileId ?? part?.file_id ?? part?.id ?? null;
  // Never persist inline payloads: data: URLs and base64 blobs are deliberately dropped.
  const url = typeof source === 'string' && !source.startsWith('data:') ? source.slice(0, 160) : null;
  const known = ['image', 'file', 'video', 'audio', 'document', 'attachment', 'input_file', 'input_image', 'input_video', 'input_audio', 'pdf'];
  if (!name && !mime && !url && !known.includes(type)) return null;
  const bits = [type];
  if (mime) bits.push(String(mime).slice(0, 80));
  if (name) bits.push(`name=${String(name).slice(0, 120)}`);
  if (url) bits.push(`src=${url}`);
  return `[附件:${bits.join(', ')}]`;
}

/** Text of a message event: provider parts, plain text, or a nested result. */
function extractEventText(data) {
  const candidates = [data.content, data.message?.content, data.result?.content];
  let blocks = null;
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      blocks = candidate;
      break;
    }
    if (typeof candidate === 'string' && candidate.trim()) {
      blocks = [candidate];
      break;
    }
  }
  if (!blocks && typeof data.text === 'string' && data.text.trim()) blocks = [data.text];
  if (!Array.isArray(blocks) || blocks.length === 0) return null;

  const bodyParts = [];
  const contextParts = [];
  const attachments = [];
  for (const part of blocks) {
    if (typeof part === 'string') {
      bodyParts.push(part);
      continue;
    }
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'text') {
      const text = String(part.text ?? '');
      if (text.length === 0) continue;
      if (RUNTIME_CONTEXT_MARKER.test(text.trimStart())) contextParts.push(text.trim());
      else bodyParts.push(text);
      continue;
    }
    const descriptor = describeAttachment(part);
    if (descriptor) attachments.push(descriptor);
  }
  const body = bodyParts.join('\n').trim();
  const text = [body, ...attachments].filter((line) => line.length > 0).join('\n').trim();
  return { text, context: contextParts.length > 0, attachments: attachments.length };
}

function extractNames(text) {
  const found = new Set();
  for (const match of String(text).matchAll(/@([\w\u4e00-\u9fa5]{2,20})/g)) found.add(match[1]);
  for (const match of String(text).matchAll(/\b([A-Z][a-z]{2,15})\b/g)) found.add(match[1]);
  return [...found].slice(0, 5);
}

/** Task statements: `任务：…`, `TODO: …`, `目标: …`. */
function extractTasks(text) {
  const found = new Set();
  for (const match of String(text).matchAll(/(?:任务|目标|TODO|Task|task)\s*[:：]\s*([^\n。；;]{2,60})/g)) {
    found.add(match[1].trim());
  }
  return [...found].slice(0, 5);
}

function firstSentence(text) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!line) return '';
  const cut = line.split(/[。.!?！？]/)[0] || line;
  return snippet(cut, 80);
}

const SUBDIRS = Object.freeze({  log: 'log',
  archive: 'archive',
  index: 'index',
  semantic: 'semantic',
  journal: 'journal',
  state: 'state',
  identity: 'identity',
});

export class Memory {
  /**
   * @param {object} options
   * @param {string} options.dataDir absolute directory owned by this plugin
   * @param {object} [options.clock] Clock with now(); never defaulted in tests
   * @param {object} [options.policy] partial policy overrides
   * @param {object} [options.config] { maxSegmentRecords, context }
   * @param {object|null} [options.activity] v1.7.4 activity ring (read-time hints only)
   */
  constructor({ dataDir, clock = new SystemClock(), policy = {}, config = {}, spaces = null, spacesFactory = null, transfer = null, federation = null, dedupe = null, spaceId = DEFAULT_SPACE_ID, activity = null, hostLlm = null }) {
    if (!dataDir) throw new MemoryError(ErrorCodes.INVALID_CONFIG, 'dataDir is required');
    assertClock(clock);
    this.dataDir = path.resolve(dataDir);
    this.clock = clock;
    this.config = config;
    // v1.7.4: optional activity ring. `null` means "no hints" and every caller must
    // behave identically; a store failure is swallowed at the use site.
    this.activity = activity;
    // v1.5.6 pre-ingest tagging: counters for the panel, and a warning hook the
    // plugin adapter wires to the Host logger (a miss must never break a write).
    this._autoTag = { applied: 0, misses: 0, lastMissAt: null };
    this._warnHook = null;
    // Kept so child spaces can be opened with the SAME policy input (the resolved
    // policy is a projection; re-resolving the projection would silently double-apply
    // aliases/defaults).
    this._policyInput = policy;
    this.policy = resolvePolicy(policy);
    this.policyHash = hashPolicy(this.policy);

    // v1.5.6 physical split: the core compiles ONLY the owner's own space. The
    // multi-space router now lives in dsh-orchestrator and is injected as `spaces`
    // (or built by `spacesFactory`); without it, a named space fails fast with
    // MEM_E_FEATURE_DISABLED. `transfer` is the same story for the transfer engine.
    this.transfer = typeof transfer === 'function' ? transfer : null;
    // v1.5.6: optional Orchestrator services. Federation records which spaces
    // reported a tag (metadata only); dedupe arbitrates cross-space monthly memos.
    this.federation = federation ?? null;
    this.dedupe = dedupe ?? null;
    this.spaceId = spaceId || DEFAULT_SPACE_ID;
    const builtSpaces = spaces ?? (typeof spacesFactory === 'function' ? spacesFactory(this) : null);
    this.spaces = builtSpaces ?? new SpaceRouter({ owner: this, dataDir: this.dataDir });

    this.paths = Object.fromEntries(
      Object.entries(SUBDIRS).map(([key, name]) => [key, path.join(this.dataDir, name)]),
    );

    this.logStore = new LogStore({
      root: this.paths.log,
      archiveRoot: this.paths.archive,
      maxSegmentRecords: config.maxSegmentRecords ?? this.policy.maintenance.maxSegmentRecords,
    });

    // ---- identity & tombstone ledgers (derived from the log at open) --------
    this.ledger = new IdentityLedger({ file: path.join(this.paths.identity, 'ledger.json') });
    this.tombstones = new TombstoneStore({ file: path.join(this.paths.log, 'tombstones.jsonl') });
    this.dlq = new DeadLetterQueue({ file: path.join(this.paths.log, 'dlq.jsonl'), clock: this.clock });

    // ---- derived read model ------------------------------------------------
    this.indexStore = new IndexStore({ root: this.paths.index });
    this.indexManager = new IndexManager({
      store: this.indexStore,
      logStore: this.logStore,
      getPolicy: () => this.policy,
      clock: this.clock,
      getTombstones: () => this.tombstones.ids(),
      // v1.5.0 tag-explosion defence: the cap is live config, read per build so an
      // operator edit takes effect on the next maintenance/lazy fold.
      getMaxPostingsPerTag: () => this.config?.index?.maxPostingsPerTag ?? 500,
      // v1.6.9: alias pairs learned offline are folded at BUILD time, so the log is
      // never rewritten and a wrong merge is undone by editing one JSON file.
      getEntityAliases: () => this.entityAliases.list(),
    });

    // v1.6.9 (module 1): the entity dictionary. It is a CACHE of merge decisions:
    // deleting state/entity_alias.json re-splits the tags but never loses an event.
    this.entityAliases = new EntityAliasStore({ file: path.join(this.paths.state, 'entity_alias.json'), clock: this.clock });
    // v1.18.6: shared trust sidecar instance so L2/Dream can auto-link derived_from.
    this.trustLedger = new TrustLedger({ file: path.join(this.paths.state, 'trust.json'), clock: this.clock });
    this.semanticStore = new SemanticStore({ root: this.paths.semantic });
    // Offline graph projection: rebuilt by maintain(), read as a slice by the API.
    this.graph = new GraphCache({ dataDir: this.dataDir, clock: this.clock });
    // L1.5 tag tree: hierarchy/ghost projection, also rebuilt by maintain() only.
    this.tagTree = new TagTreeCache({ dataDir: this.dataDir, clock: this.clock, getConfig: () => this.config });
    // Forensic raw turns: never indexed, never loaded at boot, only deep_raw/prune.
    this.raw = new RawStore({ dataDir: this.dataDir, clock: this.clock, getConfig: () => this.config });
    // v1.5.5: offline Dream distillation (LLM with a local fallback). The engine is
    // inert until executeDream() is called by the maintenance gate: no LLM call can
    // ever originate from the online recall/remember path.
    this.dream = new DreamEngine({
      memory: this,
      clock: this.clock,
      getConfig: () => this.config?.dream ?? {},
      // v1.9.1: the Host's own model, handed down from the runtime. `null` on a
      // direct embedder, which is fine — Dream then uses an explicit endpoint or
      // the deterministic local merge.
      hostLlm,
    });
    // v1.5.6: offline L2 multi-merge (duplicate same-tag episodes -> one record).
    this.l2Merge = new L2MergeEngine({
      memory: this,
      clock: this.clock,
      getConfig: () => this.config?.l2Merge ?? {},
    });
    // Engine-owned review schedule and pending-delete queue.
    this.reviews = new ReviewSchedule({
      file: path.join(this.paths.state, 'reviews.json'),
      clock: this.clock,
      getPolicy: () => this.policy,
    });
    this.pendingDeletes = new PendingDeletes({
      file: path.join(this.paths.state, 'pending-deletes.json'),
      clock: this.clock,
    });
    this.tempStore = new TempSemanticStore({
      root: this.paths.semantic,
      clock: this.clock,
      ids: null,
      semanticStore: this.semanticStore,
      getPolicy: () => this.policy,
    });
    this.context = new ContextEngine({
      clock: this.clock,
      getPolicy: () => this.policy,
      maxTokens: config.context?.maxTokens,
      threshold: config.context?.threshold,
      target: config.context?.target,
      // v1.5.0: pure physical-layer context accounting. `nativeTokenLimit` is a USER
      // OVERRIDE only (v1.6.3): the model's real window comes from the host adapter
      // through `getHostWindow` (see index.js), and this value is the fallback when
      // the host cannot report one.
      nativeTokenLimit: config.context?.nativeTokenLimit,
      autoRolloverThreshold: config.context?.autoRolloverThreshold,
      autoRolloverEnabled: config.context?.autoRolloverEnabled,
      getSessionTokens: () => this.sessionUsage().tokens,
      // v1.6.3: the three host probes. All optional: a headless/legacy host leaves them
      // null and the engine degrades to the configured window and its own estimate.
      getHostWindow: typeof config.getHostWindow === 'function' ? config.getHostWindow : null,
      getHostUsedTokens: typeof config.getHostUsedTokens === 'function' ? config.getHostUsedTokens : null,
      getReservedTokens: typeof config.getReservedTokens === 'function' ? config.getReservedTokens : null,
      // v1.6.7 M1: `index` (default) emits pointer lines instead of block bodies.
      injectMode: config.context?.injectMode,
      statsFile: path.join(this.paths.state, 'context.json'),
    });
    this.deletePipeline = new DeletePipeline({
      logStore: this.logStore,
      semanticStore: this.semanticStore,
      journalDir: this.paths.journal,
      clock: this.clock,
      tombstones: this.tombstones,
      getPolicy: () => this.policy,
    });
    this.maintenance = new Maintenance({
      logStore: this.logStore,
      indexStore: this.indexStore,
      indexManager: this.indexManager,
      semanticStore: this.semanticStore,
      tempLayer: this.tempStore,
      deletePipeline: this.deletePipeline,
      clock: this.clock,
      getPolicy: () => this.policy,
      stateFile: path.join(this.paths.state, 'maintenance.json'),
      trustLedger: this.trustLedger,
    });

    this._semanticCache = null;
    this._briefing = null;
    /** Prompt-state line is derived from the index: refresh lazily, not per write. */
    this._briefingDirty = true;
    this._boot = null;
    /** Evicted block ids already folded into a summary (per process). */
    this._foldedIds = new Set();
    this._closed = false;
    this._writeChain = Promise.resolve();
    /**
     * Child handles are only produced by a multi-space adapter (Orchestrator); the
     * default single-space core never adds one. Kept so lifecycle/config fan-out
     * stays unchanged.
     */
    this._childMemories = new Set();
    /**
     * Session-context accounting for the rollover/handoff decision. Keyed by session
     * id (bounded); the VALUE is the absolute estimated session size fed by the
     * host's `session/event` stream, never an accumulated delta — a replay of the
     * same turn must not inflate it.
     */
    this._sessionTokens = new Map();
    this._currentSessionId = null;
    /**
     * v1.6.3: the last few surface turns of the CURRENT conversation, in order.
     *
     * A handoff used to record only the distilled summary, so a brand-new conversation
     * could not see "what was actually just said". This ring buffer is in-memory (the
     * raw log remains the durable truth) and is copied into the handoff marker so the
     * cold-start block can replay the tail verbatim-ish.
     */
    this._recentTurns = [];
    /** Tags whose oversized hint has already been shown: the next recall is "insist". */
    this._oversizedHintTags = new Set();
    this._handoffInFlight = false;
    /**
     * v1.9.8: the host-owned single-flight gate (src/handoff/coordinator.js).
     *
     * Null in the engine-only fixture (tests that construct `Memory` directly keep the
     * old standalone behaviour). The plugin wires it in `setHandoffCoordinator()`, and
     * `_maybeAutoHandoff()` then routes through it instead of racing its own flag.
     */
    this._handoffCoordinator = null;
    this.maintenance.onPublished = () => {
      this._semanticCache = null;
    };
  }

  static async open(options) {
    // v1.5.6 microkernel API: `Memory.open('/abs/dir')` is the single-space form
    // (the Orchestrator owns the multi-space walk). The options-object form stays
    // supported for tests and existing embedders.
    const resolved = typeof options === 'string' ? { dataDir: options } : options;
    const memory = new Memory(resolved);
    await memory.init();
    return memory;
  }

  /**
   * v1.5.6 microkernel boundary: a non-default space requires `features.multiSpace`.
   * This is the ONE gate every routed write/read passes through, so a profile that
   * turns multi-space off becomes a strict single-space core instead of silently
   * scattering directories.
   */
  assertSpaceFeature(targetSpaceId) {
    // v1.5.6 physical split: the single-space core throws FEATURE_DISABLED for named
    // ids itself; with the injected Orchestrator adapter, ids are validated but
    // routed normally.
    const multi = this.spaces?.status?.().multiSpace === true;
    const spaceId = multi ? normaliseRoutedSpaceId(targetSpaceId) : normaliseSpaceId(targetSpaceId);
    if (spaceId !== DEFAULT_SPACE_ID && (this.config?.features?.multiSpace === false || !multi)) {
      throw new MemoryError(ErrorCodes.FEATURE_DISABLED, 'multi-space routing is disabled (features.multiSpace=false)', {
        feature: 'features.multiSpace',
        targetSpaceId: spaceId,
      });
    }
    return spaceId;
  }

  /**
   * v1.5.6 lazy warm-up for the UI / Orchestrator: fold the index for one space
   * (default `this`, or a named space / an absolute dataDir) without opening every
   * space at boot. Read-only: no maintenance, no writes.
   *
   * @param {{targetSpaceId?: string, dataDir?: string}} [options]
   */
  async warmup({ targetSpaceId, dataDir } = {}) {
    this.assertOpen();
    let target = this;
    let spaceId = DEFAULT_SPACE_ID;
    if (dataDir !== undefined) {
      if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)) {
        throw invalidInput('warmup.dataDir must be an absolute path', { dataDir: dataDir ?? null });
      }
      const resolvedDir = path.resolve(dataDir);
      if (resolvedDir !== this.dataDir) {
        if (this.config?.features?.multiSpace === false) {
          throw new MemoryError(ErrorCodes.FEATURE_DISABLED, 'multi-space routing is disabled (features.multiSpace=false)', {
            feature: 'features.multiSpace',
            dataDir: resolvedDir,
          });
        }
        spaceId = this.spaces.status().ids.find((id) => this.spaces.spaceDir(id) === resolvedDir) ?? null;
        if (!spaceId) {
          throw invalidInput('warmup.dataDir does not belong to a known space', { dataDir: resolvedDir });
        }
        target = await this.spaces.memoryFor(spaceId);
      }
    } else if (targetSpaceId !== undefined) {
      spaceId = this.assertSpaceFeature(targetSpaceId);
      target = await this.spaces.memoryFor(spaceId);
    }
    const view = target.indexManager.snapshot();
    return {
      spaceId,
      dataDir: target.dataDir,
      phase: 'ready',
      indexGeneration: target.indexManager.generation ?? null,
      events: view?.stats?.events ?? 0,
    };
  }

  async init() {
    for (const dir of Object.values(this.paths)) ensureDir(dir);
    await this.logStore.ensure();

    const snapshot = await this.logStore.snapshot();
    // Identity and tombstones are DERIVED: rebuild from the log, never trust the
    // persisted hint alone (a crash between append and persist must not matter).
    this.ledger.loadHint();
    this.ledger.rebuild(snapshot.records);
    this.ledger.persist();
    this.tombstones.load();
    this.tombstones.mergeFolded(foldRecords(snapshot.records).tombstones);
    this.dlq.load();
    await this.tempStore.init();

    this._boot = await this.maintenance.bootCheck();
    this._bootBefore = this._boot;
    if (this._boot.status !== 'ok') {
      await this.indexManager.rebuild({ reason: `boot:${this._boot.status}` });
      this._boot = { ...this._boot, status: 'ok', reason: `rebuilt (${this._boot.reason ?? this._boot.status})` };
    }
    this.refreshBriefing();
    return this;
  }

  // ---- write path --------------------------------------------------------

  /**
   * Append an episode. Returns the immutable handle the caller keeps forever.
   *
   * Idempotent by default: a replayed payload at the same event_time returns the
   * existing event id and appends nothing. Pass `dedupe:false` to record a genuine
   * second occurrence — it then gets the next occurrence_index and a distinct id.
   */
  assertWriteBudget() {
    const used = diskUsage(this.dataDir);
    const budgetBytes = Math.max(1, this.config?.storageBudgetMb ?? 50) * 1024 * 1024;
    if (used > budgetBytes * 0.8) {
      throw new MemoryError(ErrorCodes.WRITE_FLOOD, 'storage budget above 80%; refusing new writes until maintenance prunes', { used, budgetBytes });
    }
  }

  /**
   * Stage ONE episode: validate it, resolve identity and build the record — but do
   * NOT write the log and do NOT touch the index. `commitMany()` performs one
   * durable append, one ledger checkpoint and one lazy index delta for the whole
   * batch. A duplicate/dead-letter plan is already final and needs no I/O.
   *
   * Staging mutates the in-memory ledger (occurrence allocation + idempotency map),
   * which is what makes batching safe: two items in the same batch can never receive
   * the same occurrence index. The ledger is a rebuildable cache, so a crash before
   * its checkpoint costs a rebuild from the log, never data.
   */
  /**
   * Resolve the tags for one write (v1.5.6).
   *
   * The model's tags always win. Only an UNTAGGED write reaches the deterministic
   * heuristic; a successful extraction is recorded on `meta.auto_tagged` so an
   * operator can tell inferred anchors from asserted ones. A miss is a warning
   * (`MEM_E_AUTO_TAG_MISS`) counted for `panel.autoTag`, never a blocked write.
   */
  _resolveTags(content, provided) {
    const manual = [
      ...new Set((Array.isArray(provided) ? provided : []).map((tag) => normaliseTagToken(tag)).filter(Boolean)),
    ];
    if (manual.length > 0) return { tags: manual, auto: false };
    if (this.config?.tagging?.autoTag === false) return { tags: [], auto: false };
    const inferred = extractTags(content, { maxTags: this.config?.tagging?.maxTags ?? 2 });
    if (inferred.length === 0) {
      this._autoTag.misses += 1;
      this._autoTag.lastMissAt = this.clock.now();
      this._warn(ErrorCodes.AUTO_TAG_MISS, 'pre-ingest tagging found no usable anchor', {
        chars: typeof content === 'string' ? content.length : 0,
      });
      return { tags: [], auto: false };
    }
    this._autoTag.applied += 1;
    return { tags: inferred, auto: true };
  }

  /** Wire the Host logger in (optional; a throwing hook must never break a write). */
  setWarnHook(hook) {
    this._warnHook = typeof hook === 'function' ? hook : null;
  }

  /**
   * v1.5.6: the Host adapter injects a reader for the CURRENT agent preset
   * ("工作模式"). The handoff marker records it so a NEW conversation can re-apply
   * the same mode instead of silently falling back to the default preset.
   */
  setHandoffPresetProvider(provider) {
    this._handoffPresetProvider = typeof provider === 'function' ? provider : null;
  }

  _handoffPreset() {
    try {
      const preset = this._handoffPresetProvider?.();
      return typeof preset === 'string' && preset.length > 0 ? preset : null;
    } catch {
      return null;
    }
  }

  _warn(code, message, details = undefined) {
    try {
      this._warnHook?.(code, message, details);
    } catch {
      /* logging is observable, never load-bearing */
    }
  }

  async stage({
    content,
    eventTime,
    happenedAt,
    tags = [],
    salience = 0.5,
    meta = null,
    entity = null,
    idempotencyKey = null,
    dedupe = true,
    isTransientTrend = false,
    pinned = false,
    mediaUrl = null,
    mediaType = null,
  } = {}) {
    this.assertOpen();
    // A4: ciphertext is checked FIRST, before the generic base64-media guard, because
    // "this looks like ciphertext" is the more useful diagnosis: the media guard would
    // tell the caller to pass media_url, which is exactly wrong for a secret blob.
    const cipher = detectCiphertext(content);
    if (cipher) {
      throw new MemoryError(
        ErrorCodes.ENCRYPTED_RAW_REJECTED,
        `content carries a ${cipher.reason} blob (${cipher.runLength} chars, entropy ${cipher.entropy ?? 'n/a'}); ` +
          'ciphertext/high-entropy payloads are not stored as memories',
        { reason: cipher.reason, runLength: cipher.runLength, entropy: cipher.entropy, at: cipher.at },
      );
    }
    ensureNoEmbeddedBase64(content);
    const media = validateMedia(mediaUrl, mediaType);
    let requestedTags = [
      ...new Set((Array.isArray(tags) ? tags : []).map((tag) => normaliseTagToken(tag)).filter(Boolean)),
    ];
    // v1.6.9 (module 1): ONE entity must not become five tags. The dictionary wins,
    // then substring containment, then edit distance — all local, all free.
    let entityMerged = null;
    if (requestedTags.some(isEntityTag)) {
      const mergedTags = mergeEntityTags(requestedTags, {
        known: this.knownEntityTags(),
        aliasMap: this.entityAliases.map(),
      });
      requestedTags = mergedTags.tags;
      if (mergedTags.merged.length > 0) entityMerged = mergedTags.merged;
      // Remember the FINAL words (post-merge) so the next write in this turn can merge
      // against them without waiting for an index build. Bounded: this is a hint, and
      // the index remains the authority once it catches up.
      if (!(this._recentEntityWords instanceof Set)) this._recentEntityWords = new Set();
      for (const tag of requestedTags) {
        if (!isEntityTag(tag)) continue;
        const word = entityWord(tag);
        if (!word) continue;
        this._recentEntityWords.add(word);
      }
      const cap = 500;
      while (this._recentEntityWords.size > cap) {
        const oldest = this._recentEntityWords.values().next().value;
        this._recentEntityWords.delete(oldest);
      }
    }
    // v1.5.6: pinning promises this memory stays retrievable forever; it is only
    // meaningful if something can trigger it. Refuse the write outright.
    if (pinned === true && requestedTags.length === 0) {
      throw new MemoryError(
        ErrorCodes.PINNED_TAG_REQUIRED,
        'pinned memory requires at least one caller-provided tag (an uncallable lesson is dead memory)',
        { key: 'tags', pinned: true },
      );
    }
    // v1.6.9: hand the MERGED list on. Passing the caller's raw `tags` here would
    // resolve them again and silently undo every entity merge above.
    const tagInfo =
      pinned === true ? { tags: requestedTags, auto: false } : this._resolveTags(content, requestedTags);
    let payloadMeta = tagInfo.auto
      ? { ...(meta && typeof meta === 'object' ? meta : {}), auto_tagged: true, auto_tags: tagInfo.tags }
      : meta;
    if (pinned === true) {
      payloadMeta = { ...(payloadMeta && typeof payloadMeta === 'object' ? payloadMeta : {}), pinned: true };
    }
    if (entityMerged) {
      payloadMeta = { ...(payloadMeta && typeof payloadMeta === 'object' ? payloadMeta : {}), entity_merged: entityMerged };
    }
    // v1.7.0 (M3): the engine does not DECIDE what is secret — the emotion plugin
    // does, by tagging the write. Here we only make the interface honest: store it
    // verbatim, record the fact in meta, and filter it out of every ordinary read.
    const secretMeta = privacyMetaFor(tagInfo.tags);
    if (secretMeta) {
      payloadMeta = { ...(payloadMeta && typeof payloadMeta === 'object' ? payloadMeta : {}), ...secretMeta };
    }
    // v1.7.3 (module 3): Pre-Ingest classification. The content is stored verbatim
    // (the black box must work with no other service running); what changes is that
    // the record now carries a category the READ path can enforce.
    const sensitiveCategories = detectSensitive(content);
    if (sensitiveCategories.length > 0) {
      for (const category of sensitiveCategories) {
        const tag = sensitiveTag(category);
        if (!tagInfo.tags.includes(tag)) tagInfo.tags.push(tag);
      }
      const sensitiveMeta = sensitiveMetaFor(sensitiveCategories);
      if (sensitiveMeta) {
        payloadMeta = { ...(payloadMeta && typeof payloadMeta === 'object' ? payloadMeta : {}), ...sensitiveMeta };
      }
    }
    const payload = {
      content,
      tags: tagInfo.tags,
      salience,
      meta: payloadMeta,
      entity: entity === null || entity === undefined ? entity : this.normaliseEntityField(entity),
      event_time: eventTime ?? happenedAt,
      ...(media ? { media } : {}),
    };
    // v1.10.1 (audit P0-3): `media` was validated and then dropped — buildEpisode only
    // persists content/salience/tags/meta, so the attachment pointer vanished while the
    // caller was told `appended`. meta is already durable and free-form, so the pointer
    // lives there; no schema change, and a re-read can still find the file.
    if (media) {
      payload.meta = {
        ...(payload.meta && typeof payload.meta === 'object' ? payload.meta : {}),
        media: { url: media.url, type: media.type },
      };
    }
    const plan = ingestEpisode({
      payload,
      clock: this.clock,
      policy: this.policy,
      ledger: this.ledger,
      dlq: this.dlq,
      dedupe,
      clientKey: idempotencyKey,
    });
    // The hot path must not rewrite the whole ledger per item (O(n²) bytes); the
    // ledger's own debounce persists it shortly after, and close() forces it.
    this.ledger.schedulePersist();
    return { ...plan, isTransientTrend };
  }

  /** Public result for a staged plan — the exact shape `remember()` always returned. */
  describePlan(plan, trend = null) {
    if (!plan || plan.status === 'duplicate') {
      return {
        status: 'duplicate',
        duplicate: true,
        eventId: plan?.eventId ?? null,
        contentHash: plan?.contentHash ?? null,
        eventTime: plan?.eventTime ?? null,
        dedupeKey: plan?.dedupeKey ?? null,
        note: 'payload already stored for this event_time; nothing was written',
      };
    }
    if (plan.status === 'dead-letter') {
      return {
        status: 'dead-letter',
        deadLetter: true,
        dlqId: plan.dlqId,
        contentHash: plan.contentHash,
        eventTime: plan.eventTime,
        occurrenceIndex: plan.occurrenceIndex ?? 0,
        reason: plan.reason,
        note: 'invalid payload routed to the DLQ; it never overwrites a stored event',
      };
    }
    const record = plan.record;
    return {
      status: 'appended',
      eventId: record.event_id,
      entityId: record.entity_id,
      contentHash: record.content_hash,
      occurrenceIndex: record.occurrence_index,
      eventTime: record.event_time,
      timeSource: record.time_source,
      timeUncertain: record.time_uncertain === true,
      logTime: record.log_time,
      salience: record.salience,
      tags: record.tags.map((tag) => tag.tag),
      // v1.5.6: pinned records never decay and are pinned to the front of recall.
      pinned: record.meta?.pinned === true,
      day: dayKey(record.time_source === 'content' ? record.log_time : record.event_time),
      indexGeneration: this.indexManager.generation,
      indexed: true,
      trend: trend ? { tempId: trend.tempId, action: trend.action, hitCount: trend.entry?.hitCount ?? 0 } : null,
    };
  }

  /**
   * Commit a batch of staged plans. This is the ONLY honest batching point:
   *   - one `logStore.append(records)` (one append + one manifest flush),
   *   - one ledger checkpoint (debounced),
   *   - one `indexManager.applyRecords(records)` (lazy: folded on the next read),
   *   - one briefing invalidation.
   * Order is load-bearing: the log is appended before the index delta, and the
   * ledger is only a hint. Results preserve input order.
   */
  async commitMany(plans = []) {
    this.assertOpen();
    if (!Array.isArray(plans)) throw new MemoryError(ErrorCodes.INVALID_INPUT, 'commitMany requires an array of staged plans');
    const results = new Array(plans.length);
    const ready = [];
    for (let index = 0; index < plans.length; index += 1) {
      const plan = plans[index];
      if (!plan || plan.status !== 'ready') {
        results[index] = this.describePlan(plan);
        continue;
      }
      ready.push({ index, plan });
    }
    if (ready.length === 0) return results;

    const records = ready.map((entry) => entry.plan.record);
    try {
      await this.logStore.append(records);
    } catch (error) {
      // v1.10.1 (audit P0-5): the ledger registered these keys during STAGE, before the
      // append. Without this release a failed write leaves a ghost idempotency entry and
      // every retry is answered `duplicate` for a memory that was never written.
      for (const { plan } of ready) {
        if (plan.dedupeKey) this.ledger.release(plan.dedupeKey, plan.eventId);
      }
      throw error;
    }
    this.ledger.schedulePersist();
    await this.indexManager.applyRecords(records);
    this._markBriefingDirty();

    for (const { index, plan } of ready) {
      const record = plan.record;
      let trend = null;
      if (plan.isTransientTrend) {
        trend = await this.tempStore.observe({
          content: record.content,
          sourceEvents: [record.event_id],
          tags: record.tags.map((tag) => tag.tag),
          occurredAt: record.event_time,
        });
      }
      results[index] = this.describePlan(plan, trend);
    }
    return results;
  }

  /**
   * Append one episode. A thin `stage -> commitMany` composition, so the single and
   * bulk paths share the same identity, durability and index semantics.
   *
   * v1.5.0 routing: `targetSpaceId` (default/absent = this store) selects the
   * physical space. Each space owns its own FIFO lock, so two spaces never serialise
   * against each other and two operations on the same space can never interleave
   * their append/index deltas. The `targetSpaceId` key is consumed here and never
   * reaches identity: record hashes are space-local.
   */
  async remember(input = {}) {
    this.assertOpen();
    const { targetSpaceId, ...rest } = input ?? {};
    const spaceId = this.assertSpaceFeature(targetSpaceId);
    // Default space: this instance, already inside its own router lock -> use the
    // space-local write path. A child space owns its OWN router/lock; delegate to
    // its public remember() so a transfer writes into the same child lock as a
    // direct routed write (one lock per physical directory, no interleaving).
    return this.spaces.run(spaceId, (target) =>
      target === this ? this._rememberLocal(rest) : target.remember(rest),
    );
  }

  /** The space-local write path. Callers inside a space lock use this directly. */
  async _rememberLocal(input = {}) {
    this.assertOpen();
    const plan = await this.stage(input);
    if (plan.status !== 'ready') return this.describePlan(plan);
    const [result] = await this.commitMany([plan]);
    this._federate((plan.record?.tags ?? []).map((tag) => tag.tag ?? tag));
    return result;
  }

  /**
   * v1.5.6: report this space's business tags to the Orchestrator's global map.
   * Internal bookkeeping tags (status:/month:/active_task) are not federated, and a
   * missing/broken service must never break a write.
   */
  _federate(tags = []) {
    if (!this.federation || typeof this.federation.register !== 'function') return;
    const business = (Array.isArray(tags) ? tags : [])
      .filter((tag) => typeof tag === 'string' && tag && !/^(?:status:|month:)/.test(tag) && tag !== 'active_task');
    if (business.length === 0) return;
    try {
      this.federation.register(this.spaceId, business);
    } catch (error) {
      this._warn?.(ErrorCodes.FEDERATION_FAILED ?? 'MEM_E_FEDERATION_FAILED', 'federation register failed', {
        spaceId: this.spaceId,
        error: error?.message ?? String(error),
      });
    }
  }

  /**
   * One active heavy task (checkpoint). Exactly one is active at a time: writing
   * a new one demotes the previous, and `maintain()` demotes one that has not
   * been refreshed for ACTIVE_TASK_TTL_MS. The snapshot itself is a normal event
   * tagged `active_task`, so it is durable; the pointer in state/ only says which
   * one is current.
   */
  async checkpoint(options = {}) {
    return this.spaces.run(DEFAULT_SPACE_ID, () => this._checkpointLocal(options));
  }

  async _checkpointLocal({ taskId, progress, updatedAt } = {}) {
    this.assertOpen();
    if (typeof taskId !== 'string' || !taskId.trim()) {
      throw invalidInput('checkpoint.task_id must be a non-empty string');
    }
    const now = this.clock.now();
    if (!Number.isFinite(progress) || progress < 0 || progress > 100) {
      throw invalidInput('checkpoint.progress must be a number between 0 and 100', { got: progress });
    }
    const at = updatedAt === undefined || updatedAt === null ? now : Number(updatedAt);
    if (!Number.isFinite(at) || at > now + 60_000) {
      throw invalidInput('checkpoint.updated_at must be a valid past timestamp');
    }

    const previous = this.activeTask();
    const content = JSON.stringify({ task_id: taskId.trim(), progress, updated_at: at });
    const result = await this._rememberLocal({
      content,
      tags: ['active_task', `task:${taskId.trim()}`],
      salience: 1,
      eventTime: at,
      dedupe: true,
    });

    const pointer = {
      schema: ACTIVE_TASK_SCHEMA,
      active: true,
      eventId: result.eventId,
      taskId: taskId.trim(),
      progress,
      updatedAt: at,
      createdAt: previous.status === 'active' ? previous.createdAt ?? at : at,
      demotedEventId: previous.status === 'active' ? previous.eventId : null,
    };
    ensureDir(this.paths.state);
    writeJsonAtomic(this.activeTaskPath(), pointer);
    this._markBriefingDirty();
    return {
      status: 'active',
      taskId: pointer.taskId,
      progress,
      updatedAt: at,
      eventId: pointer.eventId,
      demotedEventId: pointer.demotedEventId,
      duplicate: result.status === 'duplicate',
    };
  }

  activeTaskPath() {
    return path.join(this.paths.state, 'active-task.json');
  }

  /**
   * Read the active task. Reads the pointer, then looks the event up in the raw
   * index (`snapshot().events`), which is NOT filtered by the active set or its
   * 200-tag cap — a checkpoint must stay findable under heavy load.
   */
  activeTask() {
    const pointer = readJson(this.activeTaskPath(), null);
    if (!pointer || pointer.active !== true) return { status: 'none' };
    const events = this.indexManager.snapshot()?.events ?? [];
    const event = events.find((candidate) => candidate.eventId === pointer.eventId);
    if (!event) {
      return { status: 'missing', taskId: pointer.taskId, eventId: pointer.eventId, updatedAt: pointer.updatedAt };
    }
    const stale = this.clock.now() - pointer.updatedAt > ACTIVE_TASK_TTL_MS;
    return {
      status: stale ? 'stale' : 'active',
      taskId: pointer.taskId,
      eventId: pointer.eventId,
      progress: pointer.progress,
      updatedAt: pointer.updatedAt,
      createdAt: pointer.createdAt ?? pointer.updatedAt,
      ageMs: this.clock.now() - pointer.updatedAt,
      stale,
      content: event.content,
      tags: (event.tags ?? []).map((tag) => tag.tag ?? tag),
    };
  }

  /** Engine fallback: demote a checkpoint nobody refreshed for ACTIVE_TASK_TTL_MS. */
  demoteStaleTask() {
    const pointer = readJson(this.activeTaskPath(), null);
    if (!pointer || pointer.active !== true) return { demoted: false };
    const now = this.clock.now();
    const record = this.activeTask();
    const reason = record.status === 'missing' ? 'missing-event' : now - pointer.updatedAt > ACTIVE_TASK_TTL_MS ? 'stale' : null;
    if (!reason) return { demoted: false };
    writeJsonAtomic(this.activeTaskPath(), {
      schema: ACTIVE_TASK_SCHEMA,
      active: false,
      demotedEventId: pointer.eventId,
      demotedAt: now,
      reason,
      taskId: pointer.taskId,
      progress: pointer.progress,
      updatedAt: pointer.updatedAt,
    });
    return { demoted: true, reason, eventId: pointer.eventId, taskId: pointer.taskId };
  }

  /**
   * Build a deterministic control record. Control ids derive from the log position,
   * so replaying the same prefix reproduces the same ids.
   */
  async _controlRecord(kind, { target, eventTime, weight, mode, reason }) {
    const snapshot = await this.logStore.snapshot();
    const eventId = controlIdFor({
      type: kind,
      contentHash: sha256(`${kind}|${target}|${mode ?? ''}|${reason ?? ''}|${weight ?? ''}`),
      eventTime: eventTime ?? this.clock.now(),
      occurrenceIndex: snapshot.records.length,
    });
    const logTime = Math.trunc(this.clock.now());
    if (kind === 'reinforce') {
      return makeReinforce({ eventId, target, weight, eventTime, logTime });
    }
    if (kind === 'forget') {
      return makeForget({ eventId, target, mode, reason, logTime });
    }
    return makeRestore({ eventId, target, reason, logTime });
  }

  /**
   * Reinforce existing episodes. The reinforcement log IS the anchor (no field).
   *
   * `advanceReviews:false` is for the maintenance backfill consumer, which batches the
   * schedule advance itself (`ReviewSchedule.advanceMany`) to keep one file write per
   * batch instead of one per event.
   */
  async reinforce({ eventIds, weight = 1, eventTime, advanceReviews = true }) {
    this.assertOpen();
    const ids = this.normaliseIds(eventIds);
    const snapshot = await this.logStore.snapshot();
    const known = new Set(
      snapshot.records.filter((record) => record.type === 'episode').map((record) => record.event_id),
    );
    const missing = ids.filter((id) => !known.has(id));
    if (missing.length > 0) {
      throw new MemoryError(ErrorCodes.NOT_FOUND, 'cannot reinforce unknown event ids', { missing });
    }
    const records = [];
    for (const target of ids) {
      records.push(await this._controlRecord('reinforce', { target, eventTime, weight }));
    }
    this.assertWriteBudget();
    await this.logStore.append(records);
    await this.indexManager.applyRecords(records);
    // A reinforcement IS a review: advance the spaced-repetition step.
    if (advanceReviews) for (const target of ids) this.reviews.advance(target, { now: this.clock.now() });
    this._markBriefingDirty();
    return {
      reinforced: ids,
      reinforcementEventIds: records.map((record) => record.event_id),
      anchor: records.reduce((max, record) => Math.max(max, record.log_time), 0),
    };
  }

  /**
   * Consume the due review queue (v1.6.3).
   *
   * Why this exists: `ReviewSchedule.tick()` was only ever REPORTED in maintenance —
   * nothing advanced the due rows, so on a fresh install every entry stayed at
   * `lastAt: null` and the queue grew monotonically (337 due on the reporter's
   * machine). Two consequences, both bad:
   *   1. a permanently "due" list makes the spaced-repetition panel useless;
   *   2. recall never got the reinforcement anchor, so the decay curve was computed
   *      as if the memory had never been touched since it was written.
   *
   * A due item is by definition "scheduled for review now", so maintenance treats it
   * as reviewed: one batched `reinforce` (the log is the anchor — no field is
   * mutated) plus one batched schedule advance.
   *
   * Bounded on purpose: at most `consumeMaxPerRun` items per pass, `consumeBatchSize`
   * per chunk, and `setImmediate` between chunks so the event loop (HTTP routes,
   * prompt assembly) keeps running while a large backlog drains.
   */
  async _consumeDueReviews({ now = this.clock.now() } = {}) {
    // `config.review` arrives through `toMemoryOptions().config`; fall back to the
    // resolved policy when a bare `Memory.open({policy})` fixture is used.
    const policy = this.config?.review ?? this.policy?.review ?? {};
    if (policy.enabled === false) return { enabled: false, reason: 'review-disabled' };
    if (policy.autoConsume === false) return { enabled: false, reason: 'auto-consume-disabled' };
    const batchSize = Math.max(1, Number(policy.consumeBatchSize) || 40);
    const maxPerRun = Math.max(1, Number(policy.consumeMaxPerRun) || 200);
    const view = this.reviews.tick({ events: this.indexManager.snapshot()?.events ?? [], now });
    const dueIds = (view.due ?? []).map((row) => row.eventId).filter(Boolean).slice(0, maxPerRun);
    if (dueIds.length === 0) {
      return { enabled: true, consumed: 0, batches: 0, dueBefore: Array.isArray(view.due) ? view.due.length : 0, remaining: 0 };
    }
    const consumed = [];
    let batches = 0;
    for (let offset = 0; offset < dueIds.length; offset += batchSize) {
      const chunk = dueIds.slice(offset, offset + batchSize);
      try {
        await this.reinforce({ eventIds: chunk, weight: 1, eventTime: now, advanceReviews: false });
        this.reviews.advanceMany(chunk, { now });
        consumed.push(...chunk);
      } catch (error) {
        // A failed chunk must not abort the pass: the next maintenance retries the
        // same rows, because their `lastAt` stays null until they succeed.
        return {
          enabled: true,
          consumed: consumed.length,
          batches,
          dueBefore: view.due.length,
          remaining: dueIds.length - consumed.length,
          error: error instanceof Error ? error.message : String(error),
        };
      }
      batches += 1;
      if (offset + batchSize < dueIds.length) await new Promise((resolve) => setImmediate(resolve));
    }
    return {
      enabled: true,
      consumed: consumed.length,
      batches,
      dueBefore: view.due.length,
      remaining: Math.max(0, view.due.length - consumed.length),
    };
  }

  /** Delete: two-phase by default (grace countdown), then the 4-phase pipeline. */
  async forget({ eventIds, mode = 'purge', reason = 'unspecified' }) {
    this.assertOpen();
    const ids = this.normaliseIds(eventIds);
    // Validate BEFORE parking: a typo must fail now, not silently expire 24h later.
    const snapshot = await this.logStore.snapshot();
    const known = new Set(
      snapshot.records.filter((record) => record.type === 'episode').map((record) => record.event_id),
    );
    const missing = ids.filter((id) => !known.has(id));
    if (missing.length > 0) {
      throw new MemoryError(ErrorCodes.NOT_FOUND, 'cannot delete unknown event ids', { missing });
    }
    // Tombstones for the raw layer are derived from the episode content BEFORE
    // the purge removes it; they are appended only once the delete commits.
    const contentHashes = ids.map((id) => sha256(snapshot.records.find((record) => record.event_id === id)?.content ?? '')).filter(Boolean);
    const graceHours = this.policy.delete?.graceHours ?? 24;
    if (graceHours > 0) {
      // Phase 0: park it. Nothing is tombstoned yet; `restore` just cancels.
      const pending = this.pendingDeletes.request({ eventIds: ids, mode, reason, graceHours });
      return {
        state: 'pending_delete',
        pending,
        dueAt: pending.dueAt,
        graceHours,
        note: 'cancel with restore before dueAt; maintenance purges after the grace period',
      };
    }
    const job = await this.deletePipeline.request({ eventIds: ids, mode, reason });
    if (mode === 'purge') {
      // v1.7.3 (module 2): tombstone BOTH granularities. The content hash covers
      // the fragment that was deleted; the turn id covers the raw turn it came
      // from, so `deep_raw` cannot hand back "the turn behind the deleted memory".
      const turnIds = await this.raw.turnIdsForHashes(contentHashes);
      await this.raw.tombstone({ hashes: contentHashes, turnIds, at: this.clock.now() });
    }
    const maintenance = await this.maintenance.run({ reason: `forget:${job.id}` });
    return { state: 'deleted', job: this.publicJob(job), maintenance: this.publicMaintenance(maintenance) };
  }

  /** Undo a tombstone, or cancel a pending delete before its deadline. */
  async restore({ eventIds, reason = 'rollback' }) {
    this.assertOpen();
    const ids = this.normaliseIds(eventIds);
    const cancelled = this.pendingDeletes.cancel(ids);
    if (cancelled.length > 0) return { restored: [], cancelled, note: 'pending delete cancelled before its deadline' };
    const snapshot = await this.logStore.snapshot();
    const present = new Set(
      snapshot.records.filter((record) => record.type === 'episode').map((record) => record.event_id),
    );
    const purged = ids.filter((id) => !present.has(id));
    if (purged.length > 0) {
      throw new MemoryError(ErrorCodes.ALREADY_PURGED, 'event bytes are gone; restore the semantic summary instead', {
        purged,
      });
    }
    const records = [];
    for (const target of ids) records.push(await this._controlRecord('restore', { target, reason }));
    await this.logStore.append(records);
    for (const target of ids) this.tombstones.unmark({ eventId: target, at: this.clock.now(), reason });
    await this.maintenance.run({ reason: 'restore' });
    return { restored: ids, restoreEventIds: records.map((record) => record.event_id) };
  }

  // ---- read path ---------------------------------------------------------

  /**
   * Bulk ingest with REAL batching: each chunk is staged first (cheap, no I/O per
   * item except the DLQ), then committed with ONE durable append + ONE index delta.
   * Per-item failures stay isolated; duplicates are counted as skipped, never as
   * written.
   */
  async bulkIngest(items = [], { batchSize = 50 } = {}) {
    this.assertOpen();
    if (!Array.isArray(items)) throw new MemoryError(ErrorCodes.INVALID_INPUT, 'bulk ingest requires an array of memory items');
    const result = { batches: 0, created: 0, skipped: 0, failed: [] };
    for (let start = 0; start < items.length; start += batchSize) {
      const batch = items.slice(start, start + batchSize);
      result.batches += 1;
      const staged = [];
      for (const [offset, item] of batch.entries()) {
        try {
          staged.push({ offset, plan: await this.stage(item) });
        } catch (error) {
          result.failed.push({ index: start + offset, code: error?.code ?? 'MEM_E_UNKNOWN', message: error?.message ?? String(error) });
        }
      }
      if (staged.length === 0) continue;
      const results = await this.commitMany(staged.map((entry) => entry.plan));
      for (const saved of results) {
        if (saved && saved.status === 'appended') result.created += 1;
        else result.skipped += 1;
      }
    }
    return result;
  }

  /**
   * Retrieve. Pure read: no adjudication, no writes, no log scan. The index view is
   * resolved once per call (a lazy fold covers any awaited appends), so a
   * maintenance rebuild in flight cannot tear the result.
   *
   * `targetSpaceId` routes the read to another physical space (same isolation rules
   * as remember). On the default space the behaviour is byte-identical to v1.4.x
   * except for the oversized-tag degradation added in v1.5.0.
   */
  async recall(query = {}) {
    this.assertOpen();
    const { targetSpaceId, ...rest } = query ?? {};
    const spaceId = this.assertSpaceFeature(targetSpaceId);
    // Same lock discipline as remember(): a child space uses its own public read
    // path (its own lock), so routed reads and transfer-driven writes never
    // interleave on one directory.
    return this.spaces.run(spaceId, (target) => (target === this ? this._recallLocal(rest) : target.recall(rest)));
  }

  /** The space-local read path. */
  async _recallLocal({ text = '', tags = [], topK, maxAssociativeHops, includeSecret = false, allowSensitive = false } = {}, { mergeRecall = true } = {}) {
    this.assertOpen();
    const now = this.clock.now();
    // v1.6.9: validated BEFORE any work (and before the empty-index shortcut) so an
    // disallowed hop count is refused the same way whether or not an index exists.
    const recallOptions = { maxAssociativeHops: assertAssociativeHops(maxAssociativeHops) };
    const view = this.indexManager.snapshot();
    if (!view) {
      return {
        query: { text, tags, topK: topK ?? this.policy.candidates.topK },
        mode: 'degraded',
        degradedReason: 'no-index-yet',
        generation: null,
        hits: [],
        ghostHints: [],
        oversizedTagHints: [],
        semantic: [],
        tempSemantic: this.tempStore.list({ status: 'temp', now }),
        scanned: { blocks: 0, candidates: 0, scored: 0, tagHits: 0 },
        candidateTags: [],
        activeTags: 0,
        notes: ['no index generation yet; run memory_admin action=maintain'],
      };
    }
    // "The user insisted": an oversized tag whose hint was already returned by a
    // previous recall is answered with its 3 most recent summaries instead of the
    // oversized list. This is the only stateful part of the degradation, and it is
    // per-process (a fresh session sees the hint first again).
    const aliases = view.aliases ?? {};
    const canonicalTags = [...new Set(tags.map((tag) => normaliseTagToken(tag)).filter(Boolean))]
      .map((token) => aliases[token] ?? token);
    const insist =
      canonicalTags.length > 0 &&
      canonicalTags.every((tag) => this._oversizedHintTags.has(tag)) &&
      this._oversizedHintTags.size > 0;
    // v1.7.0 (M3): secret summaries are not candidates unless explicitly requested.
    const semantic = filterSecret(this.semanticSummaries(), { includeSecret }).list;
    const tempSemantic = this.tempStore.list({ status: 'temp', now });
    const associations = this.graphAssociations({ tags, text });
    // v1.6.9 (module 2): the O(1) neighbour table + the recent-turn window. Both are
    // optional: a store with no graph yet, or a caller that passes
    // `maxAssociativeHops: 0`, behaves exactly as it did before this version.
    const adjacency = recallOptions.maxAssociativeHops === 0 ? null : this.graphAdjacency();
    const recentWindow =
      this.policy?.retrieval?.recentWindowTurns > 0
        ? this.recentWindow(this.policy.retrieval.recentWindowTurns, now)
        : null;
    const result = runRecall({
      index: view,
      query: { text, tags, topK, allowOversizedTags: insist },
      policy: this.policy,
      now,
      semantic,
      tempSemantic,
      associations,
      adjacency,
      maxAssociativeHops: recallOptions.maxAssociativeHops,
      recentWindow,
    });
    for (const hint of result.oversizedTagHints ?? []) this._oversizedHintTags.add(hint.tag);
    // Anti-hallucination: a hit reached only through a mid inside its grace window
    // loses its body before it can reach the model; the hint points at deep_raw.
    const ghostPass = degradeGhostHits(result.hits ?? [], this.ghostHints(), {
      now,
      queryTags: result.query?.tags ?? [],
    });
    // v1.5.6 read-time merge: when a monthly memo and the events it owns are both
    // recalled, the memo wins and duplicates collapse. Only when the Orchestrator
    // dedupe service is present; the pure core keeps its previous payload shape.
    const merged = mergeRecall ? this.mergeRecallHits(ghostPass.hits) : { hits: ghostPass.hits, stats: null };
    // v1.7.0 (M3): the last gate before a hit can reach the model. `withheld` is a
    // COUNT only — a caller may learn that something was withheld, never what it was.
    const visible = filterSecret(merged.hits, { includeSecret });
    // v1.7.3 (module 3): sensitive records are PHYSICALLY excluded unless the caller
    // passes `allow_sensitive`. The count is reported, the content never is.
    const cleared = filterSensitive(visible.list, { allowSensitive });
    // v1.10.3 (audit C5): summaries and quarantine entries are exits too — they carry
    // distilled TEXT, not tags, so `filterSensitive` never saw them.
    const semanticSafe = filterSensitiveText(result.semantic ?? [], { allowSensitive });
    const tempSafe = filterSensitiveText(result.tempSemantic ?? [], { allowSensitive });
    const payload = {
      ...result,
      hits: cleared.list,
      semantic: semanticSafe.list,
      tempSemantic: tempSafe.list,
      ...(merged.stats ? { merge: merged.stats } : {}),
      ghostHints: ghostPass.ghostHints,
      oversizedTagHints: result.oversizedTagHints ?? [],
      stale: this._boot ? this._boot.status !== 'ok' : false,
      associations,
      // A count, not the resident list: the online queue may read the active set
      // but never enumerate it into the response (that is offline adjudication's job).
      activeTagCount: view.activeSet?.entries?.length ?? 0,
      notes: [
        ...(result.notes ?? []),
        ...ghostPass.notes,
        ...(associations.length > 0 ? [`graph-associations:${associations.length}`] : []),
        ...(merged.stats ? [`read-merge:${merged.stats.total}`] : []),
        ...(visible.withheld > 0 ? [`privacy-withheld:${visible.withheld}`] : []),
        ...(cleared.withheld > 0 ? [`sensitive-withheld:${cleared.withheld}`] : []),
        ...(semanticSafe.withheld + tempSafe.withheld > 0
          ? [`sensitive-withheld-summary:${semanticSafe.withheld + tempSafe.withheld}`]
          : []),
        ...(this._boot && this._boot.status !== 'ok' ? [`boot-check:${this._boot.status}`] : []),
      ],
    };
    // v1.7.4 activity ring: recorded by the RUNTIME (`index.js#noteRecallActivity`),
    // not here. In a multi-space profile a recall is routed through `spaces.run()`
    // and cross-space reads fan out to per-space `Memory` instances, so a hook at
    // this level only fires for whichever instance happened to serve the call and
    // the graph's default ring stayed empty. See index.js for the single hook.
    return this.applyPayloadBudget(payload);
  }

  /**
   * v1.5.6: cross-space recall — query every open space and merge the hit sets.
   *
   * This is the read half of federation: a parent monthly memo and the events it
   * owns can live in different spaces, so a single-space recall can never dedupe
   * them. Each space is queried under ITS OWN lock; the merged payload carries the
   * hit's `spaceId` and (when dedupe is available) the same `merge` stats as the
   * single-space path.
   */
  async recallAcrossSpaces({ text = '', tags = [], topK } = {}) {
    this.assertOpen();
    const spaceIds = this.spaces.status().ids;
    const perSpace = [];
    for (const spaceId of spaceIds) {
      const bundle = await this.spaces.run(spaceId, async (target) => ({
        result: await target._recallLocal({ text, tags, topK }, { mergeRecall: false }),
        view: target.indexManager?.snapshot?.() ?? null,
      }));
      const raw = bundle.view?.events;
      const events = raw instanceof Map ? [...raw.values()] : Array.isArray(raw) ? raw : [];
      const byId = new Map(events.map((event) => [event.eventId, event]));
      for (const hit of bundle.result.hits ?? []) {
        const event = byId.get(hit.eventId) ?? {};
        perSpace.push({
          ...hit,
          spaceId,
          eventTime: event.eventTime ?? hit.eventTime ?? 0,
          contentHash: event.contentHash ?? hit.contentHash ?? null,
          sourceEventIds: event.sourceEventIds ?? [],
          tags: (event.tags ?? hit.tags ?? []).map((tag) => tag?.tag ?? tag),
        });
      }
    }
    let hits = perSpace;
    let merge = null;
    if (this.dedupe && typeof this.dedupe.mergeForRead === 'function' && perSpace.length > 1) {
      const monthlyRecords = perSpace.filter((record) => (record.tags ?? []).includes(MONTHLY_TAG));
      const spaceRecords = perSpace.filter((record) => !(record.tags ?? []).includes(MONTHLY_TAG));
      if (monthlyRecords.length > 0) {
        const merged = this.dedupe.mergeForRead({ spaceRecords, monthlyRecords });
        const byId = new Map(perSpace.map((record) => [record.eventId, record]));
        hits = merged.records.map((record) => byId.get(record.eventId)).filter(Boolean);
        merge = merged.stats;
      }
    }
    const limit = Number.isFinite(Number(topK)) && Number(topK) > 0 ? Math.min(Math.trunc(Number(topK)), 100) : hits.length;
    return {
      mode: 'cross-space',
      crossSpace: true,
      spaces: spaceIds,
      hits: hits.slice(0, limit),
      ...(merge ? { merge } : {}),
      total: hits.length,
    };
  }

  /**
   * v1.5.6: fold recalled hits through the Orchestrator's read-time merge.
   *
   * A monthly memo owns the events listed in its `source_event_ids`; when both the
   * memo and one of its source events are recalled, the event is dropped. Identical
   * `contentHash` hits collapse too (monthly first). Without the service, or with
   * fewer than two hits, the payload is returned untouched.
   */
  mergeRecallHits(hits) {
    if (!this.dedupe || typeof this.dedupe.mergeForRead !== 'function' || !Array.isArray(hits) || hits.length < 2) {
      return { hits: Array.isArray(hits) ? hits : [], stats: null };
    }
    const view = this.indexManager?.snapshot?.();
    const raw = view?.events;
    const events = raw instanceof Map ? [...raw.values()] : Array.isArray(raw) ? raw : [];
    const byId = new Map(events.map((event) => [event.eventId, event]));
    const records = hits.map((hit) => {
      const event = byId.get(hit.eventId) ?? {};
      const tags = (event.tags ?? hit.tags ?? []).map((tag) => tag?.tag ?? tag);
      return {
        ...hit,
        eventId: hit.eventId,
        eventTime: event.eventTime ?? hit.eventTime ?? 0,
        contentHash: event.contentHash ?? hit.contentHash ?? null,
        sourceEventIds: event.sourceEventIds ?? [],
        monthly: tags.includes(MONTHLY_TAG),
      };
    });
    const monthlyRecords = records.filter((record) => record.monthly);
    if (monthlyRecords.length === 0) return { hits, stats: null };
    const spaceRecords = records.filter((record) => !record.monthly);
    const merged = this.dedupe.mergeForRead({ spaceRecords, monthlyRecords });
    const byHitId = new Map(hits.map((hit) => [hit.eventId, hit]));
    const mergedHits = merged.records.map((record) => byHitId.get(record.eventId)).filter(Boolean);
    return { hits: mergedHits, stats: merged.stats };
  }

  /**
   * v1.5.6 — one recall's response budget.
   *
   * A broad query must not hand the caller an unbounded JSON payload: the window
   * engine only sees what the response actually contains, so the response itself
   * needs a ceiling. Hits are kept in rank order; semantic/temp summaries only if
   * the body budget still has room. The first item is always kept (an empty recall
   * would be worse than a small overrun) and the overrun is reported, never hidden:
   * `truncated`, `payload.estimatedTokens` and a `payload-budget` note.
   */
  applyPayloadBudget(result = {}) {
    const maxTokens = Math.max(1, Math.trunc(Number(this.config?.context?.maxInjectTokens ?? 4000)));
    const budgetChars = maxTokens * 4;
    let usedChars = 0;
    let dropped = 0;
    const keep = (item) => {
      const chars = JSON.stringify(item ?? null).length;
      if (usedChars > 0 && usedChars + chars > budgetChars) return false;
      usedChars += chars;
      return true;
    };
    const hits = [];
    for (const hit of result.hits ?? []) {
      if (keep(hit)) hits.push(hit);
      else dropped += 1;
    }
    const semantic = [];
    for (const item of result.semantic ?? []) {
      if (keep(item)) semantic.push(item);
      else dropped += 1;
    }
    const tempSemantic = [];
    for (const item of result.tempSemantic ?? []) {
      if (keep(item)) tempSemantic.push(item);
      else dropped += 1;
    }
    const payload = { maxTokens, estimatedTokens: Math.ceil(usedChars / 4), dropped };
    if (dropped === 0) return { ...result, payload };
    return {
      ...result,
      hits,
      semantic,
      tempSemantic,
      truncated: true,
      payload,
      notes: [...(result.notes ?? []), `payload-budget:dropped ${dropped} item(s) (maxInjectTokens=${maxTokens})`],
    };
  }

  /**
   * Ghost mids from the cached tag tree, read-only. The cache is best-effort: a
   * missing or unreadable file means "no ghosts to protect against", never a failed
   * recall.
   */
  ghostHints() {
    try {
      const ghosts = this.tagTree.read()?.ghosts;
      return Array.isArray(ghosts) ? ghosts : [];
    } catch {
      return [];
    }
  }

  /**
   * Raw turn capture (forensic layer). Gated and capped by `raw.*` config; a
   * gated turn returns a verdict instead of throwing, an I/O failure throws.
   */
  async captureRaw(turn = {}) {
    this.assertOpen();
    return this.raw.capture(turn);
  }

  /** Bounded deep scan over raw shards; time window and token budget required. */
  async deepRaw(query = {}) {
    this.assertOpen();
    // v1.10.27 (borrowed from dsh-compaction-weave's `history_search(queries[])`): a
    // batch of needles in ONE call, so "who did what in which order" costs one turn
    // instead of three. Each hit is tagged with the query that found it.
    const batch = Array.isArray(query.queries)
      ? query.queries.map((entry) => (typeof entry === 'string' ? entry.trim() : '')).filter(Boolean)
      : [];
    if (batch.length > 0) return this._deepRawBatch(query, batch);
    if (typeof query.hash === 'string' && query.hash.trim()) {
      // v1.10.2 (audit C5): the hash shortcut used to return BEFORE any sensitive
      // decision, handing the plaintext back to whoever had the digest — and the
      // slimmer's own hint points the model straight at this route. The gate now lives
      // in the store, so every caller of restoreByHash inherits it.
      return this.raw.restoreByHash(query.hash, {
        allowSensitive: query.allowSensitive === true || query.allow_sensitive === true,
      });
    }
    if ((this.config?.raw?.captureRatio ?? 1) === 0) {
      const warning = '[系统提示：黑匣子留存已关闭，无法查阅原话]';
      return { mode: 'deep_raw', hits: [], scanned: { turns: 0, bytes: 0, shards: 0, tombstonesSkipped: 0 }, truncated: false, notes: [warning], warning };
    }
    if (!Number.isFinite(query.startTime) || !Number.isFinite(query.endTime)) {
      // v1.5.0: a super tag (>500 associations) is not scannable without a time
      // window — an unbounded deep_raw over it is exactly the context/OOM flood the
      // tag-explosion defence exists to prevent. Narrow queries keep the old
      // MEM_E_INVALID_INPUT contract.
      const superTags = superTagAssociations({
        index: this.indexManager.snapshot(),
        text: query.text,
        tags: query.tags,
      });
      if (superTags.length > 0) {
        throw new MemoryError(
          ErrorCodes.TIME_RANGE_REQUIRED,
          `deep_raw on a super tag (>${SUPER_TAG_THRESHOLD} associations) requires start_time and end_time`,
          {
            startTime: query.startTime ?? null,
            endTime: query.endTime ?? null,
            tags: superTags.map((entry) => entry.tag),
            threshold: SUPER_TAG_THRESHOLD,
          },
        );
      }
      throw new MemoryError(ErrorCodes.INVALID_INPUT, 'deep_raw requires start_time and end_time (epoch ms)', {
        startTime: query.startTime ?? null,
        endTime: query.endTime ?? null,
      });
    }
    return this.raw.scan({
      // v1.7.3 (module 3): the raw scan is a read path like any other.
      allowSensitive: query.allowSensitive === true || query.allow_sensitive === true,
      text: query.text,
      startTime: query.startTime,
      endTime: query.endTime,
      limit: query.limit,
      regex: query.regex,
      maxTokens: query.maxTokens,
    });
  }

  /**
   * v1.10.27: run one `raw.scan` per needle and merge, de-duplicated by turn.
   *
   * The budget is split, not multiplied: `limit` is the caller's ceiling for the WHOLE
   * batch, so asking five questions cannot cost five times the tokens.
   */
  async _deepRawBatch(query, queries) {
    const totalLimit = Number.isFinite(query.limit) && query.limit > 0 ? Math.floor(query.limit) : 20;
    const perQuery = Math.max(1, Math.ceil(totalLimit / queries.length));
    const order = query.order === 'chronological' ? 'chronological' : 'relevance';
    const merged = [];
    const seen = new Set();
    const notes = [];
    const scanned = { turns: 0, bytes: 0, shards: 0, tombstonesSkipped: 0, indexedShards: 0 };
    let truncated = false;
    for (const needle of queries) {
      const result = await this.raw.scan({
        allowSensitive: query.allowSensitive === true || query.allow_sensitive === true,
        text: needle,
        startTime: query.startTime,
        endTime: query.endTime,
        limit: perQuery,
        regex: query.regex,
        maxTokens: query.maxTokens,
      });
      for (const hit of result.hits ?? []) {
        const key = String(hit.turnId ?? hit.hash ?? `${hit.timestamp}:${hit.line}`);
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push({ ...hit, query: needle });
      }
      for (const field of Object.keys(scanned)) {
        if (Number.isFinite(result.scanned?.[field])) scanned[field] += result.scanned[field];
      }
      if (result.truncated === true) truncated = true;
      for (const note of result.notes ?? []) notes.push(`${needle}: ${note}`);
    }
    if (order === 'chronological') {
      merged.sort((left, right) => (Number(left.timestamp) || 0) - (Number(right.timestamp) || 0));
    }
    return {
      mode: 'deep_raw',
      hits: merged.slice(0, totalLimit),
      scanned,
      truncated,
      order,
      queries,
      totalMatches: merged.length,
      notes,
    };
  }

  /**
   * Automatic raw capture from the session log (`session/event`). Surface
   * messages are captured verbatim — details must survive even when the episode
   * was distilled — but only while `raw.mode != off` and `raw.autoCapture`, and
   * every write still goes through the turn/day/total budgets and dedupe.
   */
  async captureSessionEvent(session, event) {
    this.assertOpen();
    const turn = turnFromSessionEvent(event);
    if (turn && turn.contextOnly !== true) {
      // v1.5.0: session-size accounting feeds the rollover/handoff decision and is
      // deliberately INDEPENDENT of the raw-retention gates below — the handoff must
      // still work when the black box is disabled or sampled.
      this.observeSessionTurn(session?.id ?? session?.sessionId ?? null, turn.text);
      // v1.10.20 (A 批模块四：代码级降维) —— 交接骨架里的“最近 N 轮”只能说**人说的话**。
      // 现场（2026-12-05）：标记的 tailTurns 里是 git 回显和两段 <system-reminder>，
      // 因为 skill-catalog / catalog / 目录注入这些都以 user 角色进日志。
      // 只收两类：source.kind === 'user' 的 user/message，以及 assistant/message。
      const sourceKind =
        event?.type === 'user/message'
          ? event?.data?.source?.kind
          : event?.type === 'assistant/message'
            ? event?.data?.message?.source?.kind
            : undefined;
      const realUser = turn.role === 'user' && sourceKind === 'user';
      const realAssistant = turn.role === 'assistant';
      if (realUser || realAssistant) this._recordRecentTurn(turn.role, turn.text);
      this._maybeAutoHandoff();
    }
    const raw = this.config?.raw ?? {};
    if (raw.autoCapture !== true) return { skipped: 'auto-capture-off' };
    if ((raw.mode ?? 'salience') === 'off') return { skipped: 'raw-off' };
    const ratio = raw.captureRatio ?? 1;
    if (ratio === 0) return { skipped: 'capture-ratio-0' };
    if (!turn) return { skipped: 'not-a-surface-message' };
    if (turn.contextOnly === true) return { skipped: 'runtime-context-only' };
    // Tool chatter is opt-in, but a FAILED tool call is exactly the detail worth
    // keeping: error results bypass the opt-in (budgets still apply).
    const isError = event?.data?.isError === true || event?.data?.error !== undefined || event?.data?.message?.isError === true;
    if (event?.type === 'tool/result' && raw.captureTools !== true && !isError) return { skipped: 'tool-output-off' };
    if (ratio === 0.5) {
      const turnId = 'turn_' + (event?.seq ?? 'x') + '_' + turn.role;
      const bucket = parseInt(sha256(turnId + ':' + turn.text).slice(0, 8), 16) % 2;
      if (bucket !== 0) return { skipped: 'capture-ratio-sample' };
    }
    try {
      return await this.raw.capture({
        content: turn.text,
        role: turn.role,
        kind: event?.type === 'tool/result' && isError ? 'error' : turn.kind,
        sessionId: session?.id ?? session?.sessionId ?? null,
        turnId: `turn_${event?.seq ?? 'x'}_${turn.role}`,
        at: Number.isFinite(event?.time) ? event.time : undefined,
        salience: 1,
        force: true,
      });
    } catch (error) {
      // A4: a ciphertext blob is a normal, expected refusal — not a capture failure.
      // Returning it as a skip keeps the listener quiet while still leaving a trace in
      // the turn's own result (and never writes the blob anywhere).
      if (error?.code === ErrorCodes.ENCRYPTED_RAW_REJECTED) {
        return { stored: false, skipped: 'encrypted-blob', reason: error?.details?.reason ?? 'ciphertext' };
      }
      throw error;
    }
  }

  /**
   * Online association wake-up: for every tag the query already touches, read the
   * cached graph and take its three strongest neighbours. The neighbours enter the
   * candidate pool with a 0.5 penalty (retrieval applies it), so an associative
   * hit can never outrank a direct one.
   */
  /**
   * v1.6.9 (module 1): the entity vocabulary currently in the index.
   *
   * Read from the canonical tag table, so it follows merges automatically. Bounded
   * by the number of entity tags (a handful in practice); cached per index
   * generation because the write path calls this on every entity-tagged write.
   */
  knownEntityTags() {
    const view = this.indexManager.snapshot();
    const generation = view?.generation ?? null;
    let indexed = this._entityVocab && this._entityVocab.generation === generation ? this._entityVocab.words : null;
    if (!indexed) {
      const words = [];
      for (const tag of Object.keys(view?.tags ?? {})) {
        if (isEntityTag(tag)) words.push(entityWord(tag));
      }
      indexed = [...new Set(words.filter(Boolean))].sort();
      this._entityVocab = { generation, words: indexed };
    }
    // Writes that have not reached the index yet MUST still count: two memories
    // written back-to-back in one turn would otherwise both miss the merge, which is
    // exactly when "红薯" and "烤红薯" get created together.
    const recent = this._recentEntityWords instanceof Set ? [...this._recentEntityWords] : [];
    if (recent.length === 0) return indexed;
    return [...new Set([...indexed, ...recent])].sort();
  }

  /** Normalise the `entity` FIELD through the same dictionary (module 1.2). */
  normaliseEntityField(entity) {
    const raw = String(entity ?? '').trim();
    if (!raw) return entity;
    const word = entityWord(raw);
    if (!word) return entity;
    const canonical = this.entityAliases.resolve(word);
    return canonical && canonical !== word ? canonical : raw;
  }

  /**
   * v1.6.9 (module 2): the O(1) adjacency table for 1-hop recall.
   *
   * Built from the cached graph edges ONCE per graph/index generation — building it
   * per query would be the very O(E) scan this feature exists to avoid. Returns
   * `null` (not an empty Map) when there is no graph yet, so callers can tell
   * "no associations" from "associations not built".
   */
  graphAdjacency() {
    let graph = null;
    try {
      graph = this.graph.read();
    } catch {
      return null;
    }
    if (!graph || !Array.isArray(graph.edges) || graph.edges.length === 0) return null;
    const key = [
      graph.sourceIndexGeneration ?? 'none',
      graph.builtAt ?? 0,
      graph.edges.length,
      this._adjacencyCache?.stamp ?? 0,
    ].join('|');
    if (this._adjacencyCache && this._adjacencyCache.key === key) return this._adjacencyCache.map;
    const map = buildAdjacency(graph.edges);
    this._adjacencyCache = { key, map, stamp: this._adjacencyCache?.stamp ?? 0 };
    return map;
  }

  /** Drop the adjacency table (called after an alias merge changes the graph). */
  invalidateAdjacency() {
    const stamp = (this._adjacencyCache?.stamp ?? 0) + 1;
    this._adjacencyCache = { key: null, map: null, stamp };
  }

  /**
   * v1.6.9 (module 2.2): the epoch window covered by the last `turns` events.
   *
   * Recall scores do not know what a "turn" is, so the translation happens here:
   * the N-th newest event time is the window start, now is the end. Fewer events
   * than N means the whole history is "recent", which is honest for a young store.
   */
  recentWindow(turns = 50, now = this.clock.now()) {
    const view = this.indexManager.snapshot();
    const events = view?.events;
    if (!Array.isArray(events) || events.length === 0) return null;
    const limit = Math.max(1, Math.trunc(Number(turns) || 50));
    const times = events
      .map((event) => Number(event.anchorTime ?? event.eventTime))
      .filter((time) => Number.isFinite(time))
      .sort((left, right) => right - left);
    if (times.length === 0) return null;
    const start = times[Math.min(limit, times.length) - 1];
    if (!Number.isFinite(start)) return null;
    return { start, end: now, turns: Math.min(limit, times.length) };
  }

  /** Panel summary of the alias dictionary + adjacency size (module 1/2 observability). */
  entityAliasStatus() {
    return { ...this.entityAliases.status(), vocabulary: this.knownEntityTags().length };
  }

  associativeStatus() {
    let adjacency = null;
    try {
      adjacency = this.graphAdjacency();
    } catch {
      adjacency = null;
    }
    return adjacencyStatus(adjacency);
  }

  graphAssociations({ tags = [], text = '' } = {}, { limit = GRAPH_ASSOCIATIONS } = {}) {
    const graph = this.graph.read();
    if (!graph || !Array.isArray(graph.edges) || graph.edges.length === 0) return [];
    const seeds = new Set([...tags, ...tokenize(text)]);
    if (seeds.size === 0) return [];
    const byNode = new Map();
    for (const edge of graph.edges) {
      for (const [self, other] of [
        [edge.source, edge.target],
        [edge.target, edge.source],
      ]) {
        if (!seeds.has(self)) continue;
        if (!byNode.has(self)) byNode.set(self, []);
        byNode.get(self).push({ tag: other, weight: edge.weight ?? 0 });
      }
    }
    const picked = [];
    for (const [seed, neighbours] of byNode) {
      neighbours.sort((a, b) => b.weight - a.weight || a.tag.localeCompare(b.tag));
      for (const neighbour of neighbours.slice(0, limit)) {
        picked.push({ tag: neighbour.tag, via: seed, weight: neighbour.weight, penalty: ASSOCIATION_PENALTY });
      }
    }
    return picked;
  }

  // ---- session accounting, auto-rollover and handoff (v1.5.0) --------------
  //
  // "Handoff" is the physical half of the philosophy: a session may end, the
  // persona does not. When the estimated session context reaches
  // context.autoRolloverThreshold x context.nativeTokenLimit, the tail is distilled
  // into ONE L1.5 summary, state/handoff.json is marked active and the prompt state
  // advertises the marker. A NEW session consumes the marker. If auto-rollover is
  // disabled, ContextEngine force-evicts at 95% instead (no summary promised).

  /**
   * Feed the CURRENT session size (absolute tokens, not a delta) into the rollover
   * math. Keyed by session id so two concurrent sessions cannot overwrite each
   * other's accounting; the map is bounded (oldest evicted, never persisted — this
   * is live process state, not a durable fact).
   */
  /**
   * Feed the CURRENT session size (absolute tokens, not a delta) into the rollover
   * math. Keyed by session id so two concurrent sessions cannot overwrite each
   * other's accounting; the map is bounded (oldest evicted, never persisted).
   *
   * v1.5.4 state-machine guarantees (anti-deadlock):
   *   - a NEW session id always establishes its own baseline immediately; the
   *     previous session's handoff can never own or block the next one;
   *   - a marker written for a DIFFERENT session is consumed on transition;
   *   - `_handoffInFlight` is released on every transition, so a hung distillation
   *     (timeout, IO error, pathological payload) cannot lock future sessions.
   */
  observeSessionTokens(sessionId, tokens) {
    this.assertOpen();
    if (!Number.isFinite(tokens) || tokens < 0) {
      throw invalidInput('session tokens must be a finite non-negative number', { got: tokens });
    }
    const key = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : DEFAULT_SESSION_KEY;
    const previousSession = this._currentSessionId;
    const previousTokens = this._sessionTokens.get(key) ?? null;
    if (!this._sessionTokens.has(key) && this._sessionTokens.size >= SESSION_TRACK_LIMIT) {
      const oldest = this._sessionTokens.keys().next().value;
      this._sessionTokens.delete(oldest);
    }
    this._sessionTokens.set(key, Math.round(tokens));
    const isNewSession = previousSession === null || previousSession !== key;
    // Same-key restart: the estimate collapsed after a reset/reload. Without this
    // branch the old ratio would re-trigger a handoff immediately on the new turn.
    const isSameKeyRestart =
      previousTokens !== null && tokens < previousTokens / 2 && previousTokens > this.context.nativeTokenLimit / 2;
    this._currentSessionId = key;
    if (isNewSession) {
      // v1.6.3: the tail belongs to ONE conversation; a new session id must not inherit
      // the previous conversation's last turns (they are replayed by the handoff marker
      // instead, exactly once).
      this._recentTurns = [];
    }
    if (isNewSession || isSameKeyRestart) {
      // CORE ANTI-DEADLOCK: the in-flight guard belongs to the OLD session only.
      this._handoffInFlight = false;
      const marker = this.handoffState();
      if (marker.active && (isSameKeyRestart || marker.sessionId !== key)) {
        this.clearHandoff({ reason: isNewSession ? 'new-session' : 'session-restart', consumedBy: key });
      }
    }
    return this.sessionUsage();
  }

  /**
   * Remember ONE surface turn for the handoff tail (v1.6.3).
   *
   * Bounded and process-local by design: the raw log stays the durable source of
   * truth, and this buffer only exists to hand "what was just said" to the next
   * conversation. Text is normalised and truncated so a pasted file cannot bloat the
   * marker that is written to state/handoff.json.
   */
  _recordRecentTurn(role, text) {
    const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (clean.length === 0) return;
    // v1.9.6: a fold pointer is OUR bookkeeping, not something a person said. Recording
    // it made the handoff marker's `tailTurns` carry lines like "此段包含 1 轮…已折叠"
    // instead of the last things actually said, so the next conversation started with
    // three notices and no context. Caught in the field on 2026-12-01.
    if (clean.startsWith(FOLD_MARKER)) return;
    this._recentTurns.push({
      role: role === 'assistant' ? 'assistant' : 'user',
      text: clean.slice(0, RECENT_TURN_MAX_CHARS),
    });
    if (this._recentTurns.length > RECENT_TURN_LIMIT) {
      this._recentTurns = this._recentTurns.slice(-RECENT_TURN_LIMIT);
    }
  }

  /** The last `count` remembered turns (oldest first) for the handoff marker. */
  recentTurns(count = HANDOFF_TAIL_TURNS) {
    const limit = Math.max(0, Math.min(RECENT_TURN_LIMIT, Number(count) || 0));
    return this._recentTurns.slice(-limit).map((turn) => ({ role: turn.role, text: turn.text }));
  }

  /**
   * v1.10.8 (audit P1-D): remember ONE turn's estimated size for its session.
   *
   * The estimate is ADDITIVE on new text and IDEMPOTENT on a replay: the host re-delivers
   * the same turn after a refresh, a restore or a retry, and adding it again doubled the
   * estimate, pushed the water level up and triggered a handoff that was never warranted.
   */
  observeSessionTurn(sessionId, text) {
    this.assertOpen();
    const key = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : DEFAULT_SESSION_KEY;
    const body = String(text ?? '');
    const estimate = Math.max(1, Math.ceil(body.length / 4));
    const previous = this._sessionTokens.get(key) ?? 0;
    if (!this._lastTurnBySession) this._lastTurnBySession = new Map();
    const signature = `${body.length}|${body.slice(0, 64)}|${body.slice(-64)}`;
    const replay = this._lastTurnBySession.get(key) === signature;
    if (this._lastTurnBySession.size > 64) {
      this._lastTurnBySession.delete(this._lastTurnBySession.keys().next().value);
    }
    this._lastTurnBySession.set(key, signature);
    const tokens = replay ? Math.max(previous, estimate) : previous + estimate;
    return this.observeSessionTokens(key, tokens);
  }

  /** Live session size used by the status bar and the rollover decision. */
  sessionUsage() {
    if (this._currentSessionId === null) return { sessionId: null, tokens: 0 };
    return {
      sessionId: this._currentSessionId,
      tokens: this._sessionTokens.get(this._currentSessionId) ?? 0,
    };
  }

  /**
   * Escape hatch (v1.5.4): force the rollover state machine back to a clean slate.
   * Clears the live session baseline, drops the in-flight guard, consumes any
   * active marker and rewrites state/handoff.json. Durable memories are untouched:
   * this only resets derived session state, so a user who is stuck can recover
   * immediately from the UI/API/admin tool.
   */
  resetSessionState({ reason = 'manual' } = {}) {
    this.assertOpen();
    const before = { sessionId: this._currentSessionId, tokens: this.sessionUsage().tokens, handoff: this.handoffState() };
    this._sessionTokens.clear();
    this._currentSessionId = null;
    this._handoffInFlight = false;
    const marker = this.clearHandoff({ reason, consumedBy: null });
    this._markBriefingDirty();
    return { reset: true, reason, before, marker };
  }

  handoffPath() {
    return path.join(this.paths.state, 'handoff.json');
  }

  /** The durable handoff marker (state/handoff.json). Missing/corrupt = inactive. */
  handoffState() {
    const marker = readJson(this.handoffPath(), null);
    if (!marker || typeof marker !== 'object') {
      return { active: false, at: null, summaryEventId: null, consumedAt: null };
    }
    // Keep provenance even after consumption (consumedBy/consumedAt are how the
    // next boot can tell "handed off" from "never handed off").
    return {
      ...marker,
      active: marker.active === true,
      // v1.9.10 (marker v2): a v1 marker carries none of these. Defaulting here keeps
      // every reader honest — `undefined` would let a caller treat "unknown" as "true".
      nextSessionRequired: marker.nextSessionRequired === true,
      handoffEpoch: typeof marker.handoffEpoch === 'string' ? marker.handoffEpoch : null,
      reason: typeof marker.reason === 'string' ? marker.reason : null,
      visibleNotice: marker.visibleNotice && typeof marker.visibleNotice === 'object' ? marker.visibleNotice : null,
    };
  }

  /**
   * v1.9.11: patch the delivered-notice outcome inside the durable marker.
   *
   * The claim arrives AFTER the marker is written (the driver takes the message at its
   * next step boundary), so "was this ever read?" cannot be answered at write time.
   * Rather than leave a permanently unknown field, the claim patches it in place.
   * Best-effort: a failed patch only costs the panel one stale field.
   */
  updateHandoffVisibleNotice(patch = {}) {
    const marker = this.handoffState();
    if (!marker || marker.active !== true || !marker.visibleNotice) return null;
    const next = { ...marker, visibleNotice: { ...marker.visibleNotice, ...patch } };
    try {
      ensureDir(this.paths.state);
      writeJsonAtomic(this.handoffPath(), next);
      this._markBriefingDirty();
      return next;
    } catch {
      return null;
    }
  }

  /**
   * v1.7.4: keep an ACTIVE marker honest — it must EXPIRE with the pressure that
   * wrote it.
   *
   * Before this, `checkHandoff()` ran only when a request already could not fit, so
   * a marker was written at ≥80% pressure and then never cleared. The prompt kept
   * injecting "[交接标记] 上下文已接近原生窗口上限" every turn no matter how small the
   * conversation became — external compaction (billion-context) can drop the same
   * session from ~900k to ~120k tokens and the plugin had no way to notice. The model
   * trusted the claim and handed off "early" by design.
   *
   * Runs synchronously in the prompt path (state/handoff.json is a small JSON read and
   * nativeState() is pure arithmetic), because it has to be true for THIS turn.
   *
   * @param {{ usage?: { sessionId?: string|null, tokens?: number }|null, threshold?: number|null }} input
   * @returns {{ marker: object, cleared: boolean, relieved: boolean, ratio: number|null, reason: string }}
   */
  maintainHandoffMarker({ usage = null, ratio = null, threshold = null, allowRelieve = true } = {}) {
    const marker = this.handoffState();
    if (!marker || marker.active !== true) {
      return { marker, cleared: false, relieved: false, ratio: null, reason: 'inactive' };
    }
    const limit = Number.isFinite(threshold) ? threshold : this.config?.context?.handoffClearRatio ?? HANDOFF_CLEAR_RATIO;
    // The host's own measurement (`tokenMeter.contextPressure`, threaded through
    // `guardRequest`) is authoritative. The local session counter is only a fallback:
    // nothing in the real host calls observeSessionTokens, so it is usually EMPTY — and
    // an absent ratio must never be mistaken for 0 pressure (that would clear a marker
    // that is still true).
    let projectedRatio = Number.isFinite(ratio) ? ratio : null;
    if (projectedRatio === null) {
      const sessionTokens = Number.isFinite(usage?.tokens) && usage.tokens > 0 ? usage.tokens : this.sessionUsage()?.tokens;
      if (!Number.isFinite(sessionTokens) || sessionTokens <= 0) {
        return { marker, cleared: false, relieved: false, ratio: null, reason: 'no-pressure' };
      }
      try {
        projectedRatio = this.context?.nativeState?.({ sessionTokens })?.projectedRatio ?? null;
      } catch {
        projectedRatio = null;
      }
    }
    if (!Number.isFinite(projectedRatio)) {
      return { marker, cleared: false, relieved: false, ratio: null, reason: 'no-pressure' };
    }
    const decision = relievedDecision({ markerRatio: marker.ratio ?? null, projectedRatio, threshold: limit });
    if (!decision.relieved) {
      return { marker, cleared: false, relieved: false, ratio: projectedRatio, reason: decision.reason };
    }
    // A 批 (2026-12-02): THE MARKER IS NOT CLEARED BY RELIEF ANY MORE.
    //
    // Relief clears itself: folding lowers the ratio, the ratio looks small, the marker
    // is consumed, the conversation grows back to the trigger — and the machine hands
    // over again at the same 60%, forever. The sawtooth is not a threshold bug, it is a
    // LIFETIME bug: once handed over, a conversation stays handed over until a
    // DIFFERENT session (or `/memory resume`) says otherwise.
    if (allowRelieve !== true) {
      return {
        marker,
        cleared: false,
        relieved: false,
        ratio: projectedRatio,
        reason: `${decision.reason}:relief-suppressed`,
        suppressed: true,
      };
    }
    const consumedBy = usage?.sessionId ?? null;
    const sameSession = !marker.sessionId || !consumedBy || marker.sessionId === consumedBy;
    if (sameSession) {
      return {
        marker,
        cleared: false,
        relieved: false,
        ratio: projectedRatio,
        reason: `${decision.reason}:marker-held`,
        held: true,
      };
    }
    let cleared = marker;
    try {
      cleared = this.clearHandoff({
        reason: `session-changed:${decision.reason}`,
        consumedBy: `${consumedBy}:ratio=${projectedRatio}`,
      });
    } catch {
      /* a stale marker is bad, but failing the prompt would be worse */
      return {
        marker,
        cleared: false,
        relieved: false,
        ratio: projectedRatio,
        reason: `${decision.reason}:write-failed`,
      };
    }
    return {
      marker: cleared,
      cleared: true,
      relieved: true,
      ratio: projectedRatio,
      reason: `${decision.reason}:session-changed`,
    };
  }

  /**
   * C batch (2026-12-02): stamp a marker as DELIVERED after its skeleton actually
   * reached a prompt. Works on a consumed marker too — that is the whole point: the
   * field case consumed the marker at 13:18:21 and delivered nothing, and "consumed"
   * alone cannot tell a successful relay from a lost one.
   */
  markHandoffDelivered({ consumedBy = null, reason = 'delivered' } = {}) {
    const current = readJson(this.handoffPath(), null);
    if (!current) return { active: false, delivered: false };
    const now = this.clock.now();
    const next = {
      ...current,
      active: false,
      state: HANDOFF_STATES.DELIVERED,
      consumedAt: current.consumedAt ?? now,
      consumedBy: consumedBy ?? current.consumedBy ?? null,
      reason,
      deliveredAt: now,
    };
    ensureDir(this.paths.state);
    writeJsonAtomic(this.handoffPath(), next);
    this._markBriefingDirty();
    return { ...next, active: false, delivered: true };
  }

  /** Mark a handoff consumed (new session, or an explicit clear). */
  clearHandoff({ reason = 'manual', consumedBy = null, state = HANDOFF_STATES.CONSUMED } = {}) {
    const current = readJson(this.handoffPath(), null);
    if (!current || current.active !== true) return { active: false, cleared: false };
    const now = this.clock.now();
    const next = {
      ...current,
      active: false,
      state,
      consumedAt: now,
      consumedBy,
      reason,
      // C batch: keep WHEN the skeleton landed next to WHO it landed on. "consumed"
      // without a deliveredAt is exactly the state that hid today's lost relay.
      deliveredAt: state === HANDOFF_STATES.DELIVERED ? now : (current.deliveredAt ?? null),
    };
    ensureDir(this.paths.state);
    writeJsonAtomic(this.handoffPath(), next);
    this._markBriefingDirty();
    return { ...next, active: false, cleared: true };
  }

  /**
   * v1.5.6: backfill the working mode into an ACTIVE handoff marker. The marker may
   * predate this feature (or the mode may be learned after the rollover fired);
   * patching is idempotent and only touches state/, never durable memories.
   */
  /**
   * v1.10.21 — patch arbitrary fields on the ACTIVE handoff marker.
   *
   * Used by the logical-relay path (A 批模块五): after the summary lands, the marker's
   * `nextSessionRequired` must be cleared so neither the prompt nor the UI keeps asking
   * for a new conversation. Marker-only, never touches durable memories.
   */
  patchHandoffMarker(fields = {}) {
    const current = readJson(this.handoffPath(), null);
    if (!current || typeof current !== 'object' || current.active !== true) return null;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields) || Object.keys(fields).length === 0) return current;
    const next = { ...current, ...fields };
    ensureDir(this.paths.state);
    writeJsonAtomic(this.handoffPath(), next);
    this._markBriefingDirty();
    return next;
  }

  patchHandoffPreset(preset) {    if (typeof preset !== 'string' || preset.length === 0) return null;
    const current = readJson(this.handoffPath(), null);
    if (!current || current.active !== true) return null;
    if (current.agentPreset === preset) return current;
    const next = { ...current, agentPreset: preset, agentPresetUpdatedAt: this.clock.now() };
    ensureDir(this.paths.state);
    writeJsonAtomic(this.handoffPath(), next);
    this._markBriefingDirty();
    return next;
  }

  /**
   * v1.5.6 local Dream scheduler queue (`state/dream-queue.json`).
   *
   * A peak-hour deferral is durable, so a restart during the peak window does not
   * lose the pending Dream: the next low-valley tick (or boot) can run it.
   */
  dreamQueue() {
    const record = readJson(path.join(this.paths.state, 'dream-queue.json'), null);
    if (!record || typeof record !== 'object') return { pending: false };
    return { pending: record.pending === true, ...record };
  }

  setDreamQueue(record = {}) {
    ensureDir(this.paths.state);
    writeJsonAtomic(path.join(this.paths.state, 'dream-queue.json'), { ...record, updatedAt: this.clock.now() });
    return this.dreamQueue();
  }

  clearDreamQueue(reason = 'completed') {
    return this.setDreamQueue({ pending: false, reason, clearedAt: this.clock.now() });
  }

  /**
   * v1.5.6: the `[Active Task]` source for prompt assembly.
   *
   * Note: `activeTask()` is the checkpoint reader (existing public API); this is a
   * different projection, hence the distinct name.
   */
  promptActiveTask() {
    this.assertOpen();
    const view = this.indexManager?.snapshot?.();
    const rawEvents = view?.events;
    const events = rawEvents instanceof Map ? [...rawEvents.values()] : Array.isArray(rawEvents) ? rawEvents : [];
    const handoff = this.handoffState();
    if (handoff.active && typeof handoff.summaryEventId === 'string') {
      const summary = events.find((event) => event.eventId === handoff.summaryEventId);
      if (summary?.content) return { eventId: summary.eventId, source: 'handoff', text: String(summary.content) };
    }
    const tagOf = (entry) => (typeof entry === 'string' ? entry : entry?.tag);
    const withTask = events.filter((event) => (event.tags ?? []).some((tag) => String(tagOf(tag) ?? '').startsWith('task:')));
    if (withTask.length === 0) return null;
    withTask.sort((a, b) => (b.eventTime ?? 0) - (a.eventTime ?? 0) || String(b.eventId).localeCompare(String(a.eventId)));
    const newest = withTask[0];
    return { eventId: newest.eventId, source: 'task', text: String(newest.content ?? '') };
  }

  /**
   * Evaluate the rollover state and, when due, perform the handoff exactly once.
   *
   * v1.5.4 anti-deadlock contract: this method NEVER rejects and NEVER leaves the
   * caller waiting beyond `timeoutMs`. A stale marker, a distillation error, a
   * timeout or even a marker-write failure degrade into a `failed`/degraded marker
   * (or a non-fatal result) so the host can always start the next session.
   *
   * @returns native state + session + marker (+ `distilled` / `failure`)
   */
  /**
   * v1.9.4: the state machine's decision inputs, in one object.
   *
   * This exists because "handoff never fires" is unobservable from outside: the
   * inputs that gate it (threshold, projected ratio, marker ratio, whether a marker
   * is still active, whether relief already consumed it) live in five different
   * places. `/memory handoff` prints this verbatim.
   */
  handoffDiagnostic({ native = null, usage = null, marker = null, force = false } = {}) {
    const state = native ?? this.context?.nativeState?.({ sessionTokens: this.sessionUsage()?.tokens }) ?? {};
    const active = marker?.active === true;
    const markerRatio = Number.isFinite(marker?.ratio) ? marker.ratio : null;
    const projectedRatio = Number.isFinite(state.projectedRatio) ? state.projectedRatio : null;
    const threshold = Number.isFinite(state.rolloverThreshold) ? state.rolloverThreshold : null;
    const decision = active
      ? rehandoffDecision({
          markerRatio,
          projectedRatio: projectedRatio ?? 0,
          sameSession:
            !marker?.sessionId || !usage?.sessionId || marker.sessionId === usage?.sessionId,
        })
      : null;
    // Single sentence that answers "which gate is holding this shut".
    let blocker = 'none';
    if (force) blocker = 'none (forced)';
    else if (state.rolloverEnabled === false) blocker = 'rollover-disabled';
    else if (!state.rolloverDue) blocker = 'below-threshold';
    else if (active && decision && !decision.rehandoff) blocker = `marker-active:${decision.reason}`;
    return {
      force,
      blocker,
      threshold,
      handoffAtTokens: state.handoffAtTokens ?? null,
      tokens: state.tokens ?? null,
      reservedTokens: state.reservedTokens ?? null,
      projectedTokens: state.projectedTokens ?? null,
      projectedRatio,
      thresholdMet: state.rolloverDue === true,
      rolloverEnabled: state.rolloverEnabled !== false,
      hardExceeded: state.hardExceeded === true,
      marker: {
        active,
        state: marker?.state ?? null,
        degraded: marker?.degraded === true,
        ratio: markerRatio,
        sessionId: marker?.sessionId ?? null,
        summaryEventId: marker?.summaryEventId ?? null,
        consumedBy: active ? null : (marker?.consumedBy ?? null),
        consumedReason: active ? null : (marker?.reason ?? null),
      },
      rehandoff: decision,
      sessionId: usage?.sessionId ?? null,
    };
  }

  async checkHandoff({ now = this.clock.now(), distill = true, timeoutMs = HANDOFF_TIMEOUT_MS, force = false, reason = 'threshold', visibleNotice = null } = {}) {
    this.assertOpen();
    const usage = this.sessionUsage();
    const native = this.context.nativeState({ now, sessionTokens: usage.tokens });
    let marker = this.handoffState();
    // A marker from a PREVIOUS session must not be inherited: consume it before the
    // early returns, or a new session would advertise a handoff forever.
    if (marker.active && marker.sessionId && usage.sessionId && marker.sessionId !== usage.sessionId) {
      this.clearHandoff({ reason: 'stale-marker', consumedBy: usage.sessionId });
      marker = this.handoffState();
    }
    // v1.9.4: every return carries the inputs the state machine actually used, so
    // `/memory handoff` can print WHY nothing happened instead of guesswork.
    const diagnostic = this.handoffDiagnostic({ native, usage, marker, force });
    const base = { ...native, session: usage, handoff: marker, diagnostic, forced: force };
    if (!native.rolloverEnabled) {
      // Rollover off: 95% is the hard ceiling and ContextEngine evicts, no summary.
      const forcedEviction = native.forceEvictionDue ? this.context.enforce({ now }) : null;
      return { ...base, handoff: this.handoffState(), forcedEviction };
    }
    // v1.9.4: an explicit `/memory handoff` outranks the threshold. Without this a
    // developer could only ever observe "not due" and never the actual machine.
    if (!native.rolloverDue && !force) return base;
    // v1.6.3: a marker that is still ACTIVE in the SAME session used to return early
    // forever. With the client-side "open a new conversation" controller removed, the
    // session id no longer changes on handoff — so the first handoff permanently bricked
    // the state machine and every later threshold crossing was silently ignored
    // ("80% never triggered autoHandoff").
    //
    // Now an active marker re-handoffs when the pressure has materially GROWN past the
    // previous handoff's ratio (or we are about to hit the hard limit). The previous
    // marker is consumed first, so the new one describes the current tail, not the tail
    // that was already distilled.
    let rehandoff = null;
    if (marker.active) {
      const sameSession = !marker.sessionId || !usage.sessionId || marker.sessionId === usage.sessionId;
      rehandoff = rehandoffDecision({
        markerRatio: Number.isFinite(marker.ratio) ? marker.ratio : null,
        projectedRatio: Number.isFinite(native.projectedRatio) ? native.projectedRatio : native.ratio,
        sameSession,
      });
      if (!rehandoff.rehandoff && !force) return { ...base, rehandoff };
      this.clearHandoff({ reason: 'rehandoff', consumedBy: usage.sessionId });
      marker = this.handoffState();
    }

    let distilled = null;
    let failure = null;
    if (distill) {
      try {
        distilled = await withTimeout(this._distillHandoffTail({ now, native, usage }), timeoutMs);
        if (!distilled || !distilled.eventId) {
          failure = {
            code: ErrorCodes.HANDOFF_FAILED,
            reason: distilled?.reason ?? distilled?.error ?? 'no-summary',
            message: 'handoff summary was not produced',
          };
        }
      } catch (error) {
        failure = {
          code: error?.code ?? ErrorCodes.HANDOFF_FAILED,
          reason: error?.details?.reason ?? error?.reason ?? 'distill-failed',
          message: error?.message ?? String(error),
        };
      }
    } else {
      failure = { code: ErrorCodes.HANDOFF_FAILED, reason: 'distill-disabled', message: 'handoff marker written without a summary' };
    }

    const next = {
      schema: HANDOFF_SCHEMA,
      active: true,
      state: failure ? HANDOFF_STATES.FAILED : HANDOFF_STATES.ACTIVE,
      degraded: Boolean(failure),
      at: now,
      // v1.9.10 (marker v2) — three facts the next conversation needs:
      //  - `nextSessionRequired`: this handoff SUCCEEDED, so the conversation is
      //    expected to continue in a new session. A FAILED distillation must never
      //    claim that: the summary does not exist, so staying here is correct.
      //  - `handoffEpoch`: session + pressure band. It is the same pair the coordinator
      //    dedupes on, so "did this band already hand off?" has one answer everywhere.
      //  - `visibleNotice`: whether the person was actually told (C3). A silent handoff
      //    is indistinguishable from a hang, which is how 2026-12-01 was misdiagnosed.
      nextSessionRequired: !failure,
      handoffEpoch: `${usage.sessionId ?? 'ctx'}:${Math.round((Number(native.projectedRatio) || 0) * 100)}`,
      reason: String(reason ?? 'threshold').slice(0, 40),
      visibleNotice:
        visibleNotice && typeof visibleNotice === 'object'
          ? {
              // v1.9.11: three INDEPENDENT facts. Conflating them is what made 1.9.10
              // report `channel:'none'` for a call that had actually succeeded.
              sent: visibleNotice.sent === true,
              channel: String(visibleNotice.channel ?? 'none').slice(0, 16),
              injectThrew: visibleNotice.injectThrew === true,
              error: typeof visibleNotice.error === 'string' ? visibleNotice.error.slice(0, 200) : null,
              // null = not observed (yet). The claim arrives at the next step boundary,
              // which is after this marker is written; `updateHandoffVisibleNotice()`
              // patches it when it does.
              claimed: visibleNotice.claimed === true ? true : null,
              claimedAt: Number(visibleNotice.claimedAt) || null,
              // v1.9.11: the inbox message id is the ONLY way to match a later
              // `agent/inbox/claimed` back to this marker.
              messageId: typeof visibleNotice.messageId === 'string' ? visibleNotice.messageId.slice(0, 80) : null,
              at: Number(visibleNotice.at) || now,
            }
          : null,
      // Provenance matters: a context-window fallback is not a session measurement.
      tokenSource: usage.sessionId === null ? 'context-window' : 'session',
      sessionId: usage.sessionId,
      tokens: native.tokens,
      nativeTokenLimit: native.nativeTokenLimit,
      ratio: native.ratio,
      threshold: native.rolloverThreshold,
      summaryEventId: distilled?.eventId ?? null,
      summaryStatus: distilled?.status ?? null,
      summaryError: failure,
      // v1.6.3: carry the last few turns verbatim so the next conversation can pick up
      // "what was actually just said" instead of only the compressed summary.
      tailTurns: this.recentTurns(HANDOFF_TAIL_TURNS),
      // v1.5.6: carry the working mode (Host agent preset) across the handoff so the
      // next conversation starts in the SAME mode instead of the profile default.
      agentPreset: this._handoffPreset(),
      note: failure
        ? '交接摘要生成失败，状态机已优雅降级：新会话可立即开始（记录见 summaryError）。本插件不能保证一个会话永生不死，只能保证人格不死。'
        : '人格交接点：末尾摘要已存为 L1.5，新会话从该摘要继续。本插件不能保证一个会话永生不死，只能保证人格不死。',
    };
    try {
      ensureDir(this.paths.state);
      writeJsonAtomic(this.handoffPath(), next);
      this._markBriefingDirty();
      return { ...base, handoff: next, distilled, failure, rehandoff };
    } catch (error) {
      // Marker write must never reject the caller. Report a degraded result and let
      // the host proceed; the next session still resets its own baseline.
      return {
        ...base,
        handoff: {
          active: false,
          degraded: true,
          error: { code: ErrorCodes.HANDOFF_FAILED, message: `marker write failed: ${error?.message ?? error}` },
        },
        distilled,
        failure: { code: ErrorCodes.HANDOFF_FAILED, reason: 'marker-write-failed', message: String(error?.message ?? error) },
      };
    }
  }

  /**
   * Distil eligible tail content into ONE durable L1.5 summary.
   *
   * ANTI-RECURSION (v1.5.4): handoff summaries and folded summaries are filtered
   * out by TAG and by the `交接摘要` text prefix, so a summary can never contain a
   * previous summary. The output is hard-capped in length; the idempotency key
   * includes the timestamp so distinct handoff epochs never collide.
   */
  async _distillHandoffTail({ now, native, usage }) {
    const eligibleBlocks = this.context.blocks
      .slice(-FOLD_BATCH)
      .filter((block) => block.text && !HANDOFF_TEXT_RE.test(block.text));
    let sourceTexts = eligibleBlocks.map((block) => block.text);
    if (sourceTexts.length === 0) {
      // Fallback: freshest indexed events, skipping any handoff summary (dirty
      // historical data included) so recursion cannot re-enter through the index.
      const events = (this.indexManager.snapshot()?.events ?? [])
        .filter((event) => {
          const tags = (event.tags ?? []).map((tag) => tag.tag ?? tag);
          return !tags.includes(HANDOFF_TAG) && !HANDOFF_TEXT_RE.test(String(event.content ?? ''));
        })
        .slice(0, FOLD_BATCH);
      sourceTexts = events.map((event) => event.content);
    }
    if (sourceTexts.length === 0) return { folded: 0, reason: 'no-eligible-content' };
    // A batch: the skeleton is assembled by CODE, and code must never re-read its own
    // fold pointers — a pointer is bookkeeping, not something a person said.
    sourceTexts = stripFoldPointers(sourceTexts);
    if (sourceTexts.length === 0) return { folded: 0, reason: 'only-fold-pointers' };

    const points = sourceTexts.map((text) => firstSentence(text)).filter(Boolean).slice(-5);
    const names = extractNames(sourceTexts.join('\n'));
    const tasks = extractTasks(sourceTexts.join('\n'));
    // v1.10.26: hard constraints are extracted by REGEX and pinned verbatim. They are the
    // part a compressed conversation loses most expensively — a port, a profile name, a
    // "never force-push" — and the fixture is deliberately model-free.
    const constraints = extractConstraints(sourceTexts);
    const tags = new Set([FOLDED_TAG, 'folded_summary', HANDOFF_TAG]);
    for (const block of eligibleBlocks) if (block.kind && block.kind !== 'recall') tags.add(`kind:${block.kind}`);
    const content = composeHandoffSummary({
      header: `交接摘要（${new Date(now).toISOString().slice(0, 10)}，tokens≈${native.tokens}/${native.nativeTokenLimit}，ratio=${native.ratio}）`,
      constraints,
      points,
      names,
      tasks,
      session: usage.sessionId ?? '(context-window)',
      maxChars: 1200,
    });
    try {
      const result = await this._rememberLocal({
        content,
        tags: [...tags],
        salience: 0.9,
        eventTime: now,
        idempotencyKey: `handoff:${usage.sessionId ?? 'ctx'}:${native.tokens}:${now}`.slice(0, 200),
      });
      return { folded: sourceTexts.length, eventId: result.eventId, status: result.status, points };
    } catch (error) {
      return { folded: 0, error: error?.code ?? String(error), reason: 'remember-failed' };
    }
  }

  /**
   * v1.9.8: wire the host-owned single-flight gate. See `src/handoff/coordinator.js`.
   * Nullable on purpose — an embedder that uses `Memory` on its own keeps the
   * standalone path below.
   */
  setHandoffCoordinator(coordinator) {
    this._handoffCoordinator = coordinator ?? null;
    return this;
  }

  /**
   * Fire-and-forget handoff trigger used by the session/event listener and by tool
   * calls. It never throws into the host's event bus and has an OUTER watchdog as
   * well as checkHandoff's internal one: even if checkHandoff itself hangs, the
   * in-flight flag is released so the next session/turn can proceed.
   *
   * v1.9.8: when the host wired a coordinator, this DELEGATES instead of running its
   * own distillation. `_handoffInFlight` survives only for the standalone path, which
   * is why the source scan allows it exactly here.
   */
  _maybeAutoHandoff() {
    if (this._closed || this._handoffInFlight) return;
    const state = this.context.nativeState({ sessionTokens: this.sessionUsage().tokens });
    if (!state.rolloverDue && !state.forceEvictionDue) return;
    if (this._handoffCoordinator) {
      try {
        const usage = this.sessionUsage();
        this._handoffCoordinator
          .request({
            source: 'auto',
            force: 'none',
            context: {
              sessionId: usage.sessionId ?? null,
              projectedRatio: state.projectedRatio,
              rolloverDue: true,
              hardExceeded: state.hardExceeded === true,
              marker: this.handoffState(),
            },
          })
          .catch(() => {
            /* a failed handoff must never break session capture */
          });
      } catch {
        /* the coordinator is best-effort */
      }
      return;
    }
    this._handoffInFlight = true;
    const watchdog = new Promise((resolve) => {
      const timer = setTimeout(
        () => resolve({ watchdog: true, handoff: { active: true, degraded: true, state: HANDOFF_STATES.FAILED, error: { code: ErrorCodes.HANDOFF_FAILED, message: 'handoff watchdog timeout', reason: 'watchdog' } } }),
        HANDOFF_TIMEOUT_MS + 1000,
      );
      timer.unref?.();
    });
    Promise.race([this.checkHandoff(), watchdog])
      .catch(() => {
        /* the next turn retries; a failed handoff must never break session capture */
      })
      .finally(() => {
        // CORE ANTI-DEADLOCK: this flag may never outlive the attempt.
        this._handoffInFlight = false;
      });
  }

  /**
   * Maintenance repair for the recursion incident (v1.5.4): finds handoff summaries
   * that are (a) self-recursive (>=2 `交接摘要` markers) or (b) beyond the newest
   * `keep` generations, and parks them in the TWO-PHASE delete queue (never a
   * physical purge on the spot). Default is a dry run so a human can inspect first.
   */
  async repairHandoffSummaries({ dryRun = true, keep = 1 } = {}) {
    this.assertOpen();
    const events = (this.indexManager.snapshot()?.events ?? [])
      .filter((event) => (event.tags ?? []).some((tag) => (tag.tag ?? tag) === HANDOFF_TAG))
      .slice()
      .sort((a, b) => b.anchorTime - a.anchorTime || a.eventId.localeCompare(b.eventId));
    const recursive = events.filter((event) => (String(event.content ?? '').match(/交接摘要/g) ?? []).length >= 2);
    const excess = events.slice(Math.max(0, keep));
    const candidates = [...new Set([...recursive, ...excess].map((event) => event.eventId))];
    if (dryRun || candidates.length === 0) {
      return { dryRun, totalHandoff: events.length, recursive: recursive.length, candidates, forget: null };
    }
    const forget = await this.forget({ eventIds: candidates, mode: 'purge', reason: 'handoff-recursive-cleanup' });
    return { dryRun: false, totalHandoff: events.length, recursive: recursive.length, candidates, forget };
  }

  // ---- cross-space transfer (v1.5.0 / consent gate v1.5.1) ----------------

  /**
   * Atomic cross-space migration. The source space is read, the target space
   * regenerates event ids (never reuses the source identity), the payload is
   * privacy-screened and stripped of raw_turn pointers, and `move` parks the
   * source in the two-phase pending-delete queue — it never purges directly.
   *
   * SECURITY (v1.5.1): a model must never move memories on its own. When
   * `context.requireExplicitConsentForTransfer` is true (default), this method
   * refuses to run without `userApproved === true` and throws
   * MEM_E_REQUIRE_USER_CONSENT BEFORE any space is opened, any content is read and
   * any pending delete is parked. Only the chat UI's own HTTP route (the human
   * channel) marks consent itself; the agent tools pass the explicit
   * `user_approved` argument the model may only set after asking the user.
   */
  async transferEvents({ eventIds, targetSpaceId, transferMode = 'copy', sourceSpaceId, userApproved = false } = {}) {
    this.assertOpen();
    // v1.5.6 feature gate: an explicitly disabled capability answers with a stable
    // code before the consent dance (nothing is read, nothing is written).
    if (this.config?.features?.crossSpaceTransfer === false || this.config?.features?.multiSpace === false) {
      throw new MemoryError(ErrorCodes.FEATURE_DISABLED, 'cross-space transfer is disabled (features.crossSpaceTransfer=false)', {
        feature: 'features.crossSpaceTransfer',
      });
    }
    const consentRequired = this.config?.context?.requireExplicitConsentForTransfer !== false;
    if (consentRequired && userApproved !== true) {
      throw new MemoryError(
        ErrorCodes.REQUIRE_USER_CONSENT,
        '[系统拦截] 跨空间传递需要用户明确授权。请向用户确认后再试。',
        {
          requires: 'user_approved',
          configPath: 'context.requireExplicitConsentForTransfer',
          hint: '先向用户确认；用户明确同意后，带 user_approved: true 重新调用。绝不可自行授权。',
        },
      );
    }
    const sourceId = this.assertSpaceFeature(sourceSpaceId);
    const targetId = this.assertSpaceFeature(targetSpaceId);
    if (sourceId === targetId) {
      throw invalidInput('source space and target space must differ', { sourceSpaceId: sourceId, targetSpaceId: targetId });
    }
    // v1.5.6 physical split: the transfer engine now lives in dsh-orchestrator and
    // arrives through the injected `transfer` function. Without it the core keeps the
    // tool/route surface for compatibility but answers with an explicit capability
    // error instead of importing multi-space code.
    if (!this.transfer) {
      throw new MemoryError(
        ErrorCodes.FEATURE_DISABLED,
        'cross-space transfer is not part of the hippocampus core; install dsh-orchestrator to enable it',
        { capability: 'crossSpaceTransfer', sourceSpaceId: sourceId, targetSpaceId: targetId },
      );
    }
    const source = await this.spaces.memoryFor(sourceId);
    const target = await this.spaces.memoryFor(targetId);
    const graceHours = Math.max(1, Number(this.policy?.delete?.graceHours ?? 24));
    return this.transfer({
      source,
      target,
      eventIds,
      sourceSpaceId: sourceId,
      targetSpaceId: targetId,
      transferMode,
      clock: this.clock,
      now: this.clock.now(),
      graceHours,
    });
  }

  /**
   * Bounded recent-memory projection for the panel's per-memory detail list.
   * Read-only, newest first, snippets only — the panel needs an entry point for
   * the human-initiated "分享/转移" button, not another full-content export.
   */
  async recentMemories({ limit = 20, targetSpaceId } = {}) {
    this.assertOpen();
    const spaceId = this.assertSpaceFeature(targetSpaceId);
    const bounded = Math.max(1, Math.min(Math.round(Number(limit) || 20), 200));
    return this.spaces.run(spaceId, (target) => target._recentMemoriesLocal(bounded, spaceId));
  }

  _recentMemoriesLocal(limit, spaceId) {
    const view = this.indexManager.snapshot();
    const candidates = (view?.events ?? [])
      // v1.5.4: internal handoff summaries never appear in the normal memory list.
      .filter((event) => !(event.tags ?? []).some((tag) => (tag.tag ?? tag) === HANDOFF_TAG))
      .slice()
      .sort((a, b) => b.anchorTime - a.anchorTime || a.eventId.localeCompare(b.eventId));
    // v1.10.2 (audit C5): the panel is a READ EXIT like any other. It used to render
    // whatever the index held, so a credential stored as a normal memory was still
    // visible in the sidebar after being withheld from every recall.
    const visible = filterSensitive(candidates);
    const hidden = new Set(visible.list.map((event) => event.eventId));
    const events = candidates
      .filter((event) => hidden.has(event.eventId))
      .slice(0, limit)
      .map((event) => ({
        eventId: event.eventId,
        day: event.day ?? null,
        eventTime: event.eventTime,
        salience: event.salience,
        tags: (event.tags ?? []).map((tag) => tag.tag ?? tag),
        snippet: snippet(event.content, 240),
      }));
    return { spaceId, count: events.length, events, withheld: visible.withheld };
  }

  async maintain({ reason = 'manual' } = {}) {
    this.assertOpen();
    const report = await this.maintenance.run({ reason });
    this._boot = { status: 'ok', logGen: report.logGen, indexGen: report.indexGen };
    // v1.6.5: monthly memos (L2.5) are NOT generated here any more. They used to run
    // from maintenance AND the Dream leg could then distill the very same diaries per
    // tag — two condensations of one material. `executeDream()` now schedules them
    // first and marks what they absorbed as `promoted_to_monthly`.
    // v1.5.6: L2 multi-merge runs offline, after the read model converged. A failure
    // must never fail maintenance (duplicates are cosmetic, the log is the truth).
    try {
      report.l2Merge = await this.l2Merge.run({ now: this.clock.now() });
    } catch (error) {
      report.l2MergeError = error instanceof Error ? error.message : String(error);
    }
    // The graph is part of maintenance, never of the read path: the index is
    // already "log minus tombstones", so this is a projection of a projection.
    try {
      const view = this.indexManager.snapshot();
      this.graph.rebuild(view?.events ?? [], {
        indexGeneration: report.indexGen ?? view?.generation ?? null,
        maxEdges: GRAPH_HARD_CAP,
        topNeighbors: GRAPH_TOP_NEIGHBORS,
      });
      report.graph = this.graph.status({ limit: this.config?.graphMaxEdges ?? null, indexGeneration: report.indexGen ?? null });
    } catch (error) {
      // A graph failure must not fail maintenance (and must never block recall).
      report.graphError = error instanceof Error ? error.message : String(error);
    }
    // Engine fallback for checkpoints: the model forgetting to demote is not a
    // failure mode we rely on — seven days without refresh demotes here.
    try {
      report.activeTask = this.demoteStaleTask();
    } catch (error) {
      report.activeTaskError = error instanceof Error ? error.message : String(error);
    }
    // v1.4.0 offline jobs: raw retention, spaced-repetition due list, and the
    // promotion of expired pending deletes into the 4-phase pipeline.
    // v1.6.1 cold-tier FIRST (prune would otherwise delete the archive candidates):
    // monthly-gated gzip merge of cold, never-recently-read, non-pinned shards.
    try {
      const hotTags = (this.indexManager?.snapshot()?.activeSet?.entries ?? [])
        .slice(0, 32)
        .map((entry) => entry.tag);
      report.rawArchive = await this.raw.archiveCold({ now: this.clock.now(), hotTags });
    } catch (error) {
      report.rawArchiveError = error instanceof Error ? error.message : String(error);
    }
    try {
      report.rawPrune = await this.raw.prune({ now: this.clock.now() });
    } catch (error) {
      report.rawPruneError = error instanceof Error ? error.message : String(error);
    }
    // v1.6.1 sparse side-car indexes: offline-only, never on the capture path.
    try {
      report.rawIndex = await this.raw.ensureIndexes({ limit: 50 });
    } catch (error) {
      report.rawIndexError = error instanceof Error ? error.message : String(error);
    }
    // v1.7.3 (module 2): one-time migration of the OLD tombstone format. Up to 1.7.2 a
    // purge appended `{type:'raw_tombstone'}` lines INTO the day shards; that made the
    // shards stop being "turns in append order" and re-scanning them on every read was
    // the real cost. Move those keys into the overlay, then rewrite the shards clean.
    try {
      const legacy = this.raw._loadTombstones?.();
      if (legacy && legacy.size > 0) {
        const bytesBefore = await this.raw.shardBytes?.();
        report.rawTombstoneMigration = await this.raw.stripLegacyTombstoneLines({ limit: 50 });
        report.rawTombstoneMigration.bytesBefore = bytesBefore ?? null;
        if (report.rawTombstoneMigration.removedLines > 0) {
          this.logger?.info?.(
            `raw tombstones moved to state/raw-tombstones.json: ${report.rawTombstoneMigration.removedLines} legacy lines`,
          );
        }
      } else {
        report.rawTombstoneMigration = { shards: 0, removedLines: 0, skipped: true };
      }
    } catch (error) {
      report.rawTombstoneMigrationError = error instanceof Error ? error.message : String(error);
    }
    try {
      const due = this.pendingDeletes.due(this.clock.now());
      const promoted = [];
      const failed = [];
      // v1.10.1 (audit P0-8): PER ITEM isolation. The loop used to be wrapped in one
      // try/catch, so a single NOT_FOUND (the usual symptom of a duplicate request
      // already purged) aborted every earlier AND later item: the failed entry was
      // never removed, stayed due forever and silently blocked deletions from then on.
      for (const item of due) {
        try {
          const snapshot = await this.logStore.snapshot();
          const hashes = item.eventIds
            .map((id) => sha256(snapshot.records.find((record) => record.event_id === id)?.content ?? ''))
            .filter(Boolean);
          await this.deletePipeline.request({ eventIds: item.eventIds, mode: item.mode, reason: item.reason });
          if (item.mode === 'purge') {
            const turnIds = await this.raw.turnIdsForHashes(hashes);
            await this.raw.tombstone({ hashes, turnIds, at: this.clock.now() });
          }
          this.pendingDeletes.remove(item.id);
          promoted.push({ id: item.id, events: item.eventIds.length });
        } catch (error) {
          // Stays queued: a later pass retries it, and the report names the reason.
          failed.push({
            id: item.id,
            events: item.eventIds.length,
            error: error?.code ?? asMemoryError(error).code,
            message: String(error?.message ?? error).slice(0, 200),
          });
        }
      }
      report.pendingDeletes = { promoted, failed };
      if (promoted.length > 0) {
        // Purge rewrites the log, so the index must be rebuilt before anything
        // else in this maintenance pass reads it.
        report.pendingDeletes.maintenance = this.publicMaintenance(await this.maintenance.run({ reason: 'pending-delete' }));
      }
    } catch (error) {
      report.pendingDeletesError = error instanceof Error ? error.message : String(error);
    }
    try {
      report.reviews = this.reviews.tick({ events: this.indexManager.snapshot()?.events ?? [], now: this.clock.now() });
    } catch (error) {
      report.reviewsError = error instanceof Error ? error.message : String(error);
    }
    // v1.6.3: actually CONSUME the due queue (batched + setImmediate) instead of only
    // reporting it. Kept in its own try so a backlog problem can never fail the pass.
    try {
      report.reviewConsume = await this._consumeDueReviews({ now: this.clock.now() });
    } catch (error) {
      report.reviewConsumeError = error instanceof Error ? error.message : String(error);
    }
    // L1.5 tag tree: a projection of the NOW-converged index (pending deletes may
    // have forced a nested rebuild above). Published to state/tag-tree.json with the
    // ghost metadata and the persisted prune queue, so a failure here is a side
    // effect — it must never fail the maintenance pass or block recall.
    try {
      const view = this.indexManager.snapshot();
      const record = this.tagTree.rebuild({
        events: eventsFromIndex(view?.events ?? []),
        indexGeneration: this.indexManager.generation,
        now: this.clock.now(),
      });
      report.tagTree = {
        ...this.tagTree.status({ indexGeneration: this.indexManager.generation }),
        prune: record.prune,
      };
    } catch (error) {
      report.tagTreeError = error instanceof Error ? error.message : String(error);
    }
    // v1.6.1 semantic-layer evolution: "无损存记忆、有损存过程". Only when the
    // operator opts in (raw.distillPrune) do we clean raw bytes whose day is already
    // covered by an L3 summary — and always through the tombstone path.
    try {
      const events = this.indexManager?.snapshot?.()?.events ?? [];
      const byId = new Map(events.map((event) => [event.eventId, event]));
      const distilledDays = new Set();
      for (const summary of this.semanticStore.list()) {
        for (const eventId of summary.sourceEvents ?? []) {
          const event = byId.get(eventId);
          if (Number.isFinite(event?.eventTime)) distilledDays.add(dayKey(event.eventTime));
        }
      }
      report.rawDistillPrune = await this.raw.pruneDistilled({
        now: this.clock.now(),
        hotWindowDays: this.config?.raw?.hotWindowDays ?? 30,
        distilledDays,
      });
    } catch (error) {
      report.rawDistillPruneError = error instanceof Error ? error.message : String(error);
    }
    // v1.6.1 L3 capacity breaker: keep the semantic layer bounded by importance, not
    // by conversation count. Excess summaries are retired via LRU (append-only retire).
    try {
      report.semanticCapacity = this.semanticStore.enforceCapacity({
        clock: this.clock,
        maxEntries: this.config?.semantic?.maxEntries ?? 100,
        lruOnCap: this.config?.semantic?.lruOnCap !== false,
      });
    } catch (error) {
      report.semanticCapacityError = error instanceof Error ? error.message : String(error);
    }
    this.refreshBriefing();
    return report;
  }

  /**
   * Offline Dream: group same-tag L2 records and distill them into one durable
   * record. The LLM leg is optional and strictly offline — this is the ONLY call
   * site that may reach the network. On any failure the engine degrades to the
   * deterministic local merge and records `MEM_E_DREAM_LLM_FALLBACK`; the returned
   * record always carries `meta.source_event_ids`.
   *
   * v1.6.5: this is the ONE distillation scheduler. Monthly memos (L2.5) used to run
   * from `maintain()` on their own schedule, which meant an event could be condensed
   * into a monthly memo and then distilled AGAIN per tag by Dream in the same night —
   * two network/storage passes over the same material. Ordering now lives here:
   * monthly aggregation FIRST (it only touches COMPLETED months), then tag-level
   * distillation over what is left. `generateMonthlyMemos()` marks every event it
   * absorbed as `promoted_to_monthly`, and Dream's `collectGroups()` skips those.
   *
   * @param {{now?: number, fetchImpl?: Function, logger?: object}} [options]
   */
  async executeDream(options = {}) {
    this.assertOpen();
    const run = { monthly: null, monthlyError: null };
    try {
      run.monthly = await this.generateMonthlyMemos({ now: options.now ?? this.clock.now() });
    } catch (error) {
      // A memo failure must never cancel the tag distillation that follows.
      run.monthlyError = error instanceof Error ? error.message : String(error);
    }
    const report = await this.dream.run(options);
    // v1.10.40（按已敲定的 L3 规则补上 Dream 这条入口）：Dream 的每个合并组作为**一次
    // L2.5 观测**进入趋势隔离层，绝不直接写 L3 —— 是否晋升仍由 tempSemantic.adjudicate
    // 的「到期时窗口内被强化 且 hitCount ≥ 2」决定；不够就随隔离期一起被物理删除。
    // 这样 Dream（离线蒸馏）、burst 检测、显式 is_transient_trend 三条入口最终都汇到
    // 同一套晋升判定，没有第二套规则。
    let trendObservations = 0;
    if (this.tempStore && typeof this.tempStore.observe === 'function') {
      for (const result of report.results ?? []) {
        if (!result || !result.eventId || !result.summary) continue;
        try {
          const observed = await this.tempStore.observe({
            content: String(result.summary),
            sourceEvents: Array.isArray(result.sourceEventIds) ? result.sourceEventIds : [],
            tags: result.tag ? [String(result.tag)] : [],
            occurredAt: options.now ?? this.clock.now(),
            isTransientTrend: true,
            ttlDays: this.config?.temp?.ttlDays,
            now: options.now ?? this.clock.now(),
          });
          if (observed?.action === 'observed' || observed?.action === 'reinforced') trendObservations += 1;
        } catch {
          /* an advisory quarantine write must never fail the Dream run */
        }
      }
    }
    // v1.6.9 (module 1.3): synonym clustering is part of the SAME offline scheduler —
    // one night, one pass, one place to look. A failure here never fails the run.
    let entityAliases = null;
    let entityAliasError = null;
    try {
      entityAliases = await this.dream.learnAliases({
        now: options.now ?? this.clock.now(),
        logger: options.logger,
        fetchImpl: options.fetchImpl ?? null,
      });
      if (entityAliases?.changed === true && entityAliases.added && Object.keys(entityAliases.added).length > 0) {
        // The alias map feeds the index build, so an existing entity node must be
        // allowed to drain into the canonical one on the next fold.
        this.indexManager.markDirty?.();
        this.invalidateAdjacency();
      }
    } catch (error) {
      entityAliasError = error instanceof Error ? error.message : String(error);
    }
    return { ...report, monthly: run.monthly, monthlyError: run.monthlyError, entityAliases, entityAliasError, trendObservations };
  }

  /** Circuit + last-run snapshot for the panel / admin surface. */
  dreamStatus() {
    return this.dream.status();
  }

  /** Panel summary of the cached graph (no nodes, no edges). */
  graphStatus() {
    this.assertOpen();
    return this.graph.status({
      limit: this.config?.graphMaxEdges ?? null,
      indexGeneration: this.indexManager.generation,
    });
  }

  /** Route payload: cached edges sliced to the configured ceiling, nothing else. */
  graphView(limit) {
    this.assertOpen();
    return this.graph.view({ limit: limit ?? this.config?.graphMaxEdges ?? 500 });
  }

  /**
   * Route payload for the graph's history view: the cached ghost metadata only.
   * The full tag hierarchy stays in `state/tag-tree.json`; shipping it per request
   * would put a derived cache on the request path for no benefit.
   */
  tagTreeView(options = {}) {
    this.assertOpen();
    return this.tagTree.view(options);
  }

  /**
   * Multi-space route payloads (UI space selector): the graph/tag-tree of the
   * SELECTED space, never a mix. `default` reads this instance; a named space reads
   * its own child store through the per-space lock, so switching the selector can
   * never leak one space's projection into another's view.
   */
  async graphForSpace({ targetSpaceId, limit } = {}) {
    this.assertOpen();
    const spaceId = this.assertSpaceFeature(targetSpaceId);
    if (spaceId === DEFAULT_SPACE_ID) {
      return { spaceId, graph: this.graphView(limit), tagTree: this.tagTreeView() };
    }
    return this.spaces.run(spaceId, (target) => ({
      spaceId,
      graph: target.graphView(limit),
      tagTree: target.tagTreeView(),
    }));
  }

  /** Ensure a named space exists (creates its store lazily) and list all spaces. */
  async ensureSpace(spaceId) {
    this.assertOpen();
    const id = this.assertSpaceFeature(spaceId);
    await this.spaces.memoryFor(id);
    return { spaceId: id, spaces: this.spaces.status() };
  }

  /**
   * CREATE a named space (the UI's ＋ 新建空间). Unlike `ensureSpace` this is NOT
   * idempotent: an existing space is a conflict. Fail-Fast happens BEFORE any
   * write:
   *   - malformed/reserved id           -> MEM_E_SPACE_INVALID
   *   - `default`                       -> MEM_E_SPACE_INVALID (always exists)
   *   - spaces/<id> already exists      -> MEM_E_SPACE_INVALID (conflict)
   *   - spaces/<id> exists as a FILE    -> MEM_E_SPACE_INVALID (path conflict)
   * so a typo can never create a directory, and dirty data never reaches JSONL.
   */
  async createSpace(spaceId) {
    this.assertOpen();
    const multi = this.spaces?.status?.().multiSpace === true;
    if (this.config?.features?.multiSpace === false || !multi) {
      // Single-space core: creation is not a capability it has at all.
      if (!multi) return validateNewSpaceId(spaceId);
      throw new MemoryError(ErrorCodes.FEATURE_DISABLED, 'multi-space routing is disabled (features.multiSpace=false)', {
        feature: 'features.multiSpace',
      });
    }
    const id = validateRoutedNewSpaceId(spaceId);
    const dir = this.spaces.spaceDir(id);
    let existing = null;
    try {
      existing = fs.statSync(dir);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw new MemoryError(ErrorCodes.SPACE_INVALID, `space path cannot be inspected: ${error.code}`, { spaceId: id });
      }
    }
    if (existing) {
      throw new MemoryError(
        ErrorCodes.SPACE_INVALID,
        existing.isDirectory() ? `space already exists: ${id}` : `space path conflicts with a file: ${id}`,
        { spaceId: id, reason: 'conflict' },
      );
    }
    // Only now create the store. Any IO failure is surfaced as SPACE_INVALID so
    // the UI always gets a 400 with a stable, user-presentable code.
    try {
      await this.spaces.memoryFor(id);
    } catch (error) {
      throw new MemoryError(ErrorCodes.SPACE_INVALID, `failed to create space ${id}: ${error?.code ?? 'IO'}`, {
        spaceId: id,
        reason: 'create-failed',
        cause: error?.code ?? null,
      });
    }
    return { spaceId: id, created: true, spaces: this.spaces.status() };
  }

  /**
   * v1.5.6: DELETE a named space (the UI's missing affordance).
   *
   * Destructive: `confirm:true` is mandatory, `default` is never deletable, and the
   * operation is refused entirely in the strict single-space core. The actual close
   * + directory removal lives in the injected router (dsh-orchestrator), which owns
   * the child handles; this facade only validates the capability boundary.
   */
  async deleteSpace(spaceId, { confirm = false } = {}) {
    this.assertOpen();
    const multi = this.spaces?.status?.().multiSpace === true;
    if (this.config?.features?.multiSpace === false || !multi) {
      throw new MemoryError(
        ErrorCodes.FEATURE_DISABLED,
        'space deletion requires dsh-orchestrator (the core has only the default space)',
        { spaceId: typeof spaceId === 'string' ? spaceId : null, capability: 'multiSpace' },
      );
    }
    const id = this.assertSpaceFeature(spaceId);
    if (id === DEFAULT_SPACE_ID) {
      throw new MemoryError(ErrorCodes.SPACE_INVALID, 'the default space cannot be deleted', {
        spaceId: id,
        reason: 'reserved',
      });
    }
    if (typeof this.spaces.deleteSpace !== 'function') {
      throw new MemoryError(ErrorCodes.FEATURE_DISABLED, 'the injected space adapter does not support deletion', {
        capability: 'multiSpace',
      });
    }
    return this.spaces.deleteSpace(id, { confirm: confirm === true });
  }

  // ---- L2.5 trend quarantine ---------------------------------------------

  /**
   * Folding ("推币机"): blocks evicted from the context window are not thrown
   * away. A light rule folds the most recent batch into ONE `folded_summary`
   * episode and writes it back to L1, tagged `status:folded`, so the transition
   * from context to long-term memory is smooth and observable.
   *
   * v1.5.0 native fidelity (Qwen mode): while the memory volume that would be
   * folded plus the live window stays BELOW `context.nativeTokenLimit`, nothing is
   * folded — verbatim is the point of a native window. Above it, the normal L1.5
   * layered fold runs. The check uses the pre-eviction volume (live blocks + the
   * evicted records' own tokens) because `enforce()` has already shrunk the live
   * window by the time the caller folds its report.
   */
  async foldEvicted(records = []) {
    return this.spaces.run(DEFAULT_SPACE_ID, () => this._foldEvictedLocal(records));
  }

  async _foldEvictedLocal(records = []) {
    this.assertOpen();
    const fresh = (records ?? []).filter((record) => record?.text && !this._foldedIds.has(record.id));
    if (fresh.length === 0) return null;
    const batch = fresh.slice(-FOLD_BATCH);
    const evictedTokens = batch.reduce((sum, record) => sum + (Number(record.tokens) || 0), 0);
    const native = this.context.nativeState({ sessionTokens: this.sessionUsage().tokens });
    if (native.tokens + evictedTokens < native.nativeTokenLimit) {
      return {
        folded: 0,
        mode: 'native',
        reason: 'native-mode',
        nativeTokenLimit: native.nativeTokenLimit,
        tokens: native.tokens + evictedTokens,
        note: 'token volume is below the native window; verbatim blocks are kept, no L1.5 fold',
      };
    }
    for (const record of batch) this._foldedIds.add(record.id);
    const now = this.clock.now();
    const joined = batch.map((record) => record.text).join('\n');
    const names = extractNames(joined);
    const tasks = extractTasks(joined);
    const points = batch
      .map((record) => firstSentence(record.text))
      .filter(Boolean)
      .slice(-3);
    const content = [
      `折叠摘要（${new Date(now).toISOString().slice(0, 10)}，${batch.length} 块）`,
      points.length ? `要点：${points.join('；')}` : '要点：无',
      names.length ? `人名：${names.join('、')}` : null,
      tasks.length ? `任务：${tasks.join('、')}` : null,
    ]
      .filter(Boolean)
      .join('；');
    try {
      const result = await this._rememberLocal({
        content,
        tags: [FOLDED_TAG, 'folded_summary'],
        salience: 0.65,
        eventTime: now,
        idempotencyKey: `fold:${batch.map((record) => record.id).join(',')}`.slice(0, 200),
      });
      return { folded: batch.length, eventId: result.eventId, status: result.status, names, tasks };
    } catch (error) {
      return { folded: 0, error: error?.code ?? String(error) };
    }
  }

  monthlyStatePath() {
    return path.join(this.paths.state, 'months.json');
  }

  /**
   * v1.6.5: ids that a monthly memo already absorbed, i.e. "promoted to monthly".
   *
   * The append-only log never gets rewritten (charter: the log is the truth source),
   * so the flag lives in `state/months.json` under `promoted` and is exposed as a set
   * here. Dream reads it through `collectGroups()` so an event is distilled at most
   * once — monthly aggregation happens first and owns those ids from then on.
   */
  promotedToMonthly() {
    const state = readJson(this.monthlyStatePath(), null);
    const promoted = state && typeof state === 'object' ? state.promoted : null;
    if (!promoted || typeof promoted !== 'object') return new Set();
    return new Set(Object.keys(promoted));
  }

  /**
   * Multi-level time aggregation: once a natural month is over, its diaries are
   * condensed into one monthly memo (tag `status:monthly`). Memos are written as
   * ordinary episodes, so they are durable; retrieval gives them no decay and a
   * boost when the query is about a fuzzy historical period.
   *
   * v1.6.5: every absorbed event id is recorded as `promoted_to_monthly` in
   * `state/months.json`, and `executeDream()` — not `maintain()` — drives this step,
   * so Dream never re-distills what the monthly memo already condensed.
   */
  async generateMonthlyMemos({ now = this.clock.now() } = {}) {
    const view = this.indexManager.snapshot();
    const events = view?.events ?? [];
    const promoted = new Set(this.promotedToMonthly());
    const byMonth = new Map();
    for (const event of events) {
      if (!event.day) continue;
      if (promoted.has(event.eventId)) continue;
      if ((event.tags ?? []).some((tag) => (tag.tag ?? tag) === MONTHLY_TAG)) continue;
      const month = String(event.day).slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(month)) continue;
      if (!byMonth.has(month)) byMonth.set(month, []);
      byMonth.get(month).push(event);
    }
    const state = readJson(this.monthlyStatePath(), null);
    const done = new Set(Array.isArray(state?.months) ? state.months : []);
    // Carry previous promotions forward: a memo written by an older version has no
    // record of what it absorbed, and dropping the map would re-distill its events.
    const promotedMap = state && typeof state.promoted === 'object' && state.promoted !== null ? { ...state.promoted } : {};
    const generated = [];
    const skipped = [];
    for (const [month, list] of [...byMonth].sort(([a], [b]) => a.localeCompare(b))) {
      if (done.has(month)) continue;
      const [year, monthIndex] = month.split('-').map(Number);
      const nextMonth = Date.UTC(year, monthIndex, 1);
      if (now < nextMonth) continue; // the month is still running
      const tagCounts = new Map();
      for (const event of list) for (const tag of event.tags ?? []) tagCounts.set(tag.tag ?? tag, (tagCounts.get(tag.tag ?? tag) ?? 0) + 1);
      const topTags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8).map(([tag]) => tag);
      const highlights = list
        .slice()
        .sort((a, b) => b.salience - a.salience || a.eventId.localeCompare(b.eventId))
        .slice(0, 3)
        .map((event) => snippet(event.content, 60));
      const days = new Set(list.map((event) => event.day)).size;
      const content = `月度记忆 ${month}：${list.length} 条事件 / ${days} 天；主要标签：${topTags.join('、') || '无'}；要点：${highlights.join('；') || '无'}`;
      // v1.5.6 cross-space dedupe: the FIRST space to claim this memo's content hash
      // owns it; a sibling space with the identical workload skips its own copy.
      if (this.dedupe && typeof this.dedupe.claim === 'function') {
        const owner = `monthly:${this.spaceId}`;
        try {
          const claim = this.dedupe.claim({
            contentHash: sha256(content),
            owner,
            spaceId: this.spaceId,
            sourceEventIds: list.map((event) => event.eventId),
          });
          if (!claim.claimed && claim.owner !== owner) {
            done.add(month);
            skipped.push({ month, owner: claim.owner, events: list.length });
            continue;
          }
        } catch (error) {
          this._warn?.(ErrorCodes.DEDUPE_FAILED ?? 'MEM_E_DEDUPE_FAILED', 'dedupe claim failed', {
            month,
            error: error?.message ?? String(error),
          });
        }
      }
      const result = await this.remember({
        content,
        tags: [MONTHLY_TAG, `month:${month}`],
        salience: 0.95,
        eventTime: nextMonth - 1,
        entity: `month:${month}`,
        // Provenance for the read-time cross-space merge: the memo owns these events.
        meta: { source_event_ids: list.map((event) => event.eventId).sort() },
      });
      done.add(month);
      // v1.6.5: the memo now owns these events; Dream must not chew them again.
      for (const event of list) promotedMap[event.eventId] = month;
      generated.push({ month, eventId: result.eventId, status: result.status, events: list.length });
    }
    if (generated.length > 0) {
      ensureDir(this.paths.state);
      writeJsonAtomic(this.monthlyStatePath(), { schema: 1, months: [...done].sort(), promoted: promotedMap, updatedAt: now });
    }
    return {
      generated: generated.length,
      months: generated.map((entry) => entry.month),
      entries: generated,
      skipped: skipped.length,
      skippedEntries: skipped,
      promoted: Object.keys(promotedMap).length,
    };
  }

  async extractTrend({ content, sourceEvents = [], tags = [], occurredAt, ttlDays } = {}) {
    this.assertOpen();
    const result = await this.tempStore.observe({
      content,
      sourceEvents,
      tags,
      occurredAt: occurredAt ?? this.clock.now(),
      ttlDays,
    });
    this._markBriefingDirty();
    return result;
  }

  trends({ status } = {}) {
    this.assertOpen();
    return this.tempStore.list({ status, now: this.clock.now() });
  }

  /**
   * Status for one space. `targetSpaceId` is the UI space selector's routing hook:
   * a named space reports ITS OWN log/index/semantic/tag-tree counts, so the panel
   * and the L1/L2/L3 cards can never show a blended view. `spaceIds` is the root
   * router's id list (a child store does not know its siblings).
   */
  /**
   * v1.11.27 (P13.4): index health — stale / spec-mismatch / truncation / empty.
   * Read-only; never triggers a rebuild.
   */
  /**
   * v1.14.0: procedural-lesson ledger (separate from L3). Independent evidence only;
   * derived L2/Dream records never count again. Written to state/lessons.json.
   */
  lessonLedger() {
    const ledger = buildLessonLedgerFromDir(this.paths.log, { now: this.clock.now() });
    try {
      fs.writeFileSync(path.join(this.paths.state, 'lessons.json'), `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
    } catch {
      /* the ledger is advisory; never block a prompt on a write failure */
    }
    return ledger;
  }

  /** v1.14.3: hard lesson tags for tool gates (same 5-minute cache as the prompt block). */
  hardLessonTags() {
    const now = this.clock.now();
    if (!this._lessonsCache || now - this._lessonsCache.at > 5 * 60_000) {
      try {
        this._lessonsCache = { at: now, ledger: this.lessonLedger() };
      } catch {
        return new Set();
      }
    }
    return new Set((this._lessonsCache.ledger.rules || []).filter((rule) => rule.hard).map((rule) => rule.tag));
  }

  /** Compact hard-rule block injected every prompt (cached 5 minutes). */
  hardLessonsText() {
    const now = this.clock.now();
    if (!this._lessonsCache || now - this._lessonsCache.at > 5 * 60_000) {
      try {
        this._lessonsCache = { at: now, ledger: this.lessonLedger() };
      } catch {
        return '';
      }
    }
    return renderHardLessons(this._lessonsCache.ledger);
  }

  checkIndexHealth() {
    return inspectIndexHealth({
      view: this.indexManager.snapshot(),
      logDir: this.paths.log,
      indexDir: this.paths.index,
      now: this.clock.now(),
    });
  }

  /**
   * v1.13.0: manual ingestion of an existing DSH session into chosen layers.
   * First-run helper: the user clicks layer buttons instead of calling tools.
   */
  async ingestSession({ sessionId, targets = ['tags'], sessionsRoot = null } = {}) {
    this.assertOpen();
    const wanted = Array.isArray(targets) ? targets.filter((target) => INGEST_TARGETS.includes(target)) : [];
    if (wanted.length === 0) {
      throw invalidInput('ingest targets must include at least one of raw|tags|diary|monthly|dream', { targets });
    }
    const loaded = loadSessionTurns(sessionId, { sessionsRoot });
    if (!loaded.turns || loaded.turns.length === 0) {
      return { ok: false, reason: loaded.reason ?? 'no-turns', file: loaded.file, turns: 0 };
    }
    const sid = String(sessionId).replace(/^session-/, '').slice(0, 8);
    let rawWritten = 0;
    let remembered = 0;
    let skippedDuplicates = 0;
    let rawSkipped = 0;
    // v1.17.6: 同一会话反复「收录」会按内容重复写 raw / 标签。按内容哈希去重：
    // - raw：跨天比较已有 raw 内容哈希（原来的 duplicate 只查同一天）；
    // - episode：先与已有 episode 内容比较（兼容旧记录没有 idempotency key），
    //   再给 remember 一个内容寻址的 idempotencyKey 防止并发重复。
    const sha256Hex = (value) => createHash('sha256').update(String(value)).digest('hex');
    const seenEpisodeHashes = new Set();
    try {
      const snap = await this.logStore.snapshot();
      for (const record of snap.records ?? []) {
        if (record.type === 'episode' && typeof record.content === 'string') seenEpisodeHashes.add(sha256Hex(record.content));
      }
    } catch {
      /* best effort: dedupe key still protects exact repeats */
    }
    let rawHashes = null;
    if (wanted.includes('raw')) {
      try { rawHashes = await this.raw.allHashes(); } catch { rawHashes = null; }
    }
    if (wanted.includes('raw')) {
      for (const turn of loaded.turns.slice(0, 3000)) {
        try {
          const rawHash = sha256Hex(turn.text);
          if (rawHashes && rawHashes.has(rawHash)) { rawSkipped += 1; continue; }
          await this.raw.capture({
            content: turn.text,
            role: turn.role,
            kind: 'ingest',
            sessionId,
            turnId: 'ingest_' + turn.seq + '_' + turn.role,
            at: turn.at ?? undefined,
            salience: 1,
            force: true,
          });
          rawWritten += 1;
          if (rawHashes) rawHashes.add(rawHash);
        } catch {
          /* one unreadable turn must not abort the import */
        }
      }
    }
    if (wanted.includes('tags')) {
      for (const turn of loaded.turns.slice(0, 3000)) {
        try {
          const episodeContent = String(turn.text).slice(0, 24000);
          const episodeHash = sha256Hex(canonicaliseString(episodeContent));
          if (seenEpisodeHashes.has(episodeHash)) { skippedDuplicates += 1; continue; }
          await this.remember({
            content: episodeContent,
            // v1.16.1: do NOT tag ingested episodes with bookkeeping tags
            // (ingest:session / session:<id>); they polluted the tag cloud & graph.
            tags: [],
            salience: 0.55,
            eventTime: turn.at ?? this.clock.now(),
            // v1.17.6: content-addressed key — the same turn from a repeated 收录 dedupes.
            idempotencyKey: 'ingest:' + episodeHash.slice(0, 40),
          });
          seenEpisodeHashes.add(episodeHash);
          remembered += 1;
        } catch {
          /* skip a single bad turn */
        }
      }
    }
    let maintenance = null;
    if (wanted.some((target) => target === 'diary' || target === 'monthly' || target === 'dream')) {
      const report = await this.maintain({ reason: 'manual-ingest' });
      maintenance = {
        tagTree: Boolean(report?.tagTree),
        months: report?.months ?? null,
        dream: report?.dream ?? null,
        l2Merge: report?.l2Merge ?? null,
      };
    }
    return { ok: true, file: loaded.file, targets: wanted, turns: loaded.turns.length, rawWritten, remembered, skippedDuplicates, rawSkipped, maintenance };
  }

  /**
   * v1.12.2: manual 7z backup of the cold tier (raw shards + monthly archives).
   * Never deletes the source; requires a user-installed 7-Zip and a `.7z` target path.
   */
  async exportCold7z({ target = null, verify = true, dictionaryMb = 256 } = {}) {
    if (typeof target !== 'string' || !target.trim()) {
      throw invalidInput('export target must be a non-empty path ending with .7z', { target: target ?? null });
    }
    const resolved = path.resolve(target);
    if (!/\.7z$/i.test(resolved)) throw invalidInput('export target must end with .7z', { target: resolved });
    const sevenZipPath = find7z();
    if (!sevenZipPath) {
      return { ok: false, reason: '7z-not-found', hint: 'install 7-Zip or set env sevenZipPath' };
    }
    return exportTo7z({ sources: [this.paths.raw], target: resolved, sevenZipPath, verify, dictionaryMb });
  }

  async status({ targetSpaceId, spaceIds = null } = {}) {
    this.assertOpen();
    const spaceId = this.assertSpaceFeature(targetSpaceId);
    if (spaceId === DEFAULT_SPACE_ID) return this._statusLocal(DEFAULT_SPACE_ID, spaceIds);
    return this.spaces.run(spaceId, (target) => target._statusLocal(spaceId, spaceIds));
  }

  async _statusLocal(spaceId = DEFAULT_SPACE_ID, spaceIds = null) {
    this.assertOpen();
    const now = this.clock.now();
    const log = await this.logStore.status();
    const index = this.indexManager.status();
    const semantic = this.semanticStore.status();
    const temp = this.tempStore.status({ now });
    const context = this.context.snapshot({ now });
    const jobs = this.deletePipeline.jobs();
    const report = this.maintenance.lastReport();
    const generation = {
      logGen: log.gen ?? null,
      indexGen: index.generation ?? null,
      logGeneration: log.gen ? genNumber(log.gen) : 0,
      indexGeneration: index.generation ? genNumber(index.generation) : 0,
    };
    // v1.5.0 session/handoff surface: read-only projection for the status bar.
    const sessionUsage = this.sessionUsage();
    const native = this.context.nativeState({ now, sessionTokens: sessionUsage.tokens });
    const handoff = this.handoffState();
    return {
      dataDir: this.dataDir,
      policyHash: this.policyHash,
      log: { ...log, path: this.paths.log },
      index,
      identity: {
        ...this.ledger.status(),
        tombstones: this.tombstones.size(),
        deadLetters: this.dlq.size(),
      },
      semantic: { ...semantic, path: this.paths.semantic },
      temp,
      context,
      deletes: {
        total: jobs.length,
        pendingConsolidation: jobs.filter((job) => job.status === 'pending-consolidation').length,
        archived: jobs.filter((job) => job.status === 'archived').length,
        queued: jobs.filter((job) => job.status === 'running' || job.status === 'pending-consolidation').length,
      },
      boot: this._boot,
      budget: {
        activeSetCap: this.policy.activeSet.cap,
        activeTags: index.stats?.activeTags ?? 0,
        topKDefault: this.policy.candidates.topK,
        topKMax: this.policy.candidates.maxTopK,
        candidateBudget: (index.stats?.activeTags ?? 0) * this.policy.activeSet.tagBudget,
      },
      maintenance: { ...(report ?? {}), lastSuccessAt: report?.finishedAt ?? null },
      // ---- panel: the UI contract. Field names are part of the API. ----------
      panel: {
        generatedAt: now,
        global: {
          events: log.recordCount ?? 0,
          activeTags: index.stats?.activeTags ?? 0,
          semanticSummaries: semantic.summaries ?? 0,
          tempQuarantined: temp.temp ?? 0,
          // v1.5.6: pinned records (never decay / never archived).
          pinned: index.stats?.pinnedEvents ?? 0,
          // v1.10.43: postings truncation must be VISIBLE. The inverted index silently
          // keeps only the most salient `index.maxPostingsPerTag` pointers per tag; without
          // this counter an operator cannot tell "nothing matched" from "it was dropped
          // from the index" (the live store had 868 dropped pointers and no signal).
          indexTruncated: {
            tags: index.stats?.postingsTruncated ?? 0,
            dropped: index.stats?.postingsDropped ?? 0,
            cap: this.config?.index?.maxPostingsPerTag ?? null,
          },
        },
        tokens: {
          contextTokens: context.tokens ?? 0,
          contextMaxTokens: context.maxTokens ?? 0,
          evictedBlocks: context.evictedBlocks ?? 0,
          // Exact definition: sum of tokens of blocks evicted by the context engine,
          // accumulated at eviction time and persisted in state/context.json.
          cumulativeSavedTokens: context.savedTokens ?? 0,
        },
        storage: {
          dataDir: this.dataDir,
          // The ring includes raw: diskBytes walks the whole dataDir.
          diskBytes: diskUsage(this.dataDir),
          rawBytes: this.raw.stats().bytes,
          budgetMb: this.config?.storageBudgetMb ?? 50,
        },
        maintenance: {
          lastSuccessAt: report?.finishedAt ?? null,
          nextRunAt: this._nextRunAt(now),
          maintenanceCron: this.config?.maintenanceCron ?? null,
          running: this._scheduler?.running ?? false,
          queuedDeletes: jobs.filter((job) => job.status === 'running' || job.status === 'pending-consolidation').length,
        },
        generations: generation,
        // Cached graph summary: counts only, so the panel stays cheap.
        graph: this.graph.status({ limit: this.config?.graphMaxEdges ?? null, indexGeneration: index.generation ?? null }),
        // L1.5 tag-tree summary: node/ghost counts only. The full hierarchy is read
        // from state/tag-tree.json by the graph route, never assembled per request.
        tagTree: this.tagTree.status({ indexGeneration: index.generation ?? null }),
        // v1.4.0 surfaces: raw shards, review queue, pending deletes.
        raw: { ...this.raw.stats(), mode: this.config?.raw?.mode ?? 'salience' },
        reviews: { ...this.reviews.status({ now }), autoConsume: this.config?.review?.autoConsume !== false },
        pendingDeletes: this.pendingDeletes.status(now),
        // v1.5.5: offline Dream circuit + last fallback, visible so a broken LLM is
        // never a silent degradation.
        dream: this.dreamStatus(),
        // v1.6.3: config-load outcome (migration / degraded startup) is part of the
        // status surface, because "started with different values than you wrote" is
        // exactly the kind of thing the 1.6.2 incident showed must never be silent.
        startup: this.config?.startup ?? { strict: true, degraded: false, migrated: false, fromVersion: null },
        configVersion: this.config?.configVersion ?? null,
        configWarnings: Array.isArray(this.config?.warnings) ? this.config.warnings.slice(0, 10) : [],
        // v1.5.6: pre-ingest tagging health (applied anchors / anchorless misses).
        autoTag: { ...this._autoTag },
        // v1.5.6: L2 multi-merge bookkeeping (merged sources / groups).
        l2Merge: this.l2Merge.status(),
        // v1.5.0: the status bar and the space panel read exactly these fields.
        // `mode` is the Qwen native/layered decision (native below nativeTokenLimit);
        // `remainingTokens` is what the UI renders as "剩余 X Tokens 触发交接".
        session: {
          mode: native.mode,
          tokens: native.tokens,
          nativeTokenLimit: native.nativeTokenLimit,
          // v1.6.3: make the denominator auditable — a window that came from the config
          // override instead of the host adapter is exactly what hid the 1M overflow.
          windowSource: native.windowSource ?? null,
          hostWindow: native.hostWindow ?? null,
          projectedTokens: native.projectedTokens ?? null,
          reservedTokens: native.reservedTokens ?? null,
          hardExceeded: native.hardExceeded === true,
          threshold: native.rolloverThreshold,
          ratio: native.ratio,
          remainingTokens: native.remainingTokens,
          rolloverEnabled: native.rolloverEnabled,
          rolloverDue: native.rolloverDue,
          sessionId: sessionUsage.sessionId,
          handoffActive: handoff.active === true,
          handoffAt: handoff.at ?? null,
          handoffSummaryEventId: handoff.summaryEventId ?? null,
          // v1.5.4: a degraded/failed handoff is VISIBLE, never a silent lock.
          handoffState: handoff.state ?? null,
          handoffDegraded: handoff.degraded === true,
          handoffErrorCode: handoff.summaryError?.code ?? handoff.error?.code ?? null,
        },
        spaces: {
          // The SELECTED space is the routing key for every card above: a status
          // read for `alpha` reports alpha's log/index and marks current=alpha.
          current: spaceId,
          ids: Array.isArray(spaceIds) ? spaceIds : this.spaces.status().ids,
          open: this.spaces.status().open,
        },
      },
    };
  }

  /** Scheduler handle for the panel (`running` is a live fact, not a stored one). */
  attachScheduler(scheduler) {
    this._scheduler = scheduler ?? null;
    return this;
  }

  _nextRunAt(now) {
    if (!this.config?.maintenanceCron) return null;
    try {
      return nextRun(parseCron(this.config.maintenanceCron), now);
    } catch {
      return null;
    }
  }

  /**
   * Boot-check evidence. `before` is what the store looked like on open (stale or
   * missing it was rebuilt, and `after` says so); never re-derives anything.
   */
  bootReport() {
    return { before: this._bootBefore ?? null, after: this._boot ?? null };
  }

  /**
   * Compact, model-facing state line used by the prompt context section.
   * Synchronous and IO-free on purpose: prompt assembly must never await disk.
   * Written only when dirty: a write burst invalidates it once, the next prompt /
   * panel poll rebuilds it once, instead of every append rebuilding it.
   */
  briefing() {
    if (!this._briefing || this._briefingDirty) this.refreshBriefing();
    return this._briefing.text;
  }

  /** Invalidate the derived prompt-state line without recomputing it. */
  _markBriefingDirty() {
    this._briefingDirty = true;
  }

  refreshBriefing() {
    this._briefingDirty = false;
    const index = this.indexManager.snapshot();
    const entries = index?.activeSet?.entries ?? [];
    const stats = index?.stats ?? {};
    const jobs = this.deletePipeline.jobs();
    const pendingDeletes = jobs.filter((job) => job.status !== 'done' && job.status !== 'archived').length;
    const top = entries
      .slice()
      .sort((a, b) => b.priority - a.priority || a.tag.localeCompare(b.tag))
      .slice(0, 8)
      .map((entry) => entry.tag);
    const parts = [
      `gen=${index?.generation ?? 'none'}`,
      `events=${stats.events ?? 0}`,
      `activeTags=${entries.length}/${this.policy.activeSet.cap}`,
      `semantic=${this.semanticStore.status().summaries}`,
      `temp=${this.tempStore.countTemp()}`,
    ];
    if (pendingDeletes > 0) parts.push(`pendingDeletes=${pendingDeletes}`);
    if (this.tombstones.size() > 0) parts.push(`tombstones=${this.tombstones.size()}`);
    const text = `Memory ${parts.join(' ')}${top.length ? ` | top: ${top.join(', ')}` : ''}`;
    this._briefing = { text, topTags: top, activeTags: entries.length, generation: index?.generation ?? null };
    return this._briefing;
  }

  semanticSummaries() {
    if (this._semanticCache) return this._semanticCache;
    this._semanticCache = this.semanticStore.list();
    return this._semanticCache;
  }

  // ---- policy & lifecycle ------------------------------------------------

  /**
   * Project a validated config onto this facade AND every open child space.
   * Live values are read through `this.config` on every pass, so an operator edit
   * must not wait for a reload; the context engine's overrides are updated here
   * because it caches them at construction.
   */
  applyLiveConfig(config) {
    this.config = config ?? {};
    const engine = this.context;
    if (engine) {
      engine.maxTokensOverride = this.config.context?.maxTokens ?? null;
      engine.thresholdOverride = this.config.context?.threshold ?? null;
      engine.targetOverride = this.config.context?.target ?? null;
      engine.nativeTokenLimitOverride = this.config.context?.nativeTokenLimit ?? null;
      engine.rolloverThresholdOverride = this.config.context?.autoRolloverThreshold ?? null;
      engine.rolloverEnabledOverride = this.config.context?.autoRolloverEnabled ?? null;
    }
    for (const child of this._childMemories) {
      try {
        child.applyLiveConfig(this.config);
      } catch {
        // A closing/failed child must never block the live config update.
      }
    }
    return this.config;
  }

  setPolicy(overrides) {
    this.policy = resolvePolicy(overrides);
    this.policyHash = hashPolicy(this.policy);
    return this.policyHash;
  }

  aliases() {
    return buildAliasMap(this.policy);
  }

  assertOpen() {
    if (this._closed) throw new MemoryError(ErrorCodes.IO, 'memory is closed');
  }

  normaliseIds(eventIds) {
    const list = Array.isArray(eventIds) ? eventIds : [eventIds];
    const ids = [...new Set(list.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()))];
    if (ids.length === 0) throw new MemoryError(ErrorCodes.INVALID_INPUT, 'eventIds must be a non-empty array');
    return ids;
  }

  publicJob(job) {
    return {
      id: job.id,
      mode: job.mode,
      status: job.status,
      phase: job.phase,
      eventIds: job.eventIds,
      summaryIds: job.summaryIds,
      steps: job.steps,
    };
  }

  publicMaintenance(report) {
    return {
      indexGen: report.indexGen,
      logGen: report.logGen,
      stats: report.stats,
      activeSet: report.activeSet,
      temp: report.temp,
      notes: report.notes,
    };
  }

  /**
   * Sync shutdown: checkpoint the buffers we deliberately keep open on the hot path
   * (log append handle + manifest, identity-ledger hint). Both are recoverable, but
   * flushing here keeps a clean restart cheap and a test's temp dir complete.
   */
  close() {
    if (this._closed) return;
    this._closed = true;
    // Child spaces own their own append handles/timers: close them first, then the
    // default space. Idempotent, and a child failure must not leak the rest.
    for (const child of this._childMemories) {
      try {
        child.close();
      } catch {
        /* best effort */
      }
    }
    this._childMemories.clear();
    // v1.5.6 resource release: the raw store owns a flush timer and a write queue.
    // Close it BEFORE the log so the last turns are persisted synchronously.
    try {
      this.raw.close();
    } catch {
      /* best effort */
    }
    try {
      this.logStore.close();
    } catch {
      /* already closed */
    }
    try {
      this.ledger.persist();
    } catch {
      /* the log remains the truth source */
    }
    // Drop the caches a closed instance no longer needs: the scheduler reference and
    // the index views. Nothing may read this instance after close (assertOpen).
    this._scheduler = null;
    this._oversizedHintTags?.clear?.();
    try {
      this.indexManager.release?.();
    } catch {
      /* best effort */
    }
  }
}
