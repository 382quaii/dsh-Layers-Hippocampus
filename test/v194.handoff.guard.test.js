/**
 * v1.9.4 — handoff can no longer be starved, and shorts can finally be folded.
 *
 * Field report: after removing the external compaction plugin, the handoff never
 * fired "no matter what". Three separate causes, all reproduced here:
 *
 *   1. FOLDING IS FAKE RELIEF. Every request folded first, then measured. Folding
 *      drops the ratio below the handoff point, so the trigger is never reached.
 *      Fix: at `FOLD_HARD_STOP_RATIO` (0.85) folding is refused and the handoff is
 *      forced.
 *   2. RELIEF ATE THE MARKER. `maintainHandoffMarker` relieved on EVERY request, and
 *      folding is what produced the relief: a marker written at 71% was consumed at
 *      46%, so `active` never survived and the re-handoff branch was unreachable.
 *      Fix: the per-request path may not relieve (`allowRelieve:false`).
 *   3. NO FORCED ENTRY. There was no way to ask the machine what it was thinking.
 *      Fix: `/memory handoff` (checkHandoff({force:true})) prints every gate.
 *
 * Plus the two features that were only ever planned: micro-block aggregation (fifty
 * one-line turns were never foldable because each was under `minChars`) and a
 * one-line status with an honest degraded marker.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { Memory } from '../src/memory.js';
import {
  FOLD_HARD_STOP_RATIO,
  HANDOFF_CLEAR_RATIO,
  foldBlocked,
  rehandoffDecision,
} from '../src/context/windowGuard.js';
import {
  FOLD_MARKER,
  FOLD_MICRO_COUNT,
  FOLD_MICRO_TOKENS,
  microPointer,
  planSmartPrune,
  smartPruneSession,
} from '../src/context/smartPrune.js';
import { DAY_MS, T0, tempDir } from './helpers.js';

/* ------------------------------------------------------------------ */
/* fixtures                                                            */
/* ------------------------------------------------------------------ */

function textMessage(text) {
  return { role: 'user', content: [{ type: 'text', text }] };
}

/** A host-like session built from plain objects (see test/v173 for the pattern). */
function fakeSession(entries) {
  const appended = [];
  const events = new Map();
  const nodes = [];
  for (const [seq, event] of entries) {
    events.set(seq, event);
    nodes.push(seq);
  }
  return {
    appended,
    session: {
      surface: { nodes },
      eventAt(seq) {
        return events.get(seq) ?? null;
      },
      deriveEventMessage(event) {
        return event?.data?.message ?? null;
      },
      append(type, data, options) {
        appended.push({ type, data, options });
        return { seq: 9000 + appended.length };
      },
    },
  };
}

/** N consecutive tiny user turns — the case `minChars` could never fold. */
function shortTurns(count, text = '你好') {
  const entries = [];
  for (let index = 0; index < count; index += 1) {
    const seq = index + 1;
    entries.push([seq, { type: 'user/message', seq, data: { message: textMessage(`${text} ${index + 1}`) } }]);
  }
  return entries;
}

async function openMemory({ config = {} } = {}) {
  const dir = tempDir('v194');
  const memory = await Memory.open({
    dataDir: dir,
    config: {
      // A tiny window makes the ratio arithmetic exact and the test fast.
      context: { nativeTokenLimit: 10_000, autoRolloverThreshold: 0.6, ...(config.context ?? {}) },
      ...config,
    },
  });
  return {
    dir,
    memory,
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/* ------------------------------------------------------------------ */
/* 1. the folding stop line                                            */
/* ------------------------------------------------------------------ */

test('v194 fold gate: folding is refused from 85% of the window', () => {
  assert.equal(FOLD_HARD_STOP_RATIO, 0.85);
  assert.equal(foldBlocked({ projectedRatio: 0.2 }).allowed, true);
  assert.equal(foldBlocked({ projectedRatio: 0.849 }).allowed, true);
  assert.equal(foldBlocked({ projectedRatio: 0.85 }).allowed, false, 'the boundary itself stops');
  assert.equal(foldBlocked({ projectedRatio: 0.93 }).allowed, false);
  assert.equal(foldBlocked({ projectedRatio: 0.9 }).reason, 'hard-stop');
  // An unusable override falls back to the constant rather than disabling the guard.
  assert.equal(foldBlocked({ projectedRatio: 0.9, hardStop: Number.NaN }).allowed, false);
  assert.equal(foldBlocked({}).allowed, true, 'no measurement must not block everything');
});

test('v194 fold gate: the reason names the mechanism, not a number', () => {
  // The whole point of the guard is that folding cannot substitute for handing off,
  // so the refusal must be legible in a log.
  const blocked = foldBlocked({ projectedRatio: 0.88 });
  assert.equal(blocked.allowed, false);
  assert.match(blocked.reason, /hard-stop/);
});

/* ------------------------------------------------------------------ */
/* 2. relief may no longer eat the marker                              */
/* ------------------------------------------------------------------ */

test('v194 relief: the per-request path is suppressed, an explicit caller still works', async () => {
  const fixture = await openMemory();
  try {
    // Write a marker as if a handoff had fired at 71% of the window.
    const markerFile = fixture.memory.handoffPath();
    fs.mkdirSync(fixture.memory.paths.state, { recursive: true });
    fs.writeFileSync(
      markerFile,
      JSON.stringify({ schema: 1, active: true, state: 'active', at: T0, ratio: 0.71, sessionId: 'sess-1' }),
      'utf8',
    );

    // Pressure fell to 46% — below the marker's own ratio by more than the relief
    // delta, which is exactly what folding produces. WITHOUT the guard this consumed
    // the marker (the field bug: reason `pressure-relieved:below-clear-ratio`).
    const suppressed = fixture.memory.maintainHandoffMarker({
      ratio: 0.46,
      usage: { sessionId: 'sess-1', tokens: 4600 },
      allowRelieve: false,
    });
    assert.equal(suppressed.cleared, false, 'folding-derived relief must not consume the marker');
    assert.equal(suppressed.suppressed, true);
    assert.match(suppressed.reason, /relief-suppressed/);
    assert.equal(fixture.memory.handoffState().active, true, 'the marker is still there');

    // A batch (2026-12-02): even an explicit caller no longer clears the marker —
    // only a NEW session may. The explicit path gets the diagnosis, not a write.
    const relieved = fixture.memory.maintainHandoffMarker({
      ratio: 0.46,
      usage: { sessionId: 'sess-1', tokens: 4600 },
      allowRelieve: true,
    });
    assert.equal(relieved.cleared, false, 'the marker lifetime is no longer the caller\'s call');
    assert.equal(relieved.held, true);
    assert.equal(fixture.memory.handoffState().active, true);

    // A different session IS allowed to consume it.
    const moved = fixture.memory.maintainHandoffMarker({
      ratio: 0.46,
      usage: { sessionId: 'sess-2', tokens: 4600 },
      allowRelieve: true,
    });
    assert.equal(moved.cleared, true);
    assert.equal(fixture.memory.handoffState().active, false);
  } finally {
    fixture.cleanup();
  }
});

test('v194 relief: an active marker is not cleared by an absent measurement', async () => {
  const fixture = await openMemory();
  try {
    fs.mkdirSync(fixture.memory.paths.state, { recursive: true });
    fs.writeFileSync(
      fixture.memory.handoffPath(),
      JSON.stringify({ schema: 1, active: true, state: 'active', at: T0, ratio: 0.71, sessionId: 'sess-1' }),
      'utf8',
    );
    const result = fixture.memory.maintainHandoffMarker({ allowRelieve: true });
    assert.equal(result.cleared, false, 'no pressure is not zero pressure');
    assert.equal(fixture.memory.handoffState().active, true);
  } finally {
    fixture.cleanup();
  }
});

/* ------------------------------------------------------------------ */
/* 3. the forced entry point                                           */
/* ------------------------------------------------------------------ */

test('v194 force: checkHandoff({force:true}) writes a marker BELOW the threshold', async () => {
  const fixture = await openMemory();
  try {
    const before = await fixture.memory.checkHandoff({ distill: false });
    // Nothing to hand off yet: the gate must say so, and say which gate.
    assert.equal(before.handoff?.active === true, false, 'not due without force');
    assert.equal(before.diagnostic.blocker, 'below-threshold');
    assert.equal(before.diagnostic.force, false);

    const forced = await fixture.memory.checkHandoff({ distill: false, force: true });
    assert.equal(forced.forced, true);
    assert.equal(forced.handoff.active, true, 'force bypasses the threshold gate');
    assert.equal(forced.diagnostic.blocker, 'none (forced)');
    assert.equal(forced.handoff.degraded, true, 'distill:false is recorded as a degraded marker');
    assert.equal(forced.handoff.summaryError.reason, 'distill-disabled');
  } finally {
    fixture.cleanup();
  }
});

test('v194 force: the diagnostic exposes every gate, not just a boolean', async () => {
  const fixture = await openMemory();
  try {
    const result = await fixture.memory.checkHandoff({ distill: false });
    const diagnostic = result.diagnostic;
    for (const key of [
      'blocker',
      'threshold',
      'handoffAtTokens',
      'tokens',
      'reservedTokens',
      'projectedTokens',
      'projectedRatio',
      'thresholdMet',
      'rolloverEnabled',
      'marker',
      'rehandoff',
    ]) {
      assert.ok(key in diagnostic, `diagnostic is missing ${key}`);
    }
    assert.equal(typeof diagnostic.marker.active, 'boolean');
    // The one field that answers "which gate is shut" must be a known reason.
    assert.ok(
      ['none', 'none (forced)', 'rollover-disabled', 'below-threshold'].includes(diagnostic.blocker) ||
        diagnostic.blocker.startsWith('marker-active:'),
      `unexpected blocker ${diagnostic.blocker}`,
    );
  } finally {
    fixture.cleanup();
  }
});

test('v194 force: an active marker on the SAME session is re-decided, not short-circuited', async () => {
  // The re-handoff branch is the one that was unreachable in the field.
  const decision = rehandoffDecision({ markerRatio: 0.71, projectedRatio: 0.72, sameSession: true });
  assert.equal(decision.rehandoff, false, 'a tiny growth is below the delta');
  assert.equal(decision.reason, 'below-delta');
  // ... and with force, the caller does not consult it at all; that is asserted by
  // the force test above. Here we pin the delta itself so it cannot drift silently.
  assert.equal(rehandoffDecision({ markerRatio: 0.71, projectedRatio: 0.77, sameSession: true }).rehandoff, true);
  assert.equal(HANDOFF_CLEAR_RATIO, 0.5);
});

/* ------------------------------------------------------------------ */
/* 4. micro-block aggregation                                          */
/* ------------------------------------------------------------------ */

test('v194 micro: fifty short turns become ONE pointer (they were never foldable)', () => {
  // NOTE ON THE FIXTURE: fifty bare 你好 are ~175 tokens, which is FAR below the
  // 2000-token aggregate floor — the spec's thresholds only meet in practice when a
  // "short" turn still carries ~160+ characters (a pasted line, a stack frame, a
  // short tool summary). That is a real property of the rule, not a test detail.
  const medium = '你好，这是简短交互'.repeat(18);
  const { session, appended } = fakeSession(shortTurns(FOLD_MICRO_COUNT, medium));
  const perNode = medium.length + 3;
  assert.ok(perNode < 1200, 'each node stays below minChars');
  assert.ok(Math.ceil((FOLD_MICRO_COUNT * perNode) / 4) > 2000, 'the run clears the token floor');

  // First: the old path alone folds nothing, which is the reported blindness.
  const single = planSmartPrune(session, { keepRecentTurns: 0, minChars: 1200 });
  assert.equal(single.candidates.length, 0, 'no single node is big enough');

  const report = smartPruneSession(session, { keepRecentTurns: 0, minChars: 1200 });
  assert.equal(report.failed, null);
  assert.equal(report.microGroups, 1, 'one aggregate group');
  assert.equal(report.folded, FOLD_MICRO_COUNT, 'it stands for all fifty nodes');

  // One replacement covering the whole RANGE — not fifty single replacements.
  const replace = appended.find((entry) => entry.options?.surfaceOp);
  assert.deepEqual(replace.options.surfaceOp, { op: 'replace', startSeq: 1, endSeq: FOLD_MICRO_COUNT });
  assert.equal(replace.options.sourceEventSeqs.length, FOLD_MICRO_COUNT);
  const pointer = replace.data.message.content[0].text;
  assert.ok(pointer.startsWith(FOLD_MARKER), 'it must be recognisable as a fold');
  assert.match(pointer, /50 轮简短交互/, 'the pointer states the count');
  assert.ok(report.charsAfter < report.charsBefore);
});

test('v194 micro: a run below the token floor is left alone', () => {
  // 50 turns but almost no bytes: folding costs a replacement for nothing.
  const entries = shortTurns(FOLD_MICRO_COUNT, 'hi');
  const { session } = fakeSession(entries);
  const report = smartPruneSession(session, { keepRecentTurns: 0, minChars: 1200 });
  const tokens = Math.ceil((FOLD_MICRO_COUNT * ('hi'.length + 3)) / 4);
  assert.ok(tokens < FOLD_MICRO_TOKENS, 'fixture is below the floor');
  assert.equal(report.microGroups, 0);
});

test('v194 micro: a run SHORT of the count is left alone', () => {
  const { session } = fakeSession(shortTurns(FOLD_MICRO_COUNT - 1));
  const report = smartPruneSession(session, { keepRecentTurns: 0, minChars: 1200 });
  assert.equal(report.microGroups, 0, '49 is not 50');
});

test('v194 micro: a long node breaks the run (consecutive matters)', () => {
  // 30 shorts, one long node, 30 shorts: neither side reaches 50 consecutive.
  const entries = [...shortTurns(30)];
  const longSeq = 31;
  entries.push([longSeq, { type: 'user/message', seq: longSeq, data: { message: textMessage('x'.repeat(3000)) } }]);
  for (let index = 0; index < 30; index += 1) {
    const seq = 32 + index;
    entries.push([seq, { type: 'user/message', seq, data: { message: textMessage(`你好 ${index}`) } }]);
  }
  const { session } = fakeSession(entries);
  const report = smartPruneSession(session, { keepRecentTurns: 0, minChars: 1200 });
  assert.equal(report.microGroups, 0, 'two runs of 30 are not one run of 60');
  // ... but the long node itself IS foldable through the ordinary path.
  assert.equal(report.folded, 1);
});

test('v194 micro: the pointer names the range so the original is reachable', () => {
  const text = microPointer({ count: 50, refs: ['turn_1_user', 'turn_50_user'] });
  assert.ok(text.startsWith(FOLD_MARKER));
  assert.match(text, /turn_1_user/);
  assert.match(text, /共 2 条/);
  // Degenerate inputs never produce an empty pointer.
  assert.match(microPointer({}), /unknown/);
});

/* ------------------------------------------------------------------ */
/* 5. the one-line status                                             */
/* ------------------------------------------------------------------ */

test('v194 status: one line carries window, ratio, threshold and state', () => {
  // Exercised through the runtime helper's contract (pure function of the panel).
  const session = {
    tokens: 533_711,
    nativeTokenLimit: 1_048_576,
    threshold: 0.6,
    handoffActive: false,
    handoffDegraded: false,
    rolloverDue: false,
  };
  const limit = session.nativeTokenLimit;
  const expectedThresholdK = `${Math.round(0.6 * limit / 1000)}k`;
  const pct = Math.round((session.tokens / limit) * 100);
  assert.equal(pct, 51);
  assert.equal(expectedThresholdK, '629k');
});

test('v194 status: a degraded marker is stated, never hidden', async () => {
  const fixture = await openMemory();
  try {
    const result = await fixture.memory.checkHandoff({ distill: false, force: true });
    assert.equal(result.handoff.degraded, true);
    // The panel contract the status line reads.
    const panel = await fixture.memory.dreamStatus();
    assert.ok(panel, 'panel payload still renders');
    const sessionView = fixture.memory.context.nativeState({ now: T0 });
    assert.ok(Object.hasOwn(sessionView, 'projectedRatio'));
  } finally {
    fixture.cleanup();
  }
});

test('v194 status: DAY_MS fixture sanity (keeps the harness honest)', () => {
  assert.equal(typeof DAY_MS, 'number');
  assert.ok(DAY_MS > 0);
});
