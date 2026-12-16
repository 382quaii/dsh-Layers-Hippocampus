/**
 * v1.10.18 -> v1.16.0: how assistant content is folded on DSH 0.3.
 *
 * v1.10.18 assumed `assistant/message` could be replaced alone with
 * `{ surfaceOp: { op: 'replace', startSeq, endSeq } }` and NO sourceEventSeqs,
 * reading `assertSourceEventReferences` as "cannot carry sourceEventSeqs, but
 * replace is fine". That is not the host contract: the SAME function requires
 * `sourceEventSeqs` to list EVERY shadowed surface seq, and assistant/message
 * may not carry that field at all. So a lone assistant replace always threw
 * (`sourceEventSeqs must include every shadowed surface node; missing N`) and
 * was never observed on session 0fbccdef.
 *
 * DSH 0.3's assistant content is also `reasoning` / `tool-call` blocks (not
 * Anthropic's tool_use/tool_result), so the v1.12.5 attachment guard skipped
 * every assistant node before the candidate loop even saw it.
 *
 * v1.16.0: assistant content is folded only as part of a whole-TURN range —
 * the user message plus its assistant/tool chain, replaced by a user/message
 * pointer that cites every shadowed seq. Off unless includeAssistant is true.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { FOLD_MARKER, smartPruneSession } from '../src/context/smartPrune.js';

function hostMessage(event) {
  return event?.type === 'user/message' ? event.data : event?.data?.message ?? null;
}

/** A fake host that enforces the two surface-replace rules that matter here. */
function fakeHostSession(entries) {
  const appended = [];
  const events = new Map(entries);
  const nodes = entries.map(([seq]) => seq);
  let nextSeq = Math.max(0, ...nodes) + 1;
  return {
    appended,
    session: {
      surface: { nodes },
      eventAt: (seq) => events.get(seq) ?? null,
      deriveEventMessage: hostMessage,
      append(type, data, options) {
        appended.push({ type, data, options });
        const seq = nextSeq++;
        events.set(seq, { type, seq, data, surfaceOp: options?.surfaceOp });
        if (options?.surfaceOp && typeof options.surfaceOp === 'object') {
          const { startSeq, endSeq } = options.surfaceOp;
          const i = nodes.indexOf(startSeq);
          const j = nodes.indexOf(endSeq);
          if (i < 0 || j < 0 || i > j) throw new Error(`surface replace: range ${startSeq}-${endSeq} not in surface`);
          if (type === 'assistant/message' && options.sourceEventSeqs !== undefined) {
            throw new Error('assistant/message embeds its source stream and cannot carry sourceEventSeqs');
          }
          const shadowed = nodes.slice(i, j + 1);
          const sources = new Set(options.sourceEventSeqs ?? []);
          const missing = shadowed.filter((s) => !sources.has(s));
          if (missing.length > 0) {
            throw new Error(`surface replace: sourceEventSeqs must include every shadowed surface node; missing ${missing.join(', ')}`);
          }
          nodes.splice(i, j - i + 1, seq);
        } else if (options?.surfaceOp === 'append') {
          nodes.push(seq);
        }
        return { seq };
      },
    },
  };
}

function userTurn(seq, text) {
  return [seq, {
    type: 'user/message',
    seq,
    data: { id: `u-${seq}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] },
  }];
}

function assistantTurn(seq, { reasoning = '', text = '', calls = [] } = {}) {
  const content = [];
  if (reasoning) content.push({ type: 'reasoning', text: reasoning });
  for (const call of calls) {
    content.push({ type: 'tool-call', id: call.id, name: call.name ?? 'pwsh', arguments: call.arguments ?? '{"command":"x"}' });
  }
  if (text) content.push({ type: 'text', text });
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
        content,
      },
    },
  }];
}

function toolResult(seq, callId, text) {
  return [seq, {
    type: 'tool/result',
    seq,
    data: {
      turn: 1,
      step: 1,
      message: {
        id: `tool-${seq}`,
        role: 'tool',
        source: { kind: 'tool', callId },
        toolCallId: callId,
        content: [{ type: 'text', text }],
        isError: false,
      },
    },
  }];
}

test('v11018 assistant content is NOT folded by default (a lone assistant is never a candidate)', () => {
  const { session, appended } = fakeHostSession([
    userTurn(1, 'do it'),
    assistantTurn(2, { reasoning: 'r'.repeat(9_000), text: 'done' }),
  ]);
  const report = smartPruneSession(session, { keepRecentTurns: 0, minChars: 1_000, maxNodes: 4 });
  assert.equal(report.folded, 0, 'assistant is only folded when includeAssistant is true');
  assert.equal(appended.length, 0);
});

test('v11018 includeAssistant folds a whole TURN as a range replace issued by a user/message pointer', () => {
  const { session, appended } = fakeHostSession([
    userTurn(1, 'please inspect the repo'),
    assistantTurn(2, { reasoning: 'r'.repeat(6_000), calls: [{ id: 'call_1' }] }),
    toolResult(3, 'call_1', 't'.repeat(4_000)),
    assistantTurn(4, { reasoning: 'q'.repeat(3_000), text: 'done' }),
    userTurn(5, 'next question'),
  ]);
  const report = smartPruneSession(session, {
    keepRecentTurns: 1,
    minChars: 1_000,
    maxNodes: 4,
    includeAssistant: true,
  });
  assert.equal(report.failed, null);
  assert.equal(report.turnGroups, 1);
  assert.equal(appended.filter((entry) => entry.type === 'assistant/message').length, 0,
    'assistant/message is never the replacement event (host forbids its sourceEventSeqs)');

  const claim = appended.find((entry) => entry.type === 'compaction/prune');
  const replace = appended.find((entry) => entry.type === 'user/message');
  assert.ok(claim, 'the shadow claim is written before the replacement');
  assert.ok(replace, 'the replacement is a user/message pointer');
  assert.equal(claim.data.reason, 'hippocampus:turn-group-fold');
  assert.deepEqual(claim.data.shadowedSeqs, [1, 2, 3, 4]);
  assert.deepEqual(claim.data.shadowedRange, { start: 1, end: 4 });
  // The host requires sourceEventSeqs to cover EVERY shadowed seq.
  assert.deepEqual(replace.options.sourceEventSeqs, [1, 2, 3, 4]);
  assert.deepEqual(replace.options.surfaceOp, { op: 'replace', startSeq: 1, endSeq: 4 });
  // Envelope: user/message carries the message as `data` itself, source preserved.
  assert.equal(replace.data.role, 'user');
  assert.equal(replace.data.id, 'u-1');
  assert.equal(replace.data.source.kind, 'user');
  assert.equal(Object.hasOwn(replace.data, 'message'), false);
  assert.ok(replace.data.content[0].text.startsWith(FOLD_MARKER));
  // The protected newest turn (seq 5) is untouched.
  assert.equal(session.surface.nodes.includes(5), true);
});

test('v11018 an assistant-only surface has no turn group, so includeAssistant emits nothing', () => {
  const { session, appended } = fakeHostSession([
    assistantTurn(1, { reasoning: 'r'.repeat(9_000), text: 'x' }),
  ]);
  const report = smartPruneSession(session, { keepRecentTurns: 0, minChars: 1_000, maxNodes: 4, includeAssistant: true });
  assert.equal(report.folded, 0);
  assert.equal(appended.length, 0);
});

test('v11018 user folds still carry the reference list', () => {
  const { session, appended } = fakeHostSession([
    userTurn(1, 'z'.repeat(9_000)),
    userTurn(2, 'next'),
  ]);
  const report = smartPruneSession(session, { keepRecentTurns: 0, minChars: 1_000, maxNodes: 4 });
  assert.equal(report.folded, 1);
  const replace = appended.find((entry) => entry.type === 'user/message');
  assert.deepEqual(replace.options.sourceEventSeqs, [1]);
});
