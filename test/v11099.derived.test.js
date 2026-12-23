/** v1.18.2 — explicit derived_from chain cascade on supersede. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { TrustLedger } from '../src/trust.js';

test('v11099 superseding a parent marks every derived descendant needs_recheck (BFS) but not unrelated entries', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trust3-'));
  try {
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => 900 });
    ledger.record('ev_parent', { provenance: 'tool_observation', source: 'bili:BV9' });
    ledger.record('ev_child', { provenance: 'model_summary', derivedFrom: ['ev_parent'] });
    ledger.record('ev_grandchild', { provenance: 'model_summary', derivedFrom: ['ev_child'] });
    ledger.record('ev_unrelated', { provenance: 'user_explicit' });
    // Same source cascade also hits ev_child (rechecked), derived cascade adds ev_grandchild.
    const cascade = ledger.supersede('ev_parent', 'ev_new', { reason: 'source wrong' });
    assert.equal(ledger.get('ev_parent').status, 'superseded');
    assert.equal(ledger.get('ev_child').status, 'needs_recheck');
    assert.equal(ledger.get('ev_grandchild').status, 'needs_recheck');
    assert.equal(ledger.get('ev_unrelated').status, 'active');
    assert.equal(cascade.rechecked, 0);
    assert.equal(cascade.derivedRechecked, 2);
    const result = { hits: [{ eventId: 'ev_derived' }, { eventId: 'ev_grandchild' }] };
    ledger.record('ev_derived', { provenance: 'model_summary' });
    ledger.applyToRecall(result);
    assert.equal(result.hits[0].trust.needsRecheck, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11099 recall annotates derivedFrom and excludes superseded parents', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trust3-'));
  try {
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => 901 });
    ledger.record('ev_parent', { provenance: 'tool_observation' });
    ledger.record('ev_child', { provenance: 'model_summary', derivedFrom: ['ev_parent'] });
    ledger.supersede('ev_parent', 'ev_new');
    const result = { hits: [{ eventId: 'ev_parent' }, { eventId: 'ev_child' }] };
    ledger.applyToRecall(result);
    assert.deepEqual(result.hits.map((h) => h.eventId), ['ev_child']);
    assert.equal(result.hits[0].trust.needsRecheck, true);
    assert.deepEqual(result.hits[0].trust.derivedFrom, ['ev_parent']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11099 plugin exposes derived_from and passes it into the ledger', () => {
  const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(plugin, /derived_from: \{ type: 'array', items: \{ type: 'string' \}/);
  assert.match(plugin, /derivedFrom: args\.derived_from/);
  assert.match(plugin, /Array\.isArray\(args\.derived_from\) && args\.derived_from\.length > 0/);
});
