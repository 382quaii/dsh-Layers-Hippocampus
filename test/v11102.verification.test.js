/** v1.18.5 (P0-5) — separate "found something" from "found something verified". */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { TrustLedger, VERIFIED_FRESH_DAYS, freshnessOf } from '../src/trust.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'trust6-')); }
const DAY = 24 * 60 * 60 * 1000;

test('v11102 verification summary: topScore, confidence, counts; unverified-only note; no hits = none', () => {
  const dir = tmp();
  try {
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => 4000 });
    ledger.record('ev_ok', { provenance: 'user_explicit', verified: true });
    ledger.record('ev_plain', { provenance: 'model_summary' });

    const mixed = { hits: [{ eventId: 'ev_ok', score: 0.8 }, { eventId: 'ev_plain', score: 0.6 }] };
    ledger.applyToRecall(mixed);
    assert.equal(mixed.verification.confidence, 'mixed');
    assert.equal(mixed.verification.topScore, 0.8);
    assert.equal(mixed.verification.verified, 1);
    assert.equal(mixed.verification.unverified, 1);
    assert.equal(mixed.verification.stale, 0);
    assert.equal(mixed.hits[0].trust.freshness, 'fresh');
    assert.equal(mixed.hits[1].trust.freshness, 'unconfirmed');
    assert.equal((mixed.notes ?? []).some((n) => n.startsWith('unverified-only')), false, 'mixed has a verified hit');

    const unverified = { hits: [{ eventId: 'ev_plain', score: 0.5 }] };
    ledger.applyToRecall(unverified);
    assert.equal(unverified.verification.confidence, 'unverified');
    assert.ok(unverified.notes.some((n) => n.startsWith('unverified-only')));
    assert.equal(unverified.notes.some((n) => n === 'unverified-only:没有已核实命中——这些只是线索，不要当已证实事实'), true);

    const none = { hits: [], noMatch: true };
    ledger.applyToRecall(none);
    assert.equal(none.verification.confidence, 'none');
    assert.equal(none.verification.topScore, null);
    assert.equal(none.hits.length, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11102 verified claim older than the freshness window reads stale and adds a note', () => {
  const dir = tmp();
  try {
    let now = 1_000_000;
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => now });
    ledger.record('ev_old_verified', { provenance: 'user_confirmed', verified: true });
    now += (VERIFIED_FRESH_DAYS + 2) * DAY;
    assert.equal(freshnessOf(now - (VERIFIED_FRESH_DAYS + 3) * DAY, now), 'stale');
    const result = { hits: [{ eventId: 'ev_old_verified', score: 0.7 }] };
    ledger.applyToRecall(result);
    assert.equal(result.hits[0].trust.freshness, 'stale');
    assert.equal(result.verification.stale, 1);
    assert.equal(result.verification.confidence, 'verified');
    assert.ok(result.notes.includes('stale-confirmed:1'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
