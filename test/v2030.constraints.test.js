/**
 * v1.10.26 — 交接骨架的硬约束保留 + 认领 dsh-compaction-weave。
 *
 * K1  便携的确定性提取：禁令整句 / `--flag` / 路径 / 端口，逐字保留、不经过模型。
 * K2  约束行在骨架里排第二（紧跟抬头）：1200 字上限截断的是尾部，硬约束不许被截掉。
 * K3  peerProbe 必须把 `dsh-compaction-weave` 认成折叠者——它是专职压缩插件，
 *     两个折叠者同时动 surface 正是我们刚修过的那类事故。
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { composeHandoffSummary, extractConstraints } from '../src/context/constraints.js';
import { probeContextPeers } from '../src/context/peerProbe.js';
import { decideOwnership } from '../src/context/ownership.js';
import { fakeCtx } from './helpers.js';

/* ------------------------------------------------------------------ K1 */

test('K1 hard constraints are extracted verbatim (flags, ports, paths, prohibitions)', () => {
  const body = [
    '装插件：dsh plugin --profile web add dsh-compaction-weave@0.8.1',
    '调试端口在 127.0.0.1:54362，别记错。',
    '仓库在 D:\\86135\\Documents\\dsh\\workspace\\dsh-memory。',
    '禁止强推覆盖已发布的 tag。',
    'src/context/smartPrune.js 里的 replacementData 不能继承别人的 source。',
  ].join('\n');
  const found = extractConstraints(body);
  const joined = found.join('\n');
  assert.ok(found.length > 0 && found.length <= 6, 'bounded list');
  assert.match(joined, /--profile web/, 'flags are kept');
  assert.match(joined, /端口 54362/, 'ports are kept as a readable token');
  assert.match(joined, /dsh-memory/, 'absolute paths are kept');
  assert.match(joined, /禁止强推/, 'prohibitions are kept');
  assert.match(joined, /src\/context\/smartPrune\.js/, 'repo paths are kept');
  for (const item of found) assert.ok(item.length <= 120, 'each item is clamped');
});

test('K1b nothing invented: a body without constraints yields an empty list', () => {
  assert.deepEqual(extractConstraints('今天天气不错，聊了聊画画。'), []);
  assert.deepEqual(extractConstraints(''), []);
});

/* ------------------------------------------------------------------ K2 */

test('K2 the constraint line survives the 1200-char cap', () => {
  // Long enough that the 1200-char cap MUST bite, otherwise this proves nothing.
  const longPoints = Array.from({ length: 40 }, (_, index) => `${'很长的一段要点'.repeat(8)}${index}`).join('；');
  assert.ok(longPoints.length > 1200, 'the fixture really overflows the cap');
  const text = composeHandoffSummary({
    header: '交接摘要（2026-12-06，tokens≈700k/1049k）',
    constraints: ['禁止强推已发布的 tag', '端口 54362'],
    points: [longPoints],
    session: 'session-x',
  });
  assert.ok(text.length <= 1200);
  assert.match(text, /约束：禁止强推已发布的 tag；端口 54362/, 'constraints are not what gets truncated');
  assert.doesNotMatch(text, /会话：session-x/, 'the tail (session) is what gets cut instead');
});

/* ------------------------------------------------------------------ K2b */

test('K2b the real handoff skeleton carries the constraint line', async () => {
  const { makeMemory, T0 } = await import('./helpers.js');
  const { memory, cleanup } = await makeMemory();
  try {
    memory.context.blocks = [
      { text: '装插件：dsh plugin --profile web add dsh-compaction-weave@0.8.1，禁止强推已发布的 tag，端口 54362。', kind: 'recall' },
    ];
    const native = memory.context.nativeState({ usedTokens: 700_000, reservedTokens: 0 });
    const result = await memory._distillHandoffTail({ now: T0, native, usage: { sessionId: 's1' } });
    const records = (await memory.logStore.snapshot()).records;
    const event = records.find((entry) => entry.event_id === result.eventId);
    assert.ok(event, 'the summary event landed');
    // Stored content goes through NFKC canonicalisation, so the FULLWIDTH colon becomes
    // ASCII on the way to disk — assert both forms instead of one.
    assert.match(event.content, /约束[:：]/, 'the skeleton pins a constraint line');
    assert.match(event.content, /禁止强推/, 'and the prohibition survived verbatim');
    assert.match(event.content, /54362/, 'port too');
  } finally {
    cleanup();
  }
});

/* ------------------------------------------------------------------ K3 */

test('K3 dsh-compaction-weave is recognised as a folding peer', () => {
  for (const name of ['dsh-compaction-weave', 'compaction-weave']) {
    const ctx = fakeCtx();
    ctx.services.set('configEditor', {
      entries: () => [{ options: { id: 'include:compaction-weave', name, status: 'schema', config: {} } }],
    });
    const peers = probeContextPeers({ ctx: ctx.ctx });
    assert.equal(peers.foreignFolders.length, 1, `${name} is reported`);
    assert.equal(peers.foreignFolders[0].foldEnabled, true, `${name} folds`);
    const decided = decideOwnership({ mode: 'auto', peers });
    assert.equal(decided.smartPrune, 'off', 'hippocampus yields folding to it');
    assert.equal(decided.handoff, 'on', 'but keeps the handoff');
  }
});
