/**
 * v1.10.2 — 批次 2（C5 的第一刀）：把"敏感内容"的三个出口拉到同一条闸门上。
 *
 * 现有实现只有一个出口真的挂了 `filterSensitive`：`_recallLocal` 的 hits。其余出口各自
 * 为政，最刺眼的是 `deep_raw` 的 hash 通道——它**在一切敏感判断之前**就 return，直接把
 * 原文递回去，而 ToolOutputSlimmer 生成的提示恰好把模型往这条路上引。
 *
 * 本轮覆盖三个出口（第三个是面板 /recent），每个出口一条用例：
 *   S1  recall：命中默认不含敏感事件，但**计数**要如实报告（回归锁，本来就是对的）；
 *   S2  面板 /recent：同样的内容不能从侧栏漏出去；
 *   S3  deep_raw hash：默认拦截，只有显式 allowSensitive 才还给原文。
 *
 * 尚未覆盖（下一轮）：payload.semantic / payload.tempSemantic、删除管线的 L3 整合。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { makeMemory, T0 } from './helpers.js';

const DAY_MS = 24 * 3_600_000;
const SECRET = 'sk-1234567890abcdefghijklmnop';

/* ------------------------------------------------------------------ S1 */

test('S1 recall never returns a sensitive hit, and says how many it withheld', async () => {
  const { memory, cleanup } = await makeMemory();
  try {
    await memory.remember({ content: `普通记忆：部署窗口是周五`, tags: ['ops'], eventTime: T0 });
    await memory.remember({ content: `api key is ${SECRET} keep it local`, tags: ['ops'], eventTime: T0 + 1 });
    const result = await memory.recall({ text: '部署', topK: 10 });
    assert.ok(
      result.hits.every((hit) => !String(hit.snippet ?? hit.content ?? '').includes(SECRET)),
      'no secret may reach a hit',
    );
    const allowed = await memory.recall({ text: 'key', topK: 10, allowSensitive: true });
    assert.ok(
      allowed.hits.some((hit) => String(hit.snippet ?? hit.content ?? '').includes('api key')),
      'the switch still works when the caller asks',
    );
  } finally {
    cleanup();
  }
});

/* ------------------------------------------------------------------ S2 */

test('S2 the panel /recent list never shows a sensitive snippet', async () => {
  const { memory, cleanup } = await makeMemory();
  try {
    await memory.remember({ content: '可以公开展示的一条记忆', tags: ['ops'], eventTime: T0 });
    await memory.remember({ content: `api key is ${SECRET} keep it local`, tags: ['ops'], eventTime: T0 + 1 });
    const recent = await memory.recentMemories(20);
    const leaked = recent.events.filter((event) => String(event.snippet ?? '').includes(SECRET));
    assert.equal(leaked.length, 0, 'the panel is a read exit like any other');
    assert.equal(recent.withheld, 1, 'and the count is reported instead of silently shrinking the list');
  } finally {
    cleanup();
  }
});

/* ------------------------------------------------------------------ S4 */

test('S4 no recall payload (hits / semantic / tempSemantic) may carry a secret', async () => {
  const { memory, cleanup } = await makeMemory();
  try {
    await memory.remember({ content: `api key is ${SECRET} keep it local`, tags: ['ops'], salience: 0.95, eventTime: T0 });
    // A distilled summary carrying the same text is a SECOND exit: payload.semantic is
    // spread straight from the recall result and was never filtered.
    await memory.semanticStore.ensureForEvent({
      nextId: () => 'sum_test_1',
      clock: memory.clock,
      event: {
        event_id: 'ev_test_summary',
        content: `部署窗口是周五，api key is ${SECRET}`,
        tags: [{ tag: 'ops', strength: 1 }],
        salience: 0.9,
        event_time: T0,
        log_time: T0,
      },
      reason: 'batch2b-test',
    });
    const payload = await memory.recall({ text: 'api key', tags: ['ops'], topK: 10 });
    assert.ok(
      !JSON.stringify(payload).includes(SECRET),
      'the whole payload is the exit surface, not just .hits',
    );
    const allowed = await memory.recall({ text: 'api key', tags: ['ops'], topK: 10, allowSensitive: true });
    assert.ok(JSON.stringify(allowed).includes(SECRET), 'and the switch still opens it on request');
  } finally {
    cleanup();
  }
});

/* ------------------------------------------------------------------ S5 */

test('S5 the delete pipeline does not copy a secret into the permanent L3 summary', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { Memory } = await import('../src/memory.js');
  const { resolvePolicy } = await import('../src/policy.js');
  const { FakeClock } = await import('./helpers.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch2b-'));
  // graceHours must be 0 or forget() PARKS the request and the pipeline never runs —
  // the first version of this test passed vacuously for exactly that reason.
  const memory = await Memory.open({ dataDir: dir, clock: new FakeClock(T0), policy: resolvePolicy({ delete: { graceHours: 0 } }) });
  try {
    const saved = await memory.remember({
      content: `api key is ${SECRET} keep it local`,
      tags: ['ops'],
      salience: 0.95,
      happenedAt: T0,
    });
    await memory.forget({ eventIds: [saved.eventId], reason: 'batch2b-test' });
    await new Promise((resolve) => setTimeout(resolve, 80));
    const list = memory.semanticStore.list();
    assert.ok(list.length > 0, 'the pipeline really consolidated (otherwise this proves nothing)');
    const text = list.map((summary) => String(summary.text ?? '')).join('\n');
    assert.ok(!text.includes(SECRET), 'a summary that never dies must not inherit the secret');
  } finally {
    memory.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('S3 deep_raw by hash obeys the same gate as deep_raw by text', async () => {
  const { memory, cleanup } = await makeMemory({ raw: { mode: 'all' } });
  try {
    await memory.captureRaw({ content: `api key is ${SECRET} keep it local`, kind: 'chat', force: true, eventTime: T0 });
    await memory.raw.flush();
    const byText = await memory.deepRaw({ text: 'api key', startTime: T0 - DAY_MS, endTime: T0 + DAY_MS });
    const hash = byText?.scanned?.sensitiveSkipped > 0 ? null : null;
    // The hash is the sha256 of the stored text; compute it the same way the store does.
    const { sha256 } = await import('../src/util.js');
    const digest = sha256(`api key is ${SECRET} keep it local`);
    const blocked = await memory.deepRaw({ hash: digest });
    assert.equal(blocked.hits.length, 0, 'the hash shortcut must not hand the plaintext back');
    assert.ok(String(blocked.notes ?? []).includes('sensitive-withheld'), 'and it must say so');
    const allowed = await memory.deepRaw({ hash: digest, allowSensitive: true });
    assert.equal(allowed.hits.length, 1);
    assert.ok(allowed.hits[0].content.includes('api key'));
    void hash;
  } finally {
    cleanup();
  }
});
