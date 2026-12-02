/**
 * v1.10.4 — 批次 2 收尾（C9）：尾部半行自愈，但**只**自愈尾部。
 *
 * 现场逻辑：`_appendChunk` 忽略 `fs.writeSync` 的返回值（短写不抛异常），而
 * `records.parseRecord` 遇到坏行直接 `LOG_CORRUPT`；`Memory.open()` 的第一件事是全量
 * `snapshot()`，所以**一次断电留下的半行**就能让整个库拒绝启动，bootCheck 的重建也救不了。
 *
 * 判据（两条都必须成立）：
 *   T1 只有"最后一段的最后一行"可以丢；丢之前先把字节备份成 `<segment>.corrupt-tail-*`；
 *   T2 坏行后面还有数据 = 真损坏，**仍然**抛 MEM_E_LOG_CORRUPT，不许被"自动修复"掩盖。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Memory } from '../src/memory.js';
import { resolvePolicy } from '../src/policy.js';
import { FakeClock, T0, tempDir } from './helpers.js';

function logSegment(dir) {
  const logDir = path.join(dir, 'log');
  const gen = fs.readFileSync(path.join(logDir, 'CURRENT'), 'utf8').trim();
  const genDir = path.join(logDir, gen);
  const name = fs.readdirSync(genDir).find((entry) => entry.endsWith('.jsonl'));
  assert.ok(name, 'a log segment exists');
  return { genDir, file: path.join(genDir, name), name };
}

async function seed(dir) {
  const memory = await Memory.open({ dataDir: dir, clock: new FakeClock(T0), policy: resolvePolicy({}) });
  await memory.remember({ content: '第一条记忆', tags: ['t'], eventTime: T0 });
  await memory.remember({ content: '第二条记忆', tags: ['t'], eventTime: T0 + 1 });
  memory.close();
}

/* ------------------------------------------------------------------ T1 */

test('T1 a torn final line is truncated, backed up, and the store still opens', async () => {
  const dir = tempDir();
  try {
    await seed(dir);
    const { genDir, file } = logSegment(dir);
    const healthy = fs.readFileSync(file, 'utf8');
    assert.ok(healthy.endsWith('\n'), 'the fixture wrote complete lines');
    // Exactly what a crash between `write` and `flush` leaves behind.
    fs.writeFileSync(file, `${healthy}{"v":1,"type":"episode","event_id":"ev_half`, 'utf8');

    const memory = await Memory.open({ dataDir: dir, clock: new FakeClock(T0 + 10), policy: resolvePolicy({}) });
    try {
      const snapshot = await memory.logStore.snapshot();
      assert.equal(snapshot.records.length, 2, 'the two complete records survive');
      const backup = fs.readdirSync(genDir).find((entry) => entry.includes('corrupt-tail'));
      assert.ok(backup, 'the dropped bytes are preserved, not silently thrown away');
      assert.ok(fs.readFileSync(path.join(genDir, backup), 'utf8').includes('ev_half'));
      // The repaired segment stays appendable: a new write lands at the end.
      await memory.remember({ content: '第三条记忆', tags: ['t'], eventTime: T0 + 20 });
      const after = await memory.logStore.snapshot();
      assert.equal(after.records.length, 3);
    } finally {
      memory.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ T2 */

test('T2 corruption in the MIDDLE of a segment is still a hard error', async () => {
  const dir = tempDir();
  try {
    await seed(dir);
    const { file } = logSegment(dir);
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    assert.equal(lines.length, 2);
    // Garbage BETWEEN two valid records: not a torn write, real corruption.
    fs.writeFileSync(file, `${lines[0]}\n{"broken":true}\n${lines[1]}\n`, 'utf8');
    await assert.rejects(
      () => Memory.open({ dataDir: dir, clock: new FakeClock(T0 + 10), policy: resolvePolicy({}) }),
      (error) => error.code === 'MEM_E_LOG_CORRUPT',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
