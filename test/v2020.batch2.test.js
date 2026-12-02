/**
 * v1.10.1 — 批次 2 的前三条（C6 / C7 / C8）。
 *
 * 全部来自 2026-12-02 只读审计的 P0，且都能在一处修好：
 *   C6  `pending_delete` 声称幂等却每次 push；促销循环是整循环 try/catch，一条
 *       NOT_FOUND 就让整条队列停摆（失败项永不移除，后面的到期删除全部不跑）。
 *   C7  `media_url` 校验完就被丢掉：validateMedia 返回 {url,type}，buildEpisode 只写
 *       content/salience/tags/meta，于是附件指针永久消失，而调用方看到 appended。
 *   C8  幂等账本 `register()` 在 append 之前：一次 append 失败，这个 payload 之后
 *       永远返回“已存在”的幽灵 event_id（直到重启）。
 *
 * 修法取向：C6 幂等 + 逐条隔离；C7 把指针落进 meta（records 本来就持久化 meta，
 * 不需要改 schema，也不需要拒绝写入——拒绝会让用户连“记一下这张图”都做不到）；
 * C8 保持 token 在 stage 期注册（并发去重仍然有效），append 失败时释放。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { makeMemory, T0 } from './helpers.js';

/* ------------------------------------------------------------------ C6 */

test('C6a requesting the same pending delete twice parks exactly one item', async () => {
  const { memory, cleanup } = await makeMemory();
  try {
    const event = await memory.remember({ content: '要删的记忆', eventTime: T0 });
    memory.pendingDeletes.request({ eventIds: [event.eventId], mode: 'purge', graceHours: 24 });
    memory.pendingDeletes.request({ eventIds: [event.eventId], mode: 'purge', graceHours: 24 });
    assert.equal(memory.pendingDeletes.list().length, 1, 'a repeat request is a no-op, not a second entry');
  } finally {
    cleanup();
  }
});

test('C6b one un-purgeable item does not stall the rest of the queue', async () => {
  const { memory, cleanup } = await makeMemory();
  const original = memory.deletePipeline.request.bind(memory.deletePipeline);
  try {
    const first = await memory.remember({ content: '第一条', eventTime: T0 });
    const second = await memory.remember({ content: '第二条', eventTime: T0 });
    memory.pendingDeletes.request({ eventIds: [first.eventId], mode: 'purge', graceHours: 0 });
    memory.pendingDeletes.request({ eventIds: [second.eventId], mode: 'purge', graceHours: 0 });
    memory.deletePipeline.request = async (request) => {
      if ((request.eventIds ?? []).includes(first.eventId)) {
        const error = new Error('event vanished');
        error.code = 'MEM_E_NOT_FOUND';
        throw error;
      }
      return original(request);
    };
    const report = await memory.maintain({ reason: 'batch2-test' });
    assert.ok(report.pendingDeletes, 'the pass reports the queue outcome');
    assert.equal(report.pendingDeletes.promoted.length, 1, 'the healthy item still goes through');
    assert.equal(report.pendingDeletes.failed.length, 1, 'the failure is recorded, per item');
    assert.ok(
      memory.pendingDeletes.list().some((item) => item.eventIds.includes(first.eventId)),
      'the failed item stays queued for a later pass instead of vanishing',
    );
  } finally {
    memory.deletePipeline.request = original;
    cleanup();
  }
});

/* ------------------------------------------------------------------ C7 */

test('C7 a media pointer is persisted, not validated and dropped', async () => {
  const { memory, cleanup } = await makeMemory();
  try {
    const result = await memory.remember({
      content: '一张图，文字是“继续”',
      mediaUrl: 'https://example.com/a.png',
      mediaType: 'image',
      eventTime: T0,
    });
    assert.equal(result.status, 'appended');
    const snapshot = await memory.logStore.snapshot();
    const record = snapshot.records.find((entry) => entry.event_id === result.eventId);
    assert.ok(record, 'the record is in the log');
    assert.deepEqual(record.meta?.media, { url: 'https://example.com/a.png', type: 'image' });
  } finally {
    cleanup();
  }
});

/* ------------------------------------------------------------------ C10 */

test('C10 a rebuilt index still serves the full text of template-deduped events', async () => {
  const { memory, cleanup } = await makeMemory();
  try {
    // Two identical LONG texts: dedupeTemplates() stores the body once and leaves
    // `content: ''` + a contentRef on the events. The disk loader resolves those refs;
    // the in-memory rebuild path did not, so after ONE maintenance pass these events
    // recalled as empty strings with a zero lexical score.
    const long = Array.from({ length: 300 }, (_, index) => `第${index}段工具输出`).join('，');
    await memory.remember({ content: long, eventTime: T0 });
    await memory.remember({ content: long, eventTime: T0 + 1, dedupe: false });
    await memory.indexManager.rebuild({ reason: 'batch2-test' });
    const events = memory.indexManager
      .snapshot()
      .events.filter((event) => String(event.content ?? '').length === 0);
    assert.equal(events.length, 0, 'no indexed event may be served with empty content');
  } finally {
    cleanup();
  }
});


/* ------------------------------------------------------------------ C8 */

test('C8 a failed append leaves no ghost dedupe entry behind', async () => {
  const { memory, cleanup } = await makeMemory();
  const original = memory.logStore.append.bind(memory.logStore);
  try {
    memory.logStore.append = async () => {
      throw new Error('disk full');
    };
    await assert.rejects(
      () => memory.remember({ content: '幽灵写入', eventTime: T0, idempotencyKey: 'ghost-1' }),
      /disk full/,
    );
    memory.logStore.append = original;
    // Same idempotency key: without the release this returns `duplicate` forever and the
    // memory is silently lost.
    const retry = await memory.remember({ content: '幽灵写入', eventTime: T0, idempotencyKey: 'ghost-1' });
    assert.equal(retry.status, 'appended', 'the retry must be able to land');
  } finally {
    memory.logStore.append = original;
    cleanup();
  }
});
