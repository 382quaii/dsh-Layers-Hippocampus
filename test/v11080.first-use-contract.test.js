/** v1.16.2 — first-use contract for unfamiliar models: prose section, description example, time filters. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');

test('v11080 every session gets the memory usage contract (static section)', () => {
  assert.match(plugin, /name: 'memory:contract'/);
  assert.match(plugin, /order: 2456/);
  assert.ok(plugin.includes('【记忆使用契约】'));
  assert.ok(plugin.includes('noMatch:true 或 hits 为空'));
  assert.ok(plugin.includes('不要编造'));
  assert.ok(plugin.includes('Hard Lessons'));
  assert.ok(plugin.includes('_recall({text:"关键词"})'));
});

test('v11080 recall description leads with when-to-use and an example', () => {
  assert.ok(plugin.includes('USE FIRST when the user refers to the past'));
  assert.ok(plugin.includes('Start simple: {"text":"关键词"}'));
  assert.ok(plugin.includes('say you did not find it — never invent'));
  // still documents the raw path further down
  assert.match(plugin, /mode\s*[=:]\s*"deep_raw"/);
});

test('v11080 indexed recall takes before/after and hints on noMatch', () => {
  assert.match(plugin, /before: \{ type: 'string', description: 'indexed recall only/);
  assert.match(plugin, /after: \{ type: 'string', description: 'indexed recall only/);
  assert.match(plugin, /const beforeMs = args\.before/);
  assert.match(plugin, /r\.hits = \(r\.hits \?\? \[\]\)\.filter/);
  // v1.17.8: the relaxed retry path is explicit and never silent.
  assert.ok(plugin.includes("result.notes = [...(result.notes ?? []), 'relaxed:' + variant.label]"));
  assert.ok(plugin.includes('提示：可换更短的关键词'));
});
