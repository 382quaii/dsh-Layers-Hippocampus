/**
 * v1.10.6 — P1-A 的一半（A1）：两条"进程级状态串到别的会话"的错。
 *
 * A1a `lastForcedRatio` 是进程级变量：会话 A 在 90% 强制交接后，会话 B 从 88% 起步
 *     （>= 硬停 0.85，本该立刻强制）会被 A 的进度挡住，因为 0.88 < 0.90 + 0.05。
 *     代价是 B 明明已经过了硬停，却要再涨 7 个点才能触发——那 7 个点里它可能直接装不下。
 *
 * A1b `onceFoldDue` 不看 `context.smartPrune.enabled`：用户把折叠关掉，65% 的
 *     "折一次然后交接"仍然会跑，等于"关了还在折"。一次性的那个 65% 交接正是为了配合那次
 *     折叠，折叠没了它就没有意义。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { apply, getRuntime } from '../index.js';
import { fakeCtx, tempDir } from './helpers.js';

const WINDOW = 1_000_000;

function bootWithPressure({ tokens, context = {} }) {
  const dir = tempDir('p1a');
  const fixture = fakeCtx();
  fixture.services.set('llm', {
    async resolveModelInfo() {
      return { context: { contextWindow: WINDOW }, defaultMaxTokens: 16_000 };
    },
  });
  fixture.services.set('tokenMeter', {
    contextPressure() {
      return { pressureTokens: tokens, projectedTokens: tokens, contextWindow: WINDOW };
    },
  });
  return { dir, fixture, context };
}

async function open({ dir, fixture, context }) {
  await apply(fixture.ctx, { dataDir: dir, maintenanceCron: '0 */6 * * *', autoMaintainOnBoot: false, context });
  const runtime = getRuntime(fixture.ctx);
  await runtime.ready;
  return runtime;
}

const request = (runtime, sessionId) =>
  runtime.guardRequest({
    agent: { session: { id: sessionId, surface: { nodes: [] } } },
    config: { provider: 'deepseek', model: 'deepseek-flash', maxTokens: 16_000 },
  });

/* ------------------------------------------------------------------ A1a */

test('A1a the forced-handoff progress is per session, not per process', async () => {
  const booted = bootWithPressure({ tokens: 900_000 });
  try {
    const runtime = await open(booted);
    await request(runtime, 'session-A');
    assert.equal(runtime.lastForcedHandoff?.reason, 'hard-stop', 'A crosses the hard stop and is forced');
    // The projection includes the reserved completion tokens (16k), so the ratio is
    // slightly above the raw 0.90 — assert the band, not a hard-coded digit.
    const firstRatio = Number(runtime.lastForcedHandoff.ratio);
    assert.ok(firstRatio > 0.9 && firstRatio < 0.93, `A forced at ${firstRatio}`);

    // B is a DIFFERENT conversation at 88% — still above the hard stop, so it must be
    // forced too. With a process-wide ratio it was silently refused (0.896 < 0.95).
    // A's marker is retired first: otherwise the refusal would come from the coordinator
    // ("a handoff already exists"), and this test would prove nothing about the ratio.
    runtime.memory.clearHandoff({ reason: 'p1a-test', consumedBy: 'session-A' });
    booted.fixture.services.set('tokenMeter', {
      contextPressure: () => ({ pressureTokens: 880_000, projectedTokens: 880_000, contextWindow: WINDOW }),
    });
    await request(runtime, 'session-B');
    assert.equal(runtime.lastForcedHandoff?.reason, 'hard-stop', 'B is judged on its own progress');
    const secondRatio = Number(runtime.lastForcedHandoff.ratio);
    assert.ok(secondRatio > 0.88 && secondRatio < 0.91, `B forced at ${secondRatio}`);
  } finally {
    booted.fixture.dispose();
    fs.rmSync(booted.dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ A1b */

test('A1b folding disabled means the 65% one-shot handoff does not fire either', async () => {
  const booted = bootWithPressure({ tokens: 700_000, context: { smartPrune: { enabled: false } } });
  try {
    const runtime = await open(booted);
    assert.equal(runtime.config.context.smartPrune.enabled, false);
    await request(runtime, 'session-A');
    assert.equal(
      runtime.lastOnceFoldHandoff,
      undefined,
      'the one-shot exists to pair with a fold; with folding off it must not hand over',
    );
  } finally {
    booted.fixture.dispose();
    fs.rmSync(booted.dir, { recursive: true, force: true });
  }
});
