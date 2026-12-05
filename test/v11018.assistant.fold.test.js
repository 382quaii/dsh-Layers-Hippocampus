/**
 * v1.10.18 — assistant/message IS foldable, but only as a content-only replace.
 *
 * The host's ban is narrower than v1.10.15 assumed: `assertSourceEventReferences`
 * refuses an `assistant/message` that CARRIES `sourceEventSeqs` ("embeds its source
 * stream and cannot carry sourceEventSeqs"). It does not forbid the replacement
 * itself — `SurfaceIntent<'assistant/message'>` types `sourceEventSeqs?: never`, and
 * the type-wise shape is exactly `{surfaceOp: {op:'replace', …}}`.
 *
 * So folding assistant turns is a shape question, not a host feature: emit the
 * replacement with the assistant envelope and NO sourceEventSeqs. Default off
 * (`context.smartPrune.includeAssistant`) until it has been seen in the field.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { FOLD_MARKER, smartPruneSession } from '../src/context/smartPrune.js';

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

function assistantTurn(seq, text) {
  return [seq, {
    type: 'assistant/message',
    seq,
    data: {
      turn: 1,
      step: 1,
      message: {
        id: `asst-${seq}`,
        role: 'assistant',
        source: { kind: 'model', provider: 'deepseek', model: 'deepseek-flash' },
        content: [{ type: 'text', text }],
      },
    },
  }];
}

test('v11018 assistant folding is OFF by default', () => {
  const { session, appended } = fakeHostSession([assistantTurn(1, 'y'.repeat(9_000))]);
  const report = smartPruneSession(session, { keepRecentTurns: 0, minChars: 1_000, maxNodes: 4 });
  assert.equal(report.folded, 0, 'assistant is skipped unless includeAssistant is true');
  assert.equal(appended.filter((entry) => entry.type === 'assistant/message').length, 0);
  // And no orphan claim was written for a candidate we refused to replace.
  assert.equal(appended.filter((entry) => entry.type === 'compaction/prune').length, 0);
});

test('v11018 includeAssistant folds it as a content-only replace with NO sourceEventSeqs', () => {
  const { session, appended } = fakeHostSession([assistantTurn(1, 'y'.repeat(9_000))]);
  const report = smartPruneSession(session, {
    keepRecentTurns: 0,
    minChars: 1_000,
    maxNodes: 4,
    includeAssistant: true,
  });
  assert.equal(report.folded, 1);
  assert.equal(report.failed, null);

  const claim = appended.find((entry) => entry.type === 'compaction/prune');
  const replace = appended.find((entry) => entry.type === 'assistant/message');
  assert.ok(claim, 'the shadow claim is written before the replacement');
  assert.ok(replace, 'the fold must append an assistant/message replacement');
  // The host contract: assistant/message can never carry sourceEventSeqs.
  assert.equal(Object.hasOwn(replace.options, 'sourceEventSeqs'), false);
  assert.equal(replace.options.surfaceOp.op, 'replace');
  assert.equal(replace.options.surfaceOp.startSeq, 1);
  // Envelope: assistant keeps `data.message`, and only its content changes.
  assert.equal(replace.data.turn, 1);
  assert.equal(replace.data.message.source.kind, 'model');
  assert.ok(replace.data.message.content[0].text.startsWith(FOLD_MARKER));
  assert.equal(replace.data.message.id, 'asst-1');
});

test('v11018 user folds still carry the reference list', () => {
  const { session, appended } = fakeHostSession([
    [1, {
      type: 'user/message',
      seq: 1,
      data: { id: 'u-1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'z'.repeat(9_000) }] },
    }],
  ]);
  const report = smartPruneSession(session, { keepRecentTurns: 0, minChars: 1_000, maxNodes: 4 });
  assert.equal(report.folded, 1);
  const replace = appended.find((entry) => entry.type === 'user/message');
  assert.deepEqual(replace.options.sourceEventSeqs, [1]);
});
