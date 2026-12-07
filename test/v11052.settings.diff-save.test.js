/**
 * v1.11.16 — P8.2 第三刀（第一步）：diff 保存。
 *
 * 旧行为：保存 = 把 94 行 patch 全量 POST。没动过的键也会被重新断言，
 * 因此"前端某个默认值写错 / 老客户端"就能把用户没碰过的配置覆盖掉
 * （v1.10.36 抓到的 raw.retentionDays 90 vs 365 就是这一类）。
 *
 * 现在：buildPatch(draft) 与 buildPatch(savedDraft) 各生成一份，diffPatch 只留变化键；
 * 没有变化时直接返回"没有需要保存的改动"，连空 patch 都不发。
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

test('v11052 diffPatch: only changed keys survive', () => {
  const { diffPatch } = client.settingsTools;
  assert.deepEqual(
    diffPatch({ a: 1, b: [1, 2], c: { x: 1 }, d: true }, { a: 1, b: [1, 2], c: { x: 1 }, d: false }),
    { d: true },
  );
  assert.deepEqual(diffPatch({ a: 1 }, {}), { a: 1 }, 'no baseline sends everything');
  assert.deepEqual(diffPatch({}, { a: 1 }), {});
});

test('v11052 save: the patch is built from source drafts and diffed, with an empty guard', () => {
  assert.match(source, /const buildPatch = \(source\) => \(\{/);
  assert.match(source, /const desiredPatch = buildPatch\(draft\);/);
  assert.match(source, /const basePatch = savedDraft \? buildPatch\(savedDraft\) : null;/);
  assert.match(source, /const patch = basePatch \? diffPatch\(desiredPatch, basePatch\) : desiredPatch;/);
  assert.match(source, /没有需要保存的改动/);
  assert.match(source, /diffPatch, draftFromConfig, buildPatch \}/, 'helper exported for tests');
  // The literal must no longer read `draft` directly (it is a function of `source` now).
  const builderStart = source.indexOf('const buildPatch = (source) => ({');
  const builderEnd = source.indexOf('\n      });', builderStart);
  assert.ok(builderStart > 0 && builderEnd > builderStart);
  assert.equal(/\bdraft\./.test(source.slice(builderStart, builderEnd)), false);
});
