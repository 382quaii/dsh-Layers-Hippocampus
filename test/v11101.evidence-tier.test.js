/** v1.18.4 (P0-2) — evidence tiers affect ranking; every hit carries trust; lastConfirmedAt. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { TrustLedger, EVIDENCE_WEIGHT, evidenceWeight, evidenceTier } from '../src/trust.js';

test('v11101 evidence weights: user/tool > summary > ASR/guess; unverified is a middle default', () => {
  assert.ok(EVIDENCE_WEIGHT.user_explicit > EVIDENCE_WEIGHT.tool_observation);
  assert.ok(EVIDENCE_WEIGHT.tool_observation > EVIDENCE_WEIGHT.model_summary);
  assert.ok(EVIDENCE_WEIGHT.model_summary > EVIDENCE_WEIGHT.asr);
  assert.ok(EVIDENCE_WEIGHT.asr > EVIDENCE_WEIGHT.assistant_guess);
  assert.equal(evidenceWeight('nonsense'), 0.75);
  assert.equal(evidenceTier(1), 'high');
  assert.equal(evidenceTier(0.7), 'medium');
  assert.equal(evidenceTier(0.4), 'low');
});

test('v11101 derived summary is demoted below primary evidence on equal scores; every hit gets trust; verified records lastConfirmedAt', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trust5-'));
  try {
    let now = 5000;
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => now });
    ledger.record('ev_summary', { provenance: 'model_summary', verified: true });
    ledger.record('ev_user', { provenance: 'user_explicit' });
    assert.equal(ledger.get('ev_summary').lastConfirmedAt, 5000);
    assert.equal(ledger.get('ev_user').lastConfirmedAt, undefined);

    const result = { hits: [
      { eventId: 'ev_summary', score: 0.6 },
      { eventId: 'ev_user', score: 0.6 },
      { eventId: 'ev_old_no_sidecar', score: 0.6 },
    ] };
    ledger.applyToRecall(result);
    // ev_user 0.6 > unverified old 0.45 > summary 0.42
    assert.deepEqual(result.hits.map((h) => h.eventId), ['ev_user', 'ev_old_no_sidecar', 'ev_summary']);
    const byId = Object.fromEntries(result.hits.map((h) => [h.eventId, h.trust]));
    assert.equal(byId.ev_user.tier, 'high');
    assert.equal(byId.ev_user.effectiveScore, 0.6);
    assert.equal(byId.ev_summary.tier, 'medium');
    assert.equal(byId.ev_summary.effectiveScore, 0.42);
    assert.equal(byId.ev_summary.verified, true);
    // P1-1 slim payload: lastConfirmedAt stays in the ledger, not on the hit (tested at line 29)
    assert.equal('lastConfirmedAt' in byId.ev_summary, false);
    // old memory without any sidecar record is legacy 'unrecorded' (not a negative verdict)
    assert.equal(byId.ev_old_no_sidecar.provenance, 'unrecorded');
    assert.equal(byId.ev_old_no_sidecar.verified, false);
    assert.equal(byId.ev_old_no_sidecar.effectiveScore, 0.45);
    assert.equal(byId.ev_old_no_sidecar.tier, 'medium');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11101 hits without numeric score keep their order and still get trust', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trust5-'));
  try {
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => 1 });
    ledger.record('ev_a', { provenance: 'assistant_guess' });
    const result = { hits: [{ eventId: 'ev_b' }, { eventId: 'ev_a' }] };
    ledger.applyToRecall(result);
    assert.deepEqual(result.hits.map((h) => h.eventId), ['ev_b', 'ev_a']);
    assert.equal(result.hits[1].trust.provenance, 'assistant_guess');
    assert.equal(result.hits[1].trust.tier, 'low');
    assert.equal(result.hits[0].trust.provenance, 'unrecorded');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
