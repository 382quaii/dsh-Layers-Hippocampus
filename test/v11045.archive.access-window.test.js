/**
 * v1.10.45 — 冷归档的“最近访问”判定：按**时间窗**，而不是“曾经访问过”。
 *
 * 现场：`state/raw-access.json` 里每个日分片只有 `{ count, lastAt }`，count 是累计值。
 * 旧判定 `count > 0 || lastAt > recentCutoff` 让**任何被读过一次的日分片永远不归档**，
 * `coldAccessWindowDays` 等于失效；同时 11 月的 17 个分片因此永远卡在热层。
 *
 * 新判定只看 recency：`lastAt` 落在窗口内才阻止归档；只有旧数据缺 `lastAt` 时才退回
 * `count > 0` 的保守行为。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { RawStore, RAW_DIR } from '../src/rawStore.js';
import { FakeClock, tempDir } from './helpers.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 2, 15);

function makeStore() {
  const dir = tempDir('raw-access-window');
  const clock = new FakeClock(NOW);
  const store = new RawStore({
    dataDir: dir,
    clock,
    getConfig: () => ({ raw: { mode: 'all', retentionDays: 90, archiveAfterDays: 7, maxResultTokens: 1000, coldAccessWindowDays: 30 } }),
    getHotTags: () => [],
  });
  fs.mkdirSync(path.join(dir, RAW_DIR), { recursive: true });
  return { dir, store };
}

function writeShard(dir, day, content) {
  fs.writeFileSync(
    path.join(dir, RAW_DIR, `${day}.jsonl`),
    `${JSON.stringify({ turn_id: `t-${day}`, timestamp: Date.parse(`${day}T00:00:00Z`), role: 'user', content })}\n`,
    'utf8',
  );
}

function writeAccess(dir, mapping) {
  fs.writeFileSync(path.join(dir, 'state', 'raw-access.json'), JSON.stringify(mapping), 'utf8');
}

test('v11045 archive: an OLD access with a nonzero cumulative count still archives', async () => {
  const { dir, store } = makeStore();
  try {
    fs.mkdirSync(path.join(dir, 'state'), { recursive: true });
    writeShard(dir, '2026-01-05', 'cold note');
    // Count 5 (it was read five times) but the last read is 60 days old.
    writeAccess(dir, { '2026-03-15': {}, '2026-01-05': { count: 5, lastAt: NOW - 60 * DAY } });
    const result = await store.archiveCold({ now: NOW });
    assert.deepEqual(result.archived, ['2026-01'], 'old access must not block forever');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v11045 archive: an access INSIDE the window still blocks the shard', async () => {
  const { dir, store } = makeStore();
  try {
    fs.mkdirSync(path.join(dir, 'state'), { recursive: true });
    writeShard(dir, '2026-01-05', 'recent note');
    writeAccess(dir, { '2026-01-05': { count: 1, lastAt: NOW - 2 * DAY } });
    const result = await store.archiveCold({ now: NOW });
    assert.deepEqual(result.archived, []);
    assert.ok(result.skipped.some((entry) => entry.includes('recent-access')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v11045 archive: a legacy entry without lastAt keeps the conservative rule', async () => {
  const { dir, store } = makeStore();
  try {
    fs.mkdirSync(path.join(dir, 'state'), { recursive: true });
    writeShard(dir, '2026-01-05', 'legacy note');
    writeAccess(dir, { '2026-01-05': { count: 3 } });
    const result = await store.archiveCold({ now: NOW });
    assert.deepEqual(result.archived, [], 'no lastAt -> assume it may be recent');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
