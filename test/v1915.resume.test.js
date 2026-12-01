/**
 * v1.9.15 — 「续接」: a handoff becomes ONE click, not a polling controller.
 *
 * v1.5.6 shipped a client controller that OPENED a new conversation by itself when a
 * handoff marker appeared; v1.6.3 deleted it (it fired mid-conversation and threw the
 * person into an empty second conversation, which is useless in the "append to the
 * conversation" flow). This release adds the deliberate half back:
 *
 *   - the Host exposes a tiny read model (`GET /api/hippocampus/handoff`), and
 *   - the client renders one button whose click calls the Host's own
 *     `uiWorkspace.startSession()` — the same action as the "+" button.
 *
 * The tests below lock three things worth locking without a browser:
 *   1. the visibility rule is pure and time-bounded (a 3-day-old marker is not
 *      "continue where you left off"),
 *   2. the Host never seeds the draft with text it is about to cold-start inject
 *      anyway, and DOES seed it when cold start is off,
 *   3. the route is read-only and carries the engine state like every other route.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Readable } from 'node:stream';
import { apply, getRuntime } from '../index.js';
import { ErrorCodes, MemoryError } from '../src/errors.js';
import { MEMORY_API, createMemoryRoutes } from '../src/webRoutes.js';
import { fakeCtx, tempDir } from './helpers.js';

const CLIENT_PATH = new URL('../ui/client.js', import.meta.url);

/** Evaluate the real client bundle with a fake loader/React (same as clientSlot.test.js). */
function loadClient() {
  const source = fs.readFileSync(CLIENT_PATH, 'utf8');
  const captured = {};
  const window = {
    __ModuleLoader__: {
      load(entry) {
        captured.factory = entry.factory;
      },
    },
  };
  const run = new Function('window', 'document', 'fetch', 'console', '"use strict";\n' + source);
  run(window, undefined, () => Promise.reject(new Error('offline')), { warn() {}, error() {} });
  assert.ok(typeof captured.factory === 'function', 'the bundle registered a factory');
  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect() {},
    useRef: (value) => ({ current: value }),
  };
  return captured.factory(() => fakeReact);
}

function fakeRequest({ method = 'GET', url = '/' } = {}) {
  const stream = Readable.from([]);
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

function routeFor(routes, pathname) {
  return routes.find((route) => route.path === pathname);
}

// ---- 1. the client's visibility rule (pure) --------------------------------

test('resumeWanted: the button renders for a LIVE handoff only, and not forever', () => {
  const client = loadClient();
  assert.equal(typeof client.resumeWanted, 'function', 'the rule is exported for testing');
  const now = 1_800_000_000_000;
  assert.equal(client.resumeWanted(null, now), false, 'nothing loaded yet');
  assert.equal(client.resumeWanted({ resumeAvailable: false }, now), false, 'no summary, no button');
  assert.equal(
    client.resumeWanted({ resumeAvailable: true, active: false, nextSessionRequired: false, at: now - 1000 }, now),
    false,
    'a consumed marker that no longer requires a new session is not a resume',
  );
  assert.equal(client.resumeWanted({ resumeAvailable: true, active: true, at: now - 1000 }, now), true);
  assert.equal(client.resumeWanted({ resumeAvailable: true, nextSessionRequired: true, at: now - 1000 }, now), true);
  assert.equal(
    client.resumeWanted({ resumeAvailable: true, active: true, at: now - 73 * 60 * 60 * 1000 }, now),
    false,
    'a marker older than the window is not "continue where you left off"',
  );
});

// ---- 2. the route ---------------------------------------------------------

test('GET /handoff answers the read model and POST is refused', async () => {
  const runtime = {
    phase: 'ready',
    handoffResume: () => ({
      active: false,
      state: 'consumed',
      nextSessionRequired: true,
      summaryEventId: 'ev_x',
      resumeAvailable: true,
      coldStartWillInject: true,
      prompt: null,
      at: 1,
    }),
  };
  const routes = createMemoryRoutes({ runtime });

  const okRes = fakeResponse();
  await routeFor(routes, MEMORY_API.handoff).handler(fakeRequest({ method: 'GET' }), okRes);
  assert.equal(okRes.state.status, 200);
  const body = okRes.json();
  assert.equal(body.ok, true);
  assert.equal(body.state, 'ready', 'every payload carries the engine phase');
  assert.equal(body.handoff.nextSessionRequired, true);
  assert.equal(body.handoff.prompt, null);

  const badRes = fakeResponse();
  await routeFor(routes, MEMORY_API.handoff).handler(fakeRequest({ method: 'POST' }), badRes);
  assert.equal(badRes.state.status, 405, 'this view is read-only');
  assert.equal(badRes.json().ok, false);

  const busyRes = fakeResponse();
  await routeFor(routes, MEMORY_API.handoff).handler(fakeRequest({ method: 'DELETE' }), busyRes);
  assert.equal(busyRes.state.status, 405, 'only GET/HEAD are accepted');

  const notReady = createMemoryRoutes({
    runtime: {
      phase: 'migrating',
      handoffResume: () => ({}),
      notReady: (op) => new MemoryError(ErrorCodes.NOT_READY, `not ready: ${op}`),
    },
  });
  const notReadyRes = fakeResponse();
  await routeFor(notReady, MEMORY_API.handoff).handler(fakeRequest({ method: 'GET' }), notReadyRes);
  assert.equal(notReadyRes.state.status, 409, 'not-ready is a 409 with a body, like every other route');
  assert.equal(notReadyRes.json().ok, false);

  const wrongDir = createMemoryRoutes({ runtime: { phase: 'ready', handoffResume: () => { throw new Error('boom'); } } });
  const failRes = fakeResponse();
  await routeFor(wrongDir, MEMORY_API.handoff).handler(fakeRequest({ method: 'GET' }), failRes);
  assert.equal(failRes.state.status, 500);
  assert.equal(failRes.json().ok, false);
});

// ---- 3. the Host half: prompt seeding decision ----------------------------

function markerFile(dir) {
  const stateDir = path.join(dir, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(
    path.join(stateDir, 'handoff.json'),
    JSON.stringify({
      schema: 2,
      active: false,
      state: 'consumed',
      nextSessionRequired: true,
      at: Date.now() - 60_000,
      summaryEventId: 'ev_resume_fixture',
      agentPreset: 'cordis',
      tailTurns: [{ role: 'user', text: '继续上次没做完的活' }],
    }),
    'utf8',
  );
}

test('handoffResume: no marker = no button, and never a fabricated summary', async () => {
  const dir = tempDir('resume-none');
  const fixture = fakeCtx();
  try {
    await apply(fixture.ctx, { dataDir: dir, maintenanceCron: '0 */6 * * *', autoMaintainOnBoot: false });
    const runtime = getRuntime(fixture.ctx);
    await runtime.ready;
    const view = runtime.handoffResume();
    assert.equal(view.resumeAvailable, false);
    assert.equal(view.prompt, null);
    assert.equal(view.coldStartWillInject, false);
  } finally {
    fixture.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('handoffResume: cold start ON means NO draft seeding (the summary must not be sent twice)', async () => {
  const dir = tempDir('resume-coldstart');
  const fixture = fakeCtx();
  try {
    await apply(fixture.ctx, { dataDir: dir, maintenanceCron: '0 */6 * * *', autoMaintainOnBoot: false });
    const runtime = getRuntime(fixture.ctx);
    await runtime.ready;
    markerFile(dir);
    const view = runtime.handoffResume();
    assert.equal(view.resumeAvailable, true);
    assert.equal(view.state, 'consumed');
    assert.equal(view.nextSessionRequired, true);
    assert.equal(view.coldStartWillInject, true);
    assert.equal(view.prompt, null, 'the Host half injects the block itself; seeding it too would duplicate it');
  } finally {
    fixture.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('handoffResume: cold start OFF seeds the draft, so the new conversation is not blank', async () => {
  const dir = tempDir('resume-seeded');
  const fixture = fakeCtx();
  try {
    await apply(fixture.ctx, {
      dataDir: dir,
      maintenanceCron: '0 */6 * * *',
      autoMaintainOnBoot: false,
      context: { coldStartInjectSummary: false },
    });
    const runtime = getRuntime(fixture.ctx);
    await runtime.ready;
    markerFile(dir);
    const view = runtime.handoffResume();
    assert.equal(view.resumeAvailable, true);
    assert.equal(view.coldStartWillInject, false);
    assert.equal(typeof view.prompt, 'string');
    assert.match(view.prompt, /交接续接/);
    assert.match(view.prompt, /继续上次没做完的活/, 'the last verbatim turn travels with the draft');
  } finally {
    fixture.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
