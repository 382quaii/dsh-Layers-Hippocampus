/**
 * v1.10.15 — the replacement must be written in the HOST's event envelope.
 *
 * 2026-12-04 field corruption: smartPrune rebuilt every replacement as
 * `{ message: {...} }`, which is the assistant/system/tool envelope. A
 * `user/message` carries the message as `data` itself, so the appended event had no
 * `data.source`; the log accepted the write, and the next read refused the entire
 * session with `format v4 message requires a producer-owned source kind` (sessions
 * 0fbccdef… and 51c27b57…). These fixtures use the REAL host shape (flat
 * `user/message` data), unlike the older fixtures that mirrored the bug.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { FOLD_MARKER, smartPruneSession } from '../src/context/smartPrune.js';

/** The host's deriveEventMessage: user messages ARE `data`; others nest it. */
function hostMessage(event) {
  return event?.type === 'user/message' ? event.data : event?.data?.message ?? null;
}

function fakeHostSession(entries) {
  const appended = [];
  const events = new Map(entries);
  const nodes = entries.map(([seq]) => seq);
  return {
    appended,
    session: {
      surface: { nodes },
      eventAt: (seq) => events.get(seq) ?? null,
      deriveEventMessage: hostMessage,
      append(type, data, options) {
        appended.push({ type, data, options });
        return { seq: 9000 + appended.length };
      },
    },
  };
}

function flatUser(seq, id, text) {
  return [seq, {
    type: 'user/message',
    seq,
    data: {
      id,
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text }],
    },
  }];
}

test('v11015 single fold keeps a user/message envelope (data is the message)', () => {
  const { session, appended } = fakeHostSession([
    flatUser(1, 'msg-1', 'x'.repeat(9_000)),
    flatUser(2, 'msg-2', 'next'),
  ]);
  const report = smartPruneSession(session, { keepRecentTurns: 0, minChars: 1_000, maxNodes: 4 });
  assert.equal(report.folded, 1);
  assert.equal(report.failed, null);

  const replace = appended.find((entry) => entry.type === 'user/message');
  assert.ok(replace, 'the fold must append a user/message replacement');
  // v4 contract: `user/message` data IS the message, with a producer-owned source.
  assert.equal(replace.data.role, 'user');
  assert.equal(replace.data.id, 'msg-1');
  assert.equal(replace.data.source?.kind, 'user');
  assert.equal(Object.hasOwn(replace.data, 'message'), false, 'no assistant-style nesting');
  assert.ok(replace.data.content[0].text.startsWith(FOLD_MARKER));
});

test('v11015 micro fold is anchored to a user turn and keeps the envelope', () => {
  const medium = '你好，这是简短交互'.repeat(18);
  const entries = [];
  for (let index = 0; index < 50; index += 1) {
    entries.push(flatUser(index + 1, `micro-${index + 1}`, `${medium} ${index + 1}`));
  }
  const { session, appended } = fakeHostSession(entries);
  const report = smartPruneSession(session, { keepRecentTurns: 0, minChars: 1_200 });
  assert.equal(report.microGroups, 1);
  assert.equal(report.failed, null);

  const replace = appended.find((entry) => entry.type === 'user/message');
  assert.ok(replace);
  assert.equal(replace.data.role, 'user');
  assert.equal(replace.data.id, 'micro-1');
  assert.equal(replace.data.source?.kind, 'user');
  assert.equal(Object.hasOwn(replace.data, 'message'), false);
  assert.ok(replace.data.content[0].text.startsWith(FOLD_MARKER));
});
