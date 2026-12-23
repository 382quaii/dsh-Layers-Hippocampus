/**
 * v1.18.0 — trust sidecar for the memory proposal (2026-12-23).
 *
 * Raw stays untouched. This sidecar annotates *episode* eventIds with:
 *   - provenance: where the claim came from (caller declared; default unverified)
 *   - source: source_locator (URL/session/file), used for cascade
 *   - anchors: small content anchors the caller can supply
 *   - status: active | needs_recheck | superseded | quarantined
 *   - supersededBy / note / verified / recordedAt / updatedAt
 *
 * Retrieval honours the sidecar: superseded/quarantined hits are NOT injected as
 * facts (still in the store and reachable via deep_raw / audit). needs_recheck
 * hits remain visible but carry trust.needsRecheck=true.
 */

import fs from 'node:fs';
import path from 'node:path';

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
  record(eventId, { provenance, source, anchors, verified } = {}) {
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
    if (had?.supersededBy) entry.supersededBy = had.supersededBy;
    if (had?.note) entry.note = had.note;
    this.load().entries[id] = entry;
    this.save();
    return entry;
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
      this.save();
    }
    return { old, out, rechecked, cascadedBySource: Boolean(source) };
  }

  /**
   * Mutates a recall result: filters superseded/quarantined hits and annotates
   * the rest with a compact trust summary. Returns counts.
   */
  applyToRecall(result) {
    const initial = Array.isArray(result?.hits) ? result.hits.length : 0;
    if (Array.isArray(result?.hits)) {
      const kept = [];
      for (const hit of result.hits) {
        const entry = this.get(hit?.eventId);
        if (entry && (entry.status === 'superseded' || entry.status === 'quarantined')) continue;
        if (entry) {
          hit.trust = {
            provenance: entry.provenance ?? 'unverified',
            verified: entry.verified === true,
            status: entry.status ?? 'active',
            needsRecheck: entry.status === 'needs_recheck',
            ...(entry.source ? { source: entry.source } : {}),
            ...(entry.supersededBy ? { supersededBy: entry.supersededBy } : {}),
          };
        }
        kept.push(hit);
      }
      result.hits = kept;
    }
    const filtered = initial - (result?.hits?.length ?? initial);
    if (filtered > 0) {
      result.trustFiltered = filtered;
      result.notes = [...(result.notes ?? []), `trust-filtered:${filtered}`];
      if ((result.hits ?? []).length === 0 && result.noMatch !== true) {
        result.noMatch = true;
        result.notes = [...result.notes, 'no-match-after-trust-filter'];
      }
    }
    return { filtered };
  }
}
