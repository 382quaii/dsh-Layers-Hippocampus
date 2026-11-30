/**
 * v1.9.3 — `space` -> `store` at the boundary, and the business routes are gone.
 *
 * Naming model this locks down:
 *   store  a PHYSICAL directory (the old `space`)
 *   layer  a business meaning the orchestrator derives (session/project/public)
 *
 * What moved OUT of this package: creating and deleting a store. That is
 * lifecycle, and lifecycle belongs to `dsh-layers-orchestrator`. What stayed: the
 * ability to LIST stores and to move events between them.
 *
 * Compatibility promise kept for one release: the old path (`/spaces`), the old
 * argument spellings (`target_space_id` / `source_space_id`) and the old payload
 * keys still work, so an older client bundle and an older prompt keep functioning.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { apply, getRuntime } from '../index.js';
import { MEMORY_API, createMemoryRoutes } from '../src/webRoutes.js';
import { TOOL_SUFFIXES, resolveConfig } from '../src/config.js';
import { fakeCtx, tempDir } from './helpers.js';

async function withRuntime(body) {
  const dir = tempDir('v193-stores');
  const host = fakeCtx();
  try {
    await apply(host.ctx, { dataDir: dir, maintenanceCron: '0 */6 * * *', autoMaintainOnBoot: false });
    const runtime = getRuntime(host.ctx);
    await runtime.ready;
    return await body({ runtime, host, dir });
  } finally {
    await host.dispose();
  }
}

function call(routes, routePath, { method = 'GET', url, body = null } = {}) {
  const route = routes.find((entry) => entry.path === routePath);
  assert.ok(route, `route ${routePath} is registered`);
  const res = {
    statusCode: 0,
    text: '',
    chunks: [],
    writeHead(status) {
      res.statusCode = status;
    },
    setHeader() {},
    end(chunk) {
      res.text = chunk ?? '';
      res.chunks.push(chunk);
    },
    write(chunk) {
      res.chunks.push(chunk);
    },
    json() {
      return res.text ? JSON.parse(res.text) : null;
    },
  };
  const req = {
    method,
    url: url ?? routePath,
    headers: {},
    async *[Symbol.asyncIterator]() {
      if (body) yield Buffer.from(JSON.stringify(body));
    },
  };
  return route.handler(req, res).then(() => res);
}

/* ------------------------------------------------------------------ */
/* 1. the vocabulary                                                   */
/* ------------------------------------------------------------------ */

test('v193 naming: `store` is the physical word and it is what the tool list says', () => {
  assert.ok(TOOL_SUFFIXES.includes('store_transfer'), 'the closed vocabulary knows the new name');
  assert.equal(TOOL_SUFFIXES.includes('space_transfer'), false, 'and no longer knows the old one');

  const config = resolveConfig({});
  assert.equal(`memory_${'store_transfer'}`, 'memory_store_transfer');
  assert.equal(config.toolPrefix !== undefined, true);
});

test('v193 naming: only ONE transfer tool is advertised to the model', async () => {
  await withRuntime(async ({ host }) => {
    const names = [...host.tools.keys()];
    assert.ok(names.includes('memory_store_transfer'), 'the new name is registered');
    // Two names for one operation only invite the model to pick the wrong one.
    assert.equal(names.includes('memory_space_transfer'), false, 'the old tool name is not registered');
  });
});

/* ------------------------------------------------------------------ */
/* 2. reads still work under both paths                                */
/* ------------------------------------------------------------------ */

test('v193 routes: GET answers under BOTH /stores and the deprecated /spaces', async () => {
  await withRuntime(async ({ runtime }) => {
    const routes = createMemoryRoutes({ runtime });

    const canonical = await call(routes, MEMORY_API.stores);
    assert.equal(canonical.statusCode, 200);
    const body = canonical.json();
    assert.ok(Array.isArray(body.stores), 'canonical key');
    assert.deepEqual(body.spaces, body.stores, 'deprecated mirror agrees');
    assert.equal(body.defaultStoreId, 'default');
    assert.equal(body.deprecated.post, 'store lifecycle belongs to dsh-layers-orchestrator');

    const legacy = await call(routes, MEMORY_API.spaces);
    assert.equal(legacy.statusCode, 200, 'the deprecated path is the same handler');
    assert.deepEqual(legacy.json().stores, body.stores);
  });
});

/* ------------------------------------------------------------------ */
/* 3. lifecycle is refused, loudly and with a pointer                  */
/* ------------------------------------------------------------------ */

test('v193 routes: POST is 405 on both paths and names the replacement', async () => {
  await withRuntime(async ({ runtime, dir }) => {
    const routes = createMemoryRoutes({ runtime });
    for (const routePath of [MEMORY_API.stores, MEMORY_API.spaces]) {
      for (const body of [{ space_id: 'x' }, { action: 'delete', space_id: 'x', confirm: true }, {}]) {
        const res = await call(routes, routePath, { method: 'POST', body });
        assert.equal(res.statusCode, 405, `${routePath} must refuse ${JSON.stringify(body)}`);
        const payload = res.json();
        assert.equal(payload.ok, false);
        assert.equal(payload.error.code, 'MEM_E_FEATURE_DISABLED');
        assert.equal(payload.error.details.substitutedBy, 'dsh-layers-orchestrator');
        assert.equal(payload.error.details.route, 'GET /api/hippocampus/stores');
      }
    }
    // A refused create must not have touched the filesystem either.
    const fs = await import('node:fs');
    assert.equal(fs.existsSync(`${dir}/spaces/x`), false);
  });
});

test('v193 capabilities: the delete capability is honestly false, listing stays true', async () => {
  await withRuntime(async ({ runtime }) => {
    const caps = runtime.capabilities();
    assert.equal(caps.stores, true, 'listing stores is still this package');
    assert.equal(caps.spaces, true, 'deprecated mirror');
    assert.equal(caps.storesDelete, false, 'no delete route exists');
    assert.equal(caps.spacesDelete, false, 'and the old key tells the same truth');
    assert.equal(caps.storesReason, caps.multiSpaceReason);
  });
});

/* ------------------------------------------------------------------ */
/* 4. the argument spellings                                           */
/* ------------------------------------------------------------------ */

test('v193 transfer: the new spelling works and the deprecated one is still accepted', async () => {
  await withRuntime(async ({ runtime, host }) => {
    const stored = await runtime.memory.remember({ content: 'v193 spellings', tags: ['v193:alias'], salience: 0.9 });
    const definition = host.tools.get('memory_store_transfer');
    assert.ok(definition, 'the tool is registered before READY');

    // required is just event_ids: the id lives in execute so a deprecated spelling
    // can stand in for it.
    assert.deepEqual([...definition.parameters.required].sort(), ['event_ids']);
    assert.ok(definition.parameters.properties.target_store_id, 'canonical parameter exists');
    assert.ok(definition.parameters.properties.target_space_id, 'deprecated parameter still declared');

    const canonical = JSON.parse(
      await definition.execute({ event_ids: [stored.eventId], target_store_id: 'store-a', user_approved: true }),
    );
    assert.equal(canonical.ok, true);
    assert.equal(canonical.mode, 'copy');

    const stored2 = await runtime.memory.remember({ content: 'v193 spellings 2', tags: ['v193:alias'], salience: 0.9 });
    const deprecated = JSON.parse(
      await definition.execute({ event_ids: [stored2.eventId], target_space_id: 'store-b', user_approved: true }),
    );
    assert.equal(deprecated.ok, true, 'the old argument spelling still resolves');
  });
});

test('v193 transfer: a call with no id at all is refused, not silently defaulted', async () => {
  await withRuntime(async ({ runtime, host }) => {
    const stored = await runtime.memory.remember({ content: 'v193 missing id', tags: ['v193:missing'], salience: 0.9 });
    const definition = host.tools.get('memory_store_transfer');
    // The tool wrapper turns engine failures into a structured error payload (a
    // model must branch on a code, not on an exception), so assert on the payload.
    const outcome = JSON.parse(await definition.execute({ event_ids: [stored.eventId] }));
    assert.equal(outcome.ok, false, 'a missing target id must not be defaulted silently');
    const codes = JSON.stringify(outcome);
    assert.ok(codes.includes('MEM_E_INVALID_INPUT'), `expected an invalid-input code, got ${codes.slice(0, 200)}`);
    assert.ok(codes.includes('target_store_id'), 'the message names the canonical parameter');
  });
});
