/**
 * v1.10.37 — 设置页 P0：搜索过滤 + “N 项未保存” + Ctrl+S + 离开提醒。
 *
 * 现场：6 个分组、约 85 个控件，找 `hardStopRatio` 要一路滚；改了三项后翻页，
 * 没有任何地方告诉你“还有没保存的东西”。
 *
 * 这组测试锁两层：
 *   1. 纯函数（叶级差异、搜索命中）——直接跑真实实现；
 *   2. 接线（搜索框、dirty 计数、Ctrl+S、beforeunload、组过滤）——静态断言，
 *      因为这些组件没有可渲染的 DOM。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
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
  const window = {
    __ModuleLoader__: {
      load(entry) {
        captured.factory = entry.factory;
      },
    },
  };
  const run = new Function('window', 'document', 'fetch', 'console', '"use strict";\n' + source);
  run(window, undefined, () => Promise.reject(new Error('offline')), { warn() {}, error() {}, log() {} });
  const react = fakeReact();
  return captured.factory((id) => (id === 'react' ? react : undefined));
}

const client = loadClient();
const source = fs.readFileSync(CLIENT_PATH, 'utf8');

test('v11037 settings: the leaf diff counts only what actually changed', () => {
  const { countDraftChanges } = client.settingsTools;
  const base = { a: 1, nested: { x: 1, y: [1, 2] }, text: 's' };
  assert.equal(countDraftChanges(base, base), 0);
  assert.equal(countDraftChanges(base, { ...base, a: 2 }), 1);
  assert.equal(countDraftChanges(base, { ...base, nested: { x: 1, y: [1, 2] } }), 0);
  assert.equal(countDraftChanges(base, { ...base, nested: { x: 9, y: [1, 2] } }), 1);
  assert.equal(countDraftChanges(base, { ...base, nested: { x: 9, y: [1, 3] } }), 2);
  assert.equal(countDraftChanges(null, base), 1);
});

test('v11037 settings: search matches label, hint and value', () => {
  const { settingMatches } = client.settingsTools;
  const field = { props: { label: '折断归属（context.ownership）', hint: 'auto 时让出折叠', value: 'auto' } };
  assert.equal(settingMatches(field, ''), true);
  assert.equal(settingMatches(field, 'ownership'), true);
  assert.equal(settingMatches(field, '让出'), true);
  assert.equal(settingMatches(field, 'auto'), true);
  assert.equal(settingMatches(field, 'handoff'), false);
});

test('v11037 settings: the page wires search, dirty count, Ctrl+S and beforeunload', () => {
  assert.match(source, /const \[settingsQuery, setSettingsQuery\] = React\.useState\(''\)/);
  assert.match(source, /placeholder: (?:simpleMode \? '搜索设置项…' : )?'搜索设置项（名称 \/ 配置键 \/ 说明）…'/);
  assert.match(source, /const dirtyCount = draft && savedDraft \? countDraftChanges\(draft, savedDraft\) : 0/);
  assert.match(source, /\$\{dirtyCount\} 项未保存 · Ctrl\+S 保存/);
  assert.match(source, /if \(String\(event\.key\)\.toLowerCase\(\) !== 's'\) return;/);
  assert.match(source, /window\.addEventListener\('beforeunload', onBeforeUnload\)/);
  assert.match(source, /onClick: discardChanges, style: smallButtonStyle \}, '放弃改动'/);
});

test('v11037 settings: groups filter their children and hide when nothing matches', () => {
  assert.match(source, /const shown = !q \|\| headerMatch \? list : list\.filter\(\(child\) => settingMatches\(child, q\)\)/);
  assert.match(source, /if \(q && !headerMatch && shown\.length === 0\) return null;/);
  assert.match(source, /\.\.\.shown,/);
  // 6 full-mode groups + 3 plain-language simple-mode groups all receive the query
  assert.equal((source.match(/groupRefs, query: settingsQuery \}/g) ?? []).length, 9);
});
