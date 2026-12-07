/**
 * v1.11.18 — P8.2 逐组迁移（retention）：四个 L1.5 旋钮改由 schema 表驱动。
 *
 * 之前的四项是手写 Slider；现在键是否存在由宿主 schema 决定，label/hint/range 来自
 * SCHEMA_NUMBER_UI 的 draft 条目。baseline 测试（v11054）保证迁移不会悄悄改变 diff。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { EDITABLE_CONFIG_KEYS } from '../src/webRoutes.js';

const source = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');
const PATHS = [
  'tagTree.midHalfLifeMultiplier',
  'tagTree.midGracePeriodDays',
  'tagTree.pruneBatchSize',
  'tagTree.leafDecayFloor',
];

test('v11055 retention: the four tag-tree knobs are schema-driven', () => {
  for (const path of PATHS) {
    assert.ok(EDITABLE_CONFIG_KEYS.includes(path), `${path} editable`);
    assert.ok(source.includes(`'${path}': {`), `${path} has UI metadata`);
    assert.ok(source.includes(`draft: '${path}'`), `${path} binds its draft path`);
  }
  assert.match(source, /paths: \[\n\s+'tagTree\.midHalfLifeMultiplier',/);
  for (const path of PATHS) {
    assert.equal(source.includes(`edit('${path}'`), false, `${path} must not keep a hand-written edit()`);
  }
});
