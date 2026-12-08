/**
 * v1.11.24 — P13.M1：中文 2-gram 打分 + 词面候选前置。
 *
 * 目标（P13.0 基线）：recall@5 从 6.7% 提到 ≥50%，严格路径不回退。
 * 这里只锁 scorer 的语义（纯函数）；端到端指标由 `v120.p13-baseline.test.js` 守。
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { cjkGrams, textMatchScore } from '../src/retrieval.js';

test('v11061 cjkGrams: CJK runs become 2-grams, latin/digits are ignored here', () => {
  const grams = cjkGrams('发布门禁要加退避');
  assert.deepEqual([...grams].sort(), ['加退', '发布', '布门', '禁要', '要加', '门禁', '退避'].sort());
  assert.equal(grams.has('发布'), true);
  assert.equal(grams.has('退避'), true);
  assert.equal(cjkGrams('abc 123').size, 0);
});

test('v11061 textMatchScore: exact substring is 1; typo/reorder degrade, unrelated is low', () => {
  const content = '发布门禁要加退避，避免高峰期把主库打满';
  assert.equal(textMatchScore('发布门禁要加退避', content), 1);
  // one wrong char: 8 of 9 bigrams still match
  const typo = textMatchScore('发布门禁要加退壁', content);
  assert.ok(typo >= 0.7 && typo < 1, `typo score ${typo}`);
  // reorder: last chunk moved to the front
  const reorder = textMatchScore('把主库打满发布门禁要加退避', content);
  assert.ok(reorder > 0.4, `reorder score ${reorder}`);
  // unrelated CJK
  assert.ok(textMatchScore('周末去哪里吃饭', content) < 0.25);
  // latin tokens keep working via token overlap
  assert.ok(textMatchScore('retry backoff', 'retry with exponential backoff') > 0.4);
  assert.equal(textMatchScore('', content), 0);
});
