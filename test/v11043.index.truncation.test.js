/**
 * v1.10.43 — 倒排索引的截断必须可见。
 *
 * 现场：`index.maxPostingsPerTag=500`（默认）时，超出的指针按 salience 丢弃；维护统计里
 * 有 `postingsTruncated: 3 / postingsDropped: 868`，但面板、状态行、卡片都没有任何提示。
 * 结果：检索“少了几条”时，分不清是“本来没有”还是“被倒排丢了”。
 *
 * 这条测试锁三层可见性：
 *   1. `panel.global.indexTruncated = { tags, dropped, cap }` 由引擎产出；
 *   2. 面板“标签树”卡片在 dropped > 0 时显示“索引截断…（上限 N/标签）”；
 *   3. `memory_admin status` 文本在 dropped > 0 时多一行同样的说明。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { apply, getRuntime } from '../index.js';
import { fakeCtx, tempDir } from './helpers.js';

const root = path.join(import.meta.dirname, '..');
const clientSource = fs.readFileSync(path.join(root, 'ui', 'client.js'), 'utf8');
const hostSource = fs.readFileSync(path.join(root, 'plugin.js'), 'utf8');

test('v11043 index: panel.global carries the truncation counters and the cap', async () => {
  const dir = tempDir('index-trunc');
  const fixture = fakeCtx();
  try {
    await apply(fixture.ctx, {
      dataDir: dir,
      maintenanceCron: '0 */6 * * *',
      autoMaintainOnBoot: false,
      // A tiny cap makes truncation happen with a handful of writes.
      index: { maxPostingsPerTag: 2 },
    });
    const runtime = getRuntime(fixture.ctx);
    await runtime.ready;
    const memory = runtime.memory;
    for (let index = 0; index < 5; index += 1) {
      await memory.remember({ content: `截断样本 ${index}`, tags: ['index:truncation'], salience: 0.5 + index * 0.01 });
    }
    await runtime.runMaintenance('index-trunc');
    const payload = await runtime.uiPayload();
    const panel = payload.panel;
    assert.equal(panel.global.indexTruncated.cap, 2);
    // 5 writes with a cap of 2 drop at least 3 pointers (the engine may index a couple
    // of derived postings too, so assert the lower bound, not an exact count).
    assert.ok(panel.global.indexTruncated.dropped >= 3, `dropped=${panel.global.indexTruncated.dropped}`);
    assert.equal(panel.global.indexTruncated.tags, 1);
  } finally {
    fixture.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v11043 index: the card and the admin status line both surface it', () => {
  assert.match(clientSource, /global\?\.indexTruncated\?\.dropped > 0/);
  assert.match(clientSource, /索引截断：\$\{fmtNumber\(global\.indexTruncated\.dropped\)\} 条指针未入倒排/);
  assert.match(hostSource, /索引截断：\$\{global\.indexTruncated\.tags\} 个标签共丢弃/);
});
