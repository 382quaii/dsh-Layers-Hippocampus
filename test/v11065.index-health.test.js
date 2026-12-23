/** v1.11.27 — P13.4 index health: stale / spec mismatch / truncation / empty. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { RETRIEVAL_SPEC } from '../src/retrieval.js';
import { inspectIndexHealth } from '../src/health.js';
import { makeMemory, T0 } from './helpers.js';

const healthyView = (overrides = {}) => ({
  generation: 'gen-1',
  builtAt: T0,
  retrievalSpec: RETRIEVAL_SPEC,
  events: [{ eventId: 'e1' }, { eventId: 'e2' }],
  activeSet: { entries: [{ tag: 'lesson:a' }] },
  postingsTruncated: 0,
  postingsDropped: 0,
  ...overrides,
});

test('v11065 inspectIndexHealth: missing/stale/spec-mismatch/truncation/empty', () => {
  const missing = inspectIndexHealth({ view: null });
  assert.equal(missing.ok, false);
  assert.equal(missing.issues[0].code, 'INDEX_MISSING');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hippo-health-'));
  try {
    const logFile = path.join(dir, '2026-12-08.jsonl');
    fs.writeFileSync(logFile, '{}\n', 'utf8');
    const old = new Date(T0 - 10 * 60_000);
    fs.utimesSync(logFile, old, old);
    const ok = inspectIndexHealth({ view: healthyView(), logDir: dir, now: T0 });
    assert.equal(ok.ok, true, JSON.stringify(ok.issues));
    assert.equal(ok.spec, RETRIEVAL_SPEC);

    const now = new Date(T0);
    fs.utimesSync(logFile, now, now);
    const stale = inspectIndexHealth({ view: healthyView({ builtAt: T0 - 5 * 60_000 }), logDir: dir, now: T0 });
    assert.equal(stale.ok, false);
    assert.equal(stale.issues.some((issue) => issue.code === 'INDEX_STALE'), true);

    const wrongSpec = inspectIndexHealth({ view: healthyView({ retrievalSpec: 1 }), logDir: dir, now: T0 });
    assert.equal(wrongSpec.issues.some((issue) => issue.code === 'INDEX_SPEC_MISMATCH'), true);

    const truncated = inspectIndexHealth({ view: healthyView({ postingsTruncated: 2, postingsDropped: 7 }), now: T0 });
    assert.equal(truncated.issues.some((issue) => issue.code === 'POSTINGS_TRUNCATED'), true);

    const empty = inspectIndexHealth({ view: healthyView({ events: [] }), now: T0 });
    assert.equal(empty.issues.some((issue) => issue.code === 'INDEX_EMPTY'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v11065 memory.checkIndexHealth reports a healthy live generation with the current spec', async () => {
  const { memory, cleanup } = await makeMemory();
  try {
    await memory.remember({ content: '索引健康需要可观测', tags: ['lesson:health'], salience: 0.6, eventTime: T0 });
    await memory.maintain({ reason: 'health' });
    const health = memory.checkIndexHealth();
    assert.equal(health.ok, true, JSON.stringify(health.issues));
    assert.equal(health.spec, RETRIEVAL_SPEC);
    assert.ok(health.events >= 1);
    assert.equal(health.truncatedPostings, 0);
  } finally {
    cleanup();
  }
});

test('v11065 the admin tool exposes action=health', () => {
  const source = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(source, /'reset_session', 'health', 'export_7z'(?:, 'quarantine', 'restore')?\]/);
  assert.match(source, /if \(action === 'health'\)/);
  assert.match(source, /runtime\.memory\.checkIndexHealth\(\)/);
});
