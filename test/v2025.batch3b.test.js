/**
 * v1.10.7 — P1-A 后半（A2）：85% 之后不再是"四条路互锁只剩报错"。
 *
 * 现场那条链：≥85% 折叠硬停 → `liveCompact`（单条消息替换，本不构成水位折叠）被同一把
 * `foldGate` 连坐 → handoff 被 +0.05 增量挡住 → 块表驱逐只在 `!rolloverEnabled` 时兜底 →
 * 最后只剩 fail-fast 抛 MEM_E_CONTEXT_EXCEEDED，用户看到的是"它不回复了"。
 *
 * 这一版三件事：
 *   A2-1  `liveCompact` 从 `foldGate` 解耦：换掉一条超长 tool/result 与"整窗水位折叠"不是
 *         同一件事，硬停不该连坐它；
 *   A2-2  fail-fast 之前把"试过什么/还能做什么"写进错误详情（remedies + attempted）；
 *   A2-3  硬停本身变成开关 `context.smartPrune.hardStopRatio`（默认 0.85），风险由用户评估。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { apply, getRuntime } from '../index.js';
import { resolveConfig } from '../src/config.js';
import { EDITABLE_CONFIG_KEYS } from '../src/webRoutes.js';
import { fakeCtx, tempDir } from './helpers.js';

const WINDOW = 1_000_000;

function boot({ tokens, context = {}, reserved = 16_000 }) {
  const dir = tempDir('p1a2');
  const fixture = fakeCtx();
  fixture.services.set('llm', {
    async resolveModelInfo() {
      return { context: { contextWindow: WINDOW }, defaultMaxTokens: reserved };
    },
  });
  fixture.services.set('tokenMeter', {
    contextPressure: () => ({ pressureTokens: tokens, projectedTokens: tokens, contextWindow: WINDOW }),
  });
  return { dir, fixture, context, reserved };
}

async function open(booted) {
  await apply(booted.fixture.ctx, {
    dataDir: booted.dir,
    maintenanceCron: '0 */6 * * *',
    autoMaintainOnBoot: false,
    context: booted.context,
  });
  const runtime = getRuntime(booted.fixture.ctx);
  await runtime.ready;
  return runtime;
}

function request(runtime, sessionId = 'session-A') {
  return runtime.guardRequest({
    agent: { session: { id: sessionId, surface: { nodes: [] } } },
    config: { provider: 'deepseek', model: 'deepseek-flash', maxTokens: 16_000 },
  });
}

/* ------------------------------------------------------------------ A2-3 */

test('A2-3 the fold hard stop is an operator switch, and the threshold follows it', () => {
  const defaults = resolveConfig({});
  assert.equal(defaults.context.smartPrune.hardStopRatio, 0.85, 'default unchanged');

  // Raising the stop makes a higher threshold legal — that is the whole point of the knob.
  const relaxed = resolveConfig({
    configVersion: 4,
    context: { smartPrune: { hardStopRatio: 0.95, threshold: 0.9 } },
  });
  assert.equal(relaxed.context.smartPrune.hardStopRatio, 0.95);
  assert.equal(relaxed.context.smartPrune.threshold, 0.9);
  assert.ok(
    EDITABLE_CONFIG_KEYS.includes('context.smartPrune.hardStopRatio'),
    'the switch must be reachable from the settings page',
  );

  // …and a threshold above the NEW stop is still rejected.
  assert.throws(
    () => resolveConfig({ configVersion: 4, context: { smartPrune: { hardStopRatio: 0.9, threshold: 0.95 } } }),
    (error) => error.code === 'MEM_E_CONFIG_OUT_OF_RANGE',
  );
});

/* ------------------------------------------------------------------ A2-1 */

test('A2-1 live compact is not collaterally blocked by the fold hard stop', async () => {
  // 0.90 of the window: at/above the default hard stop, so the old gate skipped the
  // single-node replace entirely. It is a per-message rewrite, not a water-level fold.
  const booted = boot({ tokens: 900_000 });
  try {
    const runtime = await open(booted);
    await request(runtime);
    assert.ok(runtime.lastLiveCompact, 'the single-node pass still runs at the hard stop');
    assert.equal(runtime.lastFoldGate.allowed, false, 'while water-level folding is still refused');
  } finally {
    booted.fixture.dispose();
    fs.rmSync(booted.dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ A2-2 */

test('A2-2 a request that cannot fit explains what was tried and what is left', async () => {
  const booted = boot({ tokens: 1_200_000 });
  try {
    const runtime = await open(booted);
    await assert.rejects(
      () => request(runtime),
      (error) => {
        assert.equal(error.code, 'MEM_E_CONTEXT_EXCEEDED');
        assert.ok(Array.isArray(error.details.remedies), 'remedies is a list, not prose');
        assert.ok(error.details.remedies.includes('host-compaction'), 'names the host escape hatch');
        assert.ok(error.details.remedies.includes('new-conversation'), 'and the one this plugin supports');
        assert.ok(Array.isArray(error.details.attempted), 'what was already tried');
        assert.ok(error.details.attempted.includes('live-compact'));
        assert.ok(error.details.attempted.includes('handoff'));
        assert.equal(error.details.window, WINDOW);
        assert.ok(error.details.projectedTokens > WINDOW);
        return true;
      },
    );
  } finally {
    booted.fixture.dispose();
    fs.rmSync(booted.dir, { recursive: true, force: true });
  }
});
