/** v1.18.11 — trust GC: archive expired / long-closed records, prune dangling links. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { TrustLedger } from '../src/trust.js';

const DAY = 24 * 60 * 60 * 1000;

test('v11107 archiveStale archives expired and long-closed records, prunes derivedFrom/conflictWith links, keeps audit copy', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trustgc-'));
  try {
    let now = 10_000;
    const file = path.join(dir, 'trust.json');
    const ledger = new TrustLedger({ file, clock: () => now });
    ledger.record('ev_expired', { provenance: 'tool_observation', ttlDays: 1 });
    ledger.record('ev_closed', { provenance: 'user_explicit' });
    ledger.setStatus('ev_closed', 'quarantined', { note: 'x' });
    ledger.record('ev_active', { provenance: 'user_explicit' });
    ledger.record('ev_child', { provenance: 'model_summary', derivedFrom: ['ev_expired', 'ev_active'] });
    ledger.get('ev_child').conflictWith = ['ev_closed']; // simulate a conflict link
    ledger.save();

    now += 31 * DAY;
    const res = ledger.archiveStale({ now, closedRetentionDays: 30 });
    assert.equal(res.archived, 2);
    assert.deepEqual(res.reasons, { expired: 1, closedOld: 1 });
    assert.equal(res.prunedLinks, 2);
    assert.equal(res.remaining, 2);
    assert.equal(ledger.get('ev_expired'), null);
    assert.equal(ledger.get('ev_closed'), null);
    assert.ok(ledger.get('ev_active'));
    assert.deepEqual(ledger.get('ev_child').derivedFrom, ['ev_active']);
    assert.equal(ledger.get('ev_child').conflictWith, undefined);

    assert.ok(fs.existsSync(res.archiveFile));
    const archive = JSON.parse(fs.readFileSync(res.archiveFile, 'utf8'));
    assert.equal(archive.entries.length, 2);
    const archived = Object.fromEntries(archive.entries.map((e) => [e.eventId, e]));
    assert.equal(archived.ev_expired.archiveReason, 'expired');
    assert.equal(archived.ev_closed.archiveReason, 'closed-old');

    const again = ledger.archiveStale({ now, closedRetentionDays: 30 });
    assert.equal(again.archived, 0);
    assert.equal(again.prunedLinks, 0);
    // a fresh instance sees the archived state persisted
    const againLedger = new TrustLedger({ file, clock: () => now });
    assert.equal(againLedger.get('ev_expired'), null);
    assert.deepEqual(againLedger.get('ev_child').derivedFrom, ['ev_active']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11107 young closed records are kept; only expired ones archived', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trustgc-'));
  try {
    let now = 50_000;
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => now });
    ledger.record('ev_closed_new', { provenance: 'user_explicit' });
    ledger.setStatus('ev_closed_new', 'quarantined', { note: 'x' });
    ledger.record('ev_expired', { provenance: 'tool_observation', ttlDays: 1 });
    now += 2 * DAY; // expired but closed record is only 2 days old
    const res = ledger.archiveStale({ now, closedRetentionDays: 30 });
    assert.equal(res.archived, 1);
    assert.deepEqual(res.reasons, { expired: 1, closedOld: 0 });
    assert.ok(ledger.get('ev_closed_new'));
    assert.equal(ledger.get('ev_expired'), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11107 plugin exposes memory_admin action=trust_gc calling archiveStale', () => {
  const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(plugin, /action === 'trust_gc'/);
  assert.match(plugin, /gcLedger\.archiveStale\(\{ now: runtime\.memory\.clock\?\.now\?\.\(\) \?\? Date\.now\(\) \}\)/);
  assert.match(plugin, /'topics', 'trust_gc'(?:, 'healthreport', 'export_portable')?\]/);
});
