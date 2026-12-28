/** v1.20.0 (P6-anchor) — hard identifiers in a query outrank generic bigram overlap. */

import assert from 'node:assert/strict';
import test from 'node:test';

import { extractHardAnchors, anchorMatches } from '../src/retrieval.js';
import { makeMemory } from './helpers.js';

test('v11119 extractHardAnchors keeps versions/codes/paths/flags and drops generic words + quoted aliases', () => {
  assert.deepEqual(extractHardAnchors('版本 v2.6.1 发布说明中重点修复了什么？'), ['v2.6.1']);
  assert.deepEqual(extractHardAnchors('触发 ECHO_VECTOR_STALE 错误码的精确条件？'), ['echo_vector_stale']);
  assert.deepEqual(extractHardAnchors('Rust 编译传入 --remap-path-prefix 参数用途？').sort(), ['remap-path-prefix', 'rust'].sort().filter((x) => x !== 'rust'));
  assert.deepEqual(extractHardAnchors('上下文有效预算默认比例 budgetRatio 现在改为多少？'), ['budgetratio']);
  assert.deepEqual(extractHardAnchors('“星澜网关”的接口限流阈值是多少？'), []);
  assert.deepEqual(extractHardAnchors('SQLite 的 journal_mode 现在默认什么？').sort(), ['journal_mode']);
  // Separator-insensitive: camelCase anchor matches UPPER_SNAKE content.
  assert.deepEqual(anchorMatches(['budgetratio'], '预算比例升级：DEFAULT_BUDGET_RATIO 最新调整为 0.90'), ['budgetratio']);
  assert.deepEqual(anchorMatches(['v2.6.1'], '发布说明 v2.6.1：修复…'), ['v2.6.1']);
});

test('v11119 a hit with the exact version anchor is promoted over a higher-scoring near-duplicate distractor', async () => {
  const { memory, cleanup } = await makeMemory({});
  try {
    // Distractor: same words, wrong version, higher lexical overlap with the query.
    await memory.remember({
      content: '发布说明 v2.5.0：版本发布说明重点整理热更新框架与配置加载流程，完成常规迁移修复。',
      tags: ['bench'], salience: 0.6, eventTime: '2026-10-10T10:00:00.000Z',
    });
    const right = await memory.remember({
      content: '发布说明 v2.6.1：修复向量分库双写漂移并收紧热更新回退判定，确保迁移期间零配置丢失。',
      tags: ['bench'], salience: 0.6, eventTime: '2026-11-25T10:00:00.000Z',
    });
    const result = await memory.recall({ text: '版本 v2.6.1 发布说明中重点修复了什么？', topK: 5 });
    assert.equal(result.hits[0].eventId, right.eventId);
    assert.deepEqual(result.hits[0].exactAnchors, ['v2.6.1']);
    assert.ok(result.hits.every((hit) => (hit.exactAnchors?.length ?? 0) > 0), 'strict anchored query drops unanchored noise');
    assert.ok(result.hits[0].score < 0.46, 'promotion is positional, the raw score is untouched');
  } finally { await cleanup(); }
});
