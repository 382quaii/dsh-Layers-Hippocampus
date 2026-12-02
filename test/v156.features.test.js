/**
 * v1.5.6 — capability flags / microkernel boundary.
 *
 * Locked contracts:
 *   1. with `features.multiSpace=false` the engine is a STRICT single space:
 *      every routed read/write with a non-default target answers
 *      MEM_E_FEATURE_DISABLED, and create/ensure/warmup refuse too;
 *   2. the space tools disappear from the registry AND from the prompt section;
 *   3. `features.crossSpaceTransfer=false` removes transfer tools and makes the
 *      engine transfer refuse before the consent dance;
 *   4. turning multiSpace off implies crossSpaceTransfer off (fail-fast if an
 *      operator explicitly asks for the impossible combination);
 *   5. `Memory.open('/abs/dir')` is the single-space form and `warmup()` is lazy
 *      and read-only;
 *   6. (v1.6.7 / M6) `multiSpaceReason()` reports WHY the effective answer differs
 *      from `features.multiSpace`, so an enabled-but-unavailable feature is never
 *      presented as if it were running.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
// v1.6.6 (M3): the multi-space surface only exists when the orchestrator package is
// installed; without it these cases are registered as skipped (with the reason).
import { orchestratorTest } from './orchestrator.js';
import { apply, getRuntime } from '../index.js';
import { multiSpaceActive, multiSpaceReason, resolveConfig } from '../src/config.js';
import { Memory } from '../src/memory.js';
import { createOrchestratorStub, tempDir } from './helpers.js';

function fakeCtx() {
  const tools = new Map();
  const sections = new Map();
  const contexts = new Map();
  const effects = [];
  // v1.5.6: multi-space surface requires the Orchestrator Host service.
  const services = new Map([['orchestrator', createOrchestratorStub()]]);
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    tools: {
      register(definition) {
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
      effects.push(disposer);
      return disposer;
    },
    get(name) {
      return services.get(name) ?? null;
    },
    inject(_deps, callback) {
      callback(ctx);
      return () => {};
    },
    toolsMap: tools,
    sections,
    contexts,
    async dispose() {
      for (const disposer of effects.reverse()) {
        if (typeof disposer === 'function') await disposer();
      }
    },
  };
  ctx.root = ctx;
  return ctx;
}

async function withPlugin(config, run) {
  const dir = tempDir('features');
  const ctx = fakeCtx();
  try {
    await apply(ctx, { dataDir: dir, maintenanceCron: '0 */6 * * *', autoMaintainOnBoot: false, ...config });
    const runtime = getRuntime(ctx);
    await runtime.ready;
    return await run({ ctx, runtime, dir });
  } finally {
    await ctx.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('features config is fail-fast and implies transfer off when multi-space is off', () => {
  const defaults = resolveConfig({});
  assert.deepEqual(defaults.features, {
    layers: true,
    multiSpace: true,
    crossSpaceTransfer: true,
    crossSpaceRecall: false,
    enableAutoHandoff: true,
  });

  const single = resolveConfig({ features: { multiSpace: false } });
  assert.deepEqual(
    single.features,
    { layers: false, multiSpace: false, crossSpaceTransfer: false, crossSpaceRecall: false, enableAutoHandoff: true },
    'implied off',
  );
  // v1.9.0: the deprecated key is an ALIAS of the canonical one, never a second
  // switch — the resolver mirrors whichever name the caller used.
  assert.deepEqual(resolveConfig({ features: { layers: false } }).features, single.features, 'layers is canonical');
  assert.equal(resolveConfig({ features: { layers: false } }).features.multiSpace, false, 'alias stays mirrored');
  assert.throws(
    () => resolveConfig({ features: { layers: false, multiSpace: true } }),
    (error) => error.code === 'MEM_E_CONFIG_OUT_OF_RANGE',
    'two names disagreeing is a config error, not a silent winner',
  );

  assert.throws(
    () => resolveConfig({ features: { multiSpace: false, crossSpaceTransfer: true } }),
    (error) => error.code === 'MEM_E_CONFIG_OUT_OF_RANGE',
  );
  assert.throws(
    () => resolveConfig({ features: { layers: 'yes' } }),
    (error) => error.code === 'MEM_E_CONFIG_INVALID_TYPE',
  );
  assert.throws(
    () => resolveConfig({ features: { multiSpace: 'yes' } }),
    (error) => error.code === 'MEM_E_CONFIG_INVALID_TYPE',
  );
  assert.throws(
    () => resolveConfig({ features: 'off' }),
    (error) => error.code === 'MEM_E_CONFIG_INVALID_TYPE',
  );
});

test('multiSpace=false: engine and capabilities refuse space operations', async () => {
  await withPlugin({ features: { multiSpace: false } }, async ({ ctx, runtime }) => {
    assert.equal(ctx.toolsMap.has('memory_remember'), true);
    assert.equal(ctx.toolsMap.has('memory_store_transfer'), false);
    assert.equal(ctx.toolsMap.has('memory_transfer_to_global'), false);

    await assert.rejects(
      runtime.memory.remember({ content: 'x', tags: ['a'], targetSpaceId: 'work' }),
      (error) => error.code === 'MEM_E_FEATURE_DISABLED',
    );
    await assert.rejects(
      runtime.memory.recall({ text: 'x', targetSpaceId: 'work' }),
      (error) => error.code === 'MEM_E_FEATURE_DISABLED',
    );
    await assert.rejects(runtime.memory.createSpace('work'), (error) => error.code === 'MEM_E_FEATURE_DISABLED');
    await assert.rejects(runtime.memory.ensureSpace('work'), (error) => error.code === 'MEM_E_FEATURE_DISABLED');
    await assert.rejects(runtime.memory.warmup({ targetSpaceId: 'work' }), (error) => error.code === 'MEM_E_FEATURE_DISABLED');
    await assert.rejects(
      runtime.memory.transferEvents({ eventIds: ['e1'], targetSpaceId: 'work', userApproved: true }),
      (error) => error.code === 'MEM_E_FEATURE_DISABLED',
    );

    const payload = await runtime.uiPayload();
    assert.equal(payload.capabilities.multiSpace, false);
    assert.equal(payload.capabilities.spaces, false, 'the client hides the selector/create button');
    // v1.6.7 (M6): "off because you asked" is distinguishable from "off because the
    // adapter is missing" — both in the capability handshake and in the panel.
    assert.equal(payload.capabilities.multiSpaceRequested, false);
    assert.equal(payload.capabilities.multiSpaceReason, 'disabled-by-config');
    assert.equal(payload.panel.spaces.requested, false);
    assert.equal(payload.panel.spaces.reason, 'disabled-by-config');
    assert.deepEqual(runtime.spaceList(), ['default']);
  });
});

orchestratorTest('crossSpaceTransfer=false alone: reads/writes work, transfer is refused', async () => {
  await withPlugin({ features: { crossSpaceTransfer: false } }, async ({ ctx, runtime }) => {
    assert.equal(ctx.toolsMap.has('memory_store_transfer'), false);
    assert.equal(ctx.toolsMap.has('memory_transfer_to_global'), false);
    assert.equal(ctx.toolsMap.has('memory_recall'), true);

    await assert.rejects(
      runtime.memory.transferEvents({ eventIds: ['e1'], targetSpaceId: 'work', userApproved: true }),
      (error) => error.code === 'MEM_E_FEATURE_DISABLED',
    );
    const payload = await runtime.uiPayload();
    assert.equal(payload.capabilities.multiSpace, true);
    assert.equal(payload.capabilities.crossSpaceTransfer, false);
  });
});

orchestratorTest('defaults: space tools + capabilities stay on (no regression)', async () => {
  await withPlugin({}, async ({ ctx, runtime }) => {
    assert.equal(ctx.toolsMap.has('memory_store_transfer'), true);
    assert.equal(ctx.toolsMap.has('memory_transfer_to_global'), true);
    const payload = await runtime.uiPayload();
    assert.equal(payload.capabilities.multiSpace, true);
    assert.equal(payload.capabilities.spaces, true);
    assert.equal(payload.capabilities.multiSpaceRequested, true);
    assert.equal(payload.capabilities.multiSpaceReason, 'active');
    assert.deepEqual(runtime.spaceList(), ['default']);
  });
});

test('Memory.open(string) is the single-space form; warmup is lazy and read-only', async () => {
  const dir = tempDir('warmup');
  try {
    const memory = await Memory.open(dir);
    assert.equal(memory.dataDir, path.resolve(dir));
    const warm = await memory.warmup();
    assert.deepEqual(warm, {
      spaceId: 'default',
      dataDir: path.resolve(dir),
      phase: 'ready',
      indexGeneration: memory.indexManager.generation ?? null,
      events: 0,
    });
    await assert.rejects(memory.warmup({ dataDir: 'relative/dir' }), (error) => error.code === 'MEM_E_INVALID_INPUT');
    await assert.rejects(memory.warmup({ dataDir: path.join(dir, 'elsewhere') }), (error) => error.code === 'MEM_E_INVALID_INPUT');
    memory.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('multiSpaceReason names WHY multi-space is not running (not just false)', () => {
  const enabled = resolveConfig({ features: { multiSpace: true } });
  const disabled = resolveConfig({ features: { multiSpace: false } });

  // The three states are mutually exclusive and cover every combination.
  assert.equal(multiSpaceReason(enabled, true), 'active');
  assert.equal(multiSpaceReason(enabled, false), 'orchestrator-missing');
  assert.equal(multiSpaceReason(disabled, true), 'disabled-by-config');
  assert.equal(multiSpaceReason(disabled, false), 'disabled-by-config', 'an explicit off wins over the missing adapter');

  // The boolean and the reason can never disagree about the effective answer.
  for (const config of [enabled, disabled]) {
    for (const hasAdapter of [true, false]) {
      assert.equal(
        multiSpaceActive(config, hasAdapter),
        multiSpaceReason(config, hasAdapter) === 'active',
        `boolean and reason disagree for multiSpace=${config.features.multiSpace} hasAdapter=${hasAdapter}`,
      );
    }
  }
});
