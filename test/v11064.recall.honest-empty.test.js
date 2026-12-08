/**
 * v1.11.26 — P13.M2：无匹配时诚实返回空。
 *
 * 旧行为：minScore 过滤后为空 → 把全部候选按 salience 排塞回去，永远“有结果”。
 * 新行为（text 查询）：只保留真正有词面命中 / 标签命中 / pinned / 月度备忘 的 hit；
 * 若最好的词面分数 < 0.3，返回空 hits + noMatch:true + notes ['no-match']。
 * 无 text 的浏览式查询仍保留“返回最近记录”的兜底。
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { makeMemory, T0 } from './helpers.js';

test('v11064 unrelated text queries return nothing, not five lookalikes', async () => {
  const { memory, cleanup } = await makeMemory();
  try {
    await memory.remember({ content: '发布门禁要加退避，避免高峰期把主库打满', tags: ['lesson:deploy'], salience: 0.7 });
    await memory.remember({ content: '上下文折叠采用指针加摘要，原文可回读', tags: ['project:dsh-memory'], salience: 0.6 });

    const unrelated = await memory.recall({ text: '周末去哪里吃饭', topK: 5 });
    assert.equal(unrelated.noMatch, true, 'no-match is explicit');
    assert.equal(unrelated.hits.length, 0, 'no lookalikes');
    assert.ok(unrelated.notes.includes('no-match'));

    // A real (typo) match still returns hits.
    const related = await memory.recall({ text: '发布门禁要加退壁', topK: 5 });
    assert.equal(related.noMatch, false);
    assert.ok(related.hits.length >= 1);
  } finally {
    cleanup();
  }
});

test('v11064 browse-style recall (no text) keeps its recent-items fallback', async () => {
  const { memory, cleanup } = await makeMemory();
  try {
    await memory.remember({ content: '第一条记忆', tags: ['lesson:a'], salience: 0.5, eventTime: T0 });
    await memory.remember({ content: '第二条记忆', tags: ['lesson:b'], salience: 0.5, eventTime: T0 });
    await memory.maintain({ reason: 'browse' });
    const browse = await memory.recall({ topK: 5 });
    assert.ok(browse.hits.length >= 1, 'no text => browsing still lists something');
    assert.equal(browse.noMatch, undefined, 'noMatch only exists for text queries');
  } finally {
    cleanup();
  }
});
