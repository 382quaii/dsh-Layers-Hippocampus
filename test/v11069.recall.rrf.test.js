/** v1.12.1 — P13.2 RRF 多路融合（默认 weighted，可选 rrf）。 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveConfig } from '../src/config.js';
import { reciprocalRankFusion, RRF_ROUTE_WEIGHTS } from '../src/retrieval.js';
import { makeMemory, T0 } from './helpers.js';

const hit = (eventId, overrides = {}) => ({
  eventId,
  lexical: 0,
  tagAffinity: 1,
  salience: 0.5,
  score: 0.5,
  anchorTime: T0,
  ...overrides,
});

test('v11069 RRF: a tag+recent+salient hit can outrank a slightly better pure-text hit', () => {
  const a = hit('a', { lexical: 1, tagAffinity: 1, salience: 0.1, anchorTime: T0 - 90 * 86_400_000 });
  const b = hit('b', { lexical: 0.8, tagAffinity: 2, salience: 0.9, anchorTime: T0 });
  const fused = reciprocalRankFusion([a, b]);
  assert.deepEqual(fused.map((entry) => entry.eventId), ['b', 'a']);
  // Routes the hit cannot speak about must not contribute.
  assert.equal(RRF_ROUTE_WEIGHTS.text, 1);
});

test('v11069 RRF: pinned wins, and an empty list stays empty', () => {
  const normal = hit('n', { lexical: 1, salience: 0.9, anchorTime: T0 });
  const pinned = hit('p', { lexical: 0, pinned: true, salience: 0.1, anchorTime: T0 - 90 * 86_400_000 });
  const fused = reciprocalRankFusion([normal, pinned]);
  assert.equal(fused[0].eventId, 'p');
  assert.deepEqual(reciprocalRankFusion([]), []);
});

test('v11069 config/retrieval: fusion is validated and defaults to weighted', () => {
  assert.equal(resolveConfig({}).retrieval.fusion, 'weighted');
  assert.equal(resolveConfig({ retrieval: { fusion: 'rrf' } }).retrieval.fusion, 'rrf');
  assert.throws(() => resolveConfig({ retrieval: { fusion: 'borda' } }), /fusion/);
});

test('v11069 recall under rrf still finds fuzzy matches and keeps no-match honest', async () => {
  const { memory, cleanup } = await makeMemory({ policy: { retrieval: { fusion: 'rrf' } } });
  try {
    await memory.remember({ content: '发布门禁要加退避，避免高峰期把主库打满', tags: ['lesson:deploy'], salience: 0.7, eventTime: T0 });
    const typed = await memory.recall({ text: '发布门禁要加退壁', topK: 3 });
    assert.ok(typed.hits.length >= 1);
    const unrelated = await memory.recall({ text: '周末去哪里吃饭', topK: 3 });
    assert.equal(unrelated.noMatch, true);
    assert.equal(unrelated.hits.length, 0);
  } finally {
    cleanup();
  }
});
