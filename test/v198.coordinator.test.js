/**
 * v1.9.8 — the handoff coordinator (single flight, budgets, narrowed `force`).
 *
 * The unit under test is `src/handoff/coordinator.js` alone: the runner and the probe
 * are injected, so nothing here touches a store, a clock, or the Host.
 *
 * What these tests pin, and why each one exists:
 *  - ONE distillation per event, even when six paths fire in the same tick (2026-12-01).
 *  - The provider call must not wait for a distillation (request budget).
 *  - `'early'` bypasses the THRESHOLD and nothing else (`'manual'` is the only bypass).
 *  - Every refusal and every failure is a status value, never a rejection.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { createHandoffCoordinator, FORCE, HANDOFF_STATUS } from '../src/handoff/coordinator.js';

const T0 = 1_700_000_000_000;

function fakeClock(start = T0) {
  let now = start;
  return {
    now: () => now,
    advance(ms) {
      now += ms;
      return now;
    },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A probe snapshot shaped exactly like the one index.js injects. */
function snapshot(overrides = {}) {
  return {
    sessionId: 'session-a',
    projectedRatio: 0.9,
    rolloverDue: true,
    hardExceeded: false,
    marker: { active: false, ratio: null, sessionId: null },
    ...overrides,
  };
}

const HANDOFF_RESULT = { handoff: { active: true, degraded: false, summaryEventId: 'ev_x' }, forced: true, diagnostic: {} };

function build({ run, policy = {}, clock = fakeClock() } = {}) {
  const calls = [];
  const coordinator = createHandoffCoordinator({
    clock,
    logger: { warn() {} },
    policy: () => policy,
    probe: () => snapshot(),
    run: (input) => {
      calls.push(input);
      return run ? run(input, calls.length) : Promise.resolve(HANDOFF_RESULT);
    },
  });
  return { coordinator, calls, clock };
}

test('v198 six triggers in one tick produce exactly ONE distillation', async () => {
  const gate = deferred();
  const { coordinator, calls } = build({ run: () => gate.promise });

  const requests = Array.from({ length: 6 }, (_, index) =>
    coordinator.request({ source: `path-${index}`, force: FORCE.EARLY }),
  );

  assert.equal(coordinator.state().runs, 1, 'the first trigger owns the single flight');
  // The runner is invoked from a microtask (so a synchronous caller can never observe
  // a half-started run); one turn of the microtask queue is enough to see it.
  await Promise.resolve();
  assert.equal(calls.length, 1, 'no second runner call while one is in flight');

  const losers = await Promise.all(requests.slice(1));
  for (const outcome of losers) {
    assert.equal(outcome.status, HANDOFF_STATUS.COALESCED, 'a concurrent trigger coalesces, it does not queue');
    assert.equal(outcome.coalesced, true);
  }

  gate.resolve(HANDOFF_RESULT);
  const winner = await requests[0];
  assert.equal(winner.status, HANDOFF_STATUS.DONE);
  assert.equal(calls.length, 1, 'still one distillation for the whole tick');
  assert.equal(coordinator.state().inFlight, null, 'the lock is released when the run settles');
});

test('v198 offer() drops while a run is in flight instead of queueing', async () => {
  const gate = deferred();
  const { coordinator, calls } = build({ run: () => gate.promise });

  coordinator.request({ source: 'once-fold', force: FORCE.EARLY });
  const offered = coordinator.offer({ source: 'tool-boundary' });
  assert.equal(offered.status, HANDOFF_STATUS.COALESCED);
  await Promise.resolve();
  assert.equal(calls.length, 1);

  gate.resolve(HANDOFF_RESULT);
  await Promise.resolve();
  assert.equal(calls.length, 1, 'a tool boundary never produces a distillation of its own');
});

test('v198 the request path returns at its budget while the run keeps going', async () => {
  const gate = deferred();
  const { coordinator } = build({ run: () => gate.promise, policy: { requestBudgetMs: 30 } });

  const outcome = await coordinator.request({ source: 'once-fold', force: FORCE.EARLY, budgetMs: 30 });
  assert.equal(outcome.status, HANDOFF_STATUS.BUDGET_EXCEEDED, 'the caller must not wait 5s for a distillation');
  assert.ok(coordinator.state().inFlight, 'the run is still in flight: the marker still has to land');
  assert.equal(outcome.waitedMs, 30);

  gate.resolve(HANDOFF_RESULT);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(coordinator.state().inFlight, null);
  assert.equal(coordinator.state().lastResult.status, HANDOFF_STATUS.DONE, 'the background run publishes the real result');
});

test("v198 force 'early' bypasses the THRESHOLD (20% still distils)", async () => {
  const { coordinator, calls } = build();
  const outcome = await coordinator.request({
    source: 'manual-test',
    force: FORCE.EARLY,
    context: snapshot({ projectedRatio: 0.2, rolloverDue: false }),
  });
  assert.equal(outcome.status, HANDOFF_STATUS.DONE);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].force, FORCE.EARLY, 'the engine is told the coordinator approved an early handoff');
});

test("v198 force 'none' below the threshold does nothing at all", async () => {
  const { coordinator, calls } = build();
  const outcome = await coordinator.request({
    source: 'tool-boundary',
    force: FORCE.NONE,
    context: snapshot({ projectedRatio: 0.2, rolloverDue: false }),
  });
  assert.equal(outcome.status, HANDOFF_STATUS.BELOW_GATE);
  assert.equal(calls.length, 0, 'no distillation, no marker write');
});

test("v198 force 'early' does NOT bypass the re-handoff delta", async () => {
  const { coordinator, calls } = build();
  const outcome = await coordinator.request({
    source: 'hard-stop',
    force: FORCE.EARLY,
    context: snapshot({
      projectedRatio: 0.92,
      marker: { active: true, ratio: 0.9, sessionId: 'session-a' },
    }),
  });
  assert.equal(outcome.status, HANDOFF_STATUS.ALREADY_ACTIVE);
  assert.equal(calls.length, 0, 'a live marker must not be re-distilled by a forced call');
});

test("v198 force 'early' proceeds once pressure really grew by 5 points", async () => {
  const { coordinator, calls } = build();
  const outcome = await coordinator.request({
    source: 'hard-stop',
    force: FORCE.EARLY,
    context: snapshot({
      projectedRatio: 0.92,
      marker: { active: true, ratio: 0.86, sessionId: 'session-a' },
    }),
  });
  assert.equal(outcome.status, HANDOFF_STATUS.DONE);
  assert.equal(calls.length, 1);
});

test("v198 force 'manual' is the only verb that skips the delta", async () => {
  const { coordinator, calls } = build();
  const outcome = await coordinator.request({
    source: 'command',
    force: FORCE.MANUAL,
    context: snapshot({ projectedRatio: 0.905, marker: { active: true, ratio: 0.9, sessionId: 'session-a' } }),
  });
  assert.equal(outcome.status, HANDOFF_STATUS.DONE);
  assert.equal(calls.length, 1);
});

test('v198 legacy force:true is demoted to early, so it can no longer skip a gate', async () => {
  const { coordinator, calls } = build();
  const outcome = await coordinator.request({
    source: 'legacy',
    force: true,
    context: snapshot({ projectedRatio: 0.92, marker: { active: true, ratio: 0.9, sessionId: 'session-a' } }),
  });
  assert.equal(outcome.status, HANDOFF_STATUS.ALREADY_ACTIVE);
  assert.equal(calls.length, 0);
});

test('v198 minIntervalMs throttles a second handoff and reports the wait', async () => {
  const clock = fakeClock();
  const { coordinator, calls } = build({ clock, policy: { minIntervalMs: 60_000 } });

  const first = await coordinator.request({ source: 'hard-stop', force: FORCE.EARLY, context: snapshot({ projectedRatio: 0.9 }) });
  assert.equal(first.status, HANDOFF_STATUS.DONE);

  clock.advance(30_000);
  const second = await coordinator.request({
    source: 'hard-stop',
    force: FORCE.EARLY,
    context: snapshot({ projectedRatio: 0.96, marker: { active: true, ratio: 0.9, sessionId: 'session-a' } }),
  });
  assert.equal(second.status, HANDOFF_STATUS.THROTTLED);
  assert.equal(second.retryInMs, 30_000);
  assert.equal(calls.length, 1, 'the throttle is a decision, not a delay');

  clock.advance(31_000);
  const third = await coordinator.request({
    source: 'hard-stop',
    force: FORCE.EARLY,
    context: snapshot({ projectedRatio: 0.96, marker: { active: true, ratio: 0.9, sessionId: 'session-a' } }),
  });
  assert.equal(third.status, HANDOFF_STATUS.DONE, 'after the interval the same pressure may hand off again');
  assert.equal(calls.length, 2);
});

test('v198 the same pressure band in the same session is distilled once', async () => {
  const { coordinator, calls } = build();
  const first = await coordinator.request({ source: 'once-fold', force: FORCE.EARLY, context: snapshot({ projectedRatio: 0.9 }) });
  assert.equal(first.status, HANDOFF_STATUS.DONE);

  const second = await coordinator.request({ source: 'auto', force: FORCE.EARLY, context: snapshot({ projectedRatio: 0.9 }) });
  assert.equal(second.status, HANDOFF_STATUS.DEDUPED);
  assert.equal(calls.length, 1);
});

test('v198 a failing runner is a value, never a rejection', async () => {
  const { coordinator } = build({ run: () => Promise.reject(Object.assign(new Error('boom'), { code: 'MEM_E_HANDOFF_FAILED' })) });
  const outcome = await coordinator.request({ source: 'auto', force: FORCE.EARLY, context: snapshot({ projectedRatio: 0.9 }) });
  assert.equal(outcome.status, HANDOFF_STATUS.ERROR);
  assert.equal(outcome.error.code, 'MEM_E_HANDOFF_FAILED');
  assert.equal(coordinator.state().inFlight, null, 'a failure must release the lock for the next turn');
});

test('v198 the watchdog frees a runner that ignores its own timeout', async () => {
  const { coordinator } = build({ run: () => new Promise(() => {}), policy: { maxRunMs: 20 } });
  coordinator.offer({ source: 'auto', context: snapshot({ projectedRatio: 0.9 }) });
  assert.ok(coordinator.state().inFlight);

  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(coordinator.state().inFlight, null, 'a hung run may never wedge the single flight');
  assert.equal(coordinator.state().lastResult.status, HANDOFF_STATUS.WATCHDOG);
});

test('v198 garbage policy values fall back to the defaults', async () => {
  const { coordinator } = build({ policy: { requestBudgetMs: 'soon', maxRunMs: null } });
  const outcome = await coordinator.request({ source: 'auto', force: FORCE.EARLY, context: snapshot({ projectedRatio: 0.9 }) });
  assert.equal(outcome.status, HANDOFF_STATUS.DONE);
  assert.equal(coordinator.policy().requestBudgetMs, 1500);
  assert.equal(coordinator.policy().maxRunMs, 15_000);
});

test('v198 maxPending:1 opts into a one-deep queue (latest wins)', async () => {
  const first = deferred();
  const { coordinator, calls } = build({
    policy: { maxPending: 1 },
    run: (_input, index) => (index === 1 ? first.promise : Promise.resolve(HANDOFF_RESULT)),
  });

  const running = coordinator.request({ source: 'once-fold', force: FORCE.EARLY });
  const queued = coordinator.request({ source: 'hard-stop', force: FORCE.EARLY });
  assert.equal(coordinator.state().pending.source, 'hard-stop');

  // A third request replaces the one that is waiting; the displaced caller is told.
  const third = coordinator.request({ source: 'fail-fast', force: FORCE.EARLY });
  assert.equal((await queued).status, HANDOFF_STATUS.SUPERSEDED, 'only one request may wait');
  assert.equal(coordinator.state().pending.source, 'fail-fast');

  first.resolve(HANDOFF_RESULT);
  assert.equal((await running).status, HANDOFF_STATUS.DONE);
  assert.equal((await third).status, HANDOFF_STATUS.DONE, 'the queued request runs once the first settled');
  assert.equal(calls.length, 2, 'exactly two runner calls: the original and the survivor');
});
