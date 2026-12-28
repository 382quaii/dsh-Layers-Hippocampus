/** v1.18.7 (P1-7) — scope isolation (session vs global) + TTL expiry. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { TrustLedger, SESSION_DEFAULT_PROVENANCE } from '../src/trust.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'trust7-')); }
const DAY = 24 * 60 * 60 * 1000;

test('v11104 session-scoped memories are visible only in the session that made them', () => {
  const dir = tmp();
  try {
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => 100 });
    ledger.record('ev_s1', { provenance: 'tool_observation', scope: 'session', scopeRef: 'session-A' });
    assert.equal(ledger.get('ev_s1').scope, 'session');

    const mine = { hits: [{ eventId: 'ev_s1', score: 0.5 }] };
    ledger.applyToRecall(mine, { sessionId: 'session-A' });
    assert.equal(mine.hits.length, 1);
    assert.equal(mine.hits[0].trust.scope, 'session');

    const other = { hits: [{ eventId: 'ev_s1', score: 0.5 }] };
    ledger.applyToRecall(other, { sessionId: 'session-B' });
    assert.equal(other.hits.length, 0);
    assert.equal(other.scopeFiltered, 1);
    assert.equal(other.noMatch, true);
    assert.ok(other.notes.includes('scope-filtered:1'));

    const none = { hits: [{ eventId: 'ev_s1', score: 0.5 }] };
    ledger.applyToRecall(none, { sessionId: null });
    assert.equal(none.hits.length, 0);
    assert.equal(none.scopeFiltered, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11104 draft provenance auto-downgrades to session when scope is omitted; explicit global and normal provenance stay global', () => {
  const dir = tmp();
  try {
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => 100 });
    assert.deepEqual([...SESSION_DEFAULT_PROVENANCE].sort(), ['asr', 'assistant_guess', 'inference', 'ocr']);
    ledger.record('ev_asr', { provenance: 'asr', scopeRef: 'session-A' });
    ledger.record('ev_guess', { provenance: 'assistant_guess', scopeRef: 'session-A' });
    ledger.record('ev_summary', { provenance: 'model_summary', scopeRef: 'session-A' });
    ledger.record('ev_force_global', { provenance: 'asr', scopeRef: 'session-A', scope: 'global' });
    ledger.record('ev_noref', { provenance: 'ocr' });
    assert.equal(ledger.get('ev_asr').scope, 'session');
    assert.equal(ledger.get('ev_asr').scopeRef, 'session-A');
    assert.equal(ledger.get('ev_guess').scope, 'session');
    assert.equal(ledger.get('ev_summary').scope, 'global');
    assert.equal(ledger.get('ev_force_global').scope, 'global');
    assert.equal(ledger.get('ev_noref').scope, 'global', 'no session known → cannot fence');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11104 TTL: expired memories are no longer injected (record kept for audit)', () => {
  const dir = tmp();
  try {
    let now = 10_000;
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => now });
    ledger.record('ev_ttl', { provenance: 'tool_observation', ttlDays: 2 });
    assert.equal(ledger.get('ev_ttl').expiresAt, 10_000 + 2 * DAY);
    const before = { hits: [{ eventId: 'ev_ttl' }] };
    ledger.applyToRecall(before, { sessionId: 's' });
    assert.equal(before.hits.length, 1);

    now += 3 * DAY;
    const after = { hits: [{ eventId: 'ev_ttl' }] };
    ledger.applyToRecall(after, { sessionId: 's' });
    assert.equal(after.hits.length, 0);
    assert.equal(after.expired, 1);
    assert.equal(after.noMatch, true);
    assert.ok(after.notes.includes('expired:1'));
    assert.ok(ledger.get('ev_ttl'), 'trust record remains for audit');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11104 plugin passes sessionId into applyToRecall and exposes scope/ttl_days args', () => {
  const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(plugin, /trustLedger\.applyToRecall\(result, \{ sessionId: args\.__sourceSession \?\? null(?:, includeNonFact: args\.include_non_fact === true)? \}\)/);
  assert.match(plugin, /scope: \{ type: 'string', enum: \['global', 'session'\]/);
  assert.match(plugin, /ttl_days: \{ type: 'number'/);
  assert.match(plugin, /scopeRef: sourceSession/);
  assert.match(plugin, /ttlDays: args\.ttl_days/);
});
