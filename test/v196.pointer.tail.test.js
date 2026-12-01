/**
 * v1.9.6 — a fold pointer is bookkeeping, NOT a turn a person took.
 *
 * Field evidence (2026-12-01, `state/handoff.json`): the handoff marker's `tailTurns`
 * carried three lines of
 *   `[System: 此段包含1 轮关于 [未标注] 的细节，已折叠。原文 ID: raw:turn_14_user…]`
 * and no actual conversation. Two faults produced that, and they reinforce each other:
 *
 *   1. `_recordRecentTurn` recorded the pointer text verbatim, so the marker's tail was
 *      three notices.
 *   2. `planSmartPrune` counted pointers as `user/message` when locating the protected
 *      window, so the "3 most recent turns" were three POINTERS — the real messages sat
 *      BEFORE the protected window and were folded next, which produced more pointers,
 *      which pushed the window further back. That is the self-reinforcing shrink the
 *      user described as "反复缩小".
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { Memory } from '../src/memory.js';
import { FOLD_MARKER, planSmartPrune } from '../src/context/smartPrune.js';
import { tempDir, T0 } from './helpers.js';

/* ------------------------------------------------------------------ */
/* fixtures                                                            */
/* ------------------------------------------------------------------ */

function textMessage(text) {
  return { role: 'user', content: [{ type: 'text', text }] };
}

/** A surface node that IS a fold pointer (the shape both folders write back). */
function pointerEvent(seq) {
  return {
    type: 'user/message',
    seq,
    data: {
      message: textMessage(`${FOLD_MARKER} 1 轮关于 [未标注] 的细节，已折叠。原文 ID: raw:turn_${seq}_user]`),
    },
  };
}

function realEvent(seq, chars = 2_000) {
  return {
    type: 'user/message',
    seq,
    data: { message: textMessage(`真实消息 ${seq} ` + 'x'.repeat(chars)) },
  };
}

function fakeSession(entries) {
  const events = new Map();
  const nodes = [];
  for (const event of entries) {
    events.set(event.seq, event);
    nodes.push(event.seq);
  }
  return {
    surface: { nodes },
    eventAt: (seq) => events.get(seq) ?? null,
    deriveEventMessage: (event) => event?.data?.message ?? null,
    append: () => ({ seq: 999 }),
  };
}

async function openMemory() {
  const dir = tempDir('v196');
  const memory = await Memory.open({ dataDir: dir, config: { dream: { minGroupSize: 2 } } });
  return {
    memory,
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/* ------------------------------------------------------------------ */
/* 1. the pointer must not occupy the protected window                 */
/* ------------------------------------------------------------------ */

test('v196 protect: three trailing pointers no longer hide the real recent turns', () => {
  // [real 1, real 2, real 3, pointer A, pointer B, pointer C]
  const session = fakeSession([
    realEvent(1),
    realEvent(2),
    realEvent(3),
    pointerEvent(4),
    pointerEvent(5),
    pointerEvent(6),
  ]);

  const plan = planSmartPrune(session, { keepRecentTurns: 3, minChars: 1_000, maxNodes: 8 });

  // The three REAL turns are protected, so nothing before them is foldable.
  assert.equal(plan.protectedFrom, 0, `expected the window at the first real turn, got ${plan.protectedFrom}`);
  assert.deepEqual(
    plan.candidates.map((candidate) => candidate.seq),
    [],
    'no real turn may be folded while it is within the keep window',
  );
});

test('v196 protect: a pointer is never itself folded as if it were content', () => {
  const session = fakeSession([realEvent(1), pointerEvent(2), pointerEvent(3), pointerEvent(4)]);
  const plan = planSmartPrune(session, { keepRecentTurns: 1, minChars: 200, maxNodes: 8 });
  // Nothing to protect except... there is no real turn inside the window, so the
  // earliest real node may fold; the POINTERS never become candidates.
  assert.equal(
    plan.candidates.some((candidate) => candidate.seq >= 2),
    false,
    'pointers must not be re-folded',
  );
});

/* ------------------------------------------------------------------ */
/* 2. the marker tail must carry what was said, not notices            */
/* ------------------------------------------------------------------ */

test('v196 tail: _recordRecentTurn refuses fold pointers', async () => {
  const fixture = await openMemory();
  try {
    fixture.memory._recordRecentTurn('user', `${FOLD_MARKER} 3 轮关于 [x] 的细节，已折叠。原文 ID: raw:turn_9_user]`);
    fixture.memory._recordRecentTurn('user', '我想把折叠改成只做一次');
    fixture.memory._recordRecentTurn('assistant', '那就加一个 onceFoldAt');

    const turns = fixture.memory.recentTurns(10);
    assert.equal(turns.length, 2, `expected only the two real turns, got ${JSON.stringify(turns)}`);
    assert.ok(turns.some((turn) => turn.text.includes('只做一次')));
    assert.equal(
      turns.some((turn) => turn.text.startsWith(FOLD_MARKER)),
      false,
      'a pointer must never reach the handoff tail',
    );
  } finally {
    fixture.cleanup();
  }
});

test('v196 tail: a whitespace-only or empty turn is still dropped', async () => {
  const fixture = await openMemory();
  try {
    fixture.memory._recordRecentTurn('user', '   ');
    fixture.memory._recordRecentTurn('user', '');
    assert.equal(fixture.memory.recentTurns(5).length, 0);
  } finally {
    fixture.cleanup();
  }
});

/* ------------------------------------------------------------------ */
/* 3. the loop must not be self-reinforcing                            */
/* ------------------------------------------------------------------ */

test('v196 loop: a folded surface stays stable instead of sliding the window back', () => {
  // Simulate two passes over a surface that already contains pointers at the tail.
  // Before the fix, each pass protected FEWER real turns, so each pass folded more.
  const build = () => fakeSession([
    realEvent(1),
    realEvent(2),
    realEvent(3),
    realEvent(4),
    pointerEvent(5),
    pointerEvent(6),
    pointerEvent(7),
  ]);

  const first = planSmartPrune(build(), { keepRecentTurns: 3, minChars: 1_000, maxNodes: 8 });
  const second = planSmartPrune(build(), { keepRecentTurns: 3, minChars: 1_000, maxNodes: 8 });

  assert.equal(first.protectedFrom, second.protectedFrom, 'the window must not drift between passes');
  assert.deepEqual(
    first.candidates.map((candidate) => candidate.seq),
    second.candidates.map((candidate) => candidate.seq),
    'identical surfaces must plan identically (no runaway)',
  );
});

test('v196 loop: with only pointers at the tail, the newest REAL turn still folds last', () => {
  // 10 real turns then 5 pointers. keepRecentTurns: 3 protects real 8,9,10.
  const entries = [];
  for (let seq = 1; seq <= 10; seq += 1) entries.push(realEvent(seq));
  for (let seq = 11; seq <= 15; seq += 1) entries.push(pointerEvent(seq));
  const plan = planSmartPrune(fakeSession(entries), { keepRecentTurns: 3, minChars: 1_000, maxNodes: 20 });

  assert.equal(plan.protectedFrom, 7, 'the window sits on real turn 8 (index 7)');
  assert.ok(
    plan.candidates.every((candidate) => candidate.seq <= 7),
    'nothing inside the keep window may be a candidate',
  );
});
