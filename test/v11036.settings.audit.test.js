/**
 * v1.10.36 — 设置页配置审计：A 批新增的五个开关此前**存不进**宿主。
 *
 * 现场（2026-12-06）：`context.compaction.mode`、`handoff.mode`、
 * `context.liveCompact.toolResultChars`、`context.liveCompact.protectTurns`、
 * `context.smartPrune.includeAssistant` 都能被 `resolveConfig` 解析，却不在
 * `EDITABLE_CONFIG_KEYS` 里 —— `validatePatch` 会直接拒绝，设置页要么报错要么静默无效。
 *
 * 这条测试同时建立**防漂移**：UI 的 save() 里出现的每一个 patch key 都必须在可编辑清单里。
 * 以后再往 save() 加键而忘了加清单，会在这里直接红。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { resolveConfig } from '../src/config.js';
import { EDITABLE_CONFIG_KEYS, validatePatch } from '../src/webRoutes.js';

const root = path.join(import.meta.dirname, '..');
const client = fs.readFileSync(path.join(root, 'ui', 'client.js'), 'utf8');

const NEW_KEYS = [
  'context.compaction.mode',
  'context.liveCompact.toolResultChars',
  'context.liveCompact.protectTurns',
  'context.smartPrune.includeAssistant',
  'handoff.mode',
];

test('v11036 settings audit: the A-batch knobs are editable and nest correctly', () => {
  const patch = {
    'context.compaction.mode': 'host',
    'context.liveCompact.toolResultChars': 0,
    'context.liveCompact.protectTurns': 5,
    'context.smartPrune.includeAssistant': true,
    'handoff.mode': 'relay',
  };
  for (const key of NEW_KEYS) assert.ok(EDITABLE_CONFIG_KEYS.includes(key), `${key} must be editable`);
  assert.deepEqual(validatePatch(patch), {
    context: {
      compaction: { mode: 'host' },
      liveCompact: { toolResultChars: 0, protectTurns: 5 },
      smartPrune: { includeAssistant: true },
    },
    handoff: { mode: 'relay' },
  });
});

test('v11036 settings audit: the resolver accepts the same values', () => {
  const resolved = resolveConfig({
    dataDir: 'x',
    context: {
      compaction: { mode: 'host' },
      liveCompact: { toolResultChars: 0, protectTurns: 5 },
      smartPrune: { includeAssistant: true },
    },
    handoff: { mode: 'relay' },
  });
  assert.equal(resolved.context.compaction.mode, 'host');
  assert.equal(resolved.context.liveCompact.toolResultChars, 0);
  assert.equal(resolved.context.liveCompact.protectTurns, 5);
  assert.equal(resolved.context.smartPrune.includeAssistant, true);
  assert.equal(resolved.handoff.mode, 'relay');
});

test('v11036 settings audit: the draft reads them and the save() patch sends them', () => {
  // v1.10.36 + test B5: the form must NOT invent defaults — it reads exactly what
  // GET /config sends (the resolver already filled them in).
  assert.match(client, /compactionMode: config\.context\?\.compaction\?\.mode,/);
  assert.match(client, /liveCompactToolResultChars: Number\(config\.context\?\.liveCompact\?\.toolResultChars\)/);
  assert.match(client, /liveCompactProtectTurns: Number\(config\.context\?\.liveCompact\?\.protectTurns\)/);
  assert.match(client, /smartPruneIncludeAssistant: Boolean\(config\.context\?\.smartPrune\?\.includeAssistant\)/);
  assert.match(client, /mode: config\.handoff\?\.mode,/);
  // save() sends them back
  for (const key of NEW_KEYS) assert.ok(client.includes(`'${key}':`), `save() must send ${key}`);
});

test('v11036 settings audit: every key save() sends is editable over HTTP', () => {
  const start = client.indexOf('const buildPatch = (source) => ({');
  const end = client.indexOf('};', start);
  assert.ok(start > 0 && end > start, 'save() patch block must exist');
  const block = client.slice(start, end);
  const keys = [...new Set([...block.matchAll(/'([a-zA-Z][a-zA-Z0-9.]*)':/g)].map((m) => m[1]))];
  assert.ok(keys.length > 50, `expected the full patch list, got ${keys.length}`);
  const offenders = keys.filter((key) => key !== '_' && !EDITABLE_CONFIG_KEYS.includes(key));
  assert.deepEqual(offenders, [], `save() sends keys the route rejects: ${offenders.join(', ')}`);
});
