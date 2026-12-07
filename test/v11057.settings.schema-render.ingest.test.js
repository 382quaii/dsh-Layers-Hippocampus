/**
 * v1.11.20 — P8.2 逐组迁移（ingest：Dream / L2 合并），并修掉"设置区整块空白"。
 *
 * 现场：`L2.5 趋势隔离` 一节是空的。根因不是 schema 缺 temp，而是 `settingsBag` 没带
 * `configSchema` —— `SchemaNumberFields` 收到的 schema 是 undefined，过滤掉全部路径，
 * 于是所有 schema 驱动的控件一起消失（用户看到的"其他的也不可见"）。
 *
 * 修法：把 `configSchema` 放进 bag；另外 schema 为空时退化为"按 UI 表全部渲染"，
 * 老宿主/请求失败也不会让控件整体消失。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { resolveConfig } from '../src/config.js';
import { uiConfig } from '../index.js';
import { buildConfigSchema, EDITABLE_CONFIG_KEYS } from '../src/webRoutes.js';

const source = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');

const INGEST_PATHS = [
  'dream.minGroupSize',
  'dream.maxGroupsPerRun',
  'dream.maxSummaryChars',
  'dream.maxSourceChars',
  'dream.maxEventsPerGroup',
  'dream.llmTimeoutMs',
  'dream.failureThreshold',
  'dream.cooldownMinutes',
  'dream.compensateAfterHours',
  'l2Merge.minGroupSize',
  'l2Merge.maxGroupsPerRun',
  'l2Merge.maxSummaryChars',
];

test('v11057 the bag carries the schema and the renderer degrades safely', () => {
  const bagStart = source.indexOf('const settingsBag = {');
  const bagEnd = source.indexOf('};', bagStart);
  assert.ok(bagStart > 0 && bagEnd > bagStart);
  assert.match(source.slice(bagStart, bagEnd), /\bconfigSchema,/, 'the bag must carry configSchema');
  assert.match(source, /const schemaKnown = schema\.length > 0;/);
  assert.match(source, /!schemaKnown \|\| schema\.some\(/, 'empty schema renders from the UI table');
});

test('v11057 Dream / L2 numeric knobs are schema-driven', () => {
  for (const path of INGEST_PATHS) {
    assert.ok(EDITABLE_CONFIG_KEYS.includes(path), `${path} editable`);
    assert.ok(source.includes(`'${path}': {`), `${path} has UI metadata`);
    assert.ok(source.includes(`draft: '${path}'`), `${path} binds its draft path`);
    assert.equal(source.includes(`edit('${path}'`), false, `${path} must not keep a hand-written edit()`);
  }
  assert.match(source, /paths: \[\n\s+'dream\.minGroupSize',/);
  assert.match(source, /paths: \['l2Merge\.minGroupSize'/);
});

test('v11057 the schema endpoint keeps types for the uiConfig projection', () => {
  // The endpoint reads the live uiConfig; if that projection loses a group the client
  // filters its controls away (exactly the empty-section bug). Pin the types.
  const schema = buildConfigSchema(uiConfig(resolveConfig({ dataDir: 'x' })));
  const byPath = new Map(schema.map((entry) => [entry.path, entry.type]));
  for (const path of INGEST_PATHS) assert.equal(byPath.get(path), 'number', `${path} type`);
  assert.equal(byPath.get('temp.ttlDays'), 'number');
  assert.equal(byPath.get('temp.promotionWindowDays'), 'number');
});
