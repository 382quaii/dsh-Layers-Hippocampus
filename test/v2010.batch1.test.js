/**
 * v1.10.0 — 批次 1「止血」的四条契约。
 *
 * 来源：2026-12-02 的只读审计（P0-1 / P0-2 / P1-B），外加我自己的复核。复核结果写在这里，
 * 因为审计里有一条与现场不符：
 *   - `raw.retentionDays` 的前端兜底确实是 90（服务端 365），但 `GET /config` 一直带着
 *     `raw`，所以 draft 读到的是 365/90，**这个覆盖在默认路径上并不会发生**；它是一颗
 *     哑弹，不是已经发生的丢数据。修它不是"止血"，而是"拆弹"。
 *
 * 真正的两条 P0：
 *   B1  `semantic` 不在 CONFIG_KEYS，但 DEFAULT_CONFIG / EDITABLE_CONFIG_KEYS / README 都
 *       承诺它 → profile 里写 `semantic:` 会让 resolveConfig 抛 UNKNOWN_KEY，strictStartup
 *       下整个插件 404。
 *   B2  `smartPrune.threshold` 默认 0.85，而折叠硬停也是 0.85：`ratio >= 0.85` 与
 *       `ratio < 0.85` 永不同时成立 → 设置页那个旋钮是死的。
 *
 * 外加两条不变量（这两条才是"以后不再犯"的部分）：
 *   B4  EDITABLE_CONFIG_KEYS 里每一个键都必须能被 resolveConfig 解析、并被 GET /config 带出。
 *   B5  前端兜底值必须与服务端默认值一致（哑弹也要拆）。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { CONFIG_KEYS, CONFIG_SCHEMA_VERSION, DEFAULT_CONFIG, migrateConfig, resolveConfig } from '../src/config.js';
import { EDITABLE_CONFIG_KEYS } from '../src/webRoutes.js';
import { uiConfig } from '../index.js';
import { foldBlocked, FOLD_HARD_STOP_RATIO } from '../src/context/windowGuard.js';

const getPath = (source, dotted) =>
  dotted.split('.').reduce((node, part) => (node === undefined || node === null ? undefined : node[part]), source);

/* ------------------------------------------------------------------ B1 */

test('B1 config.semantic is a declared key, so a profile that carries it still boots', () => {
  assert.ok(CONFIG_KEYS.includes('semantic'), 'semantic must be in CONFIG_KEYS');
  const resolved = resolveConfig({ semantic: { maxEntries: 10, lruOnCap: false } });
  assert.equal(resolved.semantic.maxEntries, 10);
  assert.equal(resolved.semantic.lruOnCap, false);
  // …and the defaults still hold when it is absent.
  assert.equal(resolveConfig({}).semantic.maxEntries, DEFAULT_CONFIG.semantic.maxEntries);
  // An unknown key must STILL be rejected: the fix widens the whitelist, it does not
  // disable it.
  assert.throws(
    () => resolveConfig({ semanticTypo: {} }),
    (error) => error.code === 'MEM_E_CONFIG_UNKNOWN_KEY',
  );
});

/* ------------------------------------------------------------------ B2 */

test('B2 the fold threshold can no longer be parked at the hard stop', () => {
  const defaults = resolveConfig({});
  const hardStop = FOLD_HARD_STOP_RATIO;
  assert.ok(
    defaults.context.smartPrune.threshold < hardStop,
    `default threshold ${defaults.context.smartPrune.threshold} must be below the hard stop ${hardStop}`,
  );
  // The gate itself still refuses to fold at/above the stop — that part is unchanged.
  assert.equal(foldBlocked({ projectedRatio: 0.84 }).allowed, true);
  assert.equal(foldBlocked({ projectedRatio: 0.85 }).allowed, false);

  for (const bad of [hardStop, 0.9, 0.99]) {
    assert.throws(
      // A CURRENT-schema config is rejected outright; a legacy one is clamped by the
      // migration (B3) because the old release itself recommended 0.85.
      () => resolveConfig({ configVersion: CONFIG_SCHEMA_VERSION, context: { smartPrune: { threshold: bad } } }),
      (error) =>
        error.code === 'MEM_E_CONFIG_OUT_OF_RANGE' &&
        /smartPrune\.threshold/.test(error.message) &&
        /0\.85/.test(error.message),
      `threshold ${bad} must be rejected with the usable range in the message`,
    );
  }
  assert.equal(
    resolveConfig({ context: { smartPrune: { threshold: 0.7 } } }).context.smartPrune.threshold,
    0.7,
  );
});

/* ------------------------------------------------------------------ B3 */

test('B3 a legacy profile pinned at the old default is migrated, not bricked', () => {
  const legacy = {
    configVersion: 3,
    context: { smartPrune: { threshold: 0.85 } },
  };
  const result = migrateConfig(legacy, { logger: { warn() {} } });
  assert.equal(result.migrated, true);
  assert.equal(result.input.configVersion, CONFIG_SCHEMA_VERSION);
  assert.equal(result.input.context.smartPrune.threshold, DEFAULT_CONFIG.context.smartPrune.threshold);
  assert.ok(
    result.warnings.some((line) => /smartPrune\.threshold/.test(line)),
    'the clamp is announced, never silent',
  );
  // A profile that DID choose a legal value keeps it.
  const kept = migrateConfig({ configVersion: 3, context: { smartPrune: { threshold: 0.7 } } }, { logger: { warn() {} } });
  assert.equal(kept.input.context.smartPrune.threshold, 0.7);
});

/* ------------------------------------------------------------------ B4 */

test('B4 every editable key is resolvable and comes back through GET /config', () => {
  const resolved = resolveConfig({});
  const view = uiConfig(resolved);
  const unreadable = [];
  const unresolved = [];
  for (const key of EDITABLE_CONFIG_KEYS) {
    if (getPath(resolved, key) === undefined) unresolved.push(key);
    if (getPath(view, key) === undefined) unreadable.push(key);
  }
  assert.deepEqual(unresolved, [], 'editable keys that resolveConfig cannot produce');
  assert.deepEqual(unreadable, [], 'editable keys that GET /config cannot carry');
});

/* ------------------------------------------------------------------ B5 */

test('B5 the form has NO opinion about defaults: it reads what GET /config sends', () => {
  const client = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');
  const start = client.indexOf('function draftFromConfig(config) {');
  assert.ok(start > 0, 'draftFromConfig still exists');
  // Brace-match to get the body: the projection is one function.
  let depth = 0;
  let end = -1;
  for (let index = start; index < client.length; index += 1) {
    if (client[index] === '{') depth += 1;
    else if (client[index] === '}') {
      depth -= 1;
      if (depth === 0) {
        end = index;
        break;
      }
    }
  }
  const body = client.slice(start, end);

  // (1) No numeric fallback may live in the draft projection. v1.10.9 removed 36 of
  // them: a second copy of the default in the client is how "retention 365" became
  // "90" in the form while the server said 365.
  const numeric = [...body.matchAll(/\?\?\s*\d+/g)];
  assert.deepEqual(numeric.map((match) => match[0]), [], 'the draft must not invent numeric defaults');

  // (2) Every `config.<path>` the draft reads must be carried by GET /config, or the
  // form would render `NaN`/blank — the same failure as a missing group.
  const view = uiConfig(resolveConfig({}));
  const paths = new Set();
  for (const match of body.matchAll(/config\.([A-Za-z0-9_]+(?:\??\.[A-Za-z0-9_]+)*)/g)) {
    const path = match[1].replace(/\?\./g, '.').replace(/\.$/, '');
    // `src/config.js` inside a comment is not a config path.
    if (path === 'js') continue;
    paths.add(path);
  }
  const missing = [...paths].filter((path) => getPath(view, path) === undefined);
  assert.deepEqual(missing, [], 'draft reads a path that GET /config does not carry');
});
