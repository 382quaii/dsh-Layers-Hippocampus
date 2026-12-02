/**
 * C 批（2026-12-02）—— 逻辑接力：交接骨架必须真的落到下一个会话的首轮。
 *
 * 现场（2026-12-02 13:13 → 13:18）：
 *   13:13:09  f23719e8 在 61% 触发交接，写下 marker + 摘要事件 ev_8b1ddf…；
 *   13:18:21  新会话 341231cd 首轮装配 —— marker 被"新会话"判据消费掉了
 *             （consumedAt 恰好等于那条 user/message 的时间），
 *             但那条 prompt 的 memory-state 段落里 **没有任何 [Cold-Start …]**。
 *
 * 也就是说：交接"完成"了，接力"没送达"。原因是两件事被拆开了——
 *   消费（observeSessionTokens / maintainHandoffMarker 看到 sessionId 变了就 clearHandoff）
 *   投递（noteColdStart 在会话事件里 arm，再等 prompt 装配时匹配）。
 * 谁先谁后取决于宿主，先消费后 arm 就永久丢一次；两条路径的 session id 还不一定是同一个
 * （现场留下了 unknown / session-8d8bc7a6 两条永不匹配的 pending）。
 *
 * 新契约（逻辑接力，不碰 transcript、不改 sessionId、不调 startSession）：
 *   1. 装配本身就能投递：只要存在"别人的、还没投递过的"marker，
 *      这一轮的 memory-state 就带上骨架（不依赖任何 arm 顺序）；
 *   2. 投递成功即记账：同一次装配把它标成 delivered（consumedBy = 当前会话）；
 *   3. 同一会话只投一次；本会话自己写的 marker 永不自我投递/自我消费（A 批规则）；
 *   4. 保留 `/memory resume` 的显式重放。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { apply, getRuntime } from '../index.js';
import { fakeCtx, tempDir, T0 } from './helpers.js';

/** Write a handoff marker straight into state/handoff.json (the engine's own format). */
function writeMarker(
  dir,
  { at = T0, sessionId = null, active = true, state = 'active', summaryEventId = null, tailTurns = [] } = {},
) {
  const stateDir = path.join(dir, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(
    path.join(stateDir, 'handoff.json'),
    JSON.stringify({
      schema: 1,
      active,
      state,
      degraded: false,
      at,
      sessionId,
      tokens: 1,
      nativeTokenLimit: 8000,
      ratio: 0.9,
      threshold: 0.85,
      summaryEventId,
      tailTurns,
      note: 'test marker',
    }),
    'utf8',
  );
}

function readMarker(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'state', 'handoff.json'), 'utf8'));
}

async function boot({ context = {}, prepare = null } = {}) {
  const dir = tempDir('c-batch');
  const fixture = fakeCtx();
  await apply(fixture.ctx, {
    dataDir: dir,
    maintenanceCron: '0 */6 * * *',
    autoMaintainOnBoot: false,
    context,
  });
  const runtime = getRuntime(fixture.ctx);
  await runtime.ready;
  if (prepare) await prepare(runtime, dir);
  return { ...fixture, dir, runtime };
}

async function withHandoffMarker(context = {}) {
  const booted = await boot({
    context,
    prepare: async (runtime, dir) => {
      const event = await runtime.memory.remember({
        content: '交接摘要（C 批）：C 批做逻辑接力，投递与消费绑在一起。',
        tags: ['folded_summary', 'status:handoff'],
        eventTime: T0,
      });
      await runtime.memory.maintain({ reason: 'c-batch-test' });
      writeMarker(dir, {
        sessionId: 'sess-old',
        summaryEventId: event?.eventId ?? null,
        tailTurns: [{ role: 'user', text: '继续完成 C 批' }],
      });
    },
  });
  return booted;
}

function cleanup(booted) {
  booted.dispose();
  fs.rmSync(booted.dir, { recursive: true, force: true });
}

/* ------------------------------------------------------------------ C1 */

test('C1 the next conversation is served on its FIRST assembly, with no arming at all', async () => {
  const booted = await withHandoffMarker();
  try {
    // Exactly what the host does before the first turn: the new session reports tokens.
    // That is also what CONSUMES a foreign marker today — and the bug is that the
    // consumption used to happen without a delivery.
    booted.runtime.memory.observeSessionTurn('sess-new', '继续');
    assert.equal(booted.runtime.memory.sessionUsage().sessionId, 'sess-new');

    const text = booted.runtime.promptState();
    assert.match(text, /\[Cold-Start Detected:/, 'the first assembly must carry the block');
    assert.match(text, /\[Cold-Start Summary\]/);
    assert.match(text, /逻辑接力/);
    assert.match(text, /\[Previous Context Tail\]\n- user: 继续完成 C 批/, 'the tail survives the trip');
  } finally {
    cleanup(booted);
  }
});

/* ------------------------------------------------------------------ C2 */

test('C2 delivery is what consumes the marker: state flips to delivered, once', async () => {
  const booted = await withHandoffMarker();
  try {
    booted.runtime.coldStartText({ sessionId: 'sess-new' });
    const marker = readMarker(booted.dir);
    assert.equal(marker.active, false, 'delivered means consumed');
    assert.equal(marker.state, 'delivered');
    assert.equal(marker.consumedBy, 'sess-new');
    assert.ok(marker.consumedAt > 0);

    const again = booted.runtime.coldStartText({ sessionId: 'sess-new' });
    assert.equal(again, '', 'never injected twice into one conversation');
  } finally {
    cleanup(booted);
  }
});

/* ------------------------------------------------------------------ C3 */

test('C3 a marker from another conversation is adopted even if it was never armed', async () => {
  const booted = await withHandoffMarker();
  try {
    // No noteColdStart, no observeSessionTurn: the assembly itself is the signal.
    const text = booted.runtime.coldStartText({ sessionId: 'sess-brand-new' });
    assert.match(text, /\[Cold-Start Summary\]/, 'assembly is enough on its own');
    // The stranded ACTIVE marker is written off at the same moment, so the 60% gate
    // cannot fire a second time in the old conversation's name.
    const marker = readMarker(booted.dir);
    assert.equal(marker.active, false);
    assert.equal(marker.consumedBy, 'sess-brand-new');
  } finally {
    cleanup(booted);
  }
});

/* ------------------------------------------------------------------ C4 */

test('C4 this conversation never delivers or consumes its OWN marker (A-batch rule)', async () => {
  const booted = await withHandoffMarker();
  try {
    assert.equal(booted.runtime.coldStartText({ sessionId: 'sess-old' }), '', 'the author keeps it');
    const marker = readMarker(booted.dir);
    assert.equal(marker.active, true, 'still active for the next conversation');
  } finally {
    cleanup(booted);
  }
});

/* ------------------------------------------------------------------ C5 */

test('C5 no relay without a summary event (a fresh install stays silent)', async () => {
  const booted = await boot({
    prepare: async (runtime, dir) => {
      writeMarker(dir, { sessionId: 'sess-old', summaryEventId: null });
    },
  });
  try {
    assert.equal(booted.runtime.coldStartText({ sessionId: 'sess-new' }), '');
    assert.equal(readMarker(booted.dir).active, true, 'nothing to deliver, nothing consumed');
  } finally {
    cleanup(booted);
  }
});

/* ------------------------------------------------------------------ C6 */

test('C6 the relay is a prompt block only: transcript and sessionId are untouched', async () => {
  const booted = await withHandoffMarker();
  try {
    booted.runtime.memory.observeSessionTurn('sess-new', '继续');
    const before = booted.runtime.memory.sessionUsage();
    const text = booted.runtime.coldStartText({ sessionId: 'sess-new' });
    const after = booted.runtime.memory.sessionUsage();
    assert.ok(text.length > 0);
    assert.equal(after.sessionId, before.sessionId, 'the session id is never rewritten');
    assert.equal(after.tokens, before.tokens, 'no synthetic baseline is planted');
    // Nothing in the relay path appends a session event or replaces a surface: the
    // only durable effect is the marker becoming "delivered".
    assert.equal(readMarker(booted.dir).state, 'delivered');
  } finally {
    cleanup(booted);
  }
});

/* ------------------------------------------------------------------ C7 */

test('C7 an explicit /memory resume still replays the block once more', async () => {
  const booted = await withHandoffMarker();
  try {
    booted.runtime.coldStartText({ sessionId: 'sess-new' }); // automatic delivery
    assert.equal(booted.runtime.coldStartText({ sessionId: 'sess-new' }), '');
    // armColdStartNow is the documented escape hatch (`/memory resume`): forget the
    // delivery, replay once. It must still work after the marker was delivered.
    booted.runtime.memory.observeSessionTurn('sess-new', '再来一次');
    booted.runtime.armColdStartNow({ sessionId: 'sess-new' });
    assert.match(booted.runtime.coldStartText({ sessionId: 'sess-new' }), /\[Cold-Start Summary\]/);
  } finally {
    cleanup(booted);
  }
});
