/**
 * v1.10.24 — A 批模块三：最小释放守卫（2%）与退避。
 *
 * 原文（2026-12-02 · 模块三）：
 *   “单次折叠节省的 Token 如果低于窗口的 2%，视为无效折叠，立刻触发退避（Backoff），
 *    防止反复触发折叠风暴。”
 *
 * 本仓库实现（`foldReleaseGuard` + `runtime.foldBackoff`）：
 *   - 阈值 = round(窗口 × 0.02)，窗口取真实 nativeTokenLimit；
 *   - 折叠后按 chars/4 估算释放量；低于阈值 → 该会话的折叠通道退避 15 分钟。
 * 这组断言锁死“2% 生效/不生效”的边界与退避行为。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { apply, getRuntime } from '../index.js';
import { FOLD_MIN_RELEASE_RATIO, foldReleaseGuard } from '../src/context/windowGuard.js';
import { fakeCtx, tempDir } from './helpers.js';

const WINDOW = 1_000_000;

function fixtureWith(usedTokens) {
  const fixture = fakeCtx();
  fixture.services.set('llm', {
    async resolveModelInfo() {
      return { context: { contextWindow: WINDOW }, defaultMaxTokens: 32_000 };
    },
  });
  fixture.services.set('tokenMeter', {
    contextPressure() {
      return { pressureTokens: usedTokens, projectedTokens: usedTokens, contextWindow: WINDOW };
    },
  });
  return fixture;
}

function surfaceWith(count, chars) {
  const events = new Map();
  const nodes = [];
  for (let index = 0; index < count; index += 1) {
    const seq = index + 1;
    nodes.push(seq);
    events.set(seq, {
      type: 'user/message',
      seq,
      data: { id: `u-${seq}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: `t${index} ` + 'x'.repeat(chars) }] },
    });
  }
  const appended = [];
  return {
    appended,
    session: {
      id: 'session-module3',
      surface: { nodes },
      eventAt: (seq) => events.get(seq) ?? null,
      deriveEventMessage: (event) => (event?.type === 'user/message' ? event.data : event?.data?.message ?? null),
      append(type, data, options) {
        appended.push({ type, data, options });
        return { seq: 30_000 + appended.length };
      },
    },
  };
}

async function withRuntime(usedTokens, config, body) {
  const dir = tempDir('v11024');
  const fixture = fixtureWith(usedTokens);
  try {
    await apply(fixture.ctx, {
      dataDir: dir,
      maintenanceCron: '0 */6 * * *',
      autoMaintainOnBoot: false,
      context: {
        nativeTokenLimit: WINDOW,
        autoRolloverThreshold: 0.9,
        compaction: { mode: 'pointer' },
        smartPrune: { threshold: 0.55, onceFoldAt: 0.5, minChars: 500, keepRecentTurns: 0 },
        ...(config.context ?? {}),
      },
    });
    const runtime = getRuntime(fixture.ctx);
    await runtime.ready;
    return await body({ runtime });
  } finally {
    fixture.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('v11024 module3: the release guard is exactly 2% of the real window', () => {
  assert.equal(FOLD_MIN_RELEASE_RATIO, 0.02);
  const min = Math.round(WINDOW * 0.02);
  assert.equal(foldReleaseGuard({ savedTokens: min, window: WINDOW }).allowed, true);
  assert.equal(foldReleaseGuard({ savedTokens: min - 1, window: WINDOW }).allowed, false);
  assert.equal(foldReleaseGuard({ savedTokens: min - 1, window: WINDOW }).reason, 'below-min-release');
  // No window must never veto (old host / test double): explicit contract.
  const noWindow = foldReleaseGuard({ savedTokens: 0, window: null });
  assert.equal(noWindow.allowed, true);
  assert.equal(noWindow.reason, 'no-window');
});

test('v11024 module3: a fold that frees under the release floor parks the folder for 15 minutes', async () => {
  // v1.15.1: the release floor is capped at 4k tokens (per-pass capacity); 1 x 4k chars
  // ≈ 1k tokens is still a below-floor pass and must park the folder.
  const surface = surfaceWith(1, 4_000);
  await withRuntime(700_000, {}, async ({ runtime }) => {
    const request = {
      agent: { session: surface.session },
      config: { provider: 'deepseek', model: 'deepseek-flash', maxTokens: 32_000 },
    };
    await runtime.guardRequest(request);
    assert.ok(runtime.lastSmartPrune?.folded > 0, 'the one-shot fold still ran');
    assert.equal(runtime.lastSmartPrune.skippedNext, 'below-min-release');
    assert.ok(runtime.foldBackoff && runtime.foldBackoff.until > runtime.memory.clock.now());

    // The next request must NOT fold again while the backoff holds.
    await runtime.guardRequest(request);
    assert.equal(runtime.lastSmartPrune.skipped, 'backoff');
    assert.equal(runtime.lastSmartPrune.reason, 'below-min-release');
  });
});

test('v11024 module3: a fold that frees more than 2% does not park the folder', async () => {
  // 30 x 4k chars ≈ 120k chars ≈ 30k tokens > 20k tokens (2% of 1M), with the per-pass
  // node cap raised so one pass can actually free that much.
  const surface = surfaceWith(30, 4_000);
  await withRuntime(
    700_000,
    { context: { smartPrune: { threshold: 0.55, onceFoldAt: 0.5, minChars: 500, keepRecentTurns: 0, maxNodes: 40 } } },
    async ({ runtime }) => {
      await runtime.guardRequest({
        agent: { session: surface.session },
        config: { provider: 'deepseek', model: 'deepseek-flash', maxTokens: 32_000 },
      });
      assert.ok(runtime.lastSmartPrune?.folded > 0);
      assert.equal(runtime.foldBackoff, undefined);
      assert.ok((runtime.lastSmartPrune?.savedTokens ?? 0) >= 20_000);
    },
  );
});
