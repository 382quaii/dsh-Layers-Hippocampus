/** v1.18.0 — trust sidecar: provenance, quarantine/supersede filtering, same-source cascade. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { TrustLedger, normaliseProvenance } from '../src/trust.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'trust-')); }

test('v11097 provenance is recorded, unverified default, bad value falls back', () => {
  const dir = tmp();
  try {
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => 111 });
    assert.equal(ledger.record('ev_a', { provenance: 'asr', source: 'https://x/1', anchors: ['标题', '关键词'] }).provenance, 'asr');
    assert.equal(ledger.record('ev_b', {}).provenance, 'unverified');
    assert.equal(ledger.record('ev_c', { provenance: 'not-a-thing' }).provenance, 'unverified');
    assert.equal(ledger.get('ev_a').verified, false);
    assert.equal(ledger.get('ev_a').source, 'https://x/1');
    // persisted across instances
    const again = new TrustLedger({ file: path.join(dir, 'trust.json') });
    assert.equal(again.get('ev_a').provenance, 'asr');
    assert.equal(normaliseProvenance('USER_EXPLICIT'), 'user_explicit');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11097 supersede/ quarantine removes hits from recall; same-source derivatives become needs_recheck', () => {
  const dir = tmp();
  try {
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => 222 });
    ledger.record('ev_old', { provenance: 'asr', source: 'bilibili:BV1' });
    ledger.record('ev_derived', { provenance: 'model_summary', source: 'bilibili:BV1' });
    ledger.record('ev_other', { provenance: 'user_explicit' });
    const cascade = ledger.supersede('ev_old', 'ev_new', { reason: 'wrong video' });
    assert.equal(cascade.rechecked, 1);
    assert.equal(ledger.get('ev_old').status, 'superseded');
    assert.equal(ledger.get('ev_derived').status, 'needs_recheck');

    const result = { hits: [
      { eventId: 'ev_old' }, { eventId: 'ev_derived' }, { eventId: 'ev_other' },
    ] };
    ledger.applyToRecall(result);
    assert.deepEqual(result.hits.map((h) => h.eventId), ['ev_derived', 'ev_other']);
    assert.equal(result.trustFiltered, 1);
    assert.equal(result.hits[0].trust.needsRecheck, true);
    assert.equal(result.hits[1].trust.provenance, 'user_explicit');
    assert.equal(result.hits[1].trust.verified, false);

    ledger.setStatus('ev_other', 'quarantined', { note: 'not this entity' });
    const r2 = { hits: [{ eventId: 'ev_other' }] };
    ledger.applyToRecall(r2);
    assert.equal(r2.hits.length, 0);
    assert.equal(r2.noMatch, true);
    assert.ok(r2.notes.includes('trust-filtered:1'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11097 plugin wires trust args into remember and applies the sidecar at recall', () => {
  const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(plugin, /import \{ TrustLedger, TRUST_PROVENANCE, contentFingerprint \} from '\.\/src\/trust\.js';/);
  assert.match(plugin, /provenance: \{[\s\S]{0,200}enum: Array\.from\(TRUST_PROVENANCE\)/);
  assert.match(plugin, /supersedes: \{ type: 'string'/);
  assert.match(plugin, /ledger\.supersede\(args\.supersedes, result\.eventId/);
  assert.match(plugin, /if \(trustLedger\) trustLedger\.applyToRecall\(result(?:, \{ sessionId: args\.__sourceSession \?\? null(?:, includeNonFact: args\.include_non_fact === true)? \})?\);/);
});
