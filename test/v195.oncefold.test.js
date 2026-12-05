/**
 * v1.9.5 — ONE fold, then hand over.
 *
 * History that produced this rule:
 *   - v1.6.4 and earlier pruned the host's tool results on EVERY request, which the
 *     user experienced as "context drops from 10% to 7% over and over". v1.6.5
 *     removed it (66a3b93).
 *   - v1.9.4 then refused folding from 85% and forced a handoff, which made a
 *     conversation unable to shrink at all before that line.
 *
 * The user asked for the middle: let a session fold ONCE so it really gets smaller,
 * and hand it over straight afterwards so the shrinking never repeats.
 *
 *   onceFoldAt (default 0.65)   the single allowance: fold here, then hand off
 *   0.85                        still the hard stop: never fold at/above this
 *   per-session memory          a session that folded once never folds again
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { apply, getRuntime } from '../index.js';
import { resolveConfig } from '../src/config.js';
import { FOLD_HARD_STOP_RATIO } from '../src/context/windowGuard.js';
import { fakeCtx, tempDir } from './helpers.js';

const WINDOW = 1_000_000;

/** One host-shaped context that can report an exact pressure. */
function pressureFixture({ usedTokens }) {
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

/** A surface with `count` large user nodes plus enough recent turns to protect. */
function surfaceWith(count, { chars = 4_000 } = {}) {
  const events = new Map();
  const nodes = [];
  for (let index = 0; index < count; index += 1) {
    const seq = index + 1;
    nodes.push(seq);
    events.set(seq, {
      type: 'user/message',
      seq,
      data: { message: { role: 'user', content: [{ type: 'text', text: `t${index} ` + 'x'.repeat(chars) }] } },
    });
  }
  const appended = [];
  return {
    appended,
    session: {
      id: 'session-v195',
      surface: { nodes },
      eventAt: (seq) => events.get(seq) ?? null,
      deriveEventMessage: (event) => event?.data?.message ?? null,
      append(type, data, options) {
        appended.push({ type, data, options });
        return { seq: 10_000 + appended.length };
      },
    },
  };
}

async function withRuntime({ usedTokens, config = {} }, body) {
  const dir = tempDir('v195');
  const fixture = pressureFixture({ usedTokens });
  try {
    await apply(fixture.ctx, {
      dataDir: dir,
      maintenanceCron: '0 */6 * * *',
      autoMaintainOnBoot: false,
      context: {
        nativeTokenLimit: WINDOW,
        autoRolloverThreshold: 0.6,
        ...(config.context ?? {}),
      },
      ...Object.fromEntries(Object.entries(config).filter(([key]) => key !== 'context')),
    });
    const runtime = getRuntime(fixture.ctx);
    await runtime.ready;
    return await body({ runtime, fixture, dir });
  } finally {
    fixture.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ------------------------------------------------------------------ */
/* 1. the knob                                                         */
/* ------------------------------------------------------------------ */

test('v195 config: onceFoldAt defaults to 0.65 and 0 disables the one-shot', () => {
  assert.equal(resolveConfig({}).context.smartPrune.onceFoldAt, 0.65);
  assert.equal(resolveConfig({ context: { smartPrune: { onceFoldAt: 0 } } }).context.smartPrune.onceFoldAt, 0);
  assert.equal(resolveConfig({ context: { smartPrune: { onceFoldAt: 0.7 } } }).context.smartPrune.onceFoldAt, 0.7);
  // Out of range is a config error, not a silent clamp.
  assert.throws(
    () => resolveConfig({ context: { smartPrune: { onceFoldAt: 1.5 } } }),
    (error) => error.code === 'MEM_E_CONFIG_OUT_OF_RANGE',
  );
  // The hard stop is independent of it.
  assert.equal(FOLD_HARD_STOP_RATIO, 0.85);
  assert.ok(resolveConfig({}).context.smartPrune.onceFoldAt < FOLD_HARD_STOP_RATIO);
});

/* ------------------------------------------------------------------ */
/* 2. it folds once, then hands over                                   */
/* ------------------------------------------------------------------ */

test('v195 once: at 66% the session folds ONCE and is handed off immediately', async () => {
  const surface = surfaceWith(12);
  await withRuntime({ usedTokens: 660_000 }, async ({ runtime }) => {
    await runtime.guardRequest({
      agent: { session: surface.session },
      config: { provider: 'deepseek', model: 'deepseek-flash', maxTokens: 32_000 },
    });

    const prune = runtime.lastSmartPrune;
    assert.ok(prune, 'the one-shot fold ran below the 85% prune threshold');
    assert.ok(prune.folded > 0, `expected folded > 0, got ${prune.folded}`);

    // The handoff follows the fold, so the smaller surface is what gets summarised.
    const handed = runtime.lastOnceFoldHandoff;
    assert.ok(handed, 'a one-shot fold must be followed by a handoff');
    assert.equal(handed.onceFoldAt, 0.65);
    assert.equal(handed.handoffActive, true);
    assert.equal(handed.folded, prune.folded);
  });
});

test('v1.10.17: a fold BELOW the handoff threshold no longer forces a handoff', async () => {
  const surface = surfaceWith(12);
  await withRuntime(
    { usedTokens: 660_000, config: { context: { autoRolloverThreshold: 0.8 } } },
    async ({ runtime }) => {
      await runtime.guardRequest({
        agent: { session: surface.session },
        config: { provider: 'deepseek', model: 'deepseek-flash', maxTokens: 32_000 },
      });

      // The fold is a shrinking action of its own; the handoff is a DIFFERENT judgement
      // (`context.autoRolloverThreshold`). v1.9.5 coupled them and fired an EARLY
      // handoff at the fold point, which is why a configured 75% never took effect.
      assert.ok(runtime.lastSmartPrune?.folded > 0, 'the fold itself still runs');
      const record = runtime.lastOnceFoldHandoff;
      assert.equal(record?.deferred, 'below-autoRolloverThreshold');
      assert.equal(record?.threshold, 0.8);
      assert.equal(record?.handoffActive, undefined);
      assert.equal(runtime.memory.handoffState().active, false, 'no marker below the threshold');
      assert.equal(runtime.onceFoldedSessions.has('session-v195'), true, 'the allowance is still consumed');
    },
  );
});

test('v195 once: the SAME session never folds a second time (no repeat shrinking)', async () => {
  const surface = surfaceWith(12);
  await withRuntime({ usedTokens: 660_000 }, async ({ runtime }) => {
    const request = {
      agent: { session: surface.session },
      config: { provider: 'deepseek', model: 'deepseek-flash', maxTokens: 32_000 },
    };
    await runtime.guardRequest(request);
    const firstFolded = runtime.lastSmartPrune?.folded ?? 0;
    assert.ok(firstFolded > 0);

    // Second and third requests at the same pressure: the allowance is spent.
    const before = surface.appended.length;
    await runtime.guardRequest(request);
    await runtime.guardRequest(request);
    assert.equal(surface.appended.length, before, 'the surface must not be rewritten again');
    assert.equal(runtime.onceFoldedSessions.has('session-v195'), true);
  });
});

test('v195 once: below onceFoldAt nothing folds and nothing is handed off', async () => {
  const surface = surfaceWith(12);
  await withRuntime({ usedTokens: 500_000 }, async ({ runtime }) => {
    await runtime.guardRequest({
      agent: { session: surface.session },
      config: { provider: 'deepseek', model: 'deepseek-flash', maxTokens: 32_000 },
    });
    assert.equal(runtime.lastSmartPrune, undefined, '50% is below the one-shot point');
    assert.equal(runtime.lastOnceFoldHandoff, undefined, 'and below the handoff trigger too');
  });
});

test('v195 once: onceFoldAt:0 restores the old "never fold early" behaviour', async () => {
  const surface = surfaceWith(12);
  await withRuntime({ usedTokens: 660_000, config: { context: { smartPrune: { onceFoldAt: 0 } } } }, async ({ runtime }) => {
    await runtime.guardRequest({
      agent: { session: surface.session },
      config: { provider: 'deepseek', model: 'deepseek-flash', maxTokens: 32_000 },
    });
    assert.equal(runtime.lastSmartPrune, undefined, 'the one-shot is disabled');
    assert.equal(runtime.lastOnceFoldHandoff, undefined);
  });
});

/* ------------------------------------------------------------------ */
/* 3. the hard stop still wins                                         */
/* ------------------------------------------------------------------ */

test('v195 hard stop: at 86% folding is refused even though the one-shot is unspent', async () => {
  const surface = surfaceWith(12);
  await withRuntime({ usedTokens: 860_000 }, async ({ runtime }) => {
    await runtime.guardRequest({
      agent: { session: surface.session },
      config: { provider: 'deepseek', model: 'deepseek-flash', maxTokens: 32_000 },
    });
    assert.equal(runtime.lastSmartPrune, undefined, 'the hard stop must outrank the one-shot');
    assert.equal(runtime.lastFoldGate.allowed, false);
    // ... and the hard stop still forces the handoff.
    assert.ok(runtime.lastForcedHandoff, 'the 85% path must still hand over');
  });
});

test('v195 hard stop: the one-shot cannot be consumed by a refused fold', async () => {
  // At 86% the fold is refused; if the allowance were consumed there, the session
  // would lose its single chance to shrink when it later drops back to 66%.
  const surface = surfaceWith(12);
  await withRuntime({ usedTokens: 860_000 }, async ({ runtime }) => {
    const request = {
      agent: { session: surface.session },
      config: { provider: 'deepseek', model: 'deepseek-flash', maxTokens: 32_000 },
    };
    await runtime.guardRequest(request);
    assert.equal(runtime.lastOnceFoldHandoff, undefined, 'no one-shot fold happened at 86%');
    assert.equal(runtime.onceFoldedSessions.has('session-v195'), false, 'the allowance is still available');
  });
});
