/** v1.18.3 (P0-1) — content ↔ anchor consistency signal + quarantine/restore admin actions. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { TrustLedger, checkAnchorConsistency } from '../src/trust.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'trust4-')); }

test('v11100 anchor consistency: consistent / weak / mismatch / unchecked', () => {
  assert.equal(checkAnchorConsistency('小米 SU7 电池 100kWh 参数', ['小米SU7电池']).state, 'consistent');
  assert.equal(checkAnchorConsistency('完全无关的历史作业答案', ['小米SU7电池']).state, 'mismatch');
  const weak = checkAnchorConsistency('小米SU7 官方发布了', ['完全无关词汇', '另一个无关词', '小米SU7']);
  assert.equal(weak.state, 'weak');
  assert.equal(weak.score, 0.33);
  assert.equal(checkAnchorConsistency('任何内容', []).state, 'unchecked');
  assert.equal(checkAnchorConsistency('', ['小米SU7']).state, 'unchecked');
});

test('v11100 mismatch quarantines automatically; weak → needs_recheck; consistent stays active; recall filters the bad one', () => {
  const dir = tmp();
  try {
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => 1001 });
    // T1: right id, wrong subtitle content — anchors from the title/meta don't match.
    ledger.record('ev_wrong', { provenance: 'tool_observation', source: 'bilibili:BV1', anchors: ['小米SU7电池'], content: '历史作业答案：选择题 1-10 题' });
    assert.equal(ledger.get('ev_wrong').status, 'quarantined');
    assert.equal(ledger.get('ev_wrong').anchorCheck.state, 'mismatch');
    // weak → needs_recheck
    ledger.record('ev_weak', { provenance: 'tool_observation', source: 'x:y', anchors: ['完全无关词汇', '另一个无关词', '小米SU7'], content: '小米SU7 官方发布了' });
    assert.equal(ledger.get('ev_weak').status, 'needs_recheck');
    assert.equal(ledger.get('ev_weak').anchorCheck.state, 'weak');
    // consistent → active
    ledger.record('ev_ok', { provenance: 'tool_observation', anchors: ['小米SU7电池'], content: '小米 SU7 电池 100kWh 参数' });
    assert.equal(ledger.get('ev_ok').status, 'active');
    assert.equal(ledger.get('ev_ok').anchorCheck.state, 'consistent');
    // without anchors → no check, remains active
    ledger.record('ev_plain', { provenance: 'user_explicit' });
    assert.equal(ledger.get('ev_plain').status, 'active');
    assert.equal(ledger.get('ev_plain').anchorCheck, undefined);

    const result = { hits: [{ eventId: 'ev_wrong' }, { eventId: 'ev_weak' }, { eventId: 'ev_ok' }] };
    ledger.applyToRecall(result);
    assert.deepEqual(result.hits.map((h) => h.eventId), ['ev_weak', 'ev_ok']);
    assert.equal(result.trustFiltered, 1);
    assert.equal(result.hits[0].trust.anchorCheck.state, 'weak');
    assert.equal(result.hits[1].trust.anchorCheck.state, 'consistent');

    // manual restore makes it visible again (p0-1 admin path)
    ledger.setStatus('ev_wrong', 'active', { note: 'restored by memory_admin' });
    const r2 = { hits: [{ eventId: 'ev_wrong' }] };
    ledger.applyToRecall(r2);
    assert.equal(r2.hits.length, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11100 plugin runs the anchor check via record(content), and memory_admin exposes quarantine/restore', () => {
  const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(plugin, /content: typeof args\.content === 'string' \? args\.content : null,/);
  assert.match(plugin, /'quarantine', 'restore'[^\]]*\]/);
  assert.match(plugin, /action === 'quarantine' \|\| action === 'restore'/);
  assert.match(plugin, /ledger\.setStatus\(eventId, 'quarantined'/);
  assert.match(plugin, /ledger\.setStatus\(eventId, 'active'/);
  assert.match(plugin, /event_id: \{ type: 'string'/);
});
