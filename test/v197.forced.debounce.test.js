/**
 * v1.9.7 — the 85% stop line must not distil on EVERY request.
 *
 * `force: true` (v1.9.4) deliberately bypasses the re-handoff delta, and the trigger
 * condition `!foldGate.allowed` is true for every request once pressure is at 85%.
 * Together they meant: at 85%+, EVERY turn awaited a fresh handoff distillation --
 * up to HANDOFF_TIMEOUT_MS of blocking LLM work per request. The user-visible symptom
 * is not "a handoff happened", it is "the agent stopped answering". Reported on
 * 2026-12-01 as exactly that: no crash, no reply.
 *
 * The unforced path already had the right rule (re-handoff after 5 points of growth);
 * this pins the forced path to the same discipline.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { apply, getRuntime } from '../index.js';
import { fakeCtx, tempDir } from './helpers.js';

const WINDOW = 1_000_000;

/** A host whose reported pressure the test can move between requests. */
function pressureHost(initialTokens) {
  const host = fakeCtx();
  const meter = { tokens: initialTokens };
  host.services.set('llm', {
    async resolveModelInfo() {
      return { context: { contextWindow: WINDOW }, defaultMaxTokens: 32_000 };
    },
  });
  host.services.set('tokenMeter', {
    contextPressure() {
      return { pressureTokens: meter.tokens, projectedTokens: meter.tokens, contextWindow: WINDOW };
    },
  });
  return { host, meter };
}

async function withRuntime(initialTokens, body) {
  const dir = tempDir('v197');
  const { host, meter } = pressureHost(initialTokens);
  try {
    await apply(host.ctx, {
      dataDir: dir,
      maintenanceCron: '0 */6 * * *',
      autoMaintainOnBoot: false,
      context: { nativeTokenLimit: WINDOW, autoRolloverThreshold: 0.6 },
    });
    const runtime = getRuntime(host.ctx);
    await runtime.ready;
    return await body({ runtime, meter, dir });
  } finally {
    host.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const REQUEST = {
  agent: { session: { id: 'session-v197', surface: { nodes: [] } } },
  config: { provider: 'p', model: 'm', maxTokens: 32_000 },
};

test('v197 hard stop: the SECOND request at the same 86% does not distil again', async () => {
  await withRuntime(860_000, async ({ runtime }) => {
    await runtime.guardRequest(REQUEST);
    const first = runtime.lastForcedHandoff;
    assert.ok(first, 'the first request at the stop line must hand off');
    assert.equal(first.reason, 'hard-stop');

    // Same pressure, another turn. Before the fix this distilled again — and blocked
    // THIS request for up to HANDOFF_TIMEOUT_MS.
    await runtime.guardRequest(REQUEST);
    await runtime.guardRequest(REQUEST);
    assert.equal(runtime.lastForcedHandoff.at, first.at, 'one distillation per pressure band');
  });
});

test('v197 hard stop: it hands off again once pressure really grows by 5 points', async () => {
  await withRuntime(860_000, async ({ runtime, meter }) => {
    await runtime.guardRequest(REQUEST);
    const firstAt = runtime.lastForcedHandoff.at;
    assert.ok(firstAt);

    // 89% is below 86% + 5 points: still suppressed.
    meter.tokens = 890_000;
    await runtime.guardRequest(REQUEST);
    assert.equal(runtime.lastForcedHandoff.at, firstAt, '3 points of growth is not enough');

    // 92% is 6 points above: hand off again.
    meter.tokens = 920_000;
    await runtime.guardRequest(REQUEST);
    assert.notEqual(runtime.lastForcedHandoff.at, firstAt, 'real growth must re-handoff');
    assert.equal(runtime.lastForcedHandoff.ratio >= 0.92, true);
  });
});

test('v197 normal path: below the stop line the forced branch never runs', async () => {
  await withRuntime(500_000, async ({ runtime }) => {
    await runtime.guardRequest(REQUEST);
    assert.equal(runtime.lastForcedHandoff, undefined, '50% must not force a handoff');
    assert.equal(runtime.lastForcedRatio, undefined, 'and must not consume the delta budget');
  });
});
