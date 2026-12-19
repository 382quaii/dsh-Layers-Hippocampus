/**
 * v1.12.4 — 折叠释放闸门与窗口容量对齐（现场：69% 时“折叠没生效”）。
 *
 * 现场日志：会话 68652b67 的 91 次 hippocampus prune 分批出现，每批 7 个节点、
 * 合计 2.7k–8k tokens，批间 15 分钟——因为 2% × 1M = 20,972 tokens 的门槛
 * 永远高于“8 个节点”一次能释放的量，于是每一批都被判无用并 park 15 分钟。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { FOLD_MIN_RELEASE_RATIO, foldReleaseGuard } from '../src/context/windowGuard.js';

const WINDOW = 1_048_576;

test('v11072 without a capacity cap the guard keeps the documented 2% rule', () => {
  assert.equal(FOLD_MIN_RELEASE_RATIO, 0.02);
  const min = Math.round(WINDOW * 0.02);
  assert.equal(foldReleaseGuard({ savedTokens: min, window: WINDOW }).minTokens, min);
  assert.equal(foldReleaseGuard({ savedTokens: min - 1, window: WINDOW }).allowed, false);
});

test('v11072 a capacity cap lowers the bar to what one pass can actually free', () => {
  const capped = foldReleaseGuard({ savedTokens: 4_000, window: WINDOW, capTokens: 4_000 });
  assert.equal(capped.allowed, true);
  assert.equal(capped.minTokens, 4_000);

  const justUnder = foldReleaseGuard({ savedTokens: 3_999, window: WINDOW, capTokens: 4_000 });
  assert.equal(justUnder.allowed, false);
  assert.equal(justUnder.reason, 'below-min-release');

  // Never below the 256-token floor, and never above the ratio.
  assert.equal(foldReleaseGuard({ savedTokens: 0, window: WINDOW, capTokens: 100 }).minTokens, 256);
  assert.equal(foldReleaseGuard({ savedTokens: 0, window: WINDOW, capTokens: 10 ** 9 }).minTokens, Math.round(WINDOW * 0.02));
  // No window still never vetoes.
  assert.equal(foldReleaseGuard({ savedTokens: 1, window: null, capTokens: 4_000 }).allowed, true);
});

test('v11072 the request and idle paths pass capacity caps and use the soft backoff', () => {
  const source = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(source, /capTokens: perPassCap/);
  assert.match(source, /capTokens: 1_000/);
  assert.match(source, /const backoffMs = nearMiss \? 2 \* 60_000 : 15 \* 60_000;/);
  assert.match(source, /skippedNext = release\.reason/);
  // v1.17.7: the fold block moved into the adminStatus builder (projected by default).
  assert.match(source, /buildAdminStatusView\(/);
  assert.match(source, /sections: args\.sections/);
});
