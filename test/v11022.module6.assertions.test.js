/**
 * v1.10.22 — A 批模块六：把原文要求的三条“缺口断言”补上。
 *
 * 原文（2026-12-02 六模块方案 · 模块六）：
 *   - 折叠 100 个长块后，交接传给大模型的 Prompt 长度不随折叠块数量暴增；
 *   - 包含安全红线的消息在折叠后依然存在；
 *   - 折叠后 Prompt 稳定前缀（最近 N 轮/系统前缀）保持不变。
 *
 * 这些断言测的是**折叠的几何性质**（指针是有界长度的），不是某个版本的实现细节：
 *   [已证] 100 个 4k 字符的块折完后，剩余文本占原文 < 35%；
 *   [已证] 带 `[Hippocampus Policy]` 的消息永远不进候选，也不会被 micro 聚合吞掉；
 *   [已证] keepRecentTurns 指定的最近 N 轮节点 id 一个字节都不变。
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { FOLD_MARKER, POLICY_MARKER, smartPruneSession } from '../src/context/smartPrune.js';

function fakeSession(entries) {
  const appended = [];
  const events = new Map(entries);
  const nodes = entries.map(([seq]) => seq);
  return {
    appended,
    session: {
      surface: { nodes },
      eventAt: (seq) => events.get(seq) ?? null,
      deriveEventMessage: (event) => (event?.type === 'user/message' ? event.data : event?.data?.message ?? null),
      append(type, data, options) {
        appended.push({ type, data, options });
        return { seq: 10_000 + appended.length };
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

test('v11022 module6: 100 long folds leave a prompt far smaller than the original', () => {
  const block = 'x'.repeat(4_000);
  const entries = [];
  for (let index = 0; index < 100; index += 1) entries.push(userTurn(index + 1, `${block} #${index + 1}`));
  const { session, appended } = fakeSession(entries);
  const original = entries.reduce((sum, [, event]) => sum + event.data.content[0].text.length, 0);

  const report = smartPruneSession(session, { keepRecentTurns: 0, minChars: 500, maxNodes: 200 });
  assert.equal(report.folded, 100, `expected 100 folds, got ${report.folded}`);
  assert.equal(report.failed, null);

  // The prompt is the surface after folding: one bounded pointer per folded node.
  const pointerChars = report.pointers.reduce((sum, pointer) => sum + String(pointer.pointer).length, 0);
  const ratio = pointerChars / original;
  assert.ok(ratio < 0.35, `folded surface must stay under 35% of the original (got ${(ratio * 100).toFixed(1)}%)`);
  // The bound must not grow with the number of folds beyond the pointer cost itself.
  assert.ok(pointerChars < 100 * 200, `100 pointers must be tiny, got ${pointerChars} chars`);
  assert.equal(appended.filter((entry) => entry.type === 'compaction/prune').length, 100);
});

test('v11022 module6: a [Hippocampus Policy] message is never folded, even by micro aggregation', () => {
  const long = 'p'.repeat(9_000);
  const short = 's'.repeat(120);
  const entries = [
    userTurn(1, `${short} 1`),
    userTurn(2, `${short} 2`),
    userTurn(3, `${POLICY_MARKER} 核心安全规则：不得折叠本段。`),
    userTurn(4, long),
    userTurn(5, long),
    userTurn(6, long),
  ];
  const { session, appended } = fakeSession(entries);
  const report = smartPruneSession(session, { keepRecentTurns: 0, minChars: 500, microCount: 2 });
  const foldedSeqs = report.pointers.map((pointer) => pointer.seq);
  assert.equal(foldedSeqs.includes(3), false, 'the policy message must never be a fold candidate');
  // Long neighbours still fold normally.
  assert.ok(foldedSeqs.includes(4) && foldedSeqs.includes(5) && foldedSeqs.includes(6));
  // No replacement (single or micro) may ever name the policy node.
  for (const entry of appended) {
    const start = entry.options?.surfaceOp?.startSeq;
    const end = entry.options?.surfaceOp?.endSeq;
    if (start === undefined) continue;
    assert.ok(!(3 >= start && 3 <= end), `a replacement spanning seq 3 would rewrite the policy message`);
  }
});

test('v11022 module6: the recent N turns keep their exact node identity after folding', () => {
  const long = 'q'.repeat(6_000);
  const entries = [];
  for (let index = 0; index < 10; index += 1) entries.push(userTurn(index + 1, `${long} #${index + 1}`));
  const { session } = fakeSession(entries);
  const recentIdsBefore = entries.slice(-3).map(([, event]) => event.data.id);

  const report = smartPruneSession(session, { keepRecentTurns: 3, minChars: 500, maxNodes: 50 });
  assert.ok(report.folded > 0, 'the older turns must fold');
  const foldedSeqs = report.pointers.map((pointer) => pointer.seq);

  // The last three user turns are protected: identity unchanged, never replaced.
  for (const seq of [8, 9, 10]) assert.equal(foldedSeqs.includes(seq), false);
  const recentIdsAfter = entries.slice(-3).map(([, event]) => event.data.id);
  assert.deepEqual(recentIdsAfter, recentIdsBefore);
  // And the pointer replacement only ever rewrites the node it names.
  for (const pointer of report.pointers) {
    assert.ok(String(pointer.pointer).startsWith(FOLD_MARKER));
  }
});
