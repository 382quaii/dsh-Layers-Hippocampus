/** v1.17.8 (P0-1) — recall auto-relax: pure plan + strict path untouched. */

import assert from 'node:assert/strict';
import test from 'node:test';

import { relaxationPlan, relaxBigrams, splitTerms } from '../src/queryRelax.js';

test('v11089 splitTerms / relaxBigrams / plan basics', () => {
  assert.deepEqual(splitTerms('alpha, beta  gamma'), ['alpha', 'beta', 'gamma']);
  const grams = relaxBigrams('折叠为什么失效');
  assert.ok(grams.includes('折叠') && grams.includes('失效'));
  assert.ok(grams.length >= 2);
  assert.deepEqual(relaxationPlan({ text: '单字' }), [], 'a single term with no bigram room generates nothing');
});

test('v11089 the relaxation order drops filters first, then terms, then OR terms', () => {
  const plan = relaxationPlan({
    text: 'red shield npm publish error detail',
    tags: ['lesson:npm-publish'],
    excludeTags: ['old:tag'],
    before: 1000,
    after: 500,
    pinned: true,
  });
  const labels = plan.map((step) => step.label);
  assert.deepEqual(labels.slice(0, 4), ['drop-time', 'drop-exclude', 'drop-tags', 'drop-pinned']);
  assert.ok(labels.includes('fewer-terms'));
  assert.ok(labels.some((label) => label.startsWith('or-term:')));
  // cumulative: the fewer-terms step has no filters left and fewer terms than the original
  const fewer = plan.find((step) => step.label === 'fewer-terms');
  assert.deepEqual(fewer.tags, []);
  assert.deepEqual(fewer.excludeTags, []);
  assert.equal(Number.isFinite(fewer.before), false);
  assert.ok(fewer.text.split(' ').length < 5);
  // every variant is a plain object with the full shape
  for (const step of plan) {
    assert.equal(typeof step.text, 'string');
    assert.ok(Array.isArray(step.tags));
    assert.ok(Array.isArray(step.excludeTags));
  }
});

test('v11089 Chinese-only queries get an OR-bigram relaxation', () => {
  const plan = relaxationPlan({ text: '折叠为什么失效', tags: [], excludeTags: [], before: NaN, after: NaN, pinned: null });
  const bigram = plan.find((step) => step.label === 'or-bigrams');
  assert.ok(bigram, 'a CJK run with no spaces yields an OR-bigram variant');
  assert.ok(bigram.text.split(' ').length <= 6);
  assert.ok(bigram.text.includes('折叠') || bigram.text.includes('失效'));
});
