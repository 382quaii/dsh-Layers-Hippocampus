/**
 * A 批（2026-12-02）—— 上下文治理闭环的六条硬断言。
 *
 * 这些用例先红后绿：写下来的是"行为契约"，不是实现的影子。
 *   A1 交接标记不许被压力回落清掉（60% 锯齿的根因）
 *   A2 交接骨架里不许出现任何折叠指针
 *   A3 蒸馏挂起时在预算内降级成本地骨架，且 sessionId 不变
 *   A4 带 [Hippocampus Policy] 的消息永不被折叠（Constraint Pinning）
 *   A5 decompress(eventId) 能把折叠块原文取回
 *   A6 单次折叠释放量 < 2% 窗口 = 无效折叠（省 CPU）
 *   A7 开关：状态行默认关、自动交接总开关在、inlineFold 预置但默认关
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { apply, getRuntime } from '../index.js';
import { resolveConfig } from '../src/config.js';
import { FOLD_MARKER, planSmartPrune, stripFoldPointers } from '../src/context/smartPrune.js';
import { FOLD_MIN_RELEASE_RATIO, foldReleaseGuard } from '../src/context/windowGuard.js';
import { T0, fakeCtx, makeMemory, tempDir } from './helpers.js';

function longMessage(text) {
  return { role: 'user', content: [{ type: 'text', text }] };
}

// ---- A1 -------------------------------------------------------------------

test('A1 the marker survives relief; only a session change clears it', async () => {
  const { memory, cleanup } = await makeMemory();
  try {
    memory.observeSessionTokens('session-a', 7000);
    const first = await memory.checkHandoff({ now: T0, force: true });
    assert.equal(first.handoff.active, true, 'a forced handoff writes an active marker');

    // 45% pressure: the old `relievedDecision` path cleared the marker here and the
    // conversation immediately grew back to the 60% trigger — the sawtooth.
    const relieved = memory.maintainHandoffMarker({ ratio: 0.45, usage: { sessionId: 'session-a' } });
    assert.equal(relieved.cleared, false, 'relief must not clear the marker');
    assert.equal(memory.handoffState().active, true, 'marker stays active at 45%');

    const moved = memory.maintainHandoffMarker({ ratio: 0.45, usage: { sessionId: 'session-other' } });
    assert.equal(moved.cleared, true, 'a NEW session is allowed to consume it');
    assert.equal(memory.handoffState().active, false);
  } finally {
    await cleanup();
  }
});

// ---- A2 -------------------------------------------------------------------

test('A2 the handoff skeleton never carries a fold pointer', async () => {
  const pointer = `${FOLD_MARKER} 1 轮关于 release 的细节，已折叠。原文 ID: ev_pointer`;
  assert.deepEqual(stripFoldPointers([pointer, '真正的内容']), ['真正的内容']);

  const { memory, cleanup } = await makeMemory();
  try {
    memory.context.inject({ id: 'p1', kind: 'recall', text: pointer, tokens: 20, salience: 0.9, at: T0 });
    memory.context.inject({
      id: 'r1',
      kind: 'recall',
      text: '任务：把 A 批落地。要点：先写断言再实现。',
      tokens: 20,
      salience: 0.9,
      at: T0,
    });
    memory.observeSessionTokens('session-payload', 7000);
    const result = await memory.checkHandoff({ now: T0, force: true });
    const summary = (memory.indexManager.snapshot()?.events ?? []).find(
      (event) => event.eventId === result.handoff.summaryEventId,
    );
    assert.ok(summary, 'the marker names a summary event');
    assert.equal(String(summary.content).includes(FOLD_MARKER), false, 'no [System: 此段包含…] in the payload');
  } finally {
    await cleanup();
  }
});

// ---- A3 -------------------------------------------------------------------

test('A3 a hanging distill degrades to the local skeleton inside the budget', async () => {
  const { memory, cleanup } = await makeMemory();
  const original = memory._distillHandoffTail;
  try {
    memory.observeSessionTokens('session-slow', 7000);
    memory._distillHandoffTail = () => new Promise(() => {}); // never resolves
    const started = Date.now();
    const result = await memory.checkHandoff({ now: T0, force: true, timeoutMs: 120 });
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 2000, `returned in ${elapsed}ms`);
    assert.equal(result.handoff.active, true);
    assert.equal(result.handoff.degraded, true, 'timeout degrades, never hangs');
    assert.equal(result.handoff.summaryEventId, null);
    assert.equal(result.handoff.sessionId, 'session-slow', 'sessionId never changes');
  } finally {
    memory._distillHandoffTail = original;
    await cleanup();
  }
});

// ---- A4 -------------------------------------------------------------------

test('A4 a [Hippocampus Policy] message is never folded', () => {
  const policy = `[Hippocampus Policy] 安全红线：不得外泄凭据。${'y'.repeat(9_000)}`;
  const events = new Map([
    [1, { type: 'user/message', seq: 1, data: { message: longMessage(policy) } }],
    [2, { type: 'user/message', seq: 2, data: { message: longMessage('z'.repeat(9_000)) } }],
    [3, { type: 'user/message', seq: 3, data: { message: longMessage('recent turn') } }],
  ]);
  const session = {
    surface: { nodes: [1, 2, 3] },
    eventAt(seq) {
      return events.get(seq) ?? null;
    },
    deriveEventMessage(event) {
      return event?.data?.message ?? null;
    },
    append() {
      return { seq: 99 };
    },
  };
  const plan = planSmartPrune(session, { keepRecentTurns: 0, minChars: 1_000, maxNodes: 8 });
  assert.deepEqual(plan.candidates.map((candidate) => candidate.seq), [2], 'only the unprotected turn is foldable');
});

// ---- A5 -------------------------------------------------------------------

test('A5 decompress(eventId) returns the archived original, and refuses unknowns', async () => {
  const dir = tempDir('gov-decompress');
  const fixture = fakeCtx();
  try {
    await apply(fixture.ctx, { dataDir: dir, maintenanceCron: '0 */6 * * *', autoMaintainOnBoot: false });
    const runtime = getRuntime(fixture.ctx);
    await runtime.ready;
    const written = await runtime.memory.remember({
      content: '原文：绝密 42，折叠之后必须能取回。',
      tags: ['test:gov'],
      happened_at: T0,
    });
    const back = await runtime.decompress({ eventId: written.eventId });
    assert.equal(back.ok, true);
    assert.match(back.text, /绝密 42/);
    const missing = await runtime.decompress({ eventId: 'ev_does_not_exist' });
    assert.equal(missing.ok, false);
  } finally {
    fixture.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- A6 -------------------------------------------------------------------

test('A6 a fold that frees less than 2% of the window is refused', () => {
  assert.equal(FOLD_MIN_RELEASE_RATIO, 0.02);
  assert.equal(foldReleaseGuard({ savedTokens: 100, window: 8000 }).allowed, false);
  assert.equal(foldReleaseGuard({ savedTokens: 400, window: 8000 }).allowed, true);
  assert.equal(foldReleaseGuard({ savedTokens: 0, window: 8000 }).allowed, false);
  assert.equal(foldReleaseGuard({ savedTokens: 100, window: null }).allowed, true, 'no window, no veto');
});

// ---- A7 -------------------------------------------------------------------

test('A7 switches: pointer off, auto-handoff on, inlineFold parked', () => {
  const resolved = resolveConfig({});
  assert.equal(resolved.context.statePointer.enabled, false, 'no fold=off line in the prompt by default');
  assert.equal(resolved.features.enableAutoHandoff, true);
  assert.equal(resolved.context.inlineFold.enabled, false, 'event-driven inline folding is opt-in');
  assert.equal(resolved.context.inlineFold.thresholdChars, 8000);
});
