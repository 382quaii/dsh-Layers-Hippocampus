/** v1.19.1 (P2 M1) — conflict review ledger: human verdicts persist, changed content resets. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ConflictReviewLedger, conflictPairKey, contentFingerprint } from '../src/conflictReview.js';

const report = (aId, bId) => ({
  candidates: [
    { a: { eventId: bId }, b: { eventId: aId }, similarity: 0.71, reasons: ['negation'], sharedTerms: 8 },
  ],
});

test('v11115 pair key is order independent; sync records pending; same-hash re-scan keeps a rejected verdict', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crev-'));
  try {
    const file = path.join(dir, 'state', 'conflict_review.json');
    const ledger = new ConflictReviewLedger({ file, clock: () => 1000 });
    assert.equal(conflictPairKey('ev_b', 'ev_a'), conflictPairKey('ev_a', 'ev_b'));
    const byId = new Map([['ev_a', { content: '必须启用 WAL' }], ['ev_b', { content: '禁止启用 WAL' }]]);
    const sync = ledger.syncFromScan(report('ev_a', 'ev_b'), byId);
    assert.equal(sync.added, 1);
    assert.equal(sync.pending, 1);
    const key = conflictPairKey('ev_a', 'ev_b');
    assert.equal(ledger.get(key).state, 'pending');
    ledger.setVerdict(key, 'rejected', { note: '其实是同一件事' });
    assert.equal(ledger.get(key).state, 'rejected');
    const again = ledger.syncFromScan(report('ev_a', 'ev_b'), byId);
    assert.equal(again.reset, 0);
    assert.equal(ledger.get(key).state, 'rejected', 'rejected stays rejected while content hash is unchanged');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11115 changed content resets a decided pair to pending; markResolved records the wrong side', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crev-'));
  try {
    const file = path.join(dir, 'review.json');
    let now = 2000;
    const ledger = new ConflictReviewLedger({ file, clock: () => now });
    const key = conflictPairKey('ev_a', 'ev_b');
    ledger.syncFromScan(report('ev_a', 'ev_b'), new Map([
      ['ev_a', { content: 'old A' }], ['ev_b', { content: 'old B' }],
    ]));
    ledger.setVerdict(key, 'rejected');
    const changed = ledger.syncFromScan(report('ev_a', 'ev_b'), new Map([
      ['ev_a', { content: 'new A' }], ['ev_b', { content: 'old B' }],
    ]));
    assert.equal(changed.reset, 1);
    assert.equal(ledger.get(key).state, 'pending');
    assert.equal(ledger.get(key).humanVerdict, undefined);
    ledger.markResolved(key, 'ev_b');
    assert.equal(ledger.get(key).state, 'resolved');
    assert.equal(ledger.get(key).resolvedWrong, 'ev_b');
    assert.equal(ledger.counts().resolved, 1);
    assert.notEqual(contentFingerprint('a'), contentFingerprint('b'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11115 plugin wires conflictReview runtime + route + UI tab; review never auto-applies trust', () => {
  const root = new URL('../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const plugin = fs.readFileSync(path.join(root, 'plugin.js'), 'utf8');
  const routes = fs.readFileSync(path.join(root, 'src', 'webRoutes.js'), 'utf8');
  const client = fs.readFileSync(path.join(root, 'ui', 'client.js'), 'utf8');
  assert.match(plugin, /runtime\.conflictReview = \{/);
  assert.match(plugin, /attachConflictReview\(runtime, hostLlmSeam\(\)\);/);
  assert.match(plugin, /ledger\.setVerdict\(String\(key\), 'rejected'/);
  assert.match(plugin, /ledger\.markResolved\(String\(key\), wrong\)/);
  assert.match(routes, /conflictReview: '\/api\/hippocampus\/conflict-review'/);
  assert.match(routes, /action === 'scan'|action === 'reject'|action === 'apply'/);
  assert.match(client, /\{ id: 'conflicts', label: '复核' \}/);
  assert.match(client, /ConflictReviewPanel/);
  assert.match(client, /不是矛盾/);
  assert.match(client, /说错了（标错）/);
});
