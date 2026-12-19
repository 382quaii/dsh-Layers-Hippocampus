/** v1.17.9 (P0-2) — deictic follow-ups borrow context from the previous user message. */

import assert from 'node:assert/strict';
import test from 'node:test';

import { contextualQuery, DEICTIC_PATTERN } from '../src/contextualQuery.js';

test('v11090 short deictic follow-up expands with the previous user text', () => {
  const out = contextualQuery('继续', ['上次的 npm OTP 教训是什么']);
  assert.equal(out.applied, true);
  assert.equal(out.label, 'deictic');
  assert.match(out.text, /上次的 npm OTP 教训是什么/);
  assert.equal(out.original, '继续');
});

test('v11090 residual content is kept while the deictic word is stripped', () => {
  const out = contextualQuery('继续 折叠修复', ['上线前要检查标签清理']);
  assert.equal(out.applied, true);
  assert.match(out.text, /上线前要检查标签清理/);
  assert.match(out.text, /折叠修复/);
  assert.equal(out.text.includes('继续'), false);
});

test('v11090 normal queries, long texts, and missing history are untouched', () => {
  assert.equal(contextualQuery('npm 发布怎么认证', ['之前的话']).applied, false);
  assert.equal(contextualQuery('继续', []).applied, false);
  assert.equal(contextualQuery('', ['之前的话']).applied, false);
  assert.equal(contextualQuery('它'.repeat(1) + 'x'.repeat(40), ['之前的话']).applied, false);
  assert.equal(DEICTIC_PATTERN.test('上次那个'), true);
  assert.equal(DEICTIC_PATTERN.test('nothing here'), false);
});
