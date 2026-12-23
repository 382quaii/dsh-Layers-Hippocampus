/** v1.19.0 — same-subject conflict flags + dead-end memory annotations. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { TrustLedger, contentFingerprint } from '../src/trust.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'trust2-')); }

test('v11098 same subject + different content flags both conflict/needs_recheck; same content does not', () => {
  const dir = tmp();
  try {
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => 500 });
    ledger.record('ev_1', { subject: '字幕内容', contentHash: contentFingerprint('小米 SU7 电池') });
    ledger.record('ev_2', { subject: '字幕内容', contentHash: contentFingerprint('小米 SU7 电池') });
    assert.equal(ledger.get('ev_1').conflict, undefined, 'same content is not a conflict');
    assert.equal(ledger.get('ev_1').status, 'active');

    ledger.record('ev_3', { subject: '字幕内容', contentHash: contentFingerprint('另一个视频的内容') });
    assert.equal(ledger.get('ev_1').status, 'needs_recheck');
    assert.equal(ledger.get('ev_1').conflict, true);
    assert.deepEqual(ledger.get('ev_1').conflictWith, ['ev_3']);
    assert.equal(ledger.get('ev_3').status, 'needs_recheck');
    assert.equal(ledger.get('ev_3').conflict, true);

    const result = { hits: [{ eventId: 'ev_1' }, { eventId: 'ev_3' }] };
    ledger.applyToRecall(result);
    assert.equal(result.hits[0].trust.conflict, true);
    assert.equal(result.hits[0].trust.needsRecheck, true);
    assert.equal(result.hits[0].trust.conflictWith[0], 'ev_3');
    assert.ok(result.notes.includes('conflict:2'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11098 superseding the old claim resolves the conflict and reactivates the replacement', () => {
  const dir = tmp();
  try {
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => 600 });
    ledger.record('ev_old', { subject: '字幕：这个视频是什么内容', contentHash: contentFingerprint('电动车电池') });
    ledger.record('ev_new', { subject: '字幕：这个视频是什么内容', contentHash: contentFingerprint('正确的字幕内容') });
    assert.equal(ledger.get('ev_new').status, 'needs_recheck');
    ledger.supersede('ev_old', 'ev_new', { reason: 'wrong subtitle' });
    assert.equal(ledger.get('ev_old').status, 'superseded');
    assert.equal(ledger.get('ev_new').conflict, false);
    assert.deepEqual(ledger.get('ev_new').conflictWith, []);
    assert.equal(ledger.get('ev_new').status, 'active');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11098 dead-end memory keeps attempts and is annotated on recall', () => {
  const dir = tmp();
  try {
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => 700 });
    ledger.record('ev_dead', {
      provenance: 'tool_observation',
      source: 'bilibili:BV1',
      deadEnd: true,
      attempts: [{ what: 'faster-whisper small', result: '同音错字', error: null, at: 1, evidence: 't.txt' }],
    });
    const e = ledger.get('ev_dead');
    assert.equal(e.deadEnd, true);
    assert.equal(e.attempts.length, 1);
    assert.equal(e.attempts[0].what, 'faster-whisper small');
    const result = { hits: [{ eventId: 'ev_dead' }] };
    ledger.applyToRecall(result);
    assert.equal(result.hits[0].trust.deadEnd, true);
    assert.equal(result.hits[0].trust.attempts[0].error, null);
    assert.ok(result.notes.includes('dead-end:1'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11098 plugin exposes subject/dead_end/attempts and passes fingerprint + attempts into the ledger', () => {
  const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(plugin, /subject: \{ type: 'string'/);
  assert.match(plugin, /dead_end: \{ type: 'boolean'/);
  assert.match(plugin, /attempts: \{ type: 'array'/);
  assert.match(plugin, /contentHash: typeof args\.content === 'string' \? contentFingerprint\(args\.content\) : null/);
  assert.match(plugin, /deadEnd: args\.dead_end === true/);
  assert.match(plugin, /attempts: args\.attempts/);
});
