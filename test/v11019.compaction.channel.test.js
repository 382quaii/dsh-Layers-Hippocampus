/**
 * v1.10.19 — the compaction channel switch (module five's two routes).
 *
 * `context.compaction.mode`:
 *   pointer (default) — our own per-node fold; no host backend needed.
 *   host / acp        — hand in-place compaction to the official `ctx.compaction` backend
 *                       (compaction-basic at 0.8). We keep only the threshold handoff.
 *                       No backend mounted → warn once and fall back to pointer folding,
 *                       never "the switch is on and nothing happens".
 *   off               — no folding at all.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { apply, getRuntime } from '../index.js';
import { fakeCtx, tempDir } from './helpers.js';

const WINDOW = 1_000_000;
const HOT = 700_000; // 70%: past onceFoldAt (0.65) and prune threshold (0.8 is the default),

function pressureFixture() {
  const fixture = fakeCtx();
  fixture.services.set('llm', {
    async resolveModelInfo() {
      return { context: { contextWindow: WINDOW }, defaultMaxTokens: 32_000 };
    },
  });
  fixture.services.set('tokenMeter', {
    contextPressure() {
      return { pressureTokens: HOT, projectedTokens: HOT, contextWindow: WINDOW };
    },
  });
  return fixture;
}

function surfaceWith(count) {
  const events = new Map();
  const nodes = [];
  for (let index = 0; index < count; index += 1) {
    const seq = index + 1;
    nodes.push(seq);
    events.set(seq, {
      type: 'user/message',
      seq,
      data: { message: { role: 'user', content: [{ type: 'text', text: `t${index} ` + 'x'.repeat(4_000) }] } },
    });
  }
  const appended = [];
  return {
    appended,
    session: {
      id: 'session-channel',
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

async function withRuntime(mode, withBackend, body) {
  const dir = tempDir('v11019');
  const fixture = pressureFixture();
  if (withBackend) fixture.services.set('compaction', { async compactIfNeeded() { return null; } });
  try {
    await apply(fixture.ctx, {
      dataDir: dir,
      maintenanceCron: '0 */6 * * *',
      autoMaintainOnBoot: false,
      context: { nativeTokenLimit: WINDOW, autoRolloverThreshold: 0.85, compaction: { mode } },
    });
    const runtime = getRuntime(fixture.ctx);
    await runtime.ready;
    return await body({ runtime, fixture });
  } finally {
    fixture.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const request = (surface) => ({
  agent: { session: surface.session },
  config: { provider: 'deepseek', model: 'deepseek-flash', maxTokens: 32_000 },
});

test('v11019 mode=pointer folds with our own path', async () => {
  const surface = surfaceWith(12);
  await withRuntime('pointer', false, async ({ runtime }) => {
    await runtime.guardRequest(request(surface));
    assert.ok((runtime.lastSmartPrune?.folded ?? 0) > 0, 'the pointer fold must run');
    assert.equal(runtime.lastCompactionChannel.mode, 'pointer');
    assert.equal(runtime.lastCompactionChannel.hostBackend, false);
  });
});

test('v11019 mode=host with a backend mounted hands compaction over (we do not fold)', async () => {
  const surface = surfaceWith(12);
  await withRuntime('host', true, async ({ runtime }) => {
    await runtime.guardRequest(request(surface));
    assert.equal(runtime.lastSmartPrune, undefined, 'host mode must not double-fold');
    assert.equal(runtime.lastCompactionChannel.mode, 'host');
    assert.equal(runtime.lastCompactionChannel.hostBackend, true);
    assert.equal(runtime.lastCompactionChannel.fellBackToPointer, false);
  });
});

test('v11019 mode=host WITHOUT a backend falls back to pointer folding', async () => {
  const surface = surfaceWith(12);
  await withRuntime('host', false, async ({ runtime }) => {
    await runtime.guardRequest(request(surface));
    assert.ok((runtime.lastSmartPrune?.folded ?? 0) > 0, 'the fallback keeps folding working');
    assert.equal(runtime.lastCompactionChannel.fellBackToPointer, true);
  });
});

test('v11019 mode=off never folds', async () => {
  const surface = surfaceWith(12);
  await withRuntime('off', false, async ({ runtime }) => {
    await runtime.guardRequest(request(surface));
    assert.equal(runtime.lastSmartPrune, undefined);
    assert.equal(runtime.lastCompactionChannel.mode, 'off');
  });
});
