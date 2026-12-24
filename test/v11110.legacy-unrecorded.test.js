/** v1.18.14 (P1-2) — legacy hits without a trust record are 'unrecorded', not the negative 'unverified'. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { TrustLedger } from '../src/trust.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-')); }

test('v11110 legacy hits are unrecorded: no unverified-only note; confidence is unrecorded', () => {
  const dir = tmp();
  try {
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => 1 });
    const result = { hits: [{ eventId: 'ev_old_a', score: 0.8 }, { eventId: 'ev_old_b', score: 0.5 }] };
    ledger.applyToRecall(result);
    assert.equal(result.hits[0].trust.provenance, 'unrecorded');
    assert.equal(result.hits[0].trust.verified, false);
    assert.equal(result.hits[0].trust.tier, 'medium');
    assert.equal(result.hits[0].trust.effectiveScore, 0.6); // 0.8 * 0.75 legacy weight
    assert.equal(result.verification.confidence, 'unrecorded');
    assert.equal(result.verification.unrecorded, 2);
    assert.equal(result.verification.unverified, 0);
    assert.equal((result.notes ?? []).some((n) => n.startsWith('unverified-only')), false,
      'legacy data must not be nagged as unverified');
    assert.equal(result.verification.confidence === 'unverified', false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11110 explicit unverified record still warns; mixed verified+legacy is mixed; verified alone is verified', () => {
  const dir = tmp();
  try {
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => 1 });
    ledger.record('ev_decl', { provenance: 'model_summary' });
    const declared = { hits: [{ eventId: 'ev_decl', score: 0.6 }, { eventId: 'ev_old', score: 0.5 }] };
    ledger.applyToRecall(declared);
    assert.equal(declared.verification.confidence, 'unverified');
    assert.equal(declared.verification.unverified, 1);
    assert.equal(declared.verification.unrecorded, 1);
    assert.ok(declared.notes.some((n) => n.startsWith('unverified-only')));

    ledger.record('ev_ok', { provenance: 'user_explicit', verified: true });
    const mixed = { hits: [{ eventId: 'ev_ok', score: 0.9 }, { eventId: 'ev_old', score: 0.5 }] };
    ledger.applyToRecall(mixed);
    assert.equal(mixed.verification.confidence, 'mixed');
    assert.equal(mixed.verification.verified, 1);
    assert.equal(mixed.verification.unrecorded, 1);

    const allVerified = { hits: [{ eventId: 'ev_ok', score: 0.9 }] };
    ledger.applyToRecall(allVerified);
    assert.equal(allVerified.verification.confidence, 'verified');
    assert.equal(allVerified.verification.unrecorded, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
