/**
 * v1.11.14 — P8.2（第一刀）：服务端把"可编辑配置面"变成数据。
 *
 * 设置页此前自己维护一份 key 清单，和服务端 EDITABLE_CONFIG_KEYS 各写一遍，
 * 于是出现"可见但存不下去 / 能存但看不见"。这个端点先消除"哪些键可以保存"的第二份真相；
 * 下一刀再让前端用它驱动渲染与 diff 保存。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { resolveConfig } from '../src/config.js';
import { buildConfigSchema, EDITABLE_CONFIG_KEYS, MEMORY_API } from '../src/webRoutes.js';

test('v11050 schema: every editable key is described exactly once', () => {
  const config = resolveConfig({ dataDir: 'x' });
  const schema = buildConfigSchema(config);
  assert.equal(schema.length, EDITABLE_CONFIG_KEYS.length);
  assert.deepEqual(schema.map((entry) => entry.path), [...EDITABLE_CONFIG_KEYS]);
  assert.equal(MEMORY_API.configSchema, '/api/hippocampus/config/schema');
});

test('v11050 schema: types and groups are derived from the resolved config', () => {
  const config = resolveConfig({ dataDir: 'x' });
  const byPath = new Map(buildConfigSchema(config).map((entry) => [entry.path, entry]));
  assert.equal(byPath.get('briefing').type, 'boolean');
  assert.equal(byPath.get('context.maxTokens').type, 'number');
  assert.equal(byPath.has('context.mode'), false, '运行模式已移除，schema 不应再暴露');
  assert.equal(byPath.get('tools.disabled').type, 'array');
  assert.equal(byPath.get('context.smartPrune.threshold').group, 'context');
  assert.equal(byPath.get('index.maxPostingsPerTag').group, 'index');
  for (const entry of byPath.values()) assert.equal(entry.editable, true);
});

test('v11050 schema: the route is registered as an exact GET path', () => {
  const source = fs.readFileSync(new URL('../src/webRoutes.js', import.meta.url), 'utf8');
  assert.match(source, /path: MEMORY_API\.configSchema, handler: configSchemaHandler/);
  assert.match(source, /config schema is read-only; use GET/);
});
