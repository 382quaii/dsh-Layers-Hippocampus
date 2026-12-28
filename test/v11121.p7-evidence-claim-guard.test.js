/** v1.20.1 — P7 claimKind / whyMatched / work-mode read-only / admin healthreport+export */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { TrustLedger } from '../src/trust.js';
import { explainHit } from '../src/retrieval.js';
import { updateWorkDoc, removeWorkDoc } from '../src/workMode.js';
import { evaluateWorkModeReadOnly } from '../src/workGuard.js';
import { makeMemory } from './helpers.js';

test('v11121 claimKind: hypothesis/fiction are not injected as facts by default; include_non_fact returns them flagged', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-'));
  try {
    const ledger = new TrustLedger({ file: path.join(dir, 'trust.json'), clock: () => 1000 });
    ledger.record('ev_fact', { provenance: 'user_explicit', claimKind: 'fact' });
    ledger.record('ev_hyp', { provenance: 'user_explicit', claimKind: 'hypothesis' });
    ledger.record('ev_fic', { provenance: 'user_explicit', claimKind: 'fiction' });

    const out = { hits: [{ eventId: 'ev_fact', score: 1 }, { eventId: 'ev_hyp', score: 0.9 }, { eventId: 'ev_fic', score: 0.8 }] };
    ledger.applyToRecall(out);
    assert.deepEqual(out.hits.map((h) => h.eventId), ['ev_fact']);
    assert.equal(out.nonFactFiltered, 2);
    assert.ok(out.notes.includes('non-fact-filtered:2'));

    const all = { hits: [{ eventId: 'ev_hyp', score: 0.9 }, { eventId: 'ev_fic', score: 0.8 }] };
    ledger.applyToRecall(all, { includeNonFact: true });
    assert.equal(all.hits.length, 2);
    assert.equal(all.hits[0].trust.claimKind, 'hypothesis');
    assert.equal(all.hits[1].trust.claimKind, 'fiction');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11121 whyMatched explains anchors/text/tag/pinned signals from the hit itself', () => {
  assert.deepEqual(explainHit({ exactAnchors: ['v2.6.1'], lexical: 0.5, tagAffinity: 1.2, pinned: true }), ['anchor:v2.6.1', 'text:50%', 'tag:1.20', 'pinned']);
  assert.deepEqual(explainHit({ lexical: 0, tagAffinity: 1 }), ['salience']);
});

test('v11121 work mode read-only guard: file-editing tools denied while a dossier exists, reads and other sessions allowed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workguard-'));
  try {
    updateWorkDoc(dir, 'session-abc', { goal: '只读任务' });
    assert.match(evaluateWorkModeReadOnly({ name: 'write', sessionId: 'session-abc' }, dir), /工作模式只读/);
    assert.match(evaluateWorkModeReadOnly({ name: 'apply_patch', session: { id: 'abc' } }, dir), /工作模式只读/);
    assert.equal(evaluateWorkModeReadOnly({ name: 'read', sessionId: 'session-abc' }, dir), undefined);
    assert.equal(evaluateWorkModeReadOnly({ name: 'memory_work', sessionId: 'session-abc' }, dir), undefined);
    assert.equal(evaluateWorkModeReadOnly({ name: 'write', sessionId: 'session-other' }, dir), undefined);
    assert.equal(evaluateWorkModeReadOnly({ name: 'write' }, dir), undefined);
    removeWorkDoc(dir, 'session-abc');
    assert.equal(evaluateWorkModeReadOnly({ name: 'write', sessionId: 'session-abc' }, dir), undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11121 plugin wires the new admin actions and the work guard', () => {
  const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(plugin, /evaluateWorkModeReadOnly\(execution, config\.dataDir\)/);
  assert.match(plugin, /action === 'healthreport'/);
  assert.match(plugin, /action === 'export_portable'/);
  assert.match(plugin, /claim_kind: \{ type: 'string'/);
  assert.match(plugin, /include_non_fact: \{ type: 'boolean'/);
  assert.match(plugin, /claimKind: args\.claim_kind/);
});
