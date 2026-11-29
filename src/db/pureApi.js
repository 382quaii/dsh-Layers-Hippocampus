/**
 * Pure, path-addressed storage surface for the hippocampus.
 *
 * This is the "dumb database" layer: every function is addressed by ONE absolute
 * physical directory plus opaque ids. There is deliberately no notion of spaces,
 * projects, sessions routing, configuration singletons or sibling plugins here —
 * two different `dataDir`s are fully isolated by construction.
 *
 * Write path: `write_event()` appends one record to `<dataDir>/log` (the same
 * segmented, generation-addressed log the rest of the package reads), then
 * flushes and closes its own handle. Read path: `recall()` re-scans that one
 * directory and returns a simple ranked slice. It is NOT the semantic ranking
 * engine; it exists so a caller that only knows a path can store and fetch.
 *
 * Records are built with the same identity helpers as the engine
 * (`contentHashOf` / `eventIdFor`), so a record written here remains parseable
 * by `src/log/records.js#parseRecord` and therefore by `LogStore#snapshot`.
 */

import fs from 'node:fs';
import path from 'node:path';

import { invalidInput } from '../errors.js';
import { LogStore } from '../log/logStore.js';
import { RECORD_TYPES, buildEpisode } from '../log/records.js';
import { contentHashOf, eventIdFor, normaliseEventTime } from '../identity.js';
import { clamp01, readJson, readText, round } from '../util.js';

/** Reject anything that is not an absolute physical directory string. */
function assertDataDir(dataDir) {
  if (typeof dataDir !== 'string' || !dataDir.trim() || !path.isAbsolute(dataDir)) {
    throw invalidInput('dataDir must be an absolute path string', { dataDir });
  }
  return path.resolve(dataDir);
}

function logRoot(dataDir) {
  return path.join(dataDir, 'log');
}

/**
 * Read every record under one directory's append log.
 *
 * The pure layer must stay readable even when a single line is damaged, so a
 * malformed line is skipped instead of aborting the whole scan (unlike the
 * engine's strict `parseRecord`, which owns integrity checking).
 *
 * @param {string} dataDir absolute physical directory
 * @returns {object[]} parsed records in log order
 */
function readRawRecords(dataDir) {
  const root = logRoot(dataDir);
  const current = readText(path.join(root, 'CURRENT'));
  if (!current || !current.trim()) return [];
  const gen = current.trim();
  if (!/^gen-\d{6}$/.test(gen)) return [];
  const dir = path.join(root, gen);
  const manifest = readJson(path.join(dir, 'manifest.json'), null);
  let segmentNames = null;
  if (manifest && Array.isArray(manifest.segments)) {
    segmentNames = manifest.segments.map((segment) => segment && segment.name).filter(Boolean);
  } else {
    try {
      segmentNames = fs
        .readdirSync(dir)
        .filter((name) => name.endsWith('.jsonl'))
        .sort();
    } catch {
      return [];
    }
  }
  const records = [];
  for (const name of segmentNames) {
    const text = readText(path.join(dir, name));
    if (!text) continue;
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      try {
        const value = JSON.parse(line);
        if (value && typeof value === 'object') records.push(value);
      } catch {
        /* skip one corrupt line; the rest of the directory stays readable */
      }
    }
  }
  return records;
}

/** Targets cancelled by a later `restore` are NOT deleted; ordering matters. */
function collectDeleted(records) {
  const deleted = new Set();
  for (const record of records) {
    if (record.type === RECORD_TYPES.FORGET && typeof record.target === 'string') deleted.add(record.target);
    else if (record.type === RECORD_TYPES.RESTORE && typeof record.target === 'string') deleted.delete(record.target);
  }
  return deleted;
}

/**
 * Occurrence indices disambiguate identical content at the same instant. The
 * pure layer has no dedupe index, so it derives the next index from the log.
 */
function selectOccurrenceIndex(records, contentHash, eventTime) {
  let max = -1;
  for (const record of records) {
    if (record.content_hash !== contentHash || record.event_time !== eventTime) continue;
    if (Number.isInteger(record.occurrence_index) && record.occurrence_index > max) max = record.occurrence_index;
  }
  return max + 1;
}

/** Case-insensitive comparison form for tags; underscores are preserved. */
function canonicalTag(value) {
  return String(value).trim().toLowerCase().replace(/\s+/g, '-');
}

function textScoreOf(content, text) {
  if (!text) return 0;
  const haystack = content.toLowerCase();
  if (haystack.includes(text)) return 1;
  const needles = text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (needles.length === 0) return 0;
  const tokens = new Set(haystack.split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  let overlap = 0;
  for (const needle of needles) if (tokens.has(needle)) overlap += 1;
  return overlap / needles.length;
}

function matchOf({ content, tags, salience, text, queryTags }) {
  const textScore = textScoreOf(content, text);
  let tagScore = 0;
  if (queryTags.length > 0) {
    const present = new Set(tags.map(canonicalTag));
    let matched = 0;
    for (const tag of queryTags) if (present.has(tag)) matched += 1;
    tagScore = matched / queryTags.length;
  }
  return { textScore, tagScore, score: round(0.6 * textScore + 0.25 * tagScore + 0.15 * clamp01(salience), 6) };
}

/**
 * Append one event to the append-only log of exactly `dataDir`.
 *
 * @param {string} dataDir absolute physical directory
 * @param {object} payload
 * @param {string} payload.content non-empty memory text
 * @param {Array<string|{tag: string, strength?: number}>} [payload.tags]
 * @param {number} [payload.salience] 0..1, default 0.5
 * @param {string|null} [payload.sessionId] stored at top level and in `meta.sessionId`
 * @param {string} [payload.kind] free-form record kind, default 'note'
 * @param {number|string|null} [payload.eventTime] epoch ms / ISO; default now
 * @param {object|null} [payload.meta] caller metadata
 * @returns {Promise<{ok: true, eventId: string, dataDir: string, eventTime: number}>}
 */
export async function write_event(dataDir, payload = {}) {
  const dir = assertDataDir(dataDir);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw invalidInput('payload must be an object');
  }
  const content = payload.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw invalidInput('content must be a non-empty string');
  }
  const tags = payload.tags === undefined || payload.tags === null ? [] : payload.tags;
  if (!Array.isArray(tags)) throw invalidInput('tags must be an array');
  const salience = payload.salience === undefined ? 0.5 : Number(payload.salience);
  if (!Number.isFinite(salience) || salience < 0 || salience > 1) {
    throw invalidInput('salience must be within [0,1]', { salience: payload.salience });
  }
  const sessionId = payload.sessionId === undefined || payload.sessionId === null ? null : payload.sessionId;
  if (sessionId !== null && (typeof sessionId !== 'string' || !sessionId.trim())) {
    throw invalidInput('sessionId must be a non-empty string or null', { sessionId });
  }
  const kind = payload.kind === undefined ? 'note' : payload.kind;
  if (typeof kind !== 'string' || !kind.trim()) {
    throw invalidInput('kind must be a non-empty string', { kind });
  }
  const meta = payload.meta === undefined || payload.meta === null ? null : payload.meta;
  if (meta !== null && (typeof meta !== 'object' || Array.isArray(meta))) {
    throw invalidInput('meta must be an object or null');
  }

  const now = Date.now();
  const hasExplicitTime = payload.eventTime !== undefined && payload.eventTime !== null;
  let eventTime;
  if (hasExplicitTime) {
    eventTime = normaliseEventTime(payload.eventTime);
    if (eventTime === null) {
      throw invalidInput('eventTime must resolve to epoch milliseconds', { eventTime: payload.eventTime });
    }
  } else {
    eventTime = now;
  }

  // A session id is cheap to read at top level, so it goes in both places: the
  // top-level field for scans and `meta.sessionId` so older readers still see it.
  const storedMeta = { ...(meta ?? {}), ...(sessionId === null ? {} : { sessionId }) };
  const payloadForHash = {
    content,
    tags,
    salience,
    ...(Object.keys(storedMeta).length > 0 ? { meta: storedMeta } : {}),
  };
  const contentHash = contentHashOf(payloadForHash);

  const existing = readRawRecords(dir);
  const occurrenceIndex = selectOccurrenceIndex(existing, contentHash, eventTime);
  const record = buildEpisode({
    payload: payloadForHash,
    eventTime,
    timeSource: hasExplicitTime ? 'caller' : 'ingest',
    contentHash,
    occurrenceIndex,
    logTime: now,
  });
  record.kind = kind;
  if (sessionId !== null) record.sessionId = sessionId;

  // One short-lived store per write: the pure layer never shares open handles
  // with the engine, so it cannot leak fds or keep another writer's lock.
  const store = new LogStore({ root: logRoot(dir) });
  try {
    await store.append([record]);
    store.flushSync();
  } finally {
    store.close();
  }
  return { ok: true, eventId: record.event_id, dataDir: dir, eventTime };
}

/**
 * Read a simple ranked slice from exactly one directory.
 *
 * `filter.sessionId` is the load-bearing domain rule: a non-empty string keeps
 * ONLY events written with that exact session id; omitted/null returns every
 * event under `dataDir`. A supplied `query.text` or `query.tags` narrows the
 * result set (each must match at least once) and also contributes to the
 * rank score, together with salience and recency.
 *
 * @param {string} dataDir absolute physical directory
 * @param {{text?: string, tags?: string[], topK?: number}} [query]
 * @param {{sessionId?: string, since?: number, until?: number, kinds?: string[]}} [filter]
 * @returns {{ok: true, dataDir: string, hits: object[], total: number, scanned: number}}
 */
export function recall(dataDir, query = {}, filter = {}) {
  const dir = assertDataDir(dataDir);
  const q = query && typeof query === 'object' ? query : {};
  const f = filter && typeof filter === 'object' ? filter : {};

  const text = typeof q.text === 'string' ? q.text.trim().toLowerCase() : '';
  const queryTags = (Array.isArray(q.tags) ? q.tags : []).map(canonicalTag).filter(Boolean);
  const topK = Number.isInteger(q.topK) && q.topK > 0 ? q.topK : 20;

  const sessionId = typeof f.sessionId === 'string' && f.sessionId.trim() ? f.sessionId : null;
  const since = Number.isFinite(Number(f.since)) ? Number(f.since) : null;
  const until = Number.isFinite(Number(f.until)) ? Number(f.until) : null;
  const kinds =
    Array.isArray(f.kinds) && f.kinds.length > 0
      ? new Set(f.kinds.filter((kind) => typeof kind === 'string'))
      : null;

  const records = readRawRecords(dir);
  const deleted = collectDeleted(records);
  const matches = [];
  for (const record of records) {
    if (record.type !== RECORD_TYPES.EPISODE) continue;
    if (typeof record.event_id !== 'string' || deleted.has(record.event_id)) continue;
    const recordSession =
      typeof record.sessionId === 'string'
        ? record.sessionId
        : typeof record.meta?.sessionId === 'string'
          ? record.meta.sessionId
          : null;
    if (sessionId !== null && recordSession !== sessionId) continue;
    const eventTime = Number.isFinite(record.event_time) ? record.event_time : 0;
    if (since !== null && eventTime < since) continue;
    if (until !== null && eventTime > until) continue;
    const kind = typeof record.kind === 'string' ? record.kind : 'note';
    if (kinds !== null && !kinds.has(kind)) continue;
    matches.push({ record, eventTime, sessionId: recordSession });
  }

  const hits = [];
  for (const { record, eventTime, sessionId: recordSession } of matches) {
    const content = typeof record.content === 'string' ? record.content : '';
    const tags = (Array.isArray(record.tags) ? record.tags : [])
      .map((tag) => (typeof tag === 'string' ? tag : tag && tag.tag))
      .filter((tag) => typeof tag === 'string' && tag.length > 0);
    const salience = clamp01(Number(record.salience) || 0);
    const match = matchOf({ content, tags, salience, text, queryTags });
    // A supplied text or tag query is a filter, not just a nudge: a caller that
    // asks for "alpha" wants the alpha events, not the whole mailbox reordered.
    if (text && match.textScore === 0) continue;
    if (queryTags.length > 0 && match.tagScore === 0) continue;
    hits.push({
      eventId: record.event_id,
      content,
      tags,
      sessionId: recordSession,
      eventTime,
      score: match.score,
    });
  }
  hits.sort((a, b) => b.score - a.score || b.eventTime - a.eventTime || (a.eventId < b.eventId ? -1 : 1));
  return { ok: true, dataDir: dir, hits: hits.slice(0, topK), total: hits.length, scanned: records.length };
}
