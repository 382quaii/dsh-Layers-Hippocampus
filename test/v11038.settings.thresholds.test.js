/**
 * v1.10.38 — 设置页 P1：跨字段阈值顺序校验。
 *
 * 背景（引擎的真实约束，见 index.js 的 foldGate / pruneAllowed 与交接守卫）：
 *   - `smartPrune.threshold >= smartPrune.hardStopRatio` 时，折叠门永远打不开
 *     （>= hardStop 被禁止折，< hardStop 又够不到 threshold）——这是**错误**；
 *   - `onceFoldAt > threshold`：一次性折叠点比折叠阈值还晚——**警告**；
 *   - `autoRolloverThreshold < threshold`：还没折叠就要交接——**警告**。
 *
 * 错误会拦保存（validateDraft + 保存按钮禁用），警告只显示。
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
const { validateFoldOrdering } = client.settingsTools;

test('v11038 thresholds: threshold must stay below the hard stop (error)', () => {
  const bad = validateFoldOrdering({ onceFoldAt: 0.5, threshold: 0.85, hardStopRatio: 0.85 });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 1);
  assert.match(bad.errors[0], /必须低于硬停线/);

  const good = validateFoldOrdering({ onceFoldAt: 0.5, threshold: 0.55, hardStopRatio: 0.85 });
  assert.equal(good.ok, true);
  assert.deepEqual(good.errors, []);
});

test('v11038 thresholds: out-of-order extras are warnings, not errors', () => {
  const lateOnce = validateFoldOrdering({ onceFoldAt: 0.7, threshold: 0.55, hardStopRatio: 0.85 });
  assert.equal(lateOnce.ok, true);
  assert.match(lateOnce.warnings.join(' '), /一次性折叠点/);

  const earlyHandoff = validateFoldOrdering({ onceFoldAt: 0.5, threshold: 0.55, hardStopRatio: 0.85, autoRolloverThreshold: 0.5 });
  assert.equal(earlyHandoff.ok, true);
  assert.match(earlyHandoff.warnings.join(' '), /早于折叠阈值/);
});

test('v11038 thresholds: non-numeric inputs degrade instead of throwing', () => {
  const result = validateFoldOrdering({ onceFoldAt: 'x', threshold: null, hardStopRatio: undefined, autoRolloverThreshold: NaN });
  assert.equal(result.ok, true);
  assert.equal(result.order.length, 4);
});

test('v11038 thresholds: the page shows the order and blocks an invalid save', () => {
  assert.match(source, /const foldOrder = validateFoldOrdering\(\{/);
  assert.match(source, /阈值顺序：一次折叠 \$\{draft\.context\.smartPruneOnceFoldAt\} ≤ 折叠/);
  assert.match(source, /if \(ordering\.errors\.length > 0\) return ordering\.errors\[0\];/);
  assert.match(source, /disabled: saving \|\| !foldOrder\.ok,/);
});
