/**
 * v1.10.13 —— 审计 P1-E：迁移的三条“会删用户目录 / 会伪造完成 / 只校验一个数”。
 *
 * 现场（2026-12-02 的只读审计，当时刻意没动，因为回滚会 `rm -rf`）：
 *
 *   1. `createdTarget` 在 `ensureDir(target)` 之后**无条件置真** —— 一个“用户自己建好的
 *      空目录”也算本次创建，失败回滚时会被整个删掉；
 *   2. `cpSync` 是**整目录拷**：源里如果带着 `.migration-complete`，目标在校验之前就
 *      “看起来已完成”，一次死在拷贝之后的迁移会留下半个仓库 + 一张完成证；
 *   3. 校验只比 `LogStore.status().recordCount`（L1 日志条数）：丢掉 `index/`、`raw/`、
 *      `state/` 而日志还在的副本会被判为“完成”，下次启动重建出一个没有索引、没有
 *      取证轨迹的仓库。
 *
 * 这里锁住的是三件事：拷贝过滤器、整树指纹、以及“只有本次创建的目录才允许回滚”。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { rmSync } from 'node:fs';
import test from 'node:test';
import {
  MIGRATION_MARKER,
  copyFilter,
  dirFingerprint,
  isMigrationArtifact,
  migrateDataDir,
  readMigrationState,
  verifyCopiedStore,
} from '../src/migration.js';
import { MigrationRunner } from '../src/migrationRunner.js';
import { Memory } from '../src/memory.js';
import { FakeClock, T0, tempDir } from './helpers.js';

async function sourceStore(records = 2) {
  const dir = tempDir('p1e-src');
  const clock = new FakeClock(T0);
  const memory = await Memory.open({ dataDir: dir, clock });
  for (let index = 0; index < records; index += 1) {
    await memory.remember({ content: `record ${index + 1}`, happenedAt: T0 - 1000 + index });
  }
  memory.close();
  return dir;
}

function cleanup(...dirs) {
  for (const dir of dirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
}

/* ------------------------------------------------------------ 1. 拷贝过滤器 */

test('P1-E the copy filter keeps migration artifacts out of the copied tree', () => {
  assert.equal(isMigrationArtifact(MIGRATION_MARKER), true);
  assert.equal(isMigrationArtifact('.migration.lock'), true);
  assert.equal(isMigrationArtifact('seg-000001.jsonl'), false, 'a log segment is data');
  assert.equal(isMigrationArtifact('CURRENT'), false, 'the log pointer is data');
  assert.equal(copyFilter(path.join('store', MIGRATION_MARKER)), false);
  assert.equal(copyFilter(path.join('store', '.migration.lock')), false);
  assert.equal(copyFilter(path.join('store', 'log', 'CURRENT')), true);
});

test('P1-E the fingerprint counts data but not the completion marker', () => {
  const dir = tempDir('p1e-fp');
  fs.mkdirSync(path.join(dir, 'log'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'log', 'CURRENT'), 'gen-1');
  fs.writeFileSync(path.join(dir, MIGRATION_MARKER), JSON.stringify({ plugin: 'old-run' }));
  const shape = dirFingerprint(dir);
  assert.equal(shape.files, 1, 'the marker describes a migration; it is not data');
  assert.ok(shape.bytes > 0);
  cleanup(dir);
});

/* ----------------------------------------------- 2. 源里的完成证不得被搬过去 */

test('P1-E a source completion marker is never copied into the target', async () => {
  const source = await sourceStore();
  // The source is itself a completed migration: its marker must NOT travel with the copy.
  fs.writeFileSync(
    path.join(source, MIGRATION_MARKER),
    JSON.stringify({ plugin: 'dsh-memory', from: '/somewhere/else', at: 1, recordCount: 999 }),
  );
  const parent = tempDir('p1e-marker');
  const target = path.join(parent, 'memory');
  const clock = new FakeClock(T0);

  const result = await migrateDataDir({ from: source, to: target, clock });
  assert.equal(result.status, 'migrated');
  assert.equal(result.created, true, 'this run really created the target');

  const state = readMigrationState(target);
  assert.equal(state.complete, true);
  assert.equal(state.marker.at, T0, 'the marker is written by THIS run');
  assert.equal(state.marker.from, source);
  assert.equal(state.marker.recordCount, 2, 'the copied marker (999) did not survive');
  assert.equal(state.marker.created, true);

  cleanup(source, parent);
});

/* ------------------------------------------------ 3. 校验范围覆盖全部目录 */

test('P1-E verification covers side directories, not only the L1 log', async () => {
  const source = await sourceStore(3);
  const parent = tempDir('p1e-verify');
  const target = path.join(parent, 'memory');
  fs.cpSync(source, target, { recursive: true });

  const candidates = ['index', 'state', 'raw', 'semantic'].map((name) => path.join(target, name));
  const victim = candidates.find((dir) => fs.existsSync(dir));
  assert.ok(victim, 'a real store has at least one side directory to lose');
  rmSync(victim, { recursive: true, force: true });

  await assert.rejects(
    () => verifyCopiedStore({ source, target }),
    (error) => error.code === 'MEM_E_MIGRATION_MISMATCH',
    'a copy that lost a side directory must fail verification',
  );

  cleanup(source, parent);
});

/* ------------------------------------ 4. 只有本次创建的目标目录才允许回滚 */

function runner(parent, copy) {
  const stateDir = path.join(parent, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  return new MigrationRunner({
    stateFile: path.join(stateDir, 'migration.json'),
    clock: new FakeClock(T0),
    copy,
  });
}

test('P1-E a failed migration leaves a PRE-EXISTING empty target alone', async () => {
  const source = await sourceStore();
  const parent = tempDir('p1e-keep');
  const target = path.join(parent, 'memory');
  fs.mkdirSync(target, { recursive: true }); // the user made this directory by hand

  const failedCopy = runner(parent, async () => {
    throw new Error('copy exploded');
  });
  const state = await failedCopy.run({ id: 'mig_keep', source, target, timeoutMs: 60_000 });

  assert.equal(state.status, 'failed');
  assert.equal(fs.existsSync(target), true, 'a directory this run did NOT create must survive');

  cleanup(source, parent);
});

test('P1-E a failed migration removes the target directory IT created', async () => {
  const source = await sourceStore();
  const parent = tempDir('p1e-drop');
  const target = path.join(parent, 'memory'); // absent before the run

  const failedCopy = runner(parent, async () => {
    throw new Error('copy exploded');
  });
  const state = await failedCopy.run({ id: 'mig_drop', source, target, timeoutMs: 60_000 });

  assert.equal(state.status, 'failed');
  assert.equal(fs.existsSync(target), false, 'rollback only covers a target this run created');

  cleanup(source, parent);
});

test('P1-E the runner fails fast when a side directory did not make it', async () => {
  const source = await sourceStore(2);
  const parent = tempDir('p1e-runner-verify');
  const target = path.join(parent, 'memory');

  // A copy that keeps the log but loses a side directory: the old count-only check
  // accepted this and wrote `.migration-complete` over a broken store.
  const lossyCopy = runner(parent, async (from, to) => {
    await fs.promises.cp(from, to, { recursive: true });
    const victim = ['index', 'state', 'raw', 'semantic'].map((name) => path.join(to, name)).find((dir) => fs.existsSync(dir));
    if (victim) await fs.promises.rm(victim, { recursive: true, force: true });
  });
  const state = await lossyCopy.run({ id: 'mig_lossy', source, target, timeoutMs: 60_000 });

  assert.equal(state.status, 'failed');
  assert.equal(state.error.code, 'MEM_E_MIGRATION_MISMATCH');
  assert.equal(fs.existsSync(path.join(target, '.migration-complete')), false, 'no completion marker after a bad copy');

  cleanup(source, parent);
});
