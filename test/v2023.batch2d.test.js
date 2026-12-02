/**
 * v1.10.5 — P0-9：墓碑的寿命必须比它隐藏的日志更长。
 *
 * `_trim()` 原来的注释写着"墓碑反正要活得比日志久"，实现却是**按数量**从最旧开始删，
 * 上限 200k（每个桶 100k）。而 raw 分片保留 365 天且从不重写——一旦越过那个数量，
 * 早先被删掉的内容就会从 `deep_raw` 里"复活"，而这正是墓碑存在的唯一理由。
 *
 * 新规则只有一条：**按年龄删，且必须在它所隐藏的日志已经不存在之后**。
 * 时间是唯一合法的裁剪依据，数量不是。
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { RawTombstoneStore } from '../src/tombstones.js';
import { tempDir } from './helpers.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 2, 12, 0, 0);

function makeStore(dir, { retentionDays } = {}) {
  let now = T0;
  const clock = { now: () => now };
  const store = new RawTombstoneStore(
    retentionDays === undefined
      ? { file: path.join(dir, 'state', 'raw-tombstones.json'), clock }
      : { file: path.join(dir, 'state', 'raw-tombstones.json'), clock, retentionDays },
  );
  return {
    store,
    advance(days) {
      now += days * DAY;
      return now;
    },
  };
}

test('D1 a tombstone survives while a raw shard it hides could still exist', async () => {
  const fs = await import('node:fs');
  const dir = tempDir();
  try {
    const { store, advance } = makeStore(dir);
    store.add({ contentHashes: ['hash-young'], at: T0 });
    // 300 days later — still inside the 365-day retention window.
    advance(300);
    store.add({ contentHashes: ['hash-newer'] });
    assert.deepEqual(store.list().contentHashes.sort(), ['hash-newer', 'hash-young']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('D2 with an explicit retention window the trim is age-based, never count-based', async () => {
  const fs = await import('node:fs');
  const dir = tempDir();
  try {
    const { store, advance } = makeStore(dir, { retentionDays: 365 });
    store.add({ contentHashes: ['hash-ancient'], at: T0 });
    advance(400); // beyond the window: no shard can still hold it
    store.add({ contentHashes: ['hash-fresh'] });
    assert.deepEqual(store.list().contentHashes, ['hash-fresh']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('D4 by default a tombstone is forever: deletion is a promise, not a cache', async () => {
  const fs = await import('node:fs');
  const dir = tempDir();
  try {
    const { store, advance } = makeStore(dir);
    store.add({ contentHashes: ['hash-old-but-promised'], at: T0 });
    advance(1000);
    store.add({ contentHashes: ['hash-new'] });
    assert.ok(store.has({ contentHash: 'hash-old-but-promised' }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('D3 the count cap is gone: young tombstones are never evicted by volume', async () => {
  const fs = await import('node:fs');
  const dir = tempDir();
  try {
    const { store } = makeStore(dir);
    // The old implementation trimmed at 100k per bucket regardless of age.
    const state = { turnIds: {}, contentHashes: {} };
    for (let index = 0; index < 100_001; index += 1) state.contentHashes[`h${index}`] = T0;
    store._trim(state);
    assert.equal(Object.keys(state.contentHashes).length, 100_001, 'volume is not an age');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
