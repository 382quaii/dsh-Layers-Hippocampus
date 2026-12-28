/** v1.20.1/2 (P6-rrf / P6-query) — hard-hit lock in RRF and strict constraints for hard identifiers. */

import assert from 'node:assert/strict';
import test from 'node:test';

import { detectQueryConstraints, reciprocalRankFusion } from '../src/retrieval.js';
import { makeMemory } from './helpers.js';

test('v11120 reciprocalRankFusion lets lexical hits through first; a tag/salience-only hit cannot displace a text hit', () => {
  const hits = [
    { eventId: 'noise', score: 0.9, lexical: 0, tagAffinity: 3.0, salience: 1, anchorTime: 99 },
    { eventId: 'text', score: 0.5, lexical: 0.5, tagAffinity: 1, salience: 0.3, anchorTime: 1 },
    { eventId: 'text2', score: 0.4, lexical: 0.2, tagAffinity: 1, salience: 0.3, anchorTime: 1 },
  ];
  const fused = reciprocalRankFusion(hits);
  assert.deepEqual(fused.map((h) => h.eventId), ['text', 'text2', 'noise']);
  assert.equal(fused.length, hits.length);
  assert.equal(fused[fused.length - 1].eventId, 'noise', 'non-lexical hits are kept as a tail, not dropped');
});

test('v11120 detectQueryConstraints: hard identifiers set strict; generic words and Chinese aliases do not', () => {
  const strict = detectQueryConstraints('版本 v2.6.1 发布说明中重点修复了什么？');
  assert.equal(strict.strict, true);
  assert.deepEqual(strict.anchors, ['v2.6.1']);
  assert.equal(strict.negation, false);
  assert.equal(detectQueryConstraints('“星澜网关”的接口限流阈值是多少？').strict, false);
  const neg = detectQueryConstraints('不要用 WAL 模式的默认配置是什么？');
  assert.equal(neg.strict, true);
  assert.equal(neg.negation, true);
});

test('v11120 strict anchored recall only returns hits that actually contain the hard anchor', async () => {
  const { memory, cleanup } = await makeMemory({});
  try {
    await memory.remember({ content: '发布说明 v2.5.0：版本发布说明重点整理热更新框架与配置加载流程，完成常规迁移修复。', tags: ['bench'], salience: 0.6, eventTime: '2026-10-10T10:00:00.000Z' });
    await memory.remember({ content: '发布说明 v2.6.1：修复向量分库双写漂移并收紧热更新回退判定，确保迁移期间零配置丢失。', tags: ['bench'], salience: 0.6, eventTime: '2026-11-25T10:00:00.000Z' });
    const result = await memory.recall({ text: '版本 v2.6.1 发布说明中重点修复了什么？', topK: 5 });
    assert.equal(result.hits[0].exactAnchors?.[0], 'v2.6.1');
    assert.equal(result.hits.every((h) => (h.exactAnchors?.length ?? 0) > 0), true);
    assert.ok(result.notes.includes('query-constraint:anchors'));
  } finally { await cleanup(); }
});
