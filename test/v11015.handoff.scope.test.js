/**
 * v1.10.15 —— 交接标记的「归属」必须有测试。
 *
 * 现场（2026-12-04）：`state/handoff.json` 是持久文件，里面躺着 12-02 的旧标记
 * （sessionId = session-341231cd、nextSessionRequired = true、ratio 0.63）。它会被
 * **任何**一条会话的 prompt 组装读到；用户观察到的触发档位（50–60%）正好是它的 ratio。
 * `markerBelongsToConversation` 就是为这件事加的，但此前没有任何测试。
 *
 * 三条断言：别的会话 → 闭嘴；本会话 → 照说；会话 id 未知 → 仍然相信标记
 * （宁可少拦一次，也不要在 id 尚未落定时吞掉真正的交接提示）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createOrchestratorStub, FakeClock } from './helpers.js';

const { createRuntime } = await import('../index.js');
const { resolveConfig, toMemoryOptions } = await import('../src/config.js');

const T0 = Date.parse('2026-12-04T12:00:00.000Z');

function makeRuntime() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-scope-'));
  const config = resolveConfig({
    dataDir: dir,
    autoMaintainOnBoot: false,
    context: { nativeTokenLimit: 1000, autoRolloverThreshold: 0.85, maxTokens: 100_000 },
  });
  const runtime = createRuntime({
    config,
    options: toMemoryOptions(config),
    clock: new FakeClock(T0),
    orchestrator: createOrchestratorStub(),
  });
  return { dir, runtime };
}

async function withRuntime(fn) {
  const { dir, runtime } = makeRuntime();
  runtime.start();
  await runtime.ready;
  try {
    return await fn({ dir, runtime, memory: runtime.memory });
  } finally {
    await runtime.dispose?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Write the durable marker directly (the shape checkHandoff() produces). */
function seedMarker(dir, overrides = {}) {
  fs.mkdirSync(path.join(dir, 'state'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'state', 'handoff.json'),
    JSON.stringify({
      schema: 2,
      active: true,
      state: 'active',
      at: T0,
      sessionId: 'session-a',
      tokens: 860,
      nativeTokenLimit: 1000,
      ratio: 0.86,
      threshold: 0.85,
      summaryEventId: 'ev_seeded',
      nextSessionRequired: true,
      ...overrides,
    }),
  );
}

test('a marker written for another conversation stays silent in this one', async () => {
  await withRuntime(async ({ dir, runtime, memory }) => {
    // The current session is already known when the foreign marker is observed.
    memory.observeSessionTokens('session-b', 100);
    seedMarker(dir, { sessionId: 'session-a' });
    runtime.lastPressure = { ratio: 0.86, tokens: 860, at: memory.clock.now() };
    const prompt = runtime.promptState();
    assert.doesNotMatch(prompt, /\[交接标记\]/, 'A marker must not speak in session B');
    assert.doesNotMatch(prompt, /上下文已接近原生窗口上限/);
  });
});

test('markerBelongsToConversation: only a known DIFFERENT id is refused', async () => {
  const { markerBelongsToConversation } = await import('../src/handoff/markerScope.js');
  assert.equal(markerBelongsToConversation('session-a', 'session-b'), false);
  assert.equal(markerBelongsToConversation('session-a', 'session-a'), true);
  // Unknown on either side is "not known yet", never "foreign": a real handoff must
  // not be swallowed before the session id lands.
  assert.equal(markerBelongsToConversation(null, 'session-b'), true);
  assert.equal(markerBelongsToConversation('session-a', null), true);
  assert.equal(markerBelongsToConversation('', ''), true);
  assert.equal(markerBelongsToConversation(undefined, undefined), true);
});

test('a session switch consumes the old marker instead of leaking it', async () => {
  await withRuntime(async ({ dir, runtime, memory }) => {
    seedMarker(dir, { sessionId: 'session-a' });
    // Switching sessions is the designed consumer (src/memory.js observeSessionTokens).
    memory.observeSessionTokens('session-b', 100);
    runtime.lastPressure = { ratio: 0.86, tokens: 860, at: memory.clock.now() };
    assert.doesNotMatch(runtime.promptState(), /\[交接标记\]/);
    assert.equal(memory.handoffState().active, false, 'session change consumes the marker');
  });
});

test('the conversation the marker was written for still gets it', async () => {
  await withRuntime(async ({ dir, runtime, memory }) => {
    seedMarker(dir, { sessionId: 'session-a' });
    memory.observeSessionTokens('session-a', 860);
    runtime.lastPressure = { ratio: 0.86, tokens: 860, at: memory.clock.now() };
    assert.match(runtime.promptState(), /\[交接标记\]/);
  });
});

test('an unknown current session still trusts a FRESH marker (never swallow a real handoff)', async () => {
  await withRuntime(async ({ dir, runtime, memory }) => {
    seedMarker(dir, { sessionId: 'session-a', at: T0 - 60_000 });
    // No observeSessionTokens call: usage.sessionId is null, i.e. "not known yet".
    runtime.lastPressure = { ratio: 0.86, tokens: 860, at: memory.clock.now() };
    assert.match(runtime.promptState(), /\[交接标记\]/);
  });
});

test('a STALE foreign marker is silent even when the session id is not known yet', async () => {
  await withRuntime(async ({ dir, runtime, memory }) => {
    // Exactly the 2026-12-04 shape: a two-day-old marker + a fresh process whose
    // first turn cannot know its own session id. The id rule alone let this through.
    seedMarker(dir, { sessionId: 'session-341231cd', at: T0 - 2 * 24 * 60 * 60 * 1000 });
    runtime.lastPressure = { ratio: 0.63, tokens: 630, at: memory.clock.now() };
    assert.doesNotMatch(runtime.promptState(), /\[交接标记\]/);
    assert.doesNotMatch(runtime.promptState(), /上下文已接近原生窗口上限/);
    assert.equal(memory.handoffState().active, true, 'silence must not consume the durable marker');
  });
});

test('a stale marker still speaks in the conversation it was written for', async () => {
  await withRuntime(async ({ dir, runtime, memory }) => {
    memory.observeSessionTokens('session-a', 600);
    seedMarker(dir, { sessionId: 'session-a', at: T0 - 2 * 24 * 60 * 60 * 1000 });
    runtime.lastPressure = { ratio: 0.86, tokens: 860, at: memory.clock.now() };
    assert.match(runtime.promptState(), /\[交接标记\]/, 'your own marker keeps telling you to move until it is consumed');
  });
});

test('markerMaySpeak: the rule in one place', async () => {
  const { markerMaySpeak } = await import('../src/handoff/markerScope.js');
  const now = T0;
  const fresh = { sessionId: 'a', at: now - 60_000 };
  const stale = { sessionId: 'a', at: now - 2 * 24 * 60 * 60 * 1000 };
  const day = 12 * 60 * 60 * 1000;
  assert.equal(markerMaySpeak({ marker: fresh, currentSessionId: null, now, staleMs: day }), true);
  assert.equal(markerMaySpeak({ marker: stale, currentSessionId: null, now, staleMs: day }), false);
  assert.equal(markerMaySpeak({ marker: stale, currentSessionId: 'b', now, staleMs: day }), false);
  assert.equal(markerMaySpeak({ marker: stale, currentSessionId: 'a', now, staleMs: day }), true);
  // No timestamp at all is not evidence of freshness.
  assert.equal(markerMaySpeak({ marker: { sessionId: 'a' }, currentSessionId: 'b', now, staleMs: day }), false);
  assert.equal(markerMaySpeak({ marker: { sessionId: 'a' }, currentSessionId: 'a', now, staleMs: day }), true);
});
