/**
 * UI panel contract: `memory_admin action=status` renders this shape.
 *
 * The snapshot test is deliberate — adding or renaming a panel field is a breaking
 * change for the panel renderer, so it must fail here first and be updated on
 * purpose, not slip through.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { FakeClock, T0, makeMemory, tempDir } from './helpers.js';
import { CONFIG_SCHEMA_VERSION } from '../src/config.js';

const PANEL_KEYS = [
  'generatedAt',
  'global',
  'tokens',
  'storage',
  'maintenance',
  'generations',
  'graph',
  'tagTree',
  'raw',
  'reviews',
  'pendingDeletes',
  // v1.5.0: the status bar ("[当前: 原生模式 | 剩余 X Tokens 触发交接]") and the
  // space panel read these two groups; they are part of the UI contract.
  'session',
  'spaces',
  // v1.5.5: offline Dream circuit + last fallback (never a silent degradation).
  'dream',
  // v1.5.6: pre-ingest tagging health (applied anchors / anchorless misses).
  'autoTag',
  // v1.5.6: L2 multi-merge bookkeeping.
  'l2Merge',
  // v1.6.3: the config-load outcome must be observable from the panel. The 1.6.2
  // incident was a boot-time misconfiguration that only showed up as HTTP 404, so
  // "which schema version did we load, did we migrate, did we degrade" is contract.
  'startup',
  'configVersion',
  'configWarnings',
].sort();

test('the status panel has the full documented shape', async () => {
  const { memory, cleanup } = await makeMemory({ config: { maintenanceCron: '0 */6 * * *' } });
  try {
    const status = await memory.status();
    const panel = status.panel;

    assert.deepEqual(Object.keys(panel).sort(), PANEL_KEYS);
    assert.deepEqual(Object.keys(panel.global).sort(), ['activeTags', 'events', 'indexTruncated', 'pinned', 'semanticSummaries', 'tempQuarantined']);
    assert.deepEqual(Object.keys(panel.tokens).sort(), [
      'contextMaxTokens',
      'contextTokens',
      'cumulativeSavedTokens',
      'evictedBlocks',
    ]);
    assert.deepEqual(Object.keys(panel.storage).sort(), ['budgetMb', 'dataDir', 'diskBytes', 'rawBytes']);
    assert.deepEqual(Object.keys(panel.maintenance).sort(), [
      'lastSuccessAt',
      'maintenanceCron',
      'nextRunAt',
      'queuedDeletes',
      'running',
    ]);
    assert.deepEqual(Object.keys(panel.generations).sort(), [
      'indexGen',
      'indexGeneration',
      'logGen',
      'logGeneration',
    ]);
    assert.deepEqual(Object.keys(panel.tagTree).sort(), [
      'available',
      'generatedAt',
      'ghostCount',
      'leaves',
      'mids',
      'nodeCount',
      'pendingQueue',
      'roots',
      'sourceIndexGeneration',
      'stale',
    ]);

    // Values, not just keys.
    assert.equal(panel.generatedAt, T0);
    assert.equal(panel.global.events, 0);
    assert.equal(panel.storage.dataDir, memory.dataDir);
    assert.equal(panel.maintenance.maintenanceCron, '0 */6 * * *');
    assert.equal(panel.maintenance.running, false);
    assert.equal(panel.maintenance.queuedDeletes, 0);
    assert.equal(panel.maintenance.lastSuccessAt, null);
    assert.equal(typeof panel.maintenance.nextRunAt, 'number');
    assert.ok(panel.maintenance.nextRunAt > T0, 'next run is in the future');
    assert.equal(panel.generations.logGen, 'gen-000001', 'opening the store materialises generation 1');
    assert.equal(panel.generations.logGeneration, 1);
    assert.equal(panel.generations.indexGen, 'gen-000001', 'boot publishes an index generation (empty store)');
    assert.equal(panel.generations.indexGeneration, 1);
    assert.equal(panel.tokens.cumulativeSavedTokens, 0);
    assert.equal(panel.tagTree.available, false, 'no tag tree exists before the first maintenance pass');
    // v1.6.3: a clean boot reports its schema version and an empty warning list.
    // v1.10.0: asserted against the constant, not a literal — a schema bump is not a
    // behaviour change and must not need a test edit.
    assert.equal(panel.configVersion, CONFIG_SCHEMA_VERSION);
    assert.deepEqual(Object.keys(panel.startup).sort(), ['degraded', 'fromVersion', 'migrated', 'strict']);
    assert.equal(panel.startup.degraded, false);
    assert.equal(panel.startup.strict, true);
    assert.ok(Array.isArray(panel.configWarnings));
  } finally {
    cleanup();
  }
});

test('the panel follows writes: events, generations and last success', async () => {
  const { memory, clock, cleanup } = await makeMemory({ config: { maintenanceCron: '0 */6 * * *' } });
  try {
    await memory.remember({ content: 'alpha briefing', happenedAt: T0 - 1000, tags: ['preference'] });
    await memory.remember({ content: 'beta choice', happenedAt: T0 - 500, tags: ['preference'] });

    let panel = (await memory.status()).panel;
    assert.equal(panel.global.events, 2, 'new events are counted before maintenance folds them');
    assert.equal(panel.generations.logGeneration, 1);
    const indexGenerationsBefore = panel.generations.indexGeneration;

    clock.advance(60_000);
    await memory.maintain({ reason: 'manual' });

    panel = (await memory.status()).panel;
    assert.equal(panel.global.events, 2);
    assert.equal(panel.global.activeTags, 1);
    assert.match(panel.generations.indexGen, /^gen-\d{6}$/);
    assert.equal(
      panel.generations.indexGeneration,
      indexGenerationsBefore + 1,
      'each rebuild publishes exactly one new generation',
    );
    assert.equal(panel.maintenance.lastSuccessAt, clock.now());
    assert.ok(panel.storage.diskBytes > 0, 'the data directory is measured, not assumed');
    assert.equal(panel.tagTree.available, true, 'maintenance publishes the tag tree');
    assert.equal(panel.tagTree.nodeCount, 1, 'one flat root for the preference tag');
    assert.equal(panel.tagTree.ghostCount, 0);
    assert.equal(panel.tagTree.stale, false);
  } finally {
    cleanup();
  }
});

test('cumulative saved tokens are the sum of evicted blocks and survive a reopen', async () => {
  const dir = tempDir('panel-tokens');
  // v1.6.7 M1: this test is about the PERSISTED eviction accumulator, not about the
  // pointer rendering, so it pins `full` to keep the bodies expensive enough to evict.
  const small = { context: { maxTokens: 120, injectMode: 'full' } };
  const first = await makeMemory({ dir, config: small });
  try {
    first.memory.context.inject({ id: 'b1', text: 'x'.repeat(400), tags: ['preference'], salience: 0.1 });
    first.memory.context.inject({ id: 'b2', text: 'y'.repeat(400), tags: ['preference'], salience: 0.1 });
    first.memory.context.enforce();
    const panel = (await first.memory.status()).panel;
    assert.ok(panel.tokens.evictedBlocks > 0, 'the window evicted something');
    assert.ok(panel.tokens.cumulativeSavedTokens > 0);
    assert.equal(panel.tokens.contextMaxTokens, 120);
    first.memory.close();

    // The accumulator is derived state persisted at eviction time, not recomputed.
    const second = await makeMemory({ dir, config: small });
    try {
      const after = (await second.memory.status()).panel;
      assert.equal(after.tokens.cumulativeSavedTokens, panel.tokens.cumulativeSavedTokens);
      assert.equal(after.tokens.evictedBlocks, panel.tokens.evictedBlocks);
    } finally {
      second.cleanup();
    }
  } finally {
    first.cleanup();
  }
});

test('queued deletes come from the delete pipeline, not a separate counter', async () => {
  const { memory, cleanup } = await makeMemory({ config: { maintenanceCron: '0 */6 * * *' } });
  try {
    const event = await memory.remember({ content: 'to be purged', happenedAt: T0 - 1000 });
    const job = await memory.deletePipeline.request({ eventIds: [event.eventId], mode: 'purge', reason: 'test' });
    const status = await memory.status();
    // The panel reads the pipeline's own pending set; there is no second counter to drift.
    assert.equal(status.panel.maintenance.queuedDeletes, status.deletes.queued);
    assert.equal(status.deletes.total, 1);
    assert.equal(job.status, 'done');
    assert.equal(status.panel.maintenance.queuedDeletes, 0, 'a finished job is not queued work');
  } finally {
    cleanup();
  }
});
