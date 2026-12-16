/**
 * v1.16.0 — DSH 0.3 surface folds.
 *
 * Three field facts from session-0fbccdef (DSH 0.3.0-rc.2, 2026-12-16):
 *  1. assistant/message content blocks are `reasoning` / `tool-call` (not
 *     Anthropic tool_use/tool_result): the v1.12.5 attachment guard misclassified
 *     all 917 assistant nodes as attachments and skipped them;
 *  2. a single assistant/message replacement is rejected by the host — sourceEventSeqs
 *     must cover every shadowed seq but assistant/message may not carry the field.
 *     Only a RANGE replace issued as user/message, citing every shadowed seq, works;
 *  3. the host's O(1) contextPressure projection subtracts `shadowedTokenCount`
 *     verbatim, so it must equal the host's estimateMessage price of the range.
 *
 * The fake session below enforces the host's surface-replace contract, so an
 * invalid shape fails here exactly as SurfaceManager would reject it.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  FOLD_MARKER,
  estimateMessageTokens,
  planSmartPrune,
  smartPruneSession,
} from '../src/context/smartPrune.js';

function hostMessage(event) {
  return event?.type === 'user/message' ? event.data : event?.data?.message ?? null;
}

function fakeHostSession(entries) {
  const appended = [];
  const events = new Map(entries);
  const nodes = entries.map(([seq]) => seq);
  let nextSeq = Math.max(0, ...nodes) + 1;
  return {
    appended,
    nodes,
    session: {
      surface: { nodes },
      eventAt: (seq) => events.get(seq) ?? null,
      deriveEventMessage: hostMessage,
      append(type, data, options) {
        const seq = nextSeq++;
        appended.push({ type, data, options, seq });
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
        }
        return { seq };
      },
    },
  };
}

function userTurn(seq, text, extra = []) {
  return [seq, {
    type: 'user/message',
    seq,
    data: {
      id: `u-${seq}`, role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text }, ...extra],
    },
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
      turn: 1, step: 1,
      message: {
        id: `asst-${seq}`, role: 'assistant',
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
      turn: 1, step: 1,
      message: {
        id: `tool-${seq}`, role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId,
        content: [{ type: 'text', text }], isError: false,
      },
    },
  }];
}

test('v1160 estimateMessageTokens matches the host 0.3.0-rc.2 heuristic', () => {
  assert.equal(estimateMessageTokens({ role: 'user', content: [{ type: 'text', text: 'x'.repeat(4_000) }] }), 1_000 + 4 + 4);
  assert.equal(
    estimateMessageTokens({ role: 'assistant', content: [{ type: 'reasoning', text: 'r'.repeat(800) }, { type: 'text', text: 'ok' }] }),
    200 + 4 + 1 + 4 + 4,
  );
  assert.equal(
    estimateMessageTokens({ role: 'assistant', content: [{ type: 'tool-call', id: 'c', name: 'pwsh', arguments: 'x'.repeat(400) }] }),
    1 + 100 + 4 + 4,
  );
  // system: trimmed text chars /4 + 4, no per-block overhead.
  assert.equal(estimateMessageTokens({ role: 'system', content: [{ type: 'text', text: '  ' + 's'.repeat(401) + '  ' }] }), Math.ceil(401 / 4) + 4);
});

test('v1160 a whole turn (reasoning + tool-call + tool-result) folds as one user-pointer range', () => {
  const { session, appended } = fakeHostSession([
    userTurn(1, 'inspect the repo'),
    assistantTurn(2, { reasoning: 'r'.repeat(8_000), calls: [{ id: 'call_a', arguments: JSON.stringify({ command: 'x'.repeat(2_000) }) }] }),
    toolResult(3, 'call_a', 'tool output '.repeat(300)),
    assistantTurn(4, { reasoning: 'q'.repeat(2_000), text: 'all done' }),
    userTurn(5, 'latest question'),
  ]);
  const report = smartPruneSession(session, {
    keepRecentTurns: 1, minChars: 1_000, maxNodes: 4, includeAssistant: true,
  });
  assert.equal(report.failed, null);
  assert.equal(report.turnGroups, 1);
  assert.equal(report.folded, 4, 'folded counts the four shadowed surface nodes');

  const claim = appended.find((entry) => entry.type === 'compaction/prune');
  const replace = appended.find((entry) => entry.type === 'user/message');
  assert.equal(claim.data.reason, 'hippocampus:turn-group-fold');
  assert.deepEqual(claim.data.shadowedSeqs, [1, 2, 3, 4]);
  assert.deepEqual(claim.data.shadowedRange, { start: 1, end: 4 });
  assert.equal(claim.data.shadowedTokenCount,
    estimateMessageTokens(hostMessage(session.eventAt(1))) + estimateMessageTokens(hostMessage(session.eventAt(2)))
    + estimateMessageTokens(hostMessage(session.eventAt(3))) + estimateMessageTokens(hostMessage(session.eventAt(4))));
  assert.deepEqual(replace.options.surfaceOp, { op: 'replace', startSeq: 1, endSeq: 4 });
  assert.deepEqual(replace.options.sourceEventSeqs, [1, 2, 3, 4]);
  assert.ok(replace.data.content[0].text.startsWith(FOLD_MARKER));
  assert.ok(replace.data.content[0].text.includes('轮完整对话'));
  assert.ok(replace.data.content[0].text.includes('raw:turn_1_user'));
  // The replacement is a user message, never an assistant one.
  assert.equal(appended.filter((entry) => entry.type === 'assistant/message').length, 0);
});

test('v1160 reasoning/tool-call blocks are NOT attachments, but a real image still protects the turn', () => {
  const { session, appended } = fakeHostSession([
    userTurn(1, 'look', [{ type: 'image', attachment: { attachmentId: 'a1' } }]),
    assistantTurn(2, { reasoning: 'r'.repeat(9_000), text: 'seen' }),
    userTurn(3, 'next'),
  ]);
  const report = smartPruneSession(session, { keepRecentTurns: 1, includeAssistant: true });
  assert.equal(report.turnGroups, 0, 'a turn carrying an image is never folded');
  assert.equal(appended.length, 0);
});

test('v1160 a [Hippocampus Policy] message protects its whole turn', () => {
  const { session, appended } = fakeHostSession([
    userTurn(1, '[Hippocampus Policy] never forget this constraint'),
    assistantTurn(2, { reasoning: 'r'.repeat(9_000), text: 'understood' }),
    userTurn(3, 'next'),
  ]);
  const report = smartPruneSession(session, { keepRecentTurns: 1, includeAssistant: true });
  assert.equal(report.turnGroups, 0);
  assert.equal(appended.length, 0);
});

test('v1160 keepRecentTurns protects the newest real user turns (fold pointers do not count as turns)', () => {
  const { session, appended } = fakeHostSession([
    userTurn(1, 'old turn'),
    assistantTurn(2, { reasoning: 'a'.repeat(8_000), text: 'a' }),
    userTurn(3, 'mid turn'),
    assistantTurn(4, { reasoning: 'b'.repeat(8_000), text: 'b' }),
    userTurn(5, 'newest turn'),
    assistantTurn(6, { reasoning: 'c'.repeat(8_000), text: 'c' }),
  ]);
  const report = smartPruneSession(session, { keepRecentTurns: 2, includeAssistant: true, maxGroups: 8 });
  assert.equal(report.turnGroups, 1);
  const replace = appended.find((entry) => entry.type === 'user/message');
  assert.deepEqual(replace.options.sourceEventSeqs, [1, 2], 'only the oldest turn may be folded');
  assert.equal(session.surface.nodes.includes(5), true, 'the newest real user turn stays');
  assert.equal(session.surface.nodes.includes(3), true, 'keepRecentTurns=2 keeps the second-newest turn too');
});

test('v1160 folded range never splits an assistant tool-call from its tool/results (pairing stays intact)', () => {
  const { session, appended } = fakeHostSession([
    userTurn(1, 'run it'),
    assistantTurn(2, { reasoning: 'r'.repeat(5_000), calls: [{ id: 'call_x' }] }),
    toolResult(3, 'call_x', 't'.repeat(4_000)),
    assistantTurn(4, { text: 'final' }),
    userTurn(5, 'next'),
    assistantTurn(6, { reasoning: 'n'.repeat(8_000), text: 'stay' }),
  ]);
  const report = smartPruneSession(session, { keepRecentTurns: 1, includeAssistant: true, maxGroups: 1 });
  assert.equal(report.turnGroups, 1);
  const replace = appended.find((entry) => entry.type === 'user/message');
  assert.deepEqual(replace.options.sourceEventSeqs, [1, 2, 3, 4]);
  // Surface after fold: [pointer, 5, 6]. The surviving assistant has no tool-call, and
  // no tool/result whose call was removed remains.
  const evs = session.surface.nodes.map((seq) => session.eventAt(seq)).filter(Boolean);
  const callIds = new Set();
  for (const ev of evs) for (const b of hostMessage(ev)?.content ?? []) if (b.type === 'tool-call') callIds.add(b.id);
  for (const ev of evs) {
    const m = hostMessage(ev);
    if (m?.role === 'tool') assert.ok(callIds.has(m.toolCallId), `orphan tool result ${m.toolCallId}`);
  }
});

test('v1160 maxGroups caps one pass but does not stop later passes', () => {
  const entries = [];
  for (let i = 0; i < 3; i += 1) {
    entries.push(userTurn(i * 2 + 1, `turn ${i}`));
    entries.push(assistantTurn(i * 2 + 2, { reasoning: 'r'.repeat(8_000), text: 'ok' }));
  }
  entries.push(userTurn(7, 'current'));
  const first = fakeHostSession(entries);
  const report = smartPruneSession(first.session, { keepRecentTurns: 1, includeAssistant: true, maxGroups: 2 });
  assert.equal(report.turnGroups, 2);
  // 3 turns -> nodes 1..6 = 3 groups. Two folded this pass; one still foldable next pass.
  const again = smartPruneSession(first.session, { keepRecentTurns: 1, includeAssistant: true, maxGroups: 2 });
  assert.equal(again.turnGroups, 1);
  const third = smartPruneSession(first.session, { keepRecentTurns: 1, includeAssistant: true, maxGroups: 2 });
  assert.equal(third.turnGroups, 0, 'nothing left to fold');
});

test('v1160 single-user fold shadowedTokenCount uses the host estimate (not text chars / 4)', () => {
  const { session, appended } = fakeHostSession([
    userTurn(1, 'z'.repeat(9_000)),
    userTurn(2, 'next'),
  ]);
  const report = smartPruneSession(session, { keepRecentTurns: 0, minChars: 1_000, maxNodes: 4 });
  assert.equal(report.folded, 1);
  const claim = appended.find((entry) => entry.type === 'compaction/prune');
  // host estimateMessage = ceil(9000/4) + 4 (block) + 4 (role) = 2258; the old
  // text/4 value was 2250.
  assert.equal(claim.data.shadowedTokenCount, 2_258);
});

test('v1160 includeAssistant=false never reads reasoning/tool-call as attachment but also never folds them', () => {
  const { session, appended } = fakeHostSession([
    userTurn(1, 'short'),
    assistantTurn(2, { reasoning: 'r'.repeat(9_000), text: 'x' }),
    userTurn(3, 'next'),
  ]);
  const plan = planSmartPrune(session, { keepRecentTurns: 0, includeAssistant: false });
  assert.equal(plan.groups.length, 0);
  assert.equal(plan.candidates.some((c) => c.type === 'assistant/message'), false);
  const report = smartPruneSession(session, { keepRecentTurns: 0, includeAssistant: false });
  assert.equal(report.folded, 0);
  assert.equal(appended.length, 0);
});
