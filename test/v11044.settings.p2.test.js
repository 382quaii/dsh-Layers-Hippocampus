/**
 * v1.10.44 — 设置页 P2 收尾：控件可定位、轮询降频。
 *
 * 1) 保存失败时服务端会回 `error.key`（如 `context.ownership`）。之前只把 key 拼进错误
 *    文案；现在每个控件从 label 里的「（key）」抽出自己的 key 并挂 `data-setting-key`，
 *    错误出现时页面滚动到该控件并短暂高亮 `.mem-setting-hit`。
 * 2) 设置页与面板共用 `useConfig()` 的 3s 轮询。设置页不需要这么勤：改为 `pollMs: 15000`，
 *    保存后仍靠 `config-changed` 事件立即刷新。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const CLIENT_PATH = new URL('../ui/client.js', import.meta.url);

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
  };
}

function loadClient() {
  const source = fs.readFileSync(CLIENT_PATH, 'utf8');
  const captured = {};
  const window = { __ModuleLoader__: { load(entry) { captured.factory = entry.factory; } } };
  const run = new Function('window', 'document', 'fetch', 'console', '"use strict";\n' + source);
  run(window, undefined, () => Promise.reject(new Error('offline')), { warn() {}, error() {}, log() {} });
  const react = fakeReact();
  return captured.factory((id) => (id === 'react' ? react : undefined));
}

const client = loadClient();
const source = fs.readFileSync(CLIENT_PATH, 'utf8');

test('v11044 settings P2: settingKeyFromLabel reads the key out of the label', () => {
  const { settingKeyFromLabel } = client.settingsTools;
  assert.equal(settingKeyFromLabel('折叠归属（context.ownership）'), 'context.ownership');
  assert.equal(settingKeyFromLabel('阈值 (context.smartPrune.threshold)'), 'context.smartPrune.threshold');
  assert.equal(settingKeyFromLabel('没有 key 的标签'), null);
  assert.equal(settingKeyFromLabel(undefined), null);
});

test('v11044 settings P2: every control carries data-setting-key', () => {
  const attrCount = (source.match(/data-setting-key/g) ?? []).length;
  assert.ok(attrCount >= 4, `expected the four control roots to carry the attribute, got ${attrCount}`);
  for (const marker of ['function Toggle(props)', 'function Field(props)', 'function Select(props)', 'function Slider(props)']) {
    assert.ok(source.includes(marker), `${marker} must exist`);
  }
});

test('v11044 settings P2: a named error scrolls to and highlights the control', () => {
  assert.match(source, /if \(!status \|\| status\.tone !== 'error' \|\| !status\.key\) return undefined;/);
  assert.match(source, /document\.querySelector\(`\[data-setting-key="\$\{String\(status\.key\)\}"\]`\)/);
  assert.match(source, /node\.scrollIntoView\(\{ behavior: 'smooth', block: 'center' \}\)/);
  // v1.11.6 added the persistent invalid marker alongside the flash; the flash class must still be there.
  assert.match(source, /classList\.add\('mem-setting-hit'(?:, 'mem-setting-invalid')?\)/);
  assert.ok(source.includes('.mem-setting-hit { outline: 2px solid var(--mem-danger);'), 'highlight style exists');
  assert.ok(source.includes('key: error.key ?? null'), 'save() keeps the key on the status');
});

test('v11044 settings P2: the settings page polls slower than the panel', () => {
  // v1.11.8: the default is 15s for every consumer, and the settings page asks for the
  // same explicitly; a config edit is announced through `config-changed` either way.
  assert.match(source, /function useConfig\(\{ pollMs = 15000 \} = \{\}\)/);
  assert.match(source, /const timer = setInterval\(load, pollMs\);/);
  assert.match(source, /const configState = useConfig\(\{ pollMs: 15000 \}\)/);
  assert.ok(!source.includes('const timer = setInterval(load, 3000);'), 'no hard-coded 3s poll left');
});
