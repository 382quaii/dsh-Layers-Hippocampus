/**
 * v1.10.8 — P1-D：会话 token 估算最终收敛到两条"证据 vs 猜测"的规则。
 *
 * 审计的原话是"`observeSessionTokens` 只有测试在调，生产里 `sessionUsage().tokens` 恒 0，
 * 却被 8 处当 fallback 读"。我照字面先试了最直觉的修法——把 `guardRequest` 里宿主量出来的
 * 大小喂回引擎——**结果造出一个棘轮**：`nativeState` 取 `max(块表, 本地估算, 宿主)`，而
 * "本地估算"从此等于"历史上最大的那一次"，于是压缩之后宿主说 500k、估算还停在 900k，
 * 比值永远降不下来，交接在毫无理由的情况下反复触发。（A1a 用例当场变红，就是它抓到的。）
 *
 * 所以真正的修法不是"喂回去"，而是两条：
 *   D1 宿主有测量时，它是**证据**，必须能压低本地估算（块表仍是地板）；
 *   D2 本地估算在重放时**不累加**（宿主刷新/恢复/重试会重发同一轮）。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { makeMemory } from './helpers.js';

/* ------------------------------------------------------------------ D1 */

test('D1 a host measurement can LOWER the local estimate (no ratchet after compaction)', async () => {
  const { memory, cleanup } = await makeMemory();
  try {
    // The local estimate is our own text-length guess; it only ever grows. The host's
    // measured pressure is evidence — after compaction it goes DOWN, and the old
    // `Math.max(blocks, estimate, host)` kept the stale guess as a floor forever, so the
    // ratio never recovered and the conversation handed off for no reason.
    memory.observeSessionTokens('sess-A', 900_000);
    const high = memory.context.nativeState({ sessionTokens: 900_000, usedTokens: 900_000 });
    assert.equal(high.tokens, 900_000);

    const afterCompaction = memory.context.nativeState({ sessionTokens: 900_000, usedTokens: 500_000 });
    assert.ok(
      afterCompaction.tokens <= 500_000,
      `a real measurement must be able to lower the number, got ${afterCompaction.tokens}`,
    );
    assert.ok(afterCompaction.tokens > 0);
  } finally {
    cleanup();
  }
});

/* ------------------------------------------------------------------ D2 */

test('D2 replaying the same turn does not inflate the estimate', async () => {
  const { memory, cleanup } = await makeMemory();
  try {
    const text = '把 C 批的交接骨架写进 memory-state，而不是只写进日志。';
    memory.observeSessionTurn('sess-A', text);
    const once = memory.sessionUsage().tokens;
    assert.ok(once > 0);
    // The host replays the SAME turn (refresh/restore/retry). This used to add again.
    memory.observeSessionTurn('sess-A', text);
    assert.equal(memory.sessionUsage().tokens, once, 'a replay is not new content');
    // A genuinely different turn still grows the estimate.
    memory.observeSessionTurn('sess-A', `${text} 换了一句。`);
    assert.ok(memory.sessionUsage().tokens > once);
  } finally {
    cleanup();
  }
});
