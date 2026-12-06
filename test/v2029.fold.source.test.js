/**
 * v1.11.2 — 折叠不能继承「压缩检查点」的 source。
 *
 * 现场（2026-12-06，DSH 报 “compaction checkpoint has no matching compaction/start”）：
 * 会话 `0fbccdef…` 的 seq 5813 是一条**折叠指针**，内容是我们的
 * `[System: 此段包含1 轮…已折叠…]`，但它的 `data.source` 是
 * `{ kind: 'compact-checkpoint', compactionId: 6d9d2080… }` —— 从被替换的那条
 * 检查点消息那里原样继承来的。
 *
 * 宿主的校验（app.asar 里的 `compactionOwner`）要求：带 `compact-checkpoint` 的
 * `user/message` 必须落在一次**尚未结束**的 compaction 事务里。折叠发生在
 * `compaction/end` 之后，于是整条历史被拒绝加载——**插件写坏了一个会话**。
 *
 * 规则：替换件的信封可以继承，但 `source` 不能继承「别人的身份」。
 * 检查点 → 换成中立的 `runtime-context`（宿主接受它出现在 user/message 上，
 * 现场 5819/5821 就是这种形状）。
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { smartPruneSession } from '../src/context/smartPrune.js';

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

function checkpointUser(seq, id, text) {
  return [seq, {
    type: 'user/message',
    seq,
    data: {
      id,
      role: 'user',
      source: { kind: 'compact-checkpoint', compactionId: '6d9d2080-7e79-495a-b93c-0a253ed60f6f' },
      content: [{ type: 'text', text }],
    },
  }];
}

test('v1112 folding a compaction checkpoint does NOT re-emit its source kind', () => {
  const { session, appended } = fakeHostSession([
    checkpointUser(1, 'msg-checkpoint', '总结'.repeat(2_000)),
    [2, { type: 'user/message', seq: 2, data: { id: 'msg-2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'next' }] } }],
  ]);
  const report = smartPruneSession(session, { keepRecentTurns: 0, minChars: 1_000, maxNodes: 4 });
  assert.equal(report.folded, 1, 'the checkpoint message is long enough to fold');

  const replacement = appended.find((entry) => entry.type === 'user/message');
  assert.ok(replacement, 'a replacement was appended');
  assert.notEqual(
    replacement.data.source?.kind,
    'compact-checkpoint',
    'a fold pointer must never claim to be a compaction checkpoint',
  );
  assert.equal(replacement.data.source?.kind, 'runtime-context', 'it becomes a neutral, producer-owned source');
  assert.ok(Array.isArray(replacement.data.source?.sections));
  assert.match(JSON.stringify(replacement.data.content), /折叠/, 'the pointer text still ships');
  assert.equal(replacement.data.role, 'user', 'the envelope (role/id) is still preserved');
  assert.equal(replacement.data.id, 'msg-checkpoint');
});

test('v1112 an ordinary user message keeps its own source untouched', () => {
  const { session, appended } = fakeHostSession([
    [1, { type: 'user/message', seq: 1, data: { id: 'msg-1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'x'.repeat(9_000) }] } }],
    [2, { type: 'user/message', seq: 2, data: { id: 'msg-2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'next' }] } }],
  ]);
  smartPruneSession(session, { keepRecentTurns: 0, minChars: 1_000, maxNodes: 4 });
  const replacement = appended.find((entry) => entry.type === 'user/message');
  assert.deepEqual(replacement.data.source, { kind: 'user' });
});
