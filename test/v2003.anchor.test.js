/**
 * C 批（2026-12-02）—— 模块五 v2「逻辑接力」的锚点：用宿主的 compaction 服务。
 *
 * 定调（架构侧，2026-12-02）：DSH 的会话是 append-only，插件不许物理重写 transcript；
 * 官方接缝是 `ctx.compaction`（可选服务），`compactNow()` 把一段 surface 折成**一个
 * 摘要节点**（旧区间只是被 shadowed），sessionId 不变。海马体只做策略层：
 * 什么时候折、折完把骨架放在锚点之后。
 *
 * 断言口径：
 *   - 默认关：一个字节都不动，也不去探服务；
 *   - 服务缺失：如实记 `service-unavailable`，退回"新会话 + 投递"的老路径；
 *   - 成功：服务被调用一次、结果落账、骨架在同一会话里重新武装（会话不换）；
 *   - 失败/超时：不抛、不改 marker、记录原因；
 *   - 全程不碰 sessionId、不追加会话事件。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { apply, getRuntime, CAPABILITIES } from '../index.js';
import { resolveConfig } from '../src/config.js';
import { EDITABLE_CONFIG_KEYS } from '../src/webRoutes.js';
import { fakeCtx, tempDir, T0 } from './helpers.js';

function writeMarker(dir, { at = T0, sessionId = 'sess-A', summaryEventId = null } = {}) {
  const stateDir = path.join(dir, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(
    path.join(stateDir, 'handoff.json'),
    JSON.stringify({
      schema: 1,
      active: true,
      state: 'active',
      degraded: false,
      at,
      sessionId,
      tokens: 1,
      nativeTokenLimit: 8000,
      ratio: 0.9,
      threshold: 0.85,
      summaryEventId,
      tailTurns: [{ role: 'user', text: '继续 C 批' }],
      note: 'test marker',
    }),
    'utf8',
  );
}

async function boot({ context = {}, withMarker = true } = {}) {
  const dir = tempDir('c-anchor');
  const fixture = fakeCtx();
  await apply(fixture.ctx, {
    dataDir: dir,
    maintenanceCron: '0 */6 * * *',
    autoMaintainOnBoot: false,
    context,
  });
  const runtime = getRuntime(fixture.ctx);
  await runtime.ready;
  const event = await runtime.memory.remember({
    content: '交接摘要（C 批锚点）：把历史折成锚点，再把骨架放在它后面。',
    tags: ['folded_summary', 'status:handoff'],
    eventTime: T0,
  });
  await runtime.memory.maintain({ reason: 'c-anchor-test' });
  if (withMarker) writeMarker(dir, { summaryEventId: event?.eventId ?? null });
  return { ...fixture, dir, runtime, summaryEventId: event?.eventId ?? null };
}

function cleanup(booted) {
  booted.dispose();
  fs.rmSync(booted.dir, { recursive: true, force: true });
}

/** A fake host compaction service: records the calls, answers with a CompactionResult. */
function fakeCompaction({ behaviour = 'ok' } = {}) {
  const calls = [];
  return {
    calls,
    async compactNow(agent, signal) {
      calls.push({ agent, hasSignal: Boolean(signal) });
      if (behaviour === 'throw') {
        const error = new Error('manual compaction refused: busy');
        error.code = 'ORCH_E_COMPACTION_BUSY';
        throw error;
      }
      return {
        compactionId: 'cmp-1',
        startSeq: 10,
        summarySeq: 11,
        endSeq: 42,
        summary: [{ type: 'text', text: 'anchor' }],
        shadowedRange: { start: 10, end: 42 },
        shadowedSeqs: [10, 11, 12],
        shadowedTokenCount: 12345,
      };
    },
  };
}

/* ------------------------------------------------------------------ A0 */

test('A0 the anchor is parked by default, typed, and editable from the settings page', () => {
  const defaults = resolveConfig({});
  assert.equal(defaults.context.anchor.enabled, false, 'default OFF: it spends money and rewrites the visible history');
  assert.equal(defaults.context.anchor.mode, 'compaction');
  assert.throws(
    () => resolveConfig({ context: { anchor: { enabled: 'yes' } } }),
    (error) => error.code === 'MEM_E_CONFIG_INVALID_TYPE',
  );
  assert.throws(
    () => resolveConfig({ context: { anchor: { mode: 'in-place-reset' } } }),
    (error) => error.code === 'MEM_E_CONFIG_UNKNOWN_ENUM',
  );
  assert.ok(EDITABLE_CONFIG_KEYS.includes('context.anchor.enabled'));
});

/* ------------------------------------------------------------------ A1 */

test('A1 anchor off: no service probe, no call, a skip reason on the record', async () => {
  const booted = await boot();
  const compaction = fakeCompaction();
  booted.ctx.provide('compaction', compaction);
  try {
    const record = await booted.runtime.requestAnchor({ session: { id: 'sess-A', nodes: [1, 2, 3] } });
    assert.equal(record.status, 'skipped');
    assert.equal(record.reason, 'anchor-disabled');
    assert.equal(compaction.calls.length, 0);
    assert.equal(readMarkerActive(booted.dir), true);
  } finally {
    cleanup(booted);
  }
});

/* ------------------------------------------------------------------ A2 */

test('A2 anchor on but the host exposes no compaction service: recorded, never invented', async () => {
  const booted = await boot({ context: { anchor: { enabled: true } } });
  try {
    const record = await booted.runtime.requestAnchor({ session: { id: 'sess-A', nodes: [1, 2, 3] } });
    assert.equal(record.status, 'skipped');
    assert.equal(record.reason, 'service-unavailable');
    // The fallback path still works: the next conversation gets the skeleton.
    assert.match(booted.runtime.coldStartText({ sessionId: 'sess-B' }), /\[Cold-Start Summary\]/);
  } finally {
    cleanup(booted);
  }
});

/* ------------------------------------------------------------------ A3 */

test('A3 anchor succeeds: the host folds the span, the skeleton is re-armed in the SAME session', async () => {
  const booted = await boot({ context: { anchor: { enabled: true } } });
  const compaction = fakeCompaction();
  booted.ctx.provide('compaction', compaction);
  const session = { id: 'sess-A', nodes: [10, 11, 12, 42] };
  try {
    const record = await booted.runtime.requestAnchor({ session, source: 'handoff' });
    assert.equal(record.status, 'ok');
    assert.equal(record.compactionId, 'cmp-1');
    assert.equal(record.shadowedTokenCount, 12345);
    assert.equal(record.skeletonArmed, true, 'the skeleton follows the anchor');
    assert.equal(compaction.calls.length, 1);
    assert.equal(compaction.calls[0].agent.session, session, 'the host compacts THE session we name');
    assert.equal(compaction.calls[0].hasSignal, true, 'cancellable, as the contract requires');

    // sessionId unchanged + the skeleton is delivered to the same conversation once.
    const pending = [...booted.runtime.coldStart.pending.values()];
    assert.equal(pending.length, 1);
    assert.equal(pending[0].sessionId, 'sess-A');
    assert.equal(pending[0].source, 'anchor-post-compaction');
    assert.match(booted.runtime.coldStartText({ sessionId: 'sess-A' }), /\[Cold-Start Summary\]/);
    assert.equal(booted.runtime.coldStartText({ sessionId: 'sess-A' }), '', 'once, not every turn');
    // No transcript rewrite, no session change: the fake session keeps its surface.
    assert.deepEqual(session.nodes, [10, 11, 12, 42]);
    assert.equal(booted.runtime.anchorView().status, 'ok');
  } finally {
    cleanup(booted);
  }
});

/* ------------------------------------------------------------------ A4 */

test('A4 a refused/busy compaction is a recorded failure, not a thrown one', async () => {
  const booted = await boot({ context: { anchor: { enabled: true } } });
  booted.ctx.provide('compaction', fakeCompaction({ behaviour: 'throw' }));
  try {
    const record = await booted.runtime.requestAnchor({ session: { id: 'sess-A', nodes: [1, 2, 3] } });
    assert.equal(record.status, 'failed');
    assert.equal(record.reason, 'ORCH_E_COMPACTION_BUSY');
    assert.equal(readMarkerActive(booted.dir), true, 'a failed anchor never retires the marker');
  } finally {
    cleanup(booted);
  }
});

/* ------------------------------------------------------------------ A5 */

test('A5 an explicit signal cancels the anchor instead of waiting out the budget', async () => {
  const booted = await boot({ context: { anchor: { enabled: true } } });
  const controller = new AbortController();
  booted.ctx.provide('compaction', {
    async compactNow(_agent, signal) {
      controller.abort(new Error('user cancelled'));
      if (signal.aborted) {
        const error = new Error('aborted');
        error.code = 'MEM_E_ABORTED';
        throw error;
      }
      return null;
    },
  });
  try {
    const record = await booted.runtime.requestAnchor({
      session: { id: 'sess-A', nodes: [1, 2, 3] },
      signal: controller.signal,
    });
    assert.equal(record.status, 'failed');
    assert.equal(record.reason, 'MEM_E_ABORTED');
  } finally {
    cleanup(booted);
  }
});

/* ------------------------------------------------------------------ A6 */

test('A6 a busy/failed anchor never damages the ordinary relay (fallback is structural)', async () => {
  const booted = await boot({ context: { anchor: { enabled: true } } });
  booted.ctx.provide('compaction', fakeCompaction({ behaviour: 'throw' }));
  try {
    const record = await booted.runtime.requestAnchor({ session: { id: 'sess-A', nodes: [1, 2, 3] } });
    assert.equal(record.status, 'failed');
    // The anchor runs AFTER the handoff has already completed, at a turn boundary, so a
    // refusal cannot undo it: the marker is still live and still travels to the next
    // conversation through the plain cold-start relay.
    assert.equal(readMarkerActive(booted.dir), true);
    const next = booted.runtime.coldStartText({ sessionId: 'sess-B' });
    assert.match(next, /\[Cold-Start Summary\]/, 'the fallback path is unchanged by a failed anchor');
    assert.equal(readMarker(booted.dir).state, 'delivered', 'and that delivery is what retires the marker');
  } finally {
    cleanup(booted);
  }
});

/* ------------------------------------------------------------------ A7 */

test('A7 the reported capability version matches the package manifest (no carrier drift)', () => {
  // 2026-12-02 field catch: package.json said 1.9.25 while CAPABILITIES.version still
  // said 1.9.24, so /stats reported the OLD version for a plugin that already had the
  // new code — the exact "which build am I talking to?" question this suite exists for.
  const manifest = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(CAPABILITIES.version, manifest.version);
});

function readMarker(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'state', 'handoff.json'), 'utf8'));
}

function readMarkerActive(dir) {
  return readMarker(dir).active;
}
