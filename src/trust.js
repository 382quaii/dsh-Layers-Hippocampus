/**
 * v1.18.0 — trust sidecar for the memory proposal (2026-12-23); v1.19.0 adds conflict + dead-end.
 *
 * Raw stays untouched. This sidecar annotates *episode* eventIds with:
 *   - provenance: where the claim came from (caller declared; default unverified)
 *   - source: source_locator (URL/session/file), used for cascade
 *   - anchors: small content anchors the caller can supply
 *   - status: active | needs_recheck | superseded | quarantined
 *   - supersededBy / note / verified / recordedAt / updatedAt
 *   - subject + contentHash -> conflict detection (same subject, different content)
 *   - deadEnd + attempts -> a failed path worth remembering (avoid retrying)
 *
 * Retrieval honours the sidecar: superseded/quarantined hits are NOT injected as
 * facts (still in the store and reachable via deep_raw / audit). needs_recheck /
 * conflict hits remain visible but carry their flags.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const TRUST_PROVENANCE = Object.freeze([
  'user_explicit',
  'user_confirmed',
  'tool_observation',
  'tool_result',
  'model_summary',
  'inference',
  'asr',
  'ocr',
  'assistant_guess',
  'unverified',
]);

export function normaliseProvenance(value) {
  const v = String(value ?? '').trim().toLowerCase();
  return TRUST_PROVENANCE.includes(v) ? v : null;
}

/**
 * v1.18.4 (P0-2) — evidence tiers are no longer just labels.
 * user words / user-confirmed and tool observations outrank derived summaries;
 * ASR/OCR/guesses are draft-level and unverified defaults sit in between.
 */
export const EVIDENCE_WEIGHT = Object.freeze({
  user_explicit: 1,
  user_confirmed: 1,
  tool_observation: 0.95,
  tool_result: 0.95,
  model_summary: 0.7,
  inference: 0.65,
  asr: 0.55,
  ocr: 0.55,
  assistant_guess: 0.4,
  unverified: 0.75,
});

export function evidenceWeight(provenance) {
  const p = normaliseProvenance(provenance) ?? 'unverified';
  return EVIDENCE_WEIGHT[p] ?? 0.75;
}

export function evidenceTier(weight) {
  if (weight >= 0.9) return 'high';
  if (weight >= 0.65) return 'medium';
  return 'low';
}

/** v1.18.5 (P0-5) — how long a declared verification is trusted before it reads as stale. */
/** Draft-level provenance defaults to session scope (P1-7): a session discovery is not a global fact. */
export const SESSION_DEFAULT_PROVENANCE = Object.freeze(['asr', 'ocr', 'assistant_guess', 'inference']);
export const VERIFIED_FRESH_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export function freshnessOf(lastConfirmedAt, now) {
  if (!Number.isFinite(Number(lastConfirmedAt))) return 'unconfirmed';
  return now - Number(lastConfirmedAt) <= VERIFIED_FRESH_DAYS * DAY_MS ? 'fresh' : 'stale';
}

/**
 * P0-1 cheap content ↔ anchor consistency signal (no model call).
 * Caller supplies anchors from metadata/title/source. A normalised anchor is a hit
 * if the content contains it, or (for longer anchors) at least 40% of its
 * character bigrams appear in the content. Result:
 *   mismatch  -> no anchor evidence at all: the content does not look like the entity
 *   weak      -> some overlap but below half: needs_recheck (not silent quarantine)
 *   consistent-> at least half the usable anchors hit
 */
export function checkAnchorConsistency(content, anchors) {
  const norm = (s) => String(s ?? '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
  const body = norm(content);
  const usable = (Array.isArray(anchors) ? anchors : []).map(norm).filter((a) => a.length >= 2);
  if (!body || usable.length === 0) return { state: 'unchecked', score: null, matched: 0, total: 0 };

  const hits = (anchor) => {
    if (body.includes(anchor)) return true;
    if (anchor.length < 4) return false;
    const grams = new Set();
    for (let i = 0; i < anchor.length - 1; i += 1) grams.add(anchor.slice(i, i + 2));
    if (grams.size === 0) return false;
    let seen = 0;
    for (const g of grams) if (body.includes(g)) seen += 1;
    return seen / grams.size >= 0.4;
  };
  const matched = usable.filter(hits).length;
  const score = Math.round((matched / usable.length) * 100) / 100;
  const state = score >= 0.5 ? 'consistent' : score > 0 ? 'weak' : 'mismatch';
  return { state, score, matched, total: usable.length };
}

/** Short content fingerprint used only for same-subject conflict detection. */
export function contentFingerprint(content) {
  return createHash('sha256').update(String(content ?? ''), 'utf8').digest('hex').slice(0, 24);
}

function cleanAttempts(attempts) {
  if (!Array.isArray(attempts)) return null;
  const out = attempts
    .filter((item) => item && typeof item === 'object')
    .slice(0, 8)
    .map((item) => ({
      what: String(item.what ?? '').slice(0, 160),
      result: item.result == null ? null : String(item.result).slice(0, 240),
      error: item.error == null ? null : String(item.error).slice(0, 240),
      at: Number.isFinite(Number(item.at)) ? Number(item.at) : null,
      evidence: item.evidence == null ? null : String(item.evidence).slice(0, 240),
    }));
  return out.length > 0 ? out : null;
}

export class TrustLedger {
  constructor({ file = null, clock = () => Date.now() } = {}) {
    this.file = file;
    this.clock = typeof clock === 'function' ? clock : () => Number(clock) || Date.now();
    this._cache = null;
  }

  load() {
    if (this._cache) return this._cache;
    let data = null;
    if (this.file) {
      try { data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { data = null; }
    }
    if (!data || typeof data !== 'object' || !data.entries || typeof data.entries !== 'object') {
      data = { version: 1, entries: {} };
    }
    this._cache = data;
    return data;
  }

  save() {
    if (!this.file || !this._cache) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this._cache, null, 2), 'utf8');
    } catch { /* a failed sidecar write must never break remember */ }
  }

  get(eventId) {
    const id = String(eventId ?? '');
    if (!id) return null;
    const entry = this.load().entries[id];
    return entry && typeof entry === 'object' ? entry : null;
  }

  entries() {
    return this.load().entries;
  }

  /** Record (or update) provenance for a freshly appended episode. Returns the entry or null. */
  record(eventId, { provenance, source, anchors, verified, subject, contentHash, deadEnd, attempts, derivedFrom, content, scope, scopeRef, ttlDays, claimKind } = {}) {
    const id = String(eventId ?? '');
    if (!id) return null;
    const prov = normaliseProvenance(provenance) ?? 'unverified';
    const had = this.get(id);
    const now = this.clock();
    const entry = {
      provenance: prov,
      source: typeof source === 'string' && source.trim() ? source.trim() : (had?.source ?? null),
      anchors: Array.isArray(anchors) ? anchors.filter((a) => typeof a === 'string' && a.trim()).slice(0, 8) : (had?.anchors ?? []),
      verified: verified === true ? true : (had?.verified === true),
      status: had?.status ?? 'active',
      recordedAt: had?.recordedAt ?? now,
      updatedAt: now,
    };
    // v1.18.4: last time someone actually verified it (verified=true declaration).
    const claim = ['fact', 'statement', 'hypothesis', 'fiction'].includes(String(claimKind || '').toLowerCase())
      ? String(claimKind).toLowerCase()
      : (had?.claimKind ?? null);
    if (claim) entry.claimKind = claim;
    if (verified === true) entry.lastConfirmedAt = now;
    else if (had?.lastConfirmedAt) entry.lastConfirmedAt = had.lastConfirmedAt;
    if (had?.supersededBy) entry.supersededBy = had.supersededBy;
    if (had?.note) entry.note = had.note;
    if (had?.conflict) entry.conflict = had.conflict;
    if (had?.conflictWith) entry.conflictWith = had.conflictWith;

    // v1.18.7 (P1-7): scope. Explicit global wins; session/task → session; draft provenance
    // (ASR/OCR/guess/inference) defaults to the calling session — never silently global.
    let scopeVal = had?.scope ?? 'global';
    if (scope === 'session' || scope === 'task') scopeVal = 'session';
    else if (scope === 'global') scopeVal = 'global';
    else if (!had && !scope && SESSION_DEFAULT_PROVENANCE.includes(prov) && scopeRef) scopeVal = 'session';
    entry.scope = scopeVal;
    const ref = typeof scopeRef === 'string' && scopeRef.trim() ? scopeRef.trim().slice(0, 200) : (had?.scopeRef ?? null);
    if (ref) entry.scopeRef = ref;
    if (entry.scope === 'session' && !entry.scopeRef) entry.scope = 'global'; // no session known → cannot fence
    // optional TTL in days (expired entries are not injected as facts anymore)
    const ttl = Number(ttlDays);
    if (Number.isFinite(ttl) && ttl > 0) entry.expiresAt = now + ttl * DAY_MS;
    else if (had?.expiresAt) entry.expiresAt = had.expiresAt;

    if (typeof subject === 'string' && subject.trim()) entry.subject = subject.trim().slice(0, 160);
    else if (had?.subject) entry.subject = had.subject;
    if (typeof contentHash === 'string' && contentHash) entry.contentHash = contentHash;
    else if (had?.contentHash) entry.contentHash = had.contentHash;

    if (deadEnd === true || had?.deadEnd === true) entry.deadEnd = true;
    const cleanedAttempts = cleanAttempts(attempts);
    if (cleanedAttempts) entry.attempts = cleanedAttempts;

    // v1.18.2: explicit derivation edges (what this memory was built from).
    const rawParents = Array.isArray(derivedFrom) ? derivedFrom : derivedFrom ? [derivedFrom] : [];
    const parents = [...new Set(rawParents.map((p) => String(p ?? '').trim()).filter((p) => p && p !== id))].slice(0, 12);
    if (parents.length > 0) entry.derivedFrom = [...new Set([...(had?.derivedFrom ?? []), ...parents])].slice(0, 12);
    else if (had?.derivedFrom) entry.derivedFrom = had.derivedFrom;

    this.load().entries[id] = entry;
    if (entry.subject && entry.contentHash) this._flagSubjectConflicts(id);
    // v1.18.3 (P0-1): content ↔ anchors consistency — only when anchors were supplied.
    if (typeof content === 'string' && entry.anchors.length > 0 && !entry.anchorCheck) {
      const check = checkAnchorConsistency(content, entry.anchors);
      entry.anchorCheck = check;
      if (check.state === 'mismatch') {
        entry.status = 'quarantined';
        entry.note = entry.note ?? 'anchor-mismatch';
      } else if (check.state === 'weak' && entry.status === 'active') {
        entry.status = 'needs_recheck';
        entry.note = entry.note ?? 'anchor-weak';
      }
    }
    this.save();
    return this.get(id);
  }

  /** Same subject (claim key) + different content → both marked conflict + needs_recheck. */
  _flagSubjectConflicts(id) {
    const entries = this.load().entries;
    const me = entries[id];
    if (!me || !me.subject || !me.contentHash) return;
    if (me.status === 'superseded' || me.status === 'quarantined') return;
    const peers = [];
    for (const [otherId, other] of Object.entries(entries)) {
      if (otherId === id || !other || other.subject !== me.subject || !other.contentHash) continue;
      if (other.contentHash === me.contentHash) continue;
      if (other.status === 'superseded' || other.status === 'quarantined') continue;
      peers.push(otherId);
    }
    if (peers.length === 0) return;
    me.conflict = true;
    me.conflictWith = peers.slice(0, 8);
    if (me.status === 'active') me.status = 'needs_recheck';
    for (const otherId of peers) {
      const other = entries[otherId];
      other.conflict = true;
      other.conflictWith = [...new Set([...(other.conflictWith ?? []), id])].slice(0, 8);
      if (other.status === 'active') other.status = 'needs_recheck';
      other.updatedAt = this.clock();
    }
  }

  setStatus(eventId, status, extra = {}) {
    const id = String(eventId ?? '');
    if (!id) return null;
    const entries = this.load().entries;
    const had = entries[id] ?? { provenance: 'unverified', source: null, anchors: [], verified: false, recordedAt: this.clock() };
    entries[id] = { ...had, ...extra, status, updatedAt: this.clock() };
    this.save();
    return entries[id];
  }

  /** Old must never be recalled as a fact; derived entries sharing its source are rechecked. */
  supersede(oldId, newId, { reason = null } = {}) {
    const old = String(oldId ?? '');
    if (!old || !newId) return null;
    const oldEntry = this.get(old);
    const out = this.setStatus(old, 'superseded', { supersededBy: String(newId), note: reason });
    // Resolve the conflict between the superseded claim and its replacement.
    const newEntry = this.get(newId);
    if (newEntry) {
      newEntry.conflict = false;
      newEntry.conflictWith = (newEntry.conflictWith ?? []).filter((id) => id !== old);
      if (newEntry.status === 'needs_recheck') {
        const stillConflicted = (newEntry.conflictWith ?? []).length > 0;
        if (!stillConflicted) newEntry.status = 'active';
      }
      this.save();
    }
    for (const entry of Object.values(this.load().entries)) {
      if (entry && Array.isArray(entry.conflictWith) && entry.conflictWith.includes(old)) {
        entry.conflictWith = entry.conflictWith.filter((id) => id !== old);
        if (entry.conflictWith.length === 0) entry.conflict = false;
      }
    }
    const source = oldEntry?.source ?? null;
    let rechecked = 0;
    if (source) {
      for (const [id, entry] of Object.entries(this.load().entries)) {
        if (id === old || id === String(newId)) continue;
        if (entry && entry.source === source && entry.status !== 'superseded' && entry.status !== 'quarantined') {
          entry.status = 'needs_recheck';
          entry.updatedAt = this.clock();
          rechecked += 1;
        }
      }
    }
    // v1.18.2: explicit derived_from cascade (A → B → C): every descendant becomes needs_recheck.
    let derived = 0;
    try {
      const entries = this.load().entries;
      const queue = [old];
      const seen = new Set([old]);
      while (queue.length > 0) {
        const parent = queue.shift();
        for (const [id, entry] of Object.entries(entries)) {
          if (seen.has(id) || id === String(newId) || !entry || !Array.isArray(entry.derivedFrom)) continue;
          if (!entry.derivedFrom.includes(parent)) continue;
          seen.add(id);
          queue.push(id);
          if (entry.status !== 'superseded' && entry.status !== 'quarantined') {
            entry.status = 'needs_recheck';
            entry.updatedAt = this.clock();
            derived += 1;
          }
        }
      }
    } catch { /* derived cascade is best-effort */ }
    this.save();
    return { old, out, rechecked, derivedRechecked: derived, cascadedBySource: Boolean(source) };
  }

  /**
   * Mutates a recall result: filters superseded/quarantined hits and annotates
   * the rest with a compact trust summary. Returns counts.
   */
  applyToRecall(result, { sessionId = null, includeNonFact = false } = {}) {
    const initial = Array.isArray(result?.hits) ? result.hits.length : 0;
    let conflicts = 0;
    let deadEnds = 0;
    let scopeFiltered = 0;
    let expired = 0;
    let nonFactFiltered = 0;
    if (Array.isArray(result?.hits)) {
      const kept = [];
      const nowClock = this.clock();
      for (const hit of result.hits) {
        const entry = this.get(hit?.eventId);
        if (entry && (entry.status === 'superseded' || entry.status === 'quarantined')) continue;
        // v1.20.1 (P7-claimkind): hypotheses and fiction are not facts; default recall
        // skips them (audit remains). include_non_fact=true returns them for inspection.
        if (!includeNonFact && (entry?.claimKind === 'hypothesis' || entry?.claimKind === 'fiction')) {
          nonFactFiltered += 1;
          continue;
        }
        // v1.18.7 (P1-7): a session-scoped discovery is only visible in the session that made it.
        if (entry?.scope === 'session' && entry.scopeRef !== sessionId) { scopeFiltered += 1; continue; }
        // v1.18.7: TTL expiry — keep the audit record, stop injecting it as fact.
        if (Number.isFinite(Number(entry?.expiresAt)) && Number(entry.expiresAt) < nowClock) { expired += 1; continue; }
        // v1.18.14 (P1-2): a hit with NO ledger record is legacy "unrecorded" (无出处),
        // NOT a negative "unverified" verdict. Only an explicit sidecar record can say unverified.
        const prov = entry?.provenance ?? 'unrecorded';
        const weight = evidenceWeight(prov);
        const now = nowClock;
        const freshness = entry?.verified === true ? freshnessOf(entry.lastConfirmedAt, now) : 'unconfirmed';
        // v1.18.13 (P1-1): slim the per-hit trust payload. The full record stays in the ledger;
        // hits only carry the fields a reader needs to judge/rank: source provenance, verified,
        // needsRecheck (replaces status), tier, freshness, effectiveScore + exceptional flags.
        const slim = {
          provenance: prov,
          verified: entry?.verified === true,
          needsRecheck: entry?.status === 'needs_recheck',
          tier: evidenceTier(weight),
          freshness,
          ...(typeof hit.score === 'number' ? { effectiveScore: Math.round(hit.score * weight * 1000) / 1000 } : {}),
          ...(entry?.scope === 'session' ? { scope: 'session' } : {}),
          ...(entry?.status === 'needs_recheck' && entry?.conflict ? { conflict: true, conflictWith: entry.conflictWith ?? [] } : {}),
          ...(entry?.deadEnd ? { deadEnd: true } : {}),
          ...(Array.isArray(entry?.attempts) ? { attempts: entry.attempts } : {}),
          ...(Array.isArray(entry?.derivedFrom) ? { derivedFrom: entry.derivedFrom } : {}),
          ...(entry?.anchorCheck ? { anchorCheck: entry.anchorCheck } : {}),
          ...(entry?.claimKind && entry.claimKind !== 'unclassified' ? { claimKind: entry.claimKind } : {}),
        };
        hit.trust = slim;
        if (hit.trust.conflict === true) conflicts += 1;
        if (hit.trust.deadEnd === true) deadEnds += 1;
        kept.push(hit);
      }
      // Demote derived/draft evidence below primary evidence when scores tie or nearly do.
      // v1.20.0 (P6-anchor): trust weighting must not undo the exact-anchor ordering
      // from retrieval.js. Matched hard anchors win first; then effective score.
      if (kept.length > 1 && kept.every((h) => typeof h.score === 'number')) {
        kept.sort((a, b) => ((b.exactAnchors?.length ?? 0) - (a.exactAnchors?.length ?? 0))
          || ((b.trust.effectiveScore ?? 0) - (a.trust.effectiveScore ?? 0)));
      }
      result.hits = kept;
    }
    const filtered = initial - (result?.hits?.length ?? initial) - scopeFiltered - expired;
    if (filtered > 0) {
      result.trustFiltered = filtered;
      result.notes = [...(result.notes ?? []), `trust-filtered:${filtered}`];
    }
    if (scopeFiltered > 0) {
      result.scopeFiltered = scopeFiltered;
      result.notes = [...(result.notes ?? []), `scope-filtered:${scopeFiltered}`];
    }
    if (expired > 0) {
      result.expired = expired;
      result.notes = [...(result.notes ?? []), `expired:${expired}`];
    }
    if (nonFactFiltered > 0) {
      result.nonFactFiltered = nonFactFiltered;
      result.notes = [...(result.notes ?? []), `non-fact-filtered:${nonFactFiltered}`];
    }
    if ((initial > 0) && (result?.hits?.length ?? 0) === 0 && result.noMatch !== true) {
      result.noMatch = true;
      result.notes = [...(result.notes ?? []), 'no-match-after-trust-filter'];
    }
    if (conflicts > 0) result.notes = [...(result.notes ?? []), `conflict:${conflicts}`];
    if (deadEnds > 0) result.notes = [...(result.notes ?? []), `dead-end:${deadEnds}`];

    // v1.18.5 (P0-5): "found something" is NOT "found something verified".
    // Report the evidence status separately instead of pretending unverified hits are facts.
    const hits = Array.isArray(result?.hits) ? result.hits : [];
    const scored = hits.map((h) => h?.score).filter((s) => typeof s === 'number' && Number.isFinite(s));
    const verified = hits.filter((h) => h?.trust?.verified === true);
    const unrecorded = hits.filter((h) => h?.trust?.provenance === 'unrecorded').length;
    const declaredUnverified = hits.length - verified.length - unrecorded;
    const stale = hits.filter((h) => h?.trust?.freshness === 'stale');
    const needsRecheck = hits.filter((h) => h?.trust?.needsRecheck === true);
    const conflicted = hits.filter((h) => h?.trust?.conflict === true);
    const confidence = hits.length === 0 ? 'none'
      : verified.length === hits.length ? 'verified'
      : verified.length > 0 ? 'mixed'
      : declaredUnverified > 0 ? 'unverified' : 'unrecorded';
    result.verification = {
      hits: hits.length,
      topScore: scored.length ? Math.max(...scored) : null,
      verified: verified.length,
      unverified: declaredUnverified,
      unrecorded,
      stale: stale.length,
      needsRecheck: needsRecheck.length,
      conflicted: conflicted.length,
      confidence,
    };
    // Only an explicit sidecar "unverified" is worth warning about. Legacy hits with no
    // ledger record are just 无出处 (unrecorded) — do not nag every old memory as suspicious.
    if (hits.length > 0 && verified.length === 0 && declaredUnverified > 0) {
      result.notes = [...(result.notes ?? []), 'unverified-only:没有已核实命中——这些只是线索，不要当已证实事实'];
    }
    if (stale.length > 0) result.notes = [...(result.notes ?? []), `stale-confirmed:${stale.length}`];
    return { filtered };
  }

  /**
   * v1.18.11 — archive expired / long-closed trust records to trust.archive.json and prune the
   * dangling derivedFrom / conflictWith links from the remaining ledger. Records are moved (not
   * deleted) so audit is preserved; raw/log are never touched.
   */
  archiveStale({ now = this.clock(), closedRetentionDays = 30 } = {}) {
    const data = this.load();
    const nowNum = Number(now) || this.clock();
    const cutoff = nowNum - Math.max(1, Number(closedRetentionDays) || 30) * 24 * 60 * 60 * 1000;
    const archiveFile = this.file ? this.file.replace(/\.json$/i, '.archive.json') : null;
    const archiveById = new Map();
    if (archiveFile) {
      try {
        const parsed = JSON.parse(fs.readFileSync(archiveFile, 'utf8'));
        const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.entries) ? parsed.entries : []);
        for (const e of list) if (e && e.eventId) archiveById.set(e.eventId, e);
      } catch { /* no archive yet */ }
    }
    let archived = 0;
    const reasons = { expired: 0, closedOld: 0 };
    const moved = new Set();
    for (const [id, entry] of Object.entries(data.entries)) {
      if (!entry || typeof entry !== 'object') continue;
      const expired = typeof entry.expiresAt === 'number' && entry.expiresAt <= nowNum;
      const closedOld = (entry.status === 'superseded' || entry.status === 'quarantined')
        && typeof entry.updatedAt === 'number' && entry.updatedAt <= cutoff;
      if (!expired && !closedOld) continue;
      archiveById.set(id, { ...entry, eventId: id, archivedAt: nowNum, archiveReason: expired ? 'expired' : 'closed-old' });
      delete data.entries[id];
      moved.add(id);
      archived += 1;
      if (expired) reasons.expired += 1; else reasons.closedOld += 1;
    }
    let prunedLinks = 0;
    for (const entry of Object.values(data.entries)) {
      if (!entry || typeof entry !== 'object') continue;
      for (const field of ['derivedFrom', 'conflictWith']) {
        if (!Array.isArray(entry[field])) continue;
        const before = entry[field].length;
        entry[field] = entry[field].filter((id) => !moved.has(id));
        prunedLinks += before - entry[field].length;
        if (entry[field].length === 0) delete entry[field];
      }
    }
    if (archived > 0) {
      this.save();
      if (archiveFile) {
        try {
          fs.mkdirSync(path.dirname(archiveFile), { recursive: true });
          fs.writeFileSync(archiveFile, JSON.stringify({ version: 1, updatedAt: nowNum, entries: [...archiveById.values()] }, null, 2), 'utf8');
        } catch { /* archive write failure leaves ledger as-is */ }
      }
    }
    return { archived, reasons, prunedLinks, remaining: Object.keys(data.entries).length, archiveFile };
  }
}
