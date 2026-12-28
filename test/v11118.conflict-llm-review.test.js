/** v1.19.4 (p2-4) — optional LLM pre-review: default off, cached verdict, reset on content change. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ConflictReviewLedger, conflictPairKey } from '../src/conflictReview.js';

test('v11118 LLM pre-review setting defaults to off and persists; verdict is cached and normalised', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crev-'));
  try {
    const file = path.join(dir, 'review.json');
    const ledger = new ConflictReviewLedger({ file, clock: () => 7000 });
    assert.equal(ledger.getSettings().llmEnabled, false, 'default off');
    const key = conflictPairKey('ev_a', 'ev_b');
    ledger.syncFromScan({ candidates: [{ a: { eventId: 'ev_a' }, b: { eventId: 'ev_b' }, similarity: 0.8, reasons: ['negation'], strength: 'strong' }] }, new Map());
    ledger.setLlmVerdict(key, { verdict: 'contradiction', confidence: 2, why: 'x'.repeat(600) });
    const cached = new ConflictReviewLedger({ file }).get(key).llmVerdict;
    assert.equal(cached.verdict, 'contradiction');
    assert.equal(cached.confidence, 1);
    assert.equal(cached.why.length, 400);
    ledger.setLlmVerdict(key, { verdict: 'made-up', confidence: 'abc' });
    assert.equal(ledger.get(key).llmVerdict.verdict, 'uncertain');
    assert.equal(ledger.get(key).llmVerdict.confidence, 0);
    // The cached advice never changes the review state or applies trust.
    assert.equal(ledger.get(key).state, 'pending');
    ledger.setSettings({ llmEnabled: true });
    assert.equal(new ConflictReviewLedger({ file }).getSettings().llmEnabled, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11118 changed content drops the cached LLM verdict; wiring is inert without explicit opt-in', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crev-'));
  try {
    const ledger = new ConflictReviewLedger({ file: path.join(dir, 'review.json'), clock: () => 9000 });
    const key = conflictPairKey('ev_a', 'ev_b');
    const rep = { candidates: [{ a: { eventId: 'ev_a' }, b: { eventId: 'ev_b' }, similarity: 0.8, reasons: ['negation'], strength: 'strong' }] };
    ledger.syncFromScan(rep, new Map([['ev_a', { content: 'A1' }], ['ev_b', { content: 'B1' }]]));
    ledger.setLlmVerdict(key, { verdict: 'contradiction', confidence: 0.9, why: 'x' });
    ledger.syncFromScan(rep, new Map([['ev_a', { content: 'A2' }], ['ev_b', { content: 'B1' }]]));
    assert.equal(ledger.get(key).llmVerdict, undefined);
    assert.equal(ledger.get(key).state, 'pending');

    const root = new URL('../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
    const plugin = fs.readFileSync(path.join(root, 'plugin.js'), 'utf8');
    const routes = fs.readFileSync(path.join(root, 'src', 'webRoutes.js'), 'utf8');
    const client = fs.readFileSync(path.join(root, 'ui', 'client.js'), 'utf8');
    assert.match(plugin, /async llmReview\(\{ limit = 8 \} = \{\}\) \{/);
    assert.match(plugin, /LLM pre-review is off/);
    assert.match(plugin, /Math\.min\(8, Number\(limit\) \|\| 8\)/);
    assert.match(plugin, /llmSeam\.chat\(\{ system, user, maxTokens: 1600 \}\)/);
    assert.match(routes, /action === 'llm-review'/);
    assert.match(routes, /action === 'llm-setting'/);
    assert.match(client, /LLM 预审（可选，消耗 token）/);
    assert.match(client, /llm-review/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
