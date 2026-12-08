/**
 * v1.9.0 — the layered view of the surface that used to be called "spaces".
 *
 * What is locked here:
 *   1. `features.layers` is the canonical switch and `features.multiSpace` is its
 *      deprecated alias, never a second independent flag;
 *   2. the runtime advertises the capability under BOTH names, so an old client
 *      (reading `spaces`) and a new one (reading `layers`) agree;
 *   3. `GET /api/hippocampus/layers` is read-only, resolves directories through the
 *      ORCHESTRATOR (the store never learns what a layer means) and degrades to an
 *      empty list — with a reason — when there is no orchestrator or the feature
 *      is off;
 *   4. the hippocampus itself never computes a project id: it forwards the scope.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { apply, getRuntime } from '../index.js';
import { layersActive, layersReason, multiSpaceActive, multiSpaceReason, resolveConfig } from '../src/config.js';
import { MEMORY_API, createMemoryRoutes } from '../src/webRoutes.js';
import { tempDir } from './helpers.js';

/* ------------------------------------------------------------------ */
/* 1. config: one switch, two names                                    */
/* ------------------------------------------------------------------ */

test('v181 config: layers is canonical and multiSpace is only an alias', () => {
  const defaults = resolveConfig({});
  assert.equal(defaults.features.layers, true);
  assert.equal(defaults.features.multiSpace, true);

  const off = resolveConfig({ features: { layers: false } });
  assert.equal(off.features.layers, false);
  assert.equal(off.features.multiSpace, false, 'the alias mirrors the canonical key');
  assert.equal(off.features.crossSpaceTransfer, false, 'turning it off still implies no transfer');

  // The old spelling keeps working: a deployed profile is not rewritten by an upgrade.
  const legacy = resolveConfig({ features: { multiSpace: false } });
  assert.equal(legacy.features.layers, false, 'the legacy key still switches the capability');
  assert.deepEqual(legacy.features, off.features);

  // Two names disagreeing is a config error, never a silent winner.
  assert.throws(
    () => resolveConfig({ features: { layers: true, multiSpace: false } }),
    (error) => error.code === 'MEM_E_CONFIG_OUT_OF_RANGE',
  );
});

test('v181 capability: layersActive/layersReason and the deprecated wrappers agree', () => {
  const on = resolveConfig({});
  const off = resolveConfig({ features: { layers: false } });
  assert.equal(layersActive(on, true), true);
  assert.equal(layersActive(on, false), false, 'no adapter means no layered world');
  assert.equal(layersActive(off, true), false);

  for (const [config, hasOrchestrator] of [[on, true], [on, false], [off, true]]) {
    assert.equal(layersActive(config, hasOrchestrator), multiSpaceActive(config, hasOrchestrator), 'same answer, both names');
    assert.equal(layersReason(config, hasOrchestrator), multiSpaceReason(config, hasOrchestrator), 'same reason, both names');
  }
  assert.equal(layersReason(on, false), 'orchestrator-missing');
  assert.equal(layersReason(off, true), 'disabled-by-config');
  assert.equal(layersReason(on, true), 'active');
});

/* ------------------------------------------------------------------ */
/* 2. HTTP surface                                                     */
/* ------------------------------------------------------------------ */

function readRoute(routes, routePath) {
  const route = routes.find((entry) => entry.path === routePath);
  assert.ok(route, `route ${routePath} is registered`);
  return route;
}

/** Minimal res object: the handlers use writeHead / setHeader / end / write only. */
function fakeRes() {
  const res = {
    statusCode: 0,
    headers: {},
    text: '',
    writeHead(status, headers = {}) {
      res.statusCode = status;
      Object.assign(res.headers, headers);
    },
    setHeader(name, value) {
      res.headers[name] = value;
    },
    end(chunk) {
      res.text = chunk ?? '';
    },
    write(chunk) {
      res.text += chunk ?? '';
    },
  };
  return res;
}

async function callRoute(route, url, method = 'GET') {
  const res = fakeRes();
  await route.handler({ method, url, headers: {} }, res);
  return { status: res.statusCode, body: res.text ? JSON.parse(res.text) : null };
}

test('v181 HTTP: the layers route is GET-only and answers 405 otherwise', async () => {
  const routes = createMemoryRoutes({
    runtime: { layersPayload: () => ({ ok: true, available: false, layers: [], reason: 'orchestrator-missing' }) },
  });
  const route = readRoute(routes, MEMORY_API.layers);
  assert.equal(MEMORY_API.layers, '/api/hippocampus/layers');

  const posted = await callRoute(route, MEMORY_API.layers, 'POST');
  assert.equal(posted.status, 405);
  assert.equal(posted.body.error.code, 'MEM_E_INVALID_INPUT');

  const read = await callRoute(route, MEMORY_API.layers);
  assert.equal(read.status, 200);
  assert.equal(read.body.available, false);
  assert.equal(read.body.reason, 'orchestrator-missing');
  assert.deepEqual(read.body.layers, [], 'no orchestrator means no invented layers');
});

test('v181 HTTP: the scope is forwarded verbatim, never interpreted here', async () => {
  const seen = [];
  const routes = createMemoryRoutes({
    runtime: {
      layersPayload: (scope) => {
        seen.push(scope);
        return { ok: true, available: true, layers: [], reason: 'active' };
      },
    },
  });
  const route = readRoute(routes, MEMORY_API.layers);
  const res = await callRoute(route, `${MEMORY_API.layers}?sessionId=sess-1&projectId=proj-2`);
  assert.equal(res.status, 200);
  assert.deepEqual(seen, [{ sessionId: 'sess-1', projectId: 'proj-2' }]);

  // Blank values mean "no scope", not an empty-string id.
  await callRoute(route, `${MEMORY_API.layers}?sessionId=%20&projectId=`);
  assert.deepEqual(seen[1], { sessionId: null, projectId: null });
});

/* ------------------------------------------------------------------ */
/* 3. runtime: layers require the orchestrator                         */
/* ------------------------------------------------------------------ */

function fakeCtx(services) {
  const map = new Map(Object.entries(services));
  const effects = [];
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    tools: { register: () => () => {} },
    systemPrompt: { section: () => () => {}, context: () => () => {} },
    effect(factory) {
      const disposer = factory();
      effects.push(disposer);
      return disposer;
    },
    get(name) {
      return map.get(name) ?? null;
    },
    inject(_deps, callback) {
      callback(ctx);
      return () => {};
    },
    async dispose() {
      for (const disposer of effects.reverse()) {
        if (typeof disposer === 'function') await disposer();
      }
    },
  };
  ctx.root = ctx;
  return ctx;
}

/**
 * A layered orchestrator stub. It deliberately does NOT ship a real store: this
 * test is about the boundary — who computes the directories, and who must not.
 */
function layeredOrchestratorStub({ binding = null } = {}) {
  const calls = { dirsFor: [], bindingOf: [] };
  return {
    calls,
    createSpaceAdapter: () => ({ status: () => ({ ids: ['default'] }) }),
    transfer: () => {
      throw new Error('not used');
    },
    bindingOf(sessionId) {
      calls.bindingOf.push(sessionId);
      return binding;
    },
    layers: {
      dirsFor(scope) {
        calls.dirsFor.push(scope);
        return {
          session: scope.sessionId ? `D:/mem/sessions/${scope.sessionId}` : undefined,
          project: scope.projectId ? `D:/mem/projects/${scope.projectId}` : undefined,
          public: 'D:/mem/public',
        };
      },
      availableFor: () => ['session', 'project', 'public'],
    },
  };
}

async function withRuntime(services, config, run) {
  const dir = tempDir('layers');
  const ctx = fakeCtx(services);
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

test('v181 runtime: with the orchestrator the three layers resolve to orchestrator directories', async () => {
  const orchestrator = layeredOrchestratorStub();
  await withRuntime({ orchestrator }, {}, async ({ runtime }) => {
    assert.equal(runtime.layersAvailable(), true);
    assert.equal(runtime.layersReason(), 'active');
    // Both capability names answer the same thing (old client / new client).
    const caps = runtime.capabilities();
    assert.equal(caps.layers, true);
    assert.equal(caps.layerReason, 'active');
    assert.equal(caps.layerRequested, true);
    assert.equal(caps.spaces, true);
    assert.equal(caps.multiSpace, true);

    const layers = runtime.layerList({ sessionId: 'sess-1', projectId: 'proj-1' });
    assert.deepEqual(
      layers.map((entry) => entry.layer),
      ['session', 'project', 'public'],
      'most specific first',
    );
    assert.ok(layers.every((entry) => typeof entry.dir === 'string' && entry.dir.length > 0));
    assert.ok(layers.every((entry) => entry.exists === false), 'nothing has been written yet');
    assert.deepEqual(orchestrator.calls.dirsFor, [{ sessionId: 'sess-1', projectId: 'proj-1' }]);
  });
});

test('v181 runtime: the project layer follows the orchestrator binding when the caller omits it', async () => {
  const orchestrator = layeredOrchestratorStub({ binding: { projectId: 'bound-proj' } });
  await withRuntime({ orchestrator }, {}, async ({ runtime }) => {
    const layers = runtime.layerList({ sessionId: 'sess-9' });
    assert.deepEqual(orchestrator.calls.bindingOf, ['sess-9']);
    assert.deepEqual(orchestrator.calls.dirsFor, [{ sessionId: 'sess-9', projectId: 'bound-proj' }]);
    assert.ok(layers.some((entry) => entry.layer === 'project'));
  });
});

test('v181 runtime: without a session there is no session layer, and no invented project', async () => {
  const orchestrator = layeredOrchestratorStub();
  await withRuntime({ orchestrator }, {}, async ({ runtime }) => {
    const layers = runtime.layerList();
    assert.deepEqual(layers.map((entry) => entry.layer), ['public']);
    assert.deepEqual(orchestrator.calls.dirsFor, [{ sessionId: null, projectId: null }]);
  });
});

test('v181 runtime: no orchestrator means layers are unavailable and the list is empty', async () => {
  await withRuntime({}, {}, async ({ runtime }) => {
    assert.equal(runtime.layersAvailable(), false);
    assert.equal(runtime.layersReason(), 'orchestrator-missing');
    assert.deepEqual(runtime.layerList({ sessionId: 'sess-1' }), [], 'never invent a layer');

    const payload = runtime.layersPayload({ sessionId: 'sess-1' });
    assert.equal(payload.ok, true, 'a missing capability is a normal answer, not an error');
    assert.equal(payload.available, false);
    assert.equal(payload.reason, 'orchestrator-missing');
    assert.deepEqual(payload.layers, []);
    assert.equal(payload.capabilities.layers, false);
  });
});

test('v181 runtime: features.layers=false is reported as a config decision, not a missing plugin', async () => {
  const orchestrator = layeredOrchestratorStub();
  await withRuntime({ orchestrator }, { features: { layers: false } }, async ({ runtime }) => {
    assert.equal(runtime.layersAvailable(), false);
    assert.equal(runtime.layersReason(), 'disabled-by-config');
    assert.deepEqual(runtime.layerList({ sessionId: 'sess-1' }), []);
    // The store itself still works: the switch only removes the layered VIEW.
    assert.equal(runtime.capabilities().layers, false);
  });
});

test('v181 runtime: a throwing orchestrator cannot break the panel', async () => {
  const orchestrator = layeredOrchestratorStub();
  orchestrator.bindingOf = () => {
    throw new Error('binding lookup exploded');
  };
  orchestrator.layers.dirsFor = () => {
    throw new Error('dirs exploded');
  };
  await withRuntime({ orchestrator }, {}, async ({ runtime }) => {
    assert.deepEqual(runtime.layerList({ sessionId: 'sess-1' }), [], 'a broken seam answers empty, never throws');
    const payload = runtime.layersPayload({ sessionId: 'sess-1' });
    assert.equal(payload.ok, true);
    assert.deepEqual(payload.layers, []);
  });
});

/* ------------------------------------------------------------------ */
/* 4. the store must stay a store                                      */
/* ------------------------------------------------------------------ */

test('v181 boundary: the hippocampus computes no project id and reads no layer directory itself', () => {
  const root = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  const source = fs.readFileSync(path.join(root, '..', 'plugin.js'), 'utf8');
  // Computing a project id is the orchestrator's job; the store only forwards.
  assert.equal(source.includes('projectIdFromWorkspace'), false, 'the store must not derive a project id');
  // And it must not scan the layer root behind the orchestrator's back.
  assert.equal(/readdirSync\([^)]*projects/.test(source), false, 'the store must not enumerate layer dirs');
});
