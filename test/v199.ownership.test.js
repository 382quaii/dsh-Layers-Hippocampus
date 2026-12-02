/**
 * v1.9.9 — folding ownership: exactly one component may fold a context surface.
 *
 * On this machine `dsh-context-fold`, the host `tool-result-pruner` and this plugin all
 * rewrote the same surface with separate thresholds. Whichever folded first invalidated
 * every other component's pressure ratio, so the handoff could become unreachable.
 *
 * The tests come in two halves:
 *   1. the pure decision table (`decideOwnership`) and the loader probe, and
 *   2. the integration proof that a YIELD means NOT CALLING the folder at all, that the
 *      one-shot fold allowance survives a yield, and that the handoff keeps working.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { apply, getRuntime } from '../index.js';
import { decideOwnership, OWNERSHIP_MODE } from '../src/context/ownership.js';
import { probeContextPeers } from '../src/context/peerProbe.js';
import { fakeCtx, tempDir } from './helpers.js';

const WINDOW = 1_000_000;

// ---------------------------------------------------------------------------
// 1. the decision table
// ---------------------------------------------------------------------------

const OWNER = { probed: true, foreignFolders: [], hostPruner: false, hostCompaction: 'unknown' };
const FOLD_PEER = { probed: true, foreignFolders: [{ id: 'context-fold', name: 'dsh-context-fold', foldEnabled: true }], hostPruner: false, hostCompaction: 'unknown' };

test('v199 auto with nobody else folding keeps both folders', () => {
  const decided = decideOwnership({ mode: OWNERSHIP_MODE.AUTO, peers: OWNER });
  assert.equal(decided.smartPrune, 'on');
  assert.equal(decided.liveCompact, 'on');
  assert.equal(decided.handoff, 'on');
  assert.equal(decided.reason, 'owner');
});

test('v199 auto yields BOTH folds to a foreign folder but keeps the handoff', () => {
  const decided = decideOwnership({ mode: OWNERSHIP_MODE.AUTO, peers: FOLD_PEER });
  assert.equal(decided.smartPrune, 'off');
  assert.equal(decided.liveCompact, 'off');
  assert.equal(decided.handoff, 'on', 'the handoff is the half this plugin keeps');
  assert.equal(decided.reason, 'peer:context-fold');
});

test('v199 an unreadable loader keeps folding but says so (no silent yield)', () => {
  const decided = decideOwnership({ mode: OWNERSHIP_MODE.AUTO, peers: { probed: false } });
  assert.equal(decided.smartPrune, 'on', 'yield only on DETECTION: a blind probe must not disable the feature');
  assert.equal(decided.liveCompact, 'on');
  assert.equal(decided.handoff, 'on');
  assert.equal(decided.reason, 'probe-unavailable');
});

test('v199 host compaction and the host pruner are distinguished', () => {
  const compaction = decideOwnership({ mode: 'auto', peers: { ...OWNER, hostCompaction: 'enabled' } });
  assert.equal(compaction.smartPrune, 'off');
  assert.equal(compaction.liveCompact, 'off');
  assert.equal(compaction.reason, 'host-compaction');

  const pruner = decideOwnership({ mode: 'auto', peers: { ...OWNER, hostPruner: true } });
  assert.equal(pruner.smartPrune, 'on', 'the host pruner does not fold turns, so our turn folder may stay');
  assert.equal(pruner.liveCompact, 'off', 'but it DOES rewrite oversized tool results: two writers, one surface');
  assert.equal(pruner.reason, 'host-pruner');
});

test("v199 'lone' folds regardless and reports the conflict", () => {
  const decided = decideOwnership({ mode: OWNERSHIP_MODE.LONE, peers: FOLD_PEER });
  assert.equal(decided.smartPrune, 'on');
  assert.equal(decided.liveCompact, 'on');
  assert.equal(decided.handoff, 'on');
  assert.equal(decided.conflict, true);
});

test("v199 'shared' observes only", () => {
  const decided = decideOwnership({ mode: OWNERSHIP_MODE.SHARED, peers: OWNER });
  assert.equal(decided.smartPrune, 'off');
  assert.equal(decided.liveCompact, 'off');
  assert.equal(decided.handoff, 'off');
  assert.equal(decided.reason, 'shared');
});

test('v199 an unknown mode falls back to auto instead of disabling everything', () => {
  assert.equal(decideOwnership({ mode: 'nonsense', peers: OWNER }).reason, 'owner');
});

// ---------------------------------------------------------------------------
// 2. the loader probe
// ---------------------------------------------------------------------------

function rowOf({ id, name, disabled = false, config = {} }) {
  return { options: { id, name, disabled, config } };
}

test('v199 the probe reads a foreign folder, a disabled one, and option-level off', () => {
  const ctx = fakeCtx();
  ctx.services.set('configEditor', {
    entries: () => [rowOf({ id: 'context-fold', name: 'dsh-context-fold', config: { pruner: { enabled: true } } })],
  });
  const enabled = probeContextPeers({ ctx: ctx.ctx });
  assert.equal(enabled.probed, true);
  assert.equal(enabled.foreignFolders.length, 1);
  assert.equal(enabled.foreignFolders[0].foldEnabled, true);

  const offCtx = fakeCtx();
  offCtx.services.set('configEditor', {
    entries: () => [rowOf({ id: 'context-fold', name: 'dsh-context-fold', config: { mode: 'off' } })],
  });
  assert.equal(probeContextPeers({ ctx: offCtx.ctx }).foreignFolders[0].foldEnabled, false, 'mode:off folds nothing');
});

test('v199 a disabled foreign row or a disabled pruner does not count as a folder', () => {
  const ctx = fakeCtx();
  ctx.services.set('configEditor', {
    entries: () => [rowOf({ id: 'context-fold', name: 'dsh-context-fold', disabled: true })],
  });
  const peers = probeContextPeers({ ctx: ctx.ctx });
  assert.equal(peers.foreignFolders.length, 1);
  assert.equal(peers.foreignFolders[0].foldEnabled, false, 'a disabled row is not folding anything');
  assert.equal(decideOwnership({ mode: 'auto', peers }).smartPrune, 'on');
});

test('v199 the probe reports host services and compaction state, and never throws', () => {
  const bare = fakeCtx();
  assert.deepEqual(probeContextPeers({ ctx: bare.ctx }).probed, false, 'no configEditor means not probed');

  const withPruner = fakeCtx();
  withPruner.services.set('toolResultPruner', { pruneSession() {} });
  assert.equal(probeContextPeers({ ctx: withPruner.ctx }).hostPruner, true);

  const withCompaction = fakeCtx();
  withCompaction.services.set('configEditor', { entries: () => [] });
  withCompaction.services.set('compaction', {});
  assert.equal(probeContextPeers({ ctx: withCompaction.ctx }).hostCompaction, 'enabled');

  // A throwing loader is "unknown", never a crash.
  const broken = fakeCtx();
  broken.services.set('configEditor', {
    entries() {
      throw new Error('boom');
    },
  });
  assert.equal(probeContextPeers({ ctx: broken.ctx }).probed, false);

  const noCtx = probeContextPeers({ ctx: null });
  assert.equal(noCtx.probed, false);
  assert.equal(noCtx.hostPruner, false);
});

// ---------------------------------------------------------------------------
// 3. the plugin actually behaves this way
// ---------------------------------------------------------------------------

function pressureHost(tokens) {
  const host = fakeCtx();
  host.services.set('llm', {
    async resolveModelInfo() {
      return { context: { contextWindow: WINDOW }, defaultMaxTokens: 32_000 };
    },
  });
  host.services.set('tokenMeter', {
    contextPressure() {
      return { pressureTokens: tokens, projectedTokens: tokens, contextWindow: WINDOW };
    },
  });
  return host;
}

const REQUEST = {
  agent: { session: { id: 'session-v199', surface: { nodes: [] } } },
  config: { provider: 'p', model: 'm', maxTokens: 32_000 },
};

async function withRuntime({ tokens, rows = null, ownership = null }, body) {
  const dir = tempDir('v199');
  const host = pressureHost(tokens);
  if (rows) host.services.set('configEditor', { entries: () => rows });
  try {
    await apply(host.ctx, {
      dataDir: dir,
      maintenanceCron: '0 */6 * * *',
      autoMaintainOnBoot: false,
      context: {
        nativeTokenLimit: WINDOW,
        autoRolloverThreshold: 0.6,
        // A batch: the fold=on/off state line is opt-in now.
        statePointer: { enabled: true },
        ...(ownership ? { ownership } : {}),
      },
    });
    const runtime = getRuntime(host.ctx);
    await runtime.ready;
    return await body({ runtime, host });
  } finally {
    host.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('v199 a yield means ZERO folder calls, and the one-shot allowance is not spent', async () => {
  const rows = [rowOf({ id: 'context-fold', name: 'dsh-context-fold', config: { pruner: { enabled: true } } })];
  await withRuntime({ tokens: 700_000, rows }, async ({ runtime }) => {
    const ownership = runtime.ownershipOf();
    assert.equal(ownership.reason, 'peer:context-fold');

    await runtime.guardRequest(REQUEST);
    assert.equal(runtime.lastSmartPrune, undefined, 'yielding is not calling the folder at all');
    assert.equal(runtime.lastLiveCompact, undefined);
    assert.equal(runtime.onceFoldedSessions?.size ?? 0, 0, 'the single chance to shrink must survive a yield');
  });
});

test('v199 the same pressure folds once the peer is gone (re-probe)', async () => {
  const rows = [rowOf({ id: 'context-fold', name: 'dsh-context-fold', config: { pruner: { enabled: true } } })];
  await withRuntime({ tokens: 700_000, rows }, async ({ runtime }) => {
    await runtime.guardRequest(REQUEST);
    assert.equal(runtime.lastSmartPrune, undefined);

    // The operator disabled the peer row; the next probe must notice.
    rows[0] = rowOf({ id: 'context-fold', name: 'dsh-context-fold', disabled: true });
    runtime.refreshOwnership();
    assert.equal(runtime.ownershipOf().smartPrune, 'on');

    await runtime.guardRequest(REQUEST);
    assert.ok(runtime.lastSmartPrune, 'folding resumes as soon as nobody else owns it');
  });
});

test("v199 ownership:'lone' folds despite the peer and reports the conflict", async () => {
  const rows = [rowOf({ id: 'context-fold', name: 'dsh-context-fold' })];
  await withRuntime({ tokens: 700_000, rows, ownership: 'lone' }, async ({ runtime }) => {
    const ownership = runtime.ownershipOf();
    assert.equal(ownership.mode, 'lone');
    assert.equal(ownership.conflict, true);
    await runtime.guardRequest(REQUEST);
    assert.ok(runtime.lastSmartPrune, 'lone mode is the explicit escape hatch');
  });
});

test('v199 yielding folding never yields the handoff (86% still hands over)', async () => {
  const rows = [rowOf({ id: 'context-fold', name: 'dsh-context-fold' })];
  await withRuntime({ tokens: 860_000, rows }, async ({ runtime }) => {
    await runtime.guardRequest(REQUEST);
    assert.equal(runtime.lastSmartPrune, undefined, 'no folding at the hard stop anyway');
    assert.ok(runtime.lastForcedHandoff, 'the handoff must still fire while folding is yielded');
    assert.equal(runtime.lastForcedHandoff.reason, 'hard-stop');
  });
});

test('v199 an unreadable loader still folds (blind probe is reported, not obeyed)', async () => {
  await withRuntime({ tokens: 700_000 }, async ({ runtime }) => {
    const ownership = runtime.ownershipOf();
    assert.equal(ownership.reason, 'probe-unavailable');
    assert.equal(ownership.smartPrune, 'on');
    await runtime.guardRequest(REQUEST);
    assert.ok(runtime.lastSmartPrune, 'a host without configEditor keeps the old behaviour');
    assert.match(runtime.statePointerText(), /fold=on/);
  });
});

test('v199 the status panel and the prompt state line expose the decision', async () => {
  const rows = [rowOf({ id: 'context-fold', name: 'dsh-context-fold' })];
  await withRuntime({ tokens: 700_000, rows }, async ({ runtime }) => {
    const panel = await runtime.status();
    assert.equal(panel.ownership.smartPrune, 'off');
    assert.equal(panel.ownership.reason, 'peer:context-fold');
    assert.match(runtime.statePointerText(), /fold=off\(peer:context-fold\)/);
  });
});
