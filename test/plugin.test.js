/**
 * Host-plugin adapter tests (no DSH runtime needed).
 *
 * The fake ctx mirrors the contracts the plugin relies on: `ctx.tools.register`,
 * `ctx.systemPrompt.section/context` and `ctx.effect`. Tool results are asserted
 * through `output.render`, i.e. exactly what the model would see.
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import zlib from 'node:zlib';
import path from 'node:path';
import test from 'node:test';
// v1.6.6 (M3): the multi-space surface only exists when the orchestrator package is
// installed; without it these cases are registered as skipped (with the reason).
import { orchestratorTest } from './orchestrator.js';
import { apply, getRuntime, inject, resolveConfig } from '../index.js';
import { createOrchestratorStub, tempDir } from './helpers.js';

function fakeCtx() {
  const tools = new Map();
  const sections = new Map();
  const contexts = new Map();
  const disposers = [];
  // v1.5.6 physical split: the plugin keeps its multi-space surface only when the
  // Host exposes the Orchestrator service; this fake registers it explicitly.
  const services = new Map([['orchestrator', createOrchestratorStub()]]);
  return {
    logger: { info() {}, warn() {}, error() {} },
    tools: {
      register(definition) {
        assert.equal(typeof definition.name, 'string');
        assert.equal(typeof definition.description, 'string');
        assert.equal(typeof definition.execute, 'function');
        assert.equal(typeof definition.output.schema, 'object');
        if (tools.has(definition.name)) throw new Error(`duplicate tool ${definition.name}`);
        tools.set(definition.name, definition);
        return () => tools.delete(definition.name);
      },
    },
    systemPrompt: {
      section(definition) {
        sections.set(definition.name, definition);
        return () => sections.delete(definition.name);
      },
      context(definition) {
        contexts.set(definition.name, definition);
        return () => contexts.delete(definition.name);
      },
    },
    effect(factory) {
      const disposer = factory();
      disposers.push(disposer);
      return disposer;
    },
    get(name) {
      return services.get(name) ?? null;
    },
    // The real cordis `inject` waits for a service; here webServer is simply
    // absent, so the child callback runs and registration reports "unavailable".
    inject(_deps, callback) {
      callback(this);
      return () => {};
    },
    sections,
    contexts,
    get toolsMap() {
      return tools;
    },
    async dispose() {
      for (const disposer of disposers.reverse()) {
        if (typeof disposer === 'function') await disposer();
      }
    },
    async call(toolName, args) {
      const definition = tools.get(toolName);
      assert.ok(definition, `${toolName} is registered`);
      const value = await definition.execute(args, {});
      assert.equal(typeof value, 'string', 'tool execute returns a JSON string');
      assert.deepEqual(definition.output.render(args, value), [{ type: 'text', text: value }]);
      return JSON.parse(value);
    },
  };
}

test('resolveConfig applies documented defaults and rejects bad input', () => {
  const config = resolveConfig({});
  assert.equal(config.maintenanceCron, '0 */6 * * *');
  assert.equal(config.retrieval.topK, 20);
  assert.equal(config.context.maxTokens, 4000);
  assert.equal(config.identity.eventTimePolicy, 'content');
  assert.equal(config.briefing, true);
  assert.ok(config.dataDir.endsWith('memory'), 'defaults under the DSH home directory');

  const codeOf = (fn) => {
    let code = null;
    assert.throws(fn, (error) => {
      code = error.code;
      return typeof error.code === 'string' && error.code.startsWith('MEM_E_CONFIG_');
    });
    return code;
  };

  assert.equal(codeOf(() => resolveConfig({ dataDir: '' })), 'MEM_E_CONFIG_OUT_OF_RANGE');
  assert.equal(codeOf(() => resolveConfig({ maintenanceCron: 'every 6 hours' })), 'MEM_E_CONFIG_INVALID_CRON');
  assert.equal(codeOf(() => resolveConfig({ context: { threshold: 2 } })), 'MEM_E_CONFIG_OUT_OF_RANGE');
  assert.equal(codeOf(() => resolveConfig({ identity: { eventTimePolicy: 'wallclock' } })), 'MEM_E_CONFIG_UNKNOWN_ENUM');
  assert.equal(codeOf(() => resolveConfig({ briefing: 'yes' })), 'MEM_E_CONFIG_INVALID_TYPE');
  // The old interval key must fail loudly instead of silently disabling maintenance.
  assert.equal(codeOf(() => resolveConfig({ maintenanceIntervalMinutes: 360 })), 'MEM_E_CONFIG_DEPRECATED');
});

test('an invalid policy is rejected at activation, before any store is created', async () => {
  const dir = tempDir('badpolicy');
  const ctx = fakeCtx();
  try {
    await assert.rejects(
      () => apply(ctx, { dataDir: dir, maintenanceCron: '0 */6 * * *', autoMaintainOnBoot: false, policy: { candidates: { topK: -1 } } }),
      (error) => error.code === 'MEM_E_INVALID_POLICY',
    );
    assert.equal(ctx.toolsMap.size, 0, 'nothing is registered when activation fails');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

orchestratorTest('apply registers thirteen tools and both prompt layers, and dispose removes them', async () => {
  const dir = tempDir('ctx');
  const ctx = fakeCtx();
  try {
    assert.deepEqual(inject, ['tools', 'systemPrompt']);
    await apply(ctx, { dataDir: dir, maintenanceCron: '0 */6 * * *', autoMaintainOnBoot: false });
    assert.equal(ctx.toolsMap.size, 13, 'the tool surface exists immediately, before the store is ready');
    // Startup is asynchronous; await it the way a caller would.
    await getRuntime(ctx).ready;

    assert.deepEqual([...ctx.toolsMap.keys()].sort(), [
      'memory_admin',
      'memory_bulk_ingest',
      'memory_capture',
      'memory_checkpoint',
      // A batch (2026-12-02): expand a folded block back to its original text.
      'memory_decompress',
      'memory_expand',
      'memory_forget',
      'memory_recall',
      'memory_reinforce',
      'memory_remember',
      // v1.5.0: atomic cross-space migration.
      'memory_store_transfer',
      // v1.5.1: global-space migration alias, same consent gate.
      'memory_transfer_to_global',
      'memory_work',
    ]);
    assert.ok(ctx.sections.has('memory'));
    assert.ok(ctx.contexts.has('memory-state'));
    const stateText = ctx.contexts.get('memory-state').text();
    assert.ok(stateText.includes('[Memory Blocks]'), 'the state section is a composed prompt, not a bare briefing line');
    assert.ok(stateText.includes('Memory state (live)'), 'the stable rules head is rendered');
  } finally {
    await ctx.dispose();
    assert.equal(ctx.toolsMap.size, 0, 'dispose unregisters every tool');
  }
  rmSync(dir, { recursive: true, force: true });
});

test('v11089 recall auto-relaxes only after zero hits and reports the step explicitly', async () => {
  const dir = tempDir('relax');
  const ctx = fakeCtx();
  try {
    await apply(ctx, { dataDir: dir, maintenanceCron: '0 */6 * * *', autoMaintainOnBoot: false, policy: { activeSet: { minEvents: 1 } } });
    await getRuntime(ctx).ready;
    await ctx.call('memory_remember', {
      content: 'The release checklist requires the browser security key for npm publish; never guess a one time password.',
      tags: ['lesson:npm-publish'],
      salience: 0.8,
      happened_at: new Date().toISOString(),
    });

    // 1) strict hit: no relaxation, no `relaxed` marker.
    const strict = await ctx.call('memory_recall', { text: 'browser security key npm publish', top_k: 5 });
    assert.ok(strict.hits.length > 0);
    assert.equal(strict.relaxed, undefined, 'a strict hit must never be marked relaxed');

    // 2) an over-tight before filter excludes the only hit -> drop-time finds it.
    const timed = await ctx.call('memory_recall', { text: 'browser security key npm publish', before: '2000-01-01', top_k: 5 });
    assert.ok(timed.hits.length > 0, 'drop-time relaxation finds the hit');
    assert.equal(timed.relaxed.label, 'drop-time');
    assert.equal(timed.noMatch, false);
    assert.ok(timed.notes.includes('relaxed:drop-time'));

    // 3) a pinned:true operator that filters the only hit out -> drop-pinned finds it.
    const pinnedQuery = await ctx.call('memory_recall', { text: 'pinned:true browser security key npm publish', top_k: 5 });
    assert.ok(pinnedQuery.hits.length > 0);
    assert.equal(pinnedQuery.relaxed.label, 'drop-pinned');

    // 4) unrelated: relaxation is attempted but still honestly noMatch.
    const unrelated = await ctx.call('memory_recall', { text: '量子纠缠火锅食谱', top_k: 5 });
    assert.equal(unrelated.hits.length, 0);
    assert.equal(unrelated.noMatch, true);
    assert.ok(unrelated.notes.some((note) => note.startsWith('relaxed-attempted:')));
    assert.equal(unrelated.relaxed, undefined);
  } finally {
    await ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v11090 deictic recall expands from recent user texts and reports contextExpansion', async () => {
  const dir = tempDir('deictic');
  const ctx = fakeCtx();
  try {
    await apply(ctx, { dataDir: dir, maintenanceCron: '0 */6 * * *', autoMaintainOnBoot: false, policy: { activeSet: { minEvents: 1 } } });
    await getRuntime(ctx).ready;
    await ctx.call('memory_remember', {
      content: 'The release checklist requires the browser security key for npm publish; never guess a one time password.',
      tags: ['lesson:npm-publish'],
      salience: 0.8,
      happened_at: new Date().toISOString(),
    });

    // The ring (old → new) includes the current "继续" as the last entry.
    getRuntime(ctx).recentUserTexts = ['刚才说完 npm 发布一直失败', '继续'];
    const out = await ctx.call('memory_recall', { text: '继续', top_k: 5 });
    assert.ok(out.hits.length > 0, 'context-expanded query should hit the seeded lesson');
    assert.equal(out.contextExpansion.label, 'deictic');
    assert.equal(out.contextExpansion.original, '继续');
    assert.ok(out.contextExpansion.expandedText.includes('刚才说完 npm 发布一直失败'));
    assert.ok(out.notes.includes('context-expanded:deictic'));

    // A standalone query in the same session is NOT expanded.
    const normal = await ctx.call('memory_recall', { text: 'browser security key npm publish', top_k: 5 });
    assert.equal(normal.contextExpansion, undefined);
    assert.equal(normal.relaxed, undefined);
  } finally {
    await ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v11091 autoAdmit ingests a session into recallable episodes (P0-3 path)', async () => {
  const sessionsRoot = mkdtempSync(path.join(os.tmpdir(), 'hippo-autoadmit-src-'));
  const dir = tempDir('autoadmit');
  const ctx = fakeCtx();
  try {
    await apply(ctx, { dataDir: dir, maintenanceCron: '0 */6 * * *', autoMaintainOnBoot: false, policy: { activeSet: { minEvents: 1 } } });
    const runtime = getRuntime(ctx);
    await runtime.ready;
    const sid = 'feedface';
    const sdir = path.join(sessionsRoot, '--ws--', 'session-' + sid);
    mkdirSync(sdir, { recursive: true });
    const events = [
      { type: 'session', version: 4, id: sid, cwd: 'D:\\fixtures\\workspace' },
      { type: 'user/message', seq: 1, time: Date.now() - 1000, data: { source: { kind: 'user' }, message: { role: 'user', content: [{ type: 'text', text: 'AUTOADMIT 唯一检索词 折叠修复记录。' }] } } },
    ];
    writeFileSync(path.join(sdir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(events.map((e) => JSON.stringify(e)).join('\n') + '\n')));

    const res = await runtime.autoAdmit.admit(sid, { sessionsRoot });
    assert.equal(res.ok, true);
    assert.ok(res.remembered >= 1, 'auto-admit wrote at least one episode');
    // Runs through the public autoAdmit path; episodes are recallable by text.
    const recalled = await ctx.call('memory_recall', { text: 'AUTOADMIT 唯一检索词', top_k: 3 });
    assert.ok(recalled.hits.length > 0, 'auto-admitted session is now recallable');

    // Unchanged log -> skipped.
    const again = await runtime.autoAdmit.admit(sid, { sessionsRoot });
    assert.equal(again.skipped, 'unchanged');
  } finally {
    await ctx.dispose();
    rmSync(sessionsRoot, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the tool surface round-trips a memory through JSON', async () => {
  const dir = tempDir('roundtrip');
  const ctx = fakeCtx();
  try {
    await apply(ctx, { dataDir: dir, maintenanceCron: '0 */6 * * *', autoMaintainOnBoot: false, delete: { graceHours: 0 }, policy: { activeSet: { minEvents: 1 } } });
    await getRuntime(ctx).ready;
    const now = new Date().toISOString(); // the tool takes the event time from its payload
    const remembered = await ctx.call('memory_remember', {
      content: 'use pnpm -r build before publishing',
      tags: ['preference:tooling', 'habit:release'],
      salience: 0.8,
      happened_at: now,
    });
    assert.equal(remembered.ok, true);
    assert.equal(remembered.status, 'appended');
    assert.equal(remembered.indexed, true, 'the live view serves it before maintenance');
    const eventId = remembered.eventId;

    const recalled = await ctx.call('memory_recall', { text: 'pnpm build publishing', tags: ['habit:release'], top_k: 5 });
    assert.equal(recalled.ok, true);
    assert.ok(['active', 'degraded'].includes(recalled.mode));
    assert.equal(recalled.hits.length, 1);
    assert.equal(recalled.hits[0].eventId, eventId);

    const reinforced = await ctx.call('memory_reinforce', { event_ids: [eventId] });
    assert.deepEqual(reinforced.reinforced, [eventId]);

    const maintained = await ctx.call('memory_admin', { action: 'maintain' });
    assert.match(maintained.maintenance.indexGen, /^gen-\d{6}$/);
    assert.equal(maintained.maintenance.stats.events, 1);

    const active = await ctx.call('memory_admin', { action: 'active_tags' });
    assert.deepEqual(active.entries.map((entry) => entry.tag).sort(), ['habit:release', 'preference:tooling']);
    assert.ok(active.entries.every((entry) => entry.priority >= 0 && entry.priority <= 1), 'priority is a score, not a checkbox');
    assert.equal(active.cap, 200);

    const status = await ctx.call('memory_admin', { action: 'status', sections: 'briefing' });
    assert.match(status.briefing, /habit:release/);

    const forgotten = await ctx.call('memory_forget', { event_ids: [eventId], mode: 'archive', reason: 'plugin test' });
    assert.equal(forgotten.job.status, 'archived');
    assert.equal(forgotten.job.mode, 'archive');

    const hidden = await ctx.call('memory_recall', { text: 'pnpm', top_k: 5 });
    assert.equal(hidden.hits.length, 0, 'the tombstone hides it immediately');
  } finally {
    await ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a failing tool returns a structured error instead of throwing', async () => {
  const dir = tempDir('errors');
  const ctx = fakeCtx();
  try {
    await apply(ctx, { dataDir: dir, maintenanceCron: '0 */6 * * *', autoMaintainOnBoot: false });
    await getRuntime(ctx).ready;
    // An empty memory is not an error: it is routed to the dead-letter queue so it
    // is counted without overwriting anything.
    const empty = await ctx.call('memory_remember', { content: '' });
    assert.equal(empty.status, 'dead-letter');
    assert.equal(empty.deadLetter, true);

    const outOfRange = await ctx.call('memory_remember', { content: 'x', salience: 7 });
    assert.equal(outOfRange.error.code, 'MEM_E_INVALID_INPUT');

    const unknown = await ctx.call('memory_admin', { action: 'nope' });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.error.code, 'MEM_E_INVALID_INPUT');

    const missing = await ctx.call('memory_forget', { event_ids: ['ev_nope_0_zzzz'] });
    assert.equal(missing.error.code, 'MEM_E_NOT_FOUND');
    assert.deepEqual(missing.error.details.missing, ['ev_nope_0_zzzz']);
  } finally {
    await ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the memory-state prompt is composed live: stable rules + map + volatile block tail', async () => {
  const dir = tempDir('prompt-compose');
  const ctx = fakeCtx();
  try {
    await apply(ctx, {
      dataDir: dir,
      maintenanceCron: '0 */6 * * *',
      autoMaintainOnBoot: false,
      policy: { activeSet: { minEvents: 1, minMass: 0.01 } },
      // v1.6.9: this case is about the RECALLED block appearing in the tail. Pointer
      // injection is a separate automatic channel and must not confound the assertion.
      context: { autoInjectIndex: false },
    });
    await getRuntime(ctx).ready;
    await ctx.call('memory_remember', {
      content: 'use pnpm -r build before publishing',
      tags: ['habit:release'],
      salience: 0.8,
      happened_at: '2026-11-02T00:00:00.000Z',
    });
    await ctx.call('memory_admin', { action: 'maintain' });

    // v1.5.6: the prompt tail offers only tags that overlap the current user input.
    getRuntime(ctx).lastUserText = 'pnpm build and release the habit';
    const stateDefinition = ctx.contexts.get('memory-state');
    const before = stateDefinition.text();
    assert.ok(before.includes('[Memory Hints]'), 'the relevance-first hint section is rendered');
    assert.match(before, /habit:release/, 'the tag overlapping the current input is hinted');
    assert.ok(before.includes('[Memory Blocks]'), 'the volatile tail marker is rendered');
    assert.ok(before.indexOf('[Memory Blocks]') < before.indexOf('[Memory Hints]'), 'hints live in the volatile tail');
    assert.ok(!before.includes('[Memory Map]'), 'the global most-active-tag map is no longer injected');

    // A recall injects a live block: the tail changes, the cacheable prefix does not.
    const mapEnd = before.indexOf('[Memory Blocks]');
    const prefixBefore = before.slice(0, mapEnd);
    const recalled = await ctx.call('memory_recall', { text: 'pnpm build', tags: ['habit:release'], top_k: 3 });
    assert.ok(recalled.hits.length >= 1);
    const after = stateDefinition.text();
    assert.ok(after.includes('pnpm -r build'), 'the recalled block is rendered into the tail');
    assert.equal(after.slice(0, after.indexOf('[Memory Blocks]')), prefixBefore, 'prefix cache survives block changes');
  } finally {
    await ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('maintain() feeds the tag tree and memory_recall degrades a fading mid end-to-end', async () => {
  const dir = tempDir('ghost-chain');
  const ctx = fakeCtx();
  try {
    await apply(ctx, {
      dataDir: dir,
      maintenanceCron: '0 */6 * * *',
      autoMaintainOnBoot: false,
      delete: { graceHours: 0 },
      policy: { activeSet: { minEvents: 1, minMass: 0.01 } },
    });
    await getRuntime(ctx).ready;

    const saved = await ctx.call('memory_remember', {
      content: 'vue notes live',
      tags: ['tech/frontend/vue3'],
      salience: 0.8,
      happened_at: '2026-11-02T00:00:00.000Z',
    });
    assert.equal(saved.status, 'appended');
    await ctx.call('memory_admin', { action: 'maintain' });

    // Full chain: maintain() actually publishes the tag tree cache to disk.
    const treePath = path.join(dir, 'state', 'tag-tree.json');
    assert.ok(existsSync(treePath), 'maintain() writes state/tag-tree.json');
    const tree = JSON.parse(readFileSync(treePath, 'utf8'));
    assert.equal(tree.schema, 1);
    assert.ok(tree.nodes.some((node) => node.id === 'mid:frontend'), 'the live mid is in the tree');
    assert.ok(tree.nodes.some((node) => node.id === 'leaf:vue3'), 'the live leaf is in the tree');

    // Purge the only leaf, then maintain again: the mid must become a ghost.
    const forgotten = await ctx.call('memory_forget', { event_ids: [saved.eventId], mode: 'purge', reason: 'ghost-chain' });
    assert.equal(forgotten.state, 'deleted');
    await ctx.call('memory_admin', { action: 'maintain' });
    assert.equal(getRuntime(ctx).memory.ghostHints().length, 1, 'the mid is inside its grace window');
    const ghostTree = JSON.parse(readFileSync(treePath, 'utf8'));
    assert.deepEqual(ghostTree.ghosts.map((ghost) => ghost.id), ['mid:frontend']);

    // Full chain through the TOOL surface: metadata only, no body leak, deep_raw hint.
    const recalled = await ctx.call('memory_recall', { tags: ['tech/frontend'], text: 'vue', top_k: 5 });
    assert.equal(recalled.ok, true);
    assert.deepEqual(recalled.hits, [], 'no concrete hit is served for a ghost mid');
    assert.equal(recalled.ghostHints.length, 1);
    assert.equal(recalled.ghostHints[0].mid, 'frontend');
    assert.equal(recalled.ghostHints[0].path, 'tech/frontend');
    assert.match(recalled.ghostHints[0].hint, /deep_raw/);
    // The episode body must be physically removed from the HIT surface. L3 semantic
    // summaries are a separate, deliberately exempt layer (a distilled pattern is
    // not a faded instance), so only hits + ghost hints are checked here.
    assert.equal(JSON.stringify(recalled.hits).includes('vue notes live'), false);
    assert.equal(JSON.stringify(recalled.ghostHints).includes('vue notes live'), false);
    assert.ok(recalled.notes.includes('ghost-hints:1') || recalled.notes.includes('ghost-degraded:1:mids=1'));

    // The panel surface agrees with the same cache.
    const status = await ctx.call('memory_admin', { action: 'status', sections: 'panel' });
    assert.equal(status.panel.tagTree.ghostCount, 1);
  } finally {
    await ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});
