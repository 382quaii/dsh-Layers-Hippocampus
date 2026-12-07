/**
 * v1.10.46 — tagTreeCache 的配置归一化漏掉了 `hierarchy` 这个**字符串枚举**。
 *
 * 现象：profile 已设 `tagTree.hierarchy: slash+colon`、`/config` 也返回了它，但每次
 * `maintain` 之后 tag-tree 仍是 106 root / 0 mid。原因在 `TagTreeCache.config()`：
 * 它用一个只认数字的 picker 逐字段取值，字符串字段被静默丢弃 → `rebuildTree` 收到的
 * 永远是默认的 `slash`。
 *
 * 这条测试锁两层：
 *   1. `config()` 原样保留 `slash+colon`，数字字段缺失时仍各自回默认；
 *   2. `rebuild()` 调用 `rebuildTree` 时必须带着 `hierarchy`（静态接线断言）。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { TagTreeCache } from '../src/tagTreeCache.js';
import { tempDir } from './helpers.js';

const SOURCE = fs.readFileSync(new URL('../src/tagTreeCache.js', import.meta.url), 'utf8');

test('v11046 tagTree: config() carries the hierarchy enum through', () => {
  const dir = tempDir('tagtree-hierarchy');
  try {
    const withColon = new TagTreeCache({
      dataDir: dir,
      getConfig: () => ({ tagTree: { hierarchy: 'slash+colon', midHalfLifeMultiplier: 4 } }),
    });
    const resolved = withColon.config();
    assert.equal(resolved.hierarchy, 'slash+colon');
    assert.equal(resolved.midHalfLifeMultiplier, 4);
    assert.equal(resolved.midGracePeriodDays, 30, 'missing numeric knobs keep their defaults');

    const plain = new TagTreeCache({ dataDir: dir, getConfig: () => ({ tagTree: {} }) });
    assert.equal(plain.config().hierarchy, 'slash', 'default stays slash');

    const bogus = new TagTreeCache({ dataDir: dir, getConfig: () => ({ tagTree: { hierarchy: 'weird' } }) });
    assert.equal(bogus.config().hierarchy, 'slash', 'unknown value degrades to the default');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v11046 tagTree: rebuild() passes the hierarchy into rebuildTree', () => {
  assert.match(
    SOURCE,
    /rebuildTree\(\{ events, now, config: \{ midHalfLifeMultiplier: config\.midHalfLifeMultiplier, hierarchy: config\.hierarchy \} \}\)/,
    'the rebuild call must forward the hierarchy',
  );
});
