/** v1.18.13 (P1-1) — recall trust payload slimming (measure before/after). */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { TrustLedger } from '../src/trust.js';

test('v11109 normal hit trust has only the six core fields; details stay in the ledger', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slim-'));
  try {
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => 5000 });
    ledger.record('ev_1', { provenance: 'user_explicit', verified: true, source: 'session:abc', anchors: ['anchor'] });
    const result = { hits: [{ eventId: 'ev_1', score: 0.8 }] };
    ledger.applyToRecall(result);
    assert.deepEqual(Object.keys(result.hits[0].trust).sort(), ['effectiveScore', 'freshness', 'needsRecheck', 'provenance', 'tier', 'verified']);
    for (const gone of ['status', 'weight', 'scope', 'lastConfirmedAt', 'expiresAt', 'source', 'supersededBy']) {
      assert.equal(gone in result.hits[0].trust, false, `${gone} should be dropped from the hit`);
    }
    // details still in the ledger record
    assert.equal(ledger.get('ev_1').source, 'session:abc');
    assert.equal(ledger.get('ev_1').lastConfirmedAt, 5000);
    // top-level verification summary stays
    assert.equal(result.verification.confidence, 'verified');
    assert.equal(result.verification.topScore, 0.8);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11109 session scope + exceptional flags remain so callers can still filter/interpret', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slim-'));
  try {
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => 5000 });
    ledger.record('ev_s', { provenance: 'assistant_guess', verified: false, scope: 'session', scopeRef: 'sess1' });
    const res = { hits: [{ eventId: 'ev_s', score: 0.9 }] };
    ledger.applyToRecall(res, { sessionId: 'sess1' });
    assert.equal(res.hits[0].trust.scope, 'session');
    assert.equal(res.hits[0].trust.tier, 'low');
    const other = { hits: [{ eventId: 'ev_s', score: 0.9 }] };
    ledger.applyToRecall(other, { sessionId: 'sess2' });
    assert.equal(other.hits.length, 0);
    assert.equal(other.noMatch, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
