/**
 * v1.10.10 — P1-C：同名不同义（同一件事的 3–5 份实现）。
 *
 * 这一版只做**合并 + 不变量**，不改任何已有数据的语义：
 *   C1  `canonicalJson` 两份（`util.sortKeys` 版 vs `identity` 版）必须给出同样的字节。
 *       它们唯一的真实差异是浮点噪声：`0.1+0.2` 在前者是 0.30000000000000004，在后者是 0.3。
 *       同一个内容两个 hash，正是这条被列出来的原因。
 *   C2  `hashPolicy()` 的产出是**已落盘**的（index 的 `policyHash`），合并不得改动它。
 *   C3  `isPlainObject` 只能有一份实现（现在 config / dream / policy 各写一遍）。
 *   C4  `canonicalTag` 只能有一个定义（buildIndex 那份），`pureApi` 里那个纯小写的必须改名——
 *       它不是"canonical"，它只是"查表用的 key"。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { canonicalJson as utilJson } from '../src/util.js';
import { canonicalJson as identityJson } from '../src/identity.js';
import { hashPolicy, resolvePolicy } from '../src/policy.js';

/* ------------------------------------------------------------------ C1 */

test('C1 the two canonicalJson implementations produce identical bytes', () => {
  const fixtures = [
    { a: 1, b: [1, 2, { c: 3 }], d: 'x' },
    { n: 0.1 + 0.2 },
    { n: -0, m: 1.5, k: undefined },
    { nested: { z: 1, y: [{ q: 0.30000000000000004 }] } },
  ];
  for (const fixture of fixtures) {
    assert.equal(utilJson(fixture), identityJson(fixture), `diverged on ${JSON.stringify(fixture)}`);
  }
});

/* ------------------------------------------------------------------ C2 */

test('C2 merging the canonical serialisers does not move a persisted digest', () => {
  // Captured BEFORE the merge (v1.10.9): the index writes this into `policyHash`.
  assert.equal(hashPolicy(resolvePolicy({})), '9767b691334aa9fb');
});

/* ------------------------------------------------------------------ C3 */

test('C3 isPlainObject has exactly one definition', () => {
  const files = fs.readdirSync(new URL('../src/', import.meta.url), { withFileTypes: true });
  const offenders = [];
  const scan = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, dir);
      if (entry.isDirectory()) {
        scan(full);
        continue;
      }
      if (!entry.name.endsWith('.js')) continue;
      const text = fs.readFileSync(full, 'utf8');
      if (/function isPlainObject\s*\(/.test(text) && !full.pathname.endsWith('/src/util.js')) {
        offenders.push(full.pathname.split('/src/')[1]);
      }
    }
  };
  scan(new URL('../src/', import.meta.url));
  void files;
  assert.deepEqual(offenders, [], 'copies of isPlainObject outside util.js');
});

/* ------------------------------------------------------------------ C4 */

test('C4 canonicalTag is defined once; the lookup-key helper is named as such', () => {
  const read = (rel) => fs.readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');
  assert.ok(/export function canonicalTag/.test(read('index/buildIndex.js')), 'the real one still lives here');
  assert.ok(!/function canonicalTag/.test(read('db/pureApi.js')), 'pureApi must not redefine canonicalTag');
  assert.ok(/function tagKey/.test(read('db/pureApi.js')), 'its lowercase helper is a lookup key, not a canonical tag');
});
