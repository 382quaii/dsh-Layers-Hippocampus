/** v1.19.3 — bulk reject weak (number-mismatch-only) conflict candidates; strong stays pending. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ConflictReviewLedger, conflictPairKey } from '../src/conflictReview.js';

test('v11117 rejectWeak rejects only pending weak pairs; strong and already-decided pairs are untouched', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crev-'));
  try {
    const file = path.join(dir, 'review.json');
    const ledger = new ConflictReviewLedger({ file, clock: () => 5000 });
    const rep = {
      candidates: [
        { a: { eventId: 'ev_w1' }, b: { eventId: 'ev_w2' }, similarity: 0.8, reasons: ['number-mismatch'], strength: 'weak' },
        { a: { eventId: 'ev_s1' }, b: { eventId: 'ev_s2' }, similarity: 0.8, reasons: ['negation'], strength: 'strong' },
        { a: { eventId: 'ev_r1' }, b: { eventId: 'ev_r2' }, similarity: 0.8, reasons: ['number-mismatch'], strength: 'weak' },
      ],
    };
    ledger.syncFromScan(rep, new Map());
    const rk = conflictPairKey('ev_r1', 'ev_r2');
    ledger.setVerdict(rk, 'rejected', { note: 'human already rejected' });
    const n = ledger.rejectWeak();
    assert.equal(n, 1);
    assert.equal(ledger.get(conflictPairKey('ev_w1', 'ev_w2')).state, 'rejected');
    assert.equal(ledger.get(conflictPairKey('ev_s1', 'ev_s2')).state, 'pending');
    assert.equal(ledger.get(rk).humanVerdict.note, 'human already rejected');
    // Reopen is still possible.
    ledger.setVerdict(conflictPairKey('ev_w1', 'ev_w2'), 'pending');
    assert.equal(ledger.get(conflictPairKey('ev_w1', 'ev_w2')).state, 'pending');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11117 plugin exposes rejectWeak runtime + route action; panel only shows the bulk button in the weak filter', () => {
  const root = new URL('../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const plugin = fs.readFileSync(path.join(root, 'plugin.js'), 'utf8');
  const routes = fs.readFileSync(path.join(root, 'src', 'webRoutes.js'), 'utf8');
  const client = fs.readFileSync(path.join(root, 'ui', 'client.js'), 'utf8');
  assert.match(plugin, /rejectWeak\(\) \{/);
  assert.match(routes, /action === 'reject-weak'/);
  assert.match(client, /批量驳回弱候选/);
  assert.match(client, /filter === 'weak'\)\s*\n\s*\? h\('button'/);
});
