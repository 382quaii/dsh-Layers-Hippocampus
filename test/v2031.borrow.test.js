/**
 * v1.10.27 — 借鉴 dsh-compaction-weave 的两条工程做法（只借工程，不借它的压缩架构）：
 *
 * Q  回查要能**批量**、能按**时间序**读。它的 `history_search(queries[], order:'chronological')`
 *    解决的是真实问题：核对“谁先谁后”时，相关度排序反而没用。
 * M  迁移前要有一份**内容哈希基线**，不是“文件数 + 字节数”。同大小换内容（截断后补零、
 *    换了同长的行）在 M 之前完全看不出来。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { dirContentHash, verifyCopiedStore, migrateDataDir } from '../src/migration.js';
import { makeMemory, FakeClock, tempDir, T0 } from './helpers.js';

const DAY_MS = 24 * 3_600_000;

/* ------------------------------------------------------------------ Q */

async function storeWithTurns() {
  const { memory, clock, dir, cleanup } = await makeMemory({ config: { raw: { mode: 'all' } } });
  await memory.captureRaw({ content: 'alpha 事故：端口 54362 被占', kind: 'chat', force: true });
  await memory.captureRaw({ content: '中间无关的一句', kind: 'chat', force: true });
  await memory.captureRaw({ content: 'beta 修复：把 profile 换成 web', kind: 'chat', force: true });
  await memory.raw.flush();
  return { memory, clock, dir, cleanup };
}

test('Q1 deep_raw accepts a batch of queries and tags every hit with its own query', async () => {
  const { memory, cleanup } = await storeWithTurns();
  try {
    const result = await memory.deepRaw({
      queries: ['alpha', 'beta'],
      startTime: T0 - DAY_MS,
      endTime: T0 + DAY_MS,
      limit: 10,
    });
    assert.equal(result.mode, 'deep_raw');
    assert.deepEqual(result.queries, ['alpha', 'beta']);
    const texts = result.hits.map((hit) => String(hit.snippet ?? hit.content ?? ''));
    assert.ok(texts.some((text) => text.includes('alpha')), 'alpha hit');
    assert.ok(texts.some((text) => text.includes('beta')), 'beta hit');
    for (const hit of result.hits) assert.ok(['alpha', 'beta'].includes(hit.query), 'each hit names its query');
    assert.equal(new Set(result.hits.map((hit) => hit.turnId)).size, result.hits.length, 'no duplicate turns');
    assert.ok(result.totalMatches >= 2);
  } finally {
    cleanup();
  }
});

test('Q2 order=chronological sorts the merged batch by time, oldest first', async () => {
  const { memory, cleanup } = await storeWithTurns();
  try {
    const result = await memory.deepRaw({
      queries: ['alpha', 'beta'],
      startTime: T0 - DAY_MS,
      endTime: T0 + DAY_MS,
      limit: 10,
      order: 'chronological',
    });
    assert.equal(result.order, 'chronological');
    const times = result.hits.map((hit) => hit.timestamp);
    const sorted = [...times].sort((a, b) => a - b);
    assert.deepEqual(times, sorted, 'oldest first');
  } finally {
    cleanup();
  }
});

/* ------------------------------------------------------------------ M */

test('M1 a same-size content swap is caught by the migration baseline', async () => {
  const sourceDir = tempDir('mig-src');
  const targetDir = tempDir('mig-dst');
  const booted = await makeMemory();
  const source = booted.dir;
  try {
    await booted.memory.remember({ content: '迁移基线：这条内容必须逐字节一致', tags: ['mig'], eventTime: T0 });
    booted.memory.close();
    fs.cpSync(source, sourceDir, { recursive: true, force: true, errorOnExist: false });
    fs.cpSync(sourceDir, targetDir, { recursive: true, force: true, errorOnExist: false });

    // Same size, different bytes: file count and total bytes are IDENTICAL, so the old
    // shape-only verification passed this silently.
    const victim = (function findFile(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          const nested = findFile(full);
          if (nested) return nested;
        } else if (entry.name.endsWith('.jsonl')) return full;
      }
      return null;
    })(path.join(targetDir, 'log'));
    assert.ok(victim, 'a log segment exists to tamper with');
    const original = fs.readFileSync(victim, 'utf8');
    const tampered = `${original.slice(0, 5)}X${original.slice(6)}`;
    assert.equal(tampered.length, original.length, 'same byte length');
    fs.writeFileSync(victim, tampered, 'utf8');

    await assert.rejects(
      () => verifyCopiedStore({ source: sourceDir, target: targetDir }),
      (error) => error.code === 'MEM_E_MIGRATION_MISMATCH' && /content hash/i.test(error.message),
      'a content swap must not pass as a successful migration',
    );
  } finally {
    booted.cleanup();
    fs.rmSync(sourceDir, { recursive: true, force: true });
    fs.rmSync(targetDir, { recursive: true, force: true });
  }
});

test('M2 the completion marker records BOTH content hashes', async () => {
  const booted = await makeMemory();
  const target = tempDir('mig-target');
  fs.rmSync(target, { recursive: true, force: true });
  try {
    await booted.memory.remember({ content: '迁移标记要写哈希基线', tags: ['mig'], eventTime: T0 });
    booted.memory.close();
    const result = await migrateDataDir({ from: booted.dir, to: target, clock: new FakeClock(T0 + 1000) });
    assert.equal(result.status, 'migrated');
    const marker = JSON.parse(fs.readFileSync(path.join(target, '.migration-complete'), 'utf8'));
    assert.match(String(marker.contentHash), /^[0-9a-f]{64}$/, 'source content hash is a sha256');
    assert.equal(marker.contentHash, marker.targetContentHash, 'source and target agree');
    assert.equal(marker.contentHash, dirContentHash(target), 'and the hash is reproducible from the copy');
  } finally {
    booted.cleanup();
    fs.rmSync(target, { recursive: true, force: true });
  }
});
