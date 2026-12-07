/**
 * v1.11.15 — P8.2 第二刀：设置页开始消费宿主 schema。
 *
 * 第一刀只发布了 `/config/schema`；这一刀让客户端在**保存前**用它做一道闸：
 * 凡是客户端渲染、宿主不认识的键，直接在本地拦下并点名，而不是发给服务端换一个 400。
 * 设置页同时显示 schema 的键数，证明"可编辑面"确实来自宿主而不是第二份手写清单。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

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

test('v11051 schema gate: unknown keys are named, known keys pass', () => {
  const { unknownPatchKeys } = client.settingsTools;
  const schema = [{ path: 'briefing' }, { path: 'context.threshold' }];
  assert.deepEqual(unknownPatchKeys({ briefing: true, 'context.threshold': 0.6 }, schema), []);
  assert.deepEqual(unknownPatchKeys({ briefing: true, 'nope.key': 1 }, schema), ['nope.key']);
  // No schema (old host / offline) must NOT block a save — the server still validates.
  assert.deepEqual(unknownPatchKeys({ anything: 1 }, null), []);
  assert.deepEqual(unknownPatchKeys({}, schema), []);
});

test('v11051 schema gate: the settings page wires the hook, the guard and the status row', () => {
  assert.match(source, /function useConfigSchema\(\)/);
  assert.match(source, /getJson\(API\.configSchema\)/);
  assert.match(source, /const configSchema = useConfigSchema\(\);/);
  assert.match(source, /const drift = unknownPatchKeys\(payloadPatch, configSchema\);/);
  assert.match(source, /配置面漂移：宿主不认识/);
  assert.match(source, /个可编辑键（来自宿主 schema）/);
  assert.match(source, /unknownPatchKeys, diffPatch, draftFromConfig, buildPatch \}/, 'helper exported for tests');
});
