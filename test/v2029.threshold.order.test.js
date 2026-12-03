/**
 * v1.10.12 —— 阈值之间的**顺序**是一条被检查的关系，不是两个独立旋钮。
 *
 * 现场（2026-12-02 23:2x，session-341231cd）：profile 里
 *
 *     context.autoRolloverThreshold: 0.60      ← 交接
 *     context.smartPrune.threshold: 0.80       ← 折叠
 *     context.smartPrune.onceFoldAt: 0.65      ← 一次性折叠
 *
 * 三个值各自合法（0<v<1、threshold<hardStop），于是没有一条校验会响；但会话到 60%
 * 就被交接，折叠点 0.80/0.65 永远轮不到 —— 它带着 55 万 token 的未折叠 surface 走。
 * 这里断言的是**警告**而不是硬错误：坏数值是既成事实，抛错会让插件起不来，设置页反而
 * 打不开；但必须让人在 warnings 里看见具体数字和该恢复成什么关系。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, resolveConfig } from '../src/config.js';

const SCHEMA = 4;

/** 只要阈值顺序那一条，别把迁移/降级噪声算进来。 */
function orderingWarnings(raw) {
  const config = resolveConfig({ configVersion: SCHEMA, ...raw });
  return { config, warnings: config.warnings.filter((text) => text.includes('config ordering')) };
}

function context(overrides) {
  const { smartPrune, ...rest } = overrides;
  return {
    ...rest,
    ...(smartPrune === undefined ? {} : { smartPrune }),
  };
}

/* ------------------------------------------------------- 现场：顺序被装反 */

test('P1 handoff 0.60 below fold 0.80 is reported with both numbers', () => {
  const { config, warnings } = orderingWarnings({
    context: context({ autoRolloverThreshold: 0.6, smartPrune: { threshold: 0.8, onceFoldAt: 0.65 } }),
  });
  assert.equal(warnings.length, 1, 'exactly one ordering warning');
  assert.match(warnings[0], /context\.autoRolloverThreshold \(0\.6\)/);
  assert.match(warnings[0], /context\.smartPrune\.threshold \(0\.8\)/);
  assert.match(warnings[0], /handoff fires first/);
  assert.match(warnings[0], /60%/, 'the percentage the session dies at is named');
  // Warnings only: the values are NEVER clamped or rewritten.
  assert.equal(config.context.autoRolloverThreshold, 0.6);
  assert.equal(config.context.smartPrune.threshold, 0.8);
  assert.equal(config.context.smartPrune.onceFoldAt, 0.65);
});

test('P2 the corrected profile (0.80 > 0.55 > 0.50) is silent', () => {
  const { warnings } = orderingWarnings({
    context: context({ autoRolloverThreshold: 0.8, smartPrune: { threshold: 0.55, onceFoldAt: 0.5 } }),
  });
  assert.deepEqual(warnings, []);
});

test('P3 shipped defaults are ordered correctly, so a bare resolve is silent', () => {
  const config = resolveConfig({});
  assert.deepEqual(config.warnings.filter((text) => text.includes('config ordering')), []);
  const handoff = DEFAULT_CONFIG.context.autoRolloverThreshold;
  const prune = DEFAULT_CONFIG.context.smartPrune;
  assert.ok(handoff > prune.threshold, 'default handoff is above the default fold point');
  assert.ok(prune.threshold > prune.onceFoldAt, 'the one-shot fold sits below the regular fold point');
});

/* ---------------------------------------------------- 另外两个入口同样要响 */

test('P4 onceFoldAt at/above the handoff point is named separately', () => {
  const { warnings } = orderingWarnings({
    context: context({ autoRolloverThreshold: 0.8, smartPrune: { threshold: 0.5, onceFoldAt: 0.85 } }),
  });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /context\.smartPrune\.onceFoldAt \(0\.85\)/);
  assert.doesNotMatch(warnings[0], /context\.smartPrune\.threshold \(0\.5\)/, 'the healthy fold point is not accused');
});

test('P5 both fold points inverted are listed in one warning', () => {
  // 0.5 is the floor `autoRolloverThreshold` accepts, so this is the worst legal pair.
  const { warnings } = orderingWarnings({
    context: context({ autoRolloverThreshold: 0.5, smartPrune: { threshold: 0.84, onceFoldAt: 0.8 } }),
  });
  assert.equal(warnings.length, 1, 'one warning, not two — it is one mis-ordering');
  assert.match(warnings[0], /context\.smartPrune\.threshold \(0\.84\) and context\.smartPrune\.onceFoldAt \(0\.8\)/);
});

test('P6 onceFoldAt: 0 means the one-shot is disabled, not "below the handoff"', () => {
  const { warnings } = orderingWarnings({
    context: context({ autoRolloverThreshold: 0.8, smartPrune: { threshold: 0.5, onceFoldAt: 0 } }),
  });
  assert.deepEqual(warnings, []);
});

test('P7 smartPrune disabled is a choice, not a mis-ordering', () => {
  const { warnings } = orderingWarnings({
    context: context({
      autoRolloverThreshold: 0.6,
      smartPrune: { enabled: false, threshold: 0.8, onceFoldAt: 0.65 },
    }),
  });
  assert.deepEqual(warnings, [], 'with folding off there is no fold point to skip');
});

/* ------------------------------------------------------------- 永不抛错 */

test('P8 a mis-ordered pair never throws MEM_E_CONFIG_*', () => {
  assert.doesNotThrow(() =>
    resolveConfig({
      configVersion: SCHEMA,
      context: { autoRolloverThreshold: 0.5, smartPrune: { threshold: 0.8, onceFoldAt: 0.7 } },
    }),
  );
});
