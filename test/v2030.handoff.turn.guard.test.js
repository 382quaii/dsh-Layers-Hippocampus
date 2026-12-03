/**
 * v1.10.12 —— R0：交接不得在"回合中途"写同一个 surface。
 *
 * 现场（2026-12-03 21:01:02，session-341231cd，精确到毫秒）：
 *
 *     .559  turn/start 24
 *     .659  context-fold 一次剪掉 6 块（含 seq 11 系统提示）
 *     .677  海马体交接：注入可见通知
 *     .679  海马体写 summary + 交接标记
 *     ——之后该会话没有任何事件；再之后每一次投影都抛
 *       `Cannot read properties of undefined (reading 'kind')`
 *
 * 折叠在改 surfaceOp、交接在往同一个 surface 注入消息，两者在同一请求组装窗口里下手，
 * 表面就再也折不回去了。自动触发必须让位：跳过本轮，等 `turn/end` 的 offer 再来一次。
 * 人手动敲的命令（`/memory handoff`）不受限——那不是自动决策。
 *
 * 这里只测协调器这一层：它只读 `context.turnOpen`，不认识任何 host 对象。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createHandoffCoordinator, FORCE, HANDOFF_STATUS } from '../src/handoff/coordinator.js';

/** Pressure high enough that, without R0, every request below would run. */
function context(overrides = {}) {
  return {
    sessionId: 'session-test',
    projectedRatio: 0.9,
    rolloverDue: true,
    hardExceeded: false,
    turnOpen: false,
    marker: null,
    ...overrides,
  };
}

function harness() {
  const runs = [];
  const coordinator = createHandoffCoordinator({
    clock: { now: () => 1_796_300_000_000 },
    policy: () => ({}),
    probe: () => context(),
    run: async ({ force, reason }) => {
      runs.push({ force, reason });
      return { handoff: { degraded: false } };
    },
  });
  return { coordinator, runs };
}

test('R0 an automatic handoff is deferred while the turn is open — nothing is written', async () => {
  const { coordinator, runs } = harness();
  const outcome = await coordinator.request({ source: 'request', context: context({ turnOpen: true }) });
  assert.equal(outcome.status, HANDOFF_STATUS.TURN_OPEN);
  assert.equal(runs.length, 0, 'the runner must NOT be invoked: it would write the surface');
});

test('R0 the offer path defers too, and reports the reason', () => {
  const { coordinator, runs } = harness();
  const result = coordinator.offer({ source: 'turn-boundary', context: context({ turnOpen: true }) });
  assert.equal(result.status, HANDOFF_STATUS.TURN_OPEN);
  assert.equal(runs.length, 0);
});

test('R0 the same pressure hands off once the turn closes', async () => {
  const { coordinator, runs } = harness();
  const deferred = await coordinator.request({ source: 'request', context: context({ turnOpen: true }) });
  assert.equal(deferred.status, HANDOFF_STATUS.TURN_OPEN);
  const done = await coordinator.request({
    source: 'turn-boundary',
    context: context({ turnOpen: false, sessionId: 'session-test-2' }),
  });
  assert.equal(done.status, HANDOFF_STATUS.DONE);
  assert.equal(runs.length, 1, 'the turn-end offer is the retry, not a second distillation');
});

test('R0 a human command is not deferred by an open turn', async () => {
  const { coordinator, runs } = harness();
  const outcome = await coordinator.request({
    source: 'command',
    force: FORCE.MANUAL,
    context: context({ turnOpen: true, marker: { active: true, ratio: 0.9, sessionId: 'session-test' } }),
  });
  assert.equal(outcome.status, HANDOFF_STATUS.DONE);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].force, FORCE.MANUAL);
});

test('R0 a context that never reports turnOpen behaves exactly as before', async () => {
  const { coordinator, runs } = harness();
  const outcome = await coordinator.request({ source: 'request', context: context({ turnOpen: undefined }) });
  assert.equal(outcome.status, HANDOFF_STATUS.DONE);
  assert.equal(runs.length, 1);
});

test('R0 a missing context does not throw and does not defer', async () => {
  const { coordinator, runs } = harness();
  const outcome = await coordinator.request({ source: 'request', context: null });
  assert.notEqual(outcome.status, HANDOFF_STATUS.TURN_OPEN);
  assert.equal(runs.length, 1, 'probe() answered with a closed turn');
});

/**
 * 现场补记（2026-12-03 21:10:55）：R0 第一版只读 `context.turnOpen`，而 index.js 的
 * 三个调用点各自拼 context（gate ratio + marker + agent），没人会记得带上 turn。于是
 * 守卫形同虚设 —— turn/start 之后 145ms 通知照旧注入，会话照样卡死。
 * 现在 R0 在调用点没表态时自己问 probe()。
 */
test('R0 a call site that never mentions turnOpen still defers — the probe is the source of truth', async () => {
  const runs = [];
  const coordinator = createHandoffCoordinator({
    clock: { now: () => 1_796_300_000_000 },
    policy: () => ({}),
    probe: () => context({ turnOpen: true }),
    run: async () => {
      runs.push(1);
      return { handoff: { degraded: false } };
    },
  });
  // Exactly what index.js:1840 / 1897 / 1933 pass: pressure + marker + agent, no turn.
  const outcome = await coordinator.request({
    source: 'fail-fast',
    context: { projectedRatio: 0.99, rolloverDue: true, marker: null, agent: null },
  });
  assert.equal(outcome.status, HANDOFF_STATUS.TURN_OPEN);
  assert.equal(runs.length, 0, 'the injected notice is what poisoned the surface');
});

test('R0 an explicit turnOpen on the call site wins over the probe', async () => {
  const runs = [];
  const coordinator = createHandoffCoordinator({
    clock: { now: () => 1_796_300_000_000 },
    policy: () => ({}),
    probe: () => context({ turnOpen: true }),
    run: async () => {
      runs.push(1);
      return { handoff: { degraded: false } };
    },
  });
  const outcome = await coordinator.request({ source: 'request', context: context({ turnOpen: false }) });
  assert.equal(outcome.status, HANDOFF_STATUS.DONE, 'a stated fact beats a probe');
  assert.equal(runs.length, 1);
});
