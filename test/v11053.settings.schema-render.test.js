/**
 * v1.11.17 — P8.2 第三刀（第二步）：schema 驱动渲染（试点）。
 *
 * 试点范围：context 的五条阈值/比例线。宿主 schema 决定"键存在 + 类型"，
 * 客户端只保留一张 UI 元数据表（label/hint/min/max/step/alias），控件由它生成。
 *
 * 顺带修掉一个真 bug：`context.smartPrune.threshold` 与 `hardStopRatio` 一直是
 * "进了 draft、没有控件、也没有进 buildPatch"——界面上看不见、保存也发不出去。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { EDITABLE_CONFIG_KEYS } from '../src/webRoutes.js';

const source = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');

const PILOT_PATHS = [
  'context.threshold',
  'context.smartPrune.onceFoldAt',
  'context.smartPrune.threshold',
  'context.smartPrune.hardStopRatio',
  'context.autoRolloverThreshold',
];

test('v11053 pilot: the UI table only covers keys the host publishes', () => {
  for (const path of PILOT_PATHS) {
    assert.ok(EDITABLE_CONFIG_KEYS.includes(path), `${path} must be editable`);
    assert.ok(source.includes(`'${path}': {`), `${path} must have UI metadata`);
  }
  assert.match(source, /const SCHEMA_NUMBER_UI = Object\.freeze\(\{/);
});

test('v11053 pilot: controls are generated from the schema, not hand-written JSX', () => {
  assert.match(source, /function SchemaNumberFields\(\{ bag, paths \}\)/);
  assert.match(source, /schema\.some\(\(entry\) => entry && entry\.path === path && entry\.type === 'number'\)/);
  assert.match(source, /\.\.\.SchemaNumberFields\(\{ bag, paths: \['context\.threshold'\] \}\)/);
  assert.match(source, /\.\.\.SchemaNumberFields\(\{ bag, paths: \['context\.autoRolloverThreshold'\] \}\)/);
  // The old hand-written blocks are gone (the alias table may keep the same label text,
  // but the direct edit() bindings that only existed in those blocks must not).
  assert.equal(source.includes("edit('context.smartPruneOnceFoldAt'"), false);
  assert.equal(source.includes("edit('context.autoRolloverThreshold'"), false);
});

test('v11053 pilot: the two previously unsaved fold knobs now reach buildPatch', () => {
  assert.match(source, /'context\.smartPrune\.threshold': Number\(source\.context\.smartPruneThreshold\)/);
  assert.match(source, /'context\.smartPrune\.hardStopRatio': Number\(source\.context\.smartPruneHardStop\)/);
});
