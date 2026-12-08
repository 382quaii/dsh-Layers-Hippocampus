/** v1.11.25 — optional dictionary segmenter config + wiring; safe defaults. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { DEFAULT_CONFIG, resolveConfig } from '../src/config.js';
import { EDITABLE_CONFIG_KEYS } from '../src/webRoutes.js';

const source = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');

test('v11063 dictionary segmentation is OFF by default and validated when set', () => {
  const defaults = resolveConfig({});
  assert.equal(defaults.retrieval.segmenter, 'off');
  assert.equal(defaults.retrieval.segmenterPath, null);
  assert.equal(DEFAULT_CONFIG.retrieval.segmenter, 'off');

  const enabled = resolveConfig({ retrieval: { segmenter: 'dictionary', segmenterPath: 'D:/dicts/zh.txt' } });
  assert.equal(enabled.retrieval.segmenter, 'dictionary');
  assert.equal(enabled.retrieval.segmenterPath, 'D:/dicts/zh.txt');

  assert.throws(() => resolveConfig({ retrieval: { segmenter: 'jieba' } }), /segmenter/);
  assert.throws(() => resolveConfig({ retrieval: { segmenter: 'dictionary', segmenterPath: '  ' } }), /segmenterPath/);
});

test('v11063 both keys are editable and the wiring fails open', () => {
  assert.ok(EDITABLE_CONFIG_KEYS.includes('retrieval.segmenter'));
  assert.ok(EDITABLE_CONFIG_KEYS.includes('retrieval.segmenterPath'));
  assert.match(source, /config\.retrieval\?\.segmenter === 'dictionary'/);
  assert.match(source, /setSegmenter\(segmenter\)/);
  assert.match(source, /segmenter disabled/);
});
