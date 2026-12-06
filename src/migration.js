/**
 * Data-directory migration (legacy `<DSH_HOME>/.dsh-memory` -> `<DSH_HOME>/memory`).
 *
 * Contract:
 *   1. Copy with `fs.cpSync` into a directory that is EMPTY (or absent).
 *   2. Verify the copy with the SAME counter the business code uses
 *      (`LogStore.status().recordCount`, i.e. records in the append-only log —
 *      rejected payloads live in the DLQ and are not log records, so they are
 *      excluded by construction, not by a second ad-hoc count).
 *   3. Write `.migration-complete` LAST. Its presence is the proof that the copy
 *      finished; its absence with data present means a previous run died halfway.
 *   4. Never delete the source. The old directory stays as a backup until a human
 *      removes it (README documents the command).
 *
 * Interrupted state is a hard error (`CONFIG_MIGRATION_INTERRUPTED`): re-copying
 * over a half-written directory is how two stores get silently blended.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { MemoryError, ErrorCodes } from './errors.js';
import { LogStore } from './log/logStore.js';
import { ensureDir, writeJsonAtomic } from './util.js';

export const MIGRATION_MARKER = '.migration-complete';
/** A lock older than this is considered abandoned (process crashed). */
const LOCK_STALE_MS = 10 * 60 * 1000;
/** The lock file is a sibling of the target, but a stale one inside a source copies too. */
const MIGRATION_LOCK_NAME = '.migration.lock';
/** Written INTO the target by `MigrationRunner` before the copy starts. */
const MIGRATION_TARGET_NAME = '.migration-target';

/**
 * v1.10.13 (audit P1-E): files that DESCRIBE a migration, never its data.
 *
 * The copy used to carry `.migration-complete` from the source into the target before
 * verification ran: a run that died right after `cpSync` left a directory the next boot
 * read as "already migrated" — a half-written store wearing a completion marker. The
 * marker must be written by THIS run, after THIS run's verification.
 *
 * `.migration-target` belongs to the same class: the runner writes it into the target
 * BEFORE copying, so counting it on one side only would make every runner migration fail
 * its own verification.
 */
export function isMigrationArtifact(name) {
  return name === MIGRATION_MARKER || name === MIGRATION_LOCK_NAME || name === MIGRATION_TARGET_NAME;
}

/** `fs.cpSync`/`fs.cp` filter: skip the marker and any stale lock. */
export function copyFilter(srcPath) {
  return !isMigrationArtifact(path.basename(srcPath));
}

/**
 * v1.10.13 (audit P1-E): what was copied, across EVERY directory — not just L1.
 *
 * The old verification compared one number (`LogStore` record count). A copy that lost
 * `index/`, `raw/`, `state/` or `semantic/` while keeping the log passed that check and
 * was marked complete, and the next boot rebuilt a store with no searchable index and no
 * forensic trail. Counting files and bytes for the whole tree (artifacts excluded) is
 * still cheap — a memory store is bounded by `storageBudgetMb`.
 *
 * @param {string} dir data directory
 * @returns {{files: number, bytes: number}}
 */
export function dirFingerprint(dir) {
  let files = 0;
  let bytes = 0;
  const walk = (current) => {
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (isMigrationArtifact(entry.name)) continue;
      const full = path.join(current, entry.name);
      try {
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) {
          files += 1;
          bytes += fs.statSync(full).size;
        }
      } catch {
        /* vanished mid-walk */
      }
    }
  };
  walk(dir);
  return { files, bytes };
}

/**
 * v1.10.27: ONE content digest for the whole tree (migration artifacts excluded).
 *
 * `dirFingerprint()` counts files and bytes; that cannot see a same-size content swap
 * (a truncated file padded back to length, a rewritten line of identical width). This
 * walks the tree in a deterministic order and folds `relativePath + size + sha256(body)`
 * into a single digest, so "did the copy really reproduce the source?" is answerable.
 *
 * @param {string} dir data directory
 * @returns {string} 64-char hex digest
 */
export function dirContentHash(dir) {
  const files = [];
  const walk = (current) => {
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (isMigrationArtifact(entry.name)) continue;
      const full = path.join(current, entry.name);
      try {
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) files.push(full);
      } catch {
        /* vanished mid-walk */
      }
    }
  };
  walk(dir);
  files.sort();
  const digest = crypto.createHash('sha256');
  for (const full of files) {
    let body;
    try {
      body = fs.readFileSync(full);
    } catch {
      continue;
    }
    digest.update(path.relative(dir, full).split(path.sep).join('/'));
    digest.update('\u0000');
    digest.update(String(body.length));
    digest.update('\u0000');
    digest.update(crypto.createHash('sha256').update(body).digest('hex'));
  }
  return digest.digest('hex');
}

/**
 * v1.10.13 (audit P1-E): ONE verification used by both the boot path and the runner.
 *
 * Two independent comparisons, because each catches what the other misses:
 *   1. `LogStore` record count — the business-identical counter (unchanged contract);
 *   2. a fingerprint of the WHOLE tree — index/raw/state/semantic included, migration
 *      artifacts excluded. Losing a side directory used to pass silently.
 *
 * @param {{source: string, target: string}} dirs
 * @returns {Promise<{recordCount:number, generation:string|null, sourceShape:object, targetShape:object}>}
 * @throws {MemoryError} MEM_E_MIGRATION_MISMATCH on either difference
 */
export async function verifyCopiedStore({ source, target }) {
  const sourceCount = await logRecordCount(source);
  const targetCount = await logRecordCount(target);
  if (sourceCount.recordCount !== targetCount.recordCount) {
    throw new MemoryError(
      ErrorCodes.MIGRATION_MISMATCH,
      `migrated record count ${targetCount.recordCount} does not match source ${sourceCount.recordCount}`,
      { from: source, to: target, sourceRecords: sourceCount.recordCount, targetRecords: targetCount.recordCount },
    );
  }
  const sourceShape = dirFingerprint(source);
  const targetShape = dirFingerprint(target);
  if (sourceShape.files !== targetShape.files || sourceShape.bytes !== targetShape.bytes) {
    throw new MemoryError(
      ErrorCodes.MIGRATION_MISMATCH,
      `migrated directory content does not match the source (target ${targetShape.files} files/${targetShape.bytes}B, source ${sourceShape.files} files/${sourceShape.bytes}B)`,
      { from: source, to: target, sourceShape, targetShape, scope: 'every file outside the migration artifacts' },
    );
  }
  // v1.10.27: shape alone cannot see a same-size content swap, so compare the digest of
  // the whole tree as well. Both are cheap (a store is bounded by storageBudgetMb).
  const sourceContentHash = dirContentHash(source);
  const targetContentHash = dirContentHash(target);
  if (sourceContentHash !== targetContentHash) {
    throw new MemoryError(
      ErrorCodes.MIGRATION_MISMATCH,
      `migrated content hash does not match the source (target ${targetContentHash}, source ${sourceContentHash})`,
      { from: source, to: target, sourceContentHash, targetContentHash, sourceShape, targetShape },
    );
  }
  return {
    recordCount: targetCount.recordCount,
    generation: targetCount.generation,
    sourceShape,
    targetShape,
    contentHash: sourceContentHash,
    targetContentHash,
  };
}

/** In-process locks: two Memory instances in one process cannot race each other. */
const ACTIVE_LOCKS = new Set();

export function migrationMarkerPath(dataDir) {
  return path.join(dataDir, MIGRATION_MARKER);
}

/** Is `dir` an existing, non-empty data directory (marker excluded)? */
export function dataDirHasData(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
  return entries.some((entry) => entry.name !== MIGRATION_MARKER && entry.name !== '.migration.lock');
}

export function readMigrationState(dir) {
  const markerFile = migrationMarkerPath(dir);
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(markerFile, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      throw new MemoryError(ErrorCodes.CONFIG_MIGRATION_MISMATCH, 'migration marker is not valid JSON', {
        file: markerFile,
        message: err.message,
      });
    }
  }
  return { complete: raw !== null, marker: raw, path: markerFile };
}

/** Business-identical count: records in the append-only log, nothing else. */
export async function logRecordCount(dir) {
  // `dir` is a data directory; the append-only log lives in `<dir>/log`.
  const store = new LogStore({ root: path.join(dir, 'log') });
  const status = await store.status();
  return { recordCount: status.recordCount, generation: status.gen ?? null, segments: status.segments };
}

function lockedError(to) {
  return new MemoryError(ErrorCodes.CONFIG_MIGRATION_LOCKED, `another migration is already writing to ${to}`, {
    dataDir: to,
    hint: 'wait for the running migration, or remove a stale <dataDir>.migration.lock if no process is alive',
  });
}

/**
 * Is a process with this pid still alive?
 *
 * `process.kill(pid, 0)` sends no signal: it only asks the OS whether the pid
 * exists. EPERM means "exists but is not ours", which still counts as alive —
 * treating it as dead would let us steal a lock from a live process.
 */
export function isProcessAlive(pid) {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/** Read a lock file's payload; `null` when it is missing or unparsable. */
export function readLockOwner(lockFile) {
  try {
    return JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  } catch {
    return null;
  }
}

function acquireLock(to) {
  if (ACTIVE_LOCKS.has(to)) throw lockedError(to);
  const lockFile = `${to}.migration.lock`;
  let existing = null;
  try {
    const stat = fs.statSync(lockFile);
    existing = { stat, owner: readLockOwner(lockFile) };
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (existing) {
    const owner = existing.owner;
    // Two independent facts decide ownership: pid liveness (authoritative) and
    // age (fallback for lock files written before pids were recorded).
    const alive = owner ? isProcessAlive(owner.pid) : Date.now() - existing.stat.mtimeMs < LOCK_STALE_MS;
    if (alive) throw lockedError(to);
    fs.rmSync(lockFile, { force: true });
  }
  ACTIVE_LOCKS.add(to);
  try {
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    fs.writeFileSync(
      lockFile,
      JSON.stringify({ pid: process.pid, at: Date.now(), host: os.hostname() }),
      { flag: 'wx' },
    );
  } catch (err) {
    ACTIVE_LOCKS.delete(to);
    if (err.code === 'EEXIST') throw lockedError(to);
    throw err;
  }
  // try/finally at the call site is the only guaranteed release; this disposer is
  // idempotent so a thrown release cannot mask the migration's own error.
  let released = false;
  return () => {
    if (released) return;
    released = true;
    ACTIVE_LOCKS.delete(to);
    try {
      fs.rmSync(lockFile, { force: true });
    } catch {
      /* best effort: pid liveness will clear it on the next attempt */
    }
  };
}

/**
 * @param {object} opts
 * @param {string|null} opts.from legacy directory (config.migrateFrom)
 * @param {string} opts.to target dataDir
 * @param {{now(): number}} opts.clock injected clock (records `at`)
 * @returns {Promise<{status:'disabled'|'no-source'|'already-migrated'|'migrated',
 *                    recordCount?: number, from?: string, to?: string, at?: number}>}
 */
export async function migrateDataDir({ from, to, clock }) {
  if (!from) return { status: 'disabled' };
  const source = path.resolve(from);
  const target = path.resolve(to);
  if (source === target) {
    throw new MemoryError(ErrorCodes.CONFIG_MIGRATION_MISMATCH, 'migrateFrom and dataDir are the same directory', {
      from: source,
    });
  }
  if (!fs.existsSync(source)) return { status: 'no-source', from: source, to: target };

  // A source without a log is not a memory store: refuse rather than copy junk.
  if (!fs.existsSync(path.join(source, 'log', 'CURRENT'))) {
    throw new MemoryError(ErrorCodes.CONFIG_MIGRATION_MISMATCH, 'migrateFrom does not look like a memory store', {
      from: source,
      expected: 'log/CURRENT',
    });
  }

  const release = acquireLock(target);
  try {
    const targetHasData = dataDirHasData(target);
    const state = readMigrationState(target);
    if (targetHasData) {
      if (state.complete) return { status: 'already-migrated', from: source, to: target, marker: state.marker };
      throw new MemoryError(
        ErrorCodes.CONFIG_MIGRATION_INTERRUPTED,
        'target data directory already has data but no .migration-complete marker: a previous migration did not finish',
        {
          dataDir: target,
          hint: 'inspect the directory; delete it to restart the migration, or write the marker manually if the copy is known good',
        },
      );
    }

    // v1.10.13 (audit P1-E): "did THIS run create the directory?" is a fact, not a
    // constant — anything that deletes a pre-existing path has to ask first.
    const created = !fs.existsSync(target);
    ensureDir(path.dirname(target));
    fs.mkdirSync(target, { recursive: true });
    // v1.10.13 (audit P1-E): never carry the source's completion marker (or a stale lock)
    // into the target. The target's marker is proof of THIS run, written after THIS run's
    // verification.
    fs.cpSync(source, target, { recursive: true, force: true, errorOnExist: false, filter: copyFilter });

    const verified = await verifyCopiedStore({ source, target });

    const at = clock.now();
    const marker = {
      plugin: 'dsh-memory',
      from: source,
      to: target,
      recordCount: verified.recordCount,
      generation: verified.generation,
      at,
      created,
      dirs: { files: verified.targetShape.files, bytes: verified.targetShape.bytes },
      // v1.10.27: the baseline the user can compare against later (borrowed from
      // dsh-compaction-weave's "hash the store before touching it" discipline).
      contentHash: verified.contentHash,
      targetContentHash: verified.targetContentHash,
      methodology:
        'LogStore.status().recordCount + whole-tree file/byte fingerprint + sha256 content digest (migration artifacts excluded)',
    };
    writeJsonAtomic(migrationMarkerPath(target), marker);
    return { status: 'migrated', from: source, to: target, recordCount: marker.recordCount, at, created, kept: true };
  } finally {
    release();
  }
}
