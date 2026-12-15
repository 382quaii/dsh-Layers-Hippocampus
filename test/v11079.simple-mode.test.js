/** v1.15.0 — 简洁模式重构：三问卡片、无技术术语、默认简洁。 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const source = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');

test('v11079 simple mode has its own three plain-language groups and nav', () => {
  assert.ok(source.includes('function SettingsSimpleWhatGroup('));
  assert.ok(source.includes('function SettingsSimpleHowManyGroup('));
  assert.ok(source.includes('function SettingsSimpleUseGroup('));
  assert.ok(source.includes("{ id: 'simple-what', label: '它记什么'"));
  assert.ok(source.includes("{ id: 'simple-howmany', label: '记多少'"));
  assert.ok(source.includes("{ id: 'simple-use', label: '怎么用'"));
  assert.match(source, /const settingsGroupNodes = simpleMode/);
});

test('v11079 simple labels stay free of config-key jargon', () => {
  const start = source.indexOf('function SettingsSimpleWhatGroup(');
  const end = source.indexOf('function SettingsIdentityGroup(');
  const simple = source.slice(start, end);
  for (const banned of ['identity.eventTimePolicy', 'context.threshold', 'compressionEngine', 'topK（']) {
    assert.equal(simple.includes(banned), false, `simple group text must not mention ${banned}`);
  }
  assert.ok(simple.includes('自动记住对话'));
  assert.ok(simple.includes('记忆占用'));
  assert.ok(simple.includes('让 AI 主动想起相关记忆'));
});

test('v11079 new users default to simple, and retrieval.topK can be saved from simple mode', () => {
  assert.match(source, /=== 'pro' \? 'pro' : 'simple'/);
  assert.match(source, /'retrieval\.topK',/);
});

test('v11079 every simple-mode edit is in the SIMPLE_PATCH_KEYS allowlist and presets show the real value', () => {
  const start = source.indexOf('const SIMPLE_PATCH_KEYS = [');
  const end = source.indexOf('];', start);
  const allowed = source.slice(start, end);
  for (const key of ["'enableDream'", "'retrieval.topK'", "'raw.mode'", "'raw.maxTotalMb'", "'context.maxTokens'", "'context.maxInjectTokens'", "'context.injectPrompt'"]) {
    assert.ok(allowed.includes(key), `${key} must be allowed in simple mode`);
  }
  assert.ok(source.includes('function SettingsSimpleHowManyGroup('));
  assert.ok(source.includes("label: `当前 — ${actual}`"), 'out-of-preset config values are shown truthfully');
});
