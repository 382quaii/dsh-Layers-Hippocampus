/**
 * v1.10.11 — 折叠所有权必须建立在**证据**上，而不是"清单里有一行"。
 *
 * 现场（2026-12-02 22:5x）：本会话说 `fold=off(peer:context-fold)`，而 loader 里那一行是
 *
 *     { id: 'include:context-fold', name: 'dsh-context-fold', status: 'absent' }
 *
 * `absent` = 包没装上/没加载。`probeContextPeers()` 只看"这行存不存在、disabled 吗、
 * mode 是不是 off"，于是把**一个不存在的折叠者**当成了在折的那一个：海马体永久让位，
 * 本机既没有折叠也没有锚点（anchor 是 service-unavailable），只剩 60% 交接。
 *
 * 新契约：一行只有在**确定活着**的时候才算折叠者。absent / unsupported / missing 都不算。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { probeContextPeers } from '../src/context/peerProbe.js';
import { decideOwnership } from '../src/context/ownership.js';
import { fakeCtx } from './helpers.js';

function row(options) {
  return { options };
}

function probeWith(entries) {
  const ctx = fakeCtx();
  ctx.services.set('configEditor', { entries: () => entries });
  return probeContextPeers({ ctx: ctx.ctx });
}

/* ------------------------------------------------------------------ P1 */

test('P1 an ABSENT peer row is not a folder, so the plugin keeps folding', () => {
  const peers = probeWith([
    row({ id: 'include:context-fold', name: 'dsh-context-fold', status: 'absent', config: {} }),
  ]);
  assert.equal(peers.foreignFolders.length, 1, 'the row is still reported for diagnosis');
  assert.equal(peers.foreignFolders[0].foldEnabled, false, 'but it is not folding anything');
  const decided = decideOwnership({ mode: 'auto', peers });
  assert.equal(decided.smartPrune, 'on', 'a ghost peer must not win the ownership race');
  assert.equal(decided.reason, 'owner');
});

test('P2 unsupported and missing statuses are equally unproven', () => {
  for (const status of ['unsupported', 'missing']) {
    const peers = probeWith([row({ id: 'context-fold', name: 'dsh-context-fold', status, config: {} })]);
    assert.equal(peers.foreignFolders[0].foldEnabled, false, `status ${status} is not evidence of folding`);
    assert.equal(decideOwnership({ mode: 'auto', peers }).smartPrune, 'on');
  }
});

test('P3 a LIVE peer row is still respected (the original behaviour survives)', () => {
  const peers = probeWith([
    row({ id: 'context-fold', name: 'dsh-context-fold', status: 'schema', config: { pruner: { enabled: true } } }),
  ]);
  assert.equal(peers.foreignFolders[0].foldEnabled, true);
  const decided = decideOwnership({ mode: 'auto', peers });
  assert.equal(decided.smartPrune, 'off');
  assert.equal(decided.reason, 'peer:context-fold');
});

test('P4 a row with no status at all stays live (older hosts do not report one)', () => {
  const peers = probeWith([row({ id: 'context-fold', name: 'dsh-context-fold', config: {} })]);
  assert.equal(peers.foreignFolders[0].foldEnabled, true, 'absence of evidence is not evidence of absence here');
});
