/**
 * v1.10.40 — 把 Dream 接进**已敲定**的 L3 晋升规则（不新增规则）。
 *
 * 定稿规则（docs/ARCHITECTURE.zh.md）：趋势先进入 L2.5 隔离层，到期时
 * 「最后窗口内被强化 且 hitCount ≥ 2」才晋升 L3；否则物理删除，没有第三态。
 *
 * 之前 Dream 只产出 L2 合并记录，从不写 L3，导致 semantic 层长期为 0。
 * 现在 Dream 的每个合并组作为**一次 L2.5 观测**进入隔离层，晋升/淘汰仍由
 * tempSemantic.adjudicate 判定。
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { DAY_MS, T0, makeMemory } from './helpers.js';

const POLICY = { temp: { ttlDays: 30, promotionWindowDays: 20, maxEntries: 500 } };

async function seed(memory, tag, count = 2, base = T0) {
  const ids = [];
  for (let index = 0; index < count; index += 1) {
    const result = await memory.remember({
      content: `${tag} 第 ${index + 1} 次：upstream timed out in release gate`,
      tags: [tag],
      salience: 0.9,
      eventTime: base + index * 1000,
    });
    ids.push(result.eventId);
  }
  return ids;
}

test('v11040 L3: a Dream merge lands in the L2.5 quarantine, not in L3', async () => {
  const fixture = await makeMemory({ config: { dream: { minGroupSize: 2 }, temp: { ttlDays: 30, promotionWindowDays: 20 } } });
  try {
    await seed(fixture.memory, 'error:timeout');
    const report = await fixture.memory.executeDream({ now: T0 + DAY_MS });

    assert.equal(report.merged, 1);
    assert.equal(report.trendObservations, 1, 'the merged group must be observed in L2.5');
    assert.equal(fixture.memory.tempStore.countTemp(), 1);
    assert.equal(fixture.memory.semanticStore.list().length, 0, 'Dream must not write L3 directly');
  } finally {
    fixture.cleanup();
  }
});

test('v11040 L3: reinforcement inside the window promotes; a single hit is purged', async () => {
  const fixture = await makeMemory({ config: { temp: { ttlDays: 30, promotionWindowDays: 20 } } });
  try {
    const temp = fixture.memory.tempStore;

    // Reinforced twice, then expires: promotion.
    await temp.observe({ content: '发布门禁要加退避', sourceEvents: ['ev_a'], tags: ['release'], occurredAt: T0, ttlDays: 30, now: T0 });
    await temp.observe({ content: '发布门禁要加退避', sourceEvents: ['ev_b'], tags: ['release'], occurredAt: T0 + 25 * DAY_MS, ttlDays: 30, now: T0 + 25 * DAY_MS });
    // Single hit, then expires: purge.
    await temp.observe({ content: '一次性的观察', sourceEvents: ['ev_c'], tags: ['misc'], occurredAt: T0, ttlDays: 30, now: T0 });

    const result = await temp.adjudicate({ now: T0 + 31 * DAY_MS, policy: POLICY });
    assert.equal(result.promoted.length, 1, 'the reinforced entry is promoted');
    assert.equal(result.purged.length, 1, 'the single-hit entry is deleted, no third state');

    const summaries = fixture.memory.semanticStore.list();
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].dimension !== undefined, true, 'promotion keeps a dimension');
    assert.deepEqual(summaries[0].sourceEvents ?? summaries[0].source_events, ['ev_a', 'ev_b'].sort());
  } finally {
    fixture.cleanup();
  }
});
