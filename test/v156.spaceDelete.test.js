/**
 * v1.5.6 — space deletion (the missing UI + engine affordance).
 *
 * Contracts:
 *   1. engine: only a named space is deletable; `default` is always refused;
 *   2. destructive: `confirm:true` is mandatory, otherwise MEM_E_INVALID_INPUT;
 *   3. strict single-space core (no Orchestrator) answers MEM_E_FEATURE_DISABLED;
 *   4. the HTTP route carries `action:'delete'` and returns the refreshed list;
 *   5. the UI only renders the delete button for a non-default space and asks the
 *      human first (source contract).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
// v1.6.6 (M3): the multi-space surface only exists when the orchestrator package is
// installed; without it these cases are registered as skipped (with the reason).
import { orchestratorTest } from './orchestrator.js';
import { apply, getRuntime } from '../index.js';
import { MEMORY_API, createMemoryRoutes } from '../src/webRoutes.js';
import { fakeCtx, makeMemory, T0, tempDir } from './helpers.js';

function fakeRequest({ method = 'POST', url = MEMORY_API.spaces, body = null } = {}) {
  const chunks = body === null ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))];
  const stream = Readable.from(chunks);
  stream.method = method;
  stream.url = url;
  stream.headers = { host: '127.0.0.1' };
  return stream;
}

function fakeResponse() {
  const state = { status: 0, text: '' };
  return {
    state,
    json: () => JSON.parse(state.text),
    writeHead(status) {
      state.status = status;
      return this;
    },
    end(text = '') {
      state.text = text;
      return this;
    },
  };
}

async function call(routes, request) {
  const route = routes.find((candidate) => candidate.path === MEMORY_API.spaces);
  assert.ok(route, 'the spaces route is registered');
  const res = fakeResponse();
  await route.handler(request, res);
  return res;
}

orchestratorTest('a named space can be deleted; default and missing spaces are refused', async () => {
  const fixture = await makeMemory();
  try {
    const { memory } = fixture;
    await memory.createSpace('trash-me');
    const dir = path.join(fixture.dir, 'spaces', 'trash-me');
    assert.ok(fs.existsSync(dir));

    await assert.rejects(
      () => memory.deleteSpace('trash-me', { confirm: false }),
      (error) => error.code === 'MEM_E_INVALID_INPUT',
      'deletion requires explicit confirmation',
    );
    assert.ok(fs.existsSync(dir), 'nothing is removed without confirmation');

    await assert.rejects(
      () => memory.deleteSpace('default', { confirm: true }),
      (error) => error.code === 'MEM_E_SPACE_INVALID',
      'the default space is never deletable',
    );

    const result = await memory.deleteSpace('trash-me', { confirm: true });
    assert.equal(result.deleted, true);
    assert.ok(!fs.existsSync(dir), 'the space directory is removed');
    assert.ok(!result.spaces.ids.includes('trash-me'));
    assert.equal(fixture.memory.spaces.status().ids.length, 1);

    await assert.rejects(
      () => memory.deleteSpace('trash-me', { confirm: true }),
      (error) => error.code === 'MEM_E_NOT_FOUND',
      'a missing space is a clean 404-style error',
    );
  } finally {
    fixture.cleanup();
  }
});

test('the strict single-space core refuses deletion entirely', async () => {
  const fixture = await makeMemory({ multiSpace: false });
  try {
    await assert.rejects(
      () => fixture.memory.deleteSpace('work', { confirm: true }),
      (error) => error.code === 'MEM_E_FEATURE_DISABLED',
    );
  } finally {
    fixture.cleanup();
  }
});

orchestratorTest('the capabilities handshake versions deletion (old hosts hide the button)', async () => {
  const dir = tempDir('space-delete-caps');
  const { ctx, dispose } = fakeCtx();
  try {
    await apply(ctx, { dataDir: dir, maintenanceCron: '0 */6 * * *', autoMaintainOnBoot: false });
    const runtime = getRuntime(ctx);
    await runtime.ready;
    assert.equal(runtime.capabilities().spaces, true);
    // v1.9.3: store lifecycle left this package, so the handshake tells the truth.
    assert.equal(runtime.capabilities().spacesDelete, false);
    assert.equal(runtime.capabilities().storesDelete, false);
    assert.equal(runtime.capabilities().stores, true, 'listing stores is still this package');

    // A pre-delete host advertises spaces:true but no spacesDelete; the client must
    // render NO delete button, so the request can never be misread as CREATE.
    const source = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');
    assert.ok(source.includes('function spaceDeleteAvailable'));
    assert.ok(source.includes('caps.spacesDelete === true'));
    assert.ok(source.includes('if (!caps || caps.spaces !== true) return null'));
    // v1.9.3: the delete affordance itself is gone from the panel — the capability
    // guard remains readable, but nothing renders a button from it anymore.
    assert.equal(source.includes('deleteAvailable && props.value'), false);
  } finally {
    dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

orchestratorTest('POST /spaces {action:delete} is refused: deletion is not this package anymore', async () => {
  const dir = tempDir('space-delete-route');
  const { ctx, dispose } = fakeCtx();
  try {
    await apply(ctx, { dataDir: dir, maintenanceCron: '0 */6 * * *', autoMaintainOnBoot: false });
    const runtime = getRuntime(ctx);
    await runtime.ready;
    // The engine can still create a store for its own use inside the test; the
    // ROUTE is what changed, and that is what must be refused.
    await runtime.createSpace('route-del');
    assert.ok(fs.existsSync(path.join(dir, 'spaces', 'route-del')));

    const routes = createMemoryRoutes({ runtime });
    const res = await call(
      routes,
      fakeRequest({ body: { action: 'delete', space_id: 'route-del', confirm: true } }),
    );
    assert.equal(res.state.status, 405, 'v1.9.3: the hippocampus no longer deletes stores');
    assert.equal(res.json().error.code, 'MEM_E_FEATURE_DISABLED');
    assert.equal(res.json().error.details.substitutedBy, 'dsh-layers-orchestrator');
    assert.ok(fs.existsSync(path.join(dir, 'spaces', 'route-del')), 'the directory is untouched');

    // An unknown action still never falls through to CREATE.
    const unknown = await call(routes, fakeRequest({ body: { action: 'destroy', space_id: 'whatever' } }));
    assert.equal(unknown.state.status, 405);
  } finally {
    dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the SpaceSelector no longer offers create/delete: the capability left the package', () => {
  const source = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');
  // v1.9.3: the store lifecycle moved to the orchestrator, and the panel must not
  // pretend otherwise. The handshake guard stays readable for older bundles.
  assert.ok(source.includes('function spaceDeleteAvailable'), 'the capability guard is still readable');
  assert.ok(source.includes('caps.spacesDelete === true'), 'and still gates on the handshake');
  // The delete affordance must be gone from the panel copy.
  assert.equal(source.includes('删除空间'), false, 'the delete button is gone');
  assert.equal(source.includes("action: 'delete'"), false, 'the client no longer sends a delete action');
});
