/**
 * B 批（2026-12-02）—— 事件驱动折叠与空闲折叠的决策契约。
 *
 * 两个通道各自只回答一个问题，纯函数，可脱离宿主单测：
 *   1. 一条 tool/result 是否该原地折叠（模块二）
 *   2. 没有新请求时，是否该靠会话事件流把水位收敛回目标（模块三）
 *
 * 这里不测 surface 改写本身：那条路径由 liveCompact/smartPrune 的现有用例覆盖。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  INLINE_FOLD_DEFAULTS,
  PRESSURE_FRESH_MS,
  idleFoldPlan,
  shouldInlineFold,
} from '../src/context/inlineFold.js';

// ---- B1: 开关关着，10 万字符也不折 ----------------------------------------

test('B1 inlineFold off: a 100k tool result is never folded', () => {
  const decision = shouldInlineFold({ enabled: false, type: 'tool/result', chars: 100_000, thresholdChars: 8000 });
  assert.equal(decision.fold, false);
  assert.equal(decision.reason, 'disabled');
  // Default is OFF — an operator must opt in.
  assert.equal(INLINE_FOLD_DEFAULTS.enabled, false);
});

// ---- B2: 开关打开，按 8000 字符阈值判定 -----------------------------------

test('B2 inlineFold on: only oversized tool results are folded', () => {
  const big = shouldInlineFold({ enabled: true, type: 'tool/result', chars: 9_000, thresholdChars: 8000 });
  assert.equal(big.fold, true);
  assert.equal(big.thresholdChars, 8000);

  const small = shouldInlineFold({ enabled: true, type: 'tool/result', chars: 1_200, thresholdChars: 8000 });
  assert.equal(small.fold, false);
  assert.equal(small.reason, 'below-threshold');

  // Not a tool result (user/assistant turns, tool/call pairs) is never a candidate.
  const userTurn = shouldInlineFold({ enabled: true, type: 'user/message', chars: 50_000 });
  assert.equal(userTurn.fold, false);
  assert.equal(userTurn.reason, 'not-a-tool-result');
});

// ---- B3: 空闲折叠只在"读数新鲜 + 高于阈值 + 不忙 + 无 backoff"时发生 ------

test('B3 idle fold: needs a fresh reading above the threshold and no backoff', () => {
  const now = 1_800_000_000_000;
  assert.equal(idleFoldPlan({ ratio: 0.9, threshold: 0.85, now, pressureFresh: true }).fold, true);

  assert.equal(idleFoldPlan({ ratio: 0.9, now, pressureFresh: false }).reason, 'stale-pressure');
  assert.equal(idleFoldPlan({ ratio: 0.4, threshold: 0.85, now, pressureFresh: true }).reason, 'below-threshold');
  assert.equal(idleFoldPlan({ ratio: null, now, pressureFresh: true }).reason, 'no-pressure');
  assert.equal(idleFoldPlan({ ratio: 0.9, now, pressureFresh: true, busy: true }).reason, 'busy');
  assert.equal(
    idleFoldPlan({ ratio: 0.9, now, pressureFresh: true, backoffUntil: now + 60_000 }).reason,
    'backoff',
  );
  // An expired backoff no longer blocks.
  assert.equal(idleFoldPlan({ ratio: 0.9, now, pressureFresh: true, backoffUntil: now - 1 }).fold, true);
});

// ---- B4: 空闲折叠的收敛判据是"折完再量"的读数 ----------------------------

test('B4 idle fold: convergence is read from the re-measured ratio, not the old one', () => {
  // 折到 0.5 之后，同一个会话不再触发空闲折叠（否则就是折叠风暴）。
  const now = 1_800_000_000_000;
  const before = idleFoldPlan({ ratio: 0.92, threshold: 0.85, now, pressureFresh: true });
  assert.equal(before.fold, true);
  const after = idleFoldPlan({ ratio: 0.5, threshold: 0.85, now: now + 1000, pressureFresh: true });
  assert.equal(after.fold, false);
  assert.equal(after.reason, 'below-threshold');
  // 新鲜度窗口是 5 分钟，不是"永远相信上一次读数"。
  assert.equal(PRESSURE_FRESH_MS, 5 * 60_000);
});
