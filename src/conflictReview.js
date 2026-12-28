/**
 * v1.19.1 (P2 M1) — conflict review ledger.
 *
 * The heuristic scanner (`scanGlobalConflicts`) only proposes candidate PAIRS. This ledger
 * records what a human decided about each pair, so rejected noise stops coming back and
 * confirmed conflicts can be applied (quarantine the wrong side) through the existing
 * trust ledger. It never changes trust on its own.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function conflictPairKey(aId, bId) {
  const a = String(aId ?? '');
  const b = String(bId ?? '');
  return a <= b ? `${a}|${b}` : `${b}|${a}`;
}

export function contentFingerprint(content) {
  return crypto.createHash('sha256').update(String(content ?? '')).digest('hex').slice(0, 16);
}

function emptyDoc() { return { version: 1, pairs: {} }; }

export class ConflictReviewLedger {
  constructor({ file, clock = () => Date.now() } = {}) {
    if (!file) throw new Error('ConflictReviewLedger needs a file');
    this.file = file;
    this.clock = clock;
    this._doc = null;
  }

  _load() {
    if (this._doc) return this._doc;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this._doc = parsed && typeof parsed === 'object' && parsed.pairs ? parsed : emptyDoc();
    } catch {
      this._doc = emptyDoc();
    }
    return this._doc;
  }

  _save() {
    const dir = path.dirname(this.file);
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* exists */ }
    const tmp = `${this.file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(this._doc, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  get(key) { return this._load().pairs[key] ?? null; }
  list() { return Object.values(this._load().pairs); }

  // v1.19.4 (p2-4): optional LLM pre-review is OFF by default; the setting persists in the ledger.
  getSettings() {
    const s = this._load().settings ?? {};
    return { llmEnabled: s.llmEnabled === true };
  }
  setSettings(patch = {}) {
    const doc = this._load();
    doc.settings = { ...(doc.settings ?? {}), ...(patch && typeof patch === 'object' ? patch : {}) };
    if (typeof doc.settings.llmEnabled !== 'boolean') doc.settings.llmEnabled = false;
    this._save();
    return this.getSettings();
  }

  /** Cache one LLM pre-review verdict on the pair (never changes state/trust by itself). */
  setLlmVerdict(key, result) {
    const doc = this._load();
    const entry = doc.pairs[key];
    if (!entry) return null;
    entry.llmVerdict = {
      verdict: ['contradiction', 'duplicate', 'unrelated', 'uncertain'].includes(result?.verdict) ? result.verdict : 'uncertain',
      confidence: Number.isFinite(Number(result?.confidence)) ? Math.max(0, Math.min(1, Number(result.confidence))) : 0,
      why: String(result?.why ?? '').slice(0, 400),
      at: this.clock(),
    };
    this._save();
    return entry.llmVerdict;
  }

  counts() {
    const c = { pending: 0, confirmed: 0, rejected: 0, resolved: 0, total: 0 };
    for (const pair of this.list()) { c.total += 1; if (c[pair.state] !== undefined) c[pair.state] += 1; }
    return c;
  }

  /**
   * Fold a fresh scan into the ledger. Pairs already decided stay decided as long as the
   * content fingerprints are unchanged; changed content resets them to pending.
   */
  syncFromScan(report, episodesById = new Map()) {
    const doc = this._load();
    const now = this.clock();
    let added = 0, reset = 0, updated = 0;
    for (const c of report?.candidates ?? []) {
      const aId = c.a?.eventId ?? c.a?.event_id;
      const bId = c.b?.eventId ?? c.b?.event_id;
      if (!aId || !bId) continue;
      const key = conflictPairKey(aId, bId);
      const aContent = episodesById.get(aId)?.content ?? c.a?.content ?? '';
      const bContent = episodesById.get(bId)?.content ?? c.b?.content ?? '';
      const aHash = contentFingerprint(aContent);
      const bHash = contentFingerprint(bContent);
      const prev = doc.pairs[key];
      const strength = c.strength ?? ((c.reasons || []).some((r) => r === 'negation' || r === 'antonym') ? 'strong' : 'weak');
      if (!prev) {
        doc.pairs[key] = {
          key, a: aId, b: bId, aHash, bHash,
          similarity: c.similarity ?? null, reasons: c.reasons ?? [], sharedTerms: c.sharedTerms ?? null,
          strength, state: 'pending', firstSeenAt: now, lastSeenAt: now,
        };
        added += 1;
        continue;
      }
      updated += 1;
      if (prev.aHash !== aHash || prev.bHash !== bHash) {
        // Content changed: an old verdict no longer applies to this pair.
        prev.state = 'pending';
        delete prev.humanVerdict; delete prev.resolvedAt; delete prev.resolvedWrong; delete prev.llmVerdict;
        prev.aHash = aHash; prev.bHash = bHash;
        reset += 1;
      }
      prev.similarity = c.similarity ?? prev.similarity;
      prev.reasons = c.reasons ?? prev.reasons;
      prev.sharedTerms = c.sharedTerms ?? prev.sharedTerms;
      prev.strength = strength;
      prev.lastSeenAt = now;
    }
    this._save();
    return { added, updated, reset, ...this.counts() };
  }

  /** Human says "不是矛盾" (state=rejected) or "恢复待复核" (state=pending). */
  setVerdict(key, verdict, { note = '' } = {}) {
    const entry = this._load().pairs[key];
    if (!entry) return null;
    const now = this.clock();
    if (verdict === 'rejected') {
      entry.state = 'rejected';
      entry.humanVerdict = { verdict: 'rejected', at: now, note: String(note ?? '').slice(0, 200) };
    } else if (verdict === 'pending') {
      entry.state = 'pending';
      delete entry.humanVerdict;
    } else {
      return null;
    }
    this._save();
    return entry;
  }

  /**
   * v1.19.3: one-click "not a conflict" for every pending weak candidate (number-mismatch
   * only). Reversible: rejected pairs can be reopened individually.
   */
  rejectWeak({ note = 'bulk reject weak (number-mismatch only)' } = {}) {
    const doc = this._load();
    const now = this.clock();
    let rejected = 0;
    for (const entry of Object.values(doc.pairs)) {
      if (entry.state !== 'pending') continue;
      const strength = entry.strength
        ?? ((entry.reasons || []).some((r) => r === 'negation' || r === 'antonym') ? 'strong' : 'weak');
      if (strength !== 'weak') continue;
      entry.state = 'rejected';
      entry.humanVerdict = { verdict: 'rejected', at: now, note: String(note ?? '').slice(0, 200) };
      rejected += 1;
    }
    if (rejected > 0) this._save();
    return rejected;
  }

  /** After the wrong side was quarantined in trust.json, remember the resolution. */
  markResolved(key, wrongEventId, { note = '' } = {}) {
    const entry = this._load().pairs[key];
    if (!entry) return null;
    entry.state = 'resolved';
    entry.resolvedWrong = wrongEventId;
    entry.resolvedAt = this.clock();
    entry.humanVerdict = { verdict: 'confirmed', wrongEventId, at: entry.resolvedAt, note: String(note ?? '').slice(0, 200) };
    this._save();
    return entry;
  }
}
