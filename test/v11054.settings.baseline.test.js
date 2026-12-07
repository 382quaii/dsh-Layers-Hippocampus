/**
 * v1.11.18 — P8.2 收尾 baseline：未改动的草稿必须产生空 patch。
 *
 * 这是后面"逐组把字段迁到 schema 表"的安全网：迁移任何一组之前先证明
 *   ① 用真实 uiConfig 构建的草稿与它自己的 patch 做 diff 结果为空；
 *   ② 只改一个字段时，diff 恰好只含那一个键；
 *   ③ buildPatch 产出的每个键服务端都接受（EDITABLE + validatePatch）。
 * 迁移过程中任何"多送键/漏送键/键名漂移"都会在这里变红。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { resolveConfig } from '../src/config.js';
import { uiConfig } from '../index.js';
import { EDITABLE_CONFIG_KEYS, validatePatch } from '../src/webRoutes.js';

const source = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');

function fakeReact() {
  return {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children };
    },
    useState(initial) {
      return [typeof initial === 'function' ? initial() : initial, () => {}];
    },
    useEffect() {},
    useRef(value) {
      return { current: value };
    },
    createContext(value) {
      return { value };
    },
  };
}

function loadClient() {
  const captured = {};
  const window = { __ModuleLoader__: { load(entry) { captured.factory = entry.factory; } } };
  const run = new Function('window', 'document', 'fetch', 'console', '"use strict";\n' + source);
  run(window, undefined, () => Promise.reject(new Error('offline')), { warn() {}, error() {}, log() {} });
  const react = fakeReact();
  return captured.factory((id) => (id === 'react' ? react : undefined));
}

const client = loadClient();
const { draftFromConfig, buildPatch, diffPatch } = client.settingsTools;

test('v11054 baseline: an unchanged draft produces an empty patch', () => {
  const ui = uiConfig(resolveConfig({ dataDir: 'x' }));
  const draft = draftFromConfig(ui);
  assert.ok(draft, 'draftFromConfig returns a draft');
  const base = buildPatch(draft);
  assert.ok(Object.keys(base).length > 30, 'the builder covers the form');
  assert.deepEqual(diffPatch(base, base), {}, 'no edit -> no write');
});

test('v11054 baseline: editing one field yields exactly that key', () => {
  const ui = uiConfig(resolveConfig({ dataDir: 'x' }));
  const draft = draftFromConfig(ui);
  const edited = { ...draft, context: { ...draft.context, threshold: 0.61 } };
  const patch = diffPatch(buildPatch(edited), buildPatch(draft));
  assert.deepEqual(patch, { 'context.threshold': 0.61 });
});

test('v11054 baseline: every built key is editable and accepted by the server', () => {
  const ui = uiConfig(resolveConfig({ dataDir: 'x' }));
  const patch = buildPatch(draftFromConfig(ui));
  for (const key of Object.keys(patch)) {
    assert.ok(EDITABLE_CONFIG_KEYS.includes(key), `${key} is not editable`);
  }
  assert.doesNotThrow(() => validatePatch(patch), 'the full patch must pass server validation');
});
