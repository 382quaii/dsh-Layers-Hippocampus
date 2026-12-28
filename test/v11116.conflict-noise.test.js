/** v1.19.2 — cut high-similarity noise: skip L2 经验·tag summaries; keep number-only pairs as weak. */

import assert from 'node:assert/strict';
import test from 'node:test';

import { scanGlobalConflicts } from '../src/conflictScan.js';

const ep = (event_id, content, tags = []) => ({ event_id, content, tags, event_time: 1000 });

test('v11116 L2 "经验·<tag>" merged summaries restating the same body are not conflict candidates', () => {
  const body = '2026-11-29 修复三个会话无法对话实录：症状是 session 5d0d9b75 出现 transport failure，补丁 rev2 已生效';
  const a = ep('ev_a', `经验·bug:context-overflow(3 条 / 2026-11-29~2026-11-29):${body}`);
  const b = ep('ev_b', `经验·profile:desktop(3 条 / 2026-11-29~2026-11-29):${body}`);
  const r = scanGlobalConflicts([a, b], { limit: 40 });
  assert.equal(r.candidates.length, 0);
});

test('v11116 number-mismatch-only pairs are weak; negation pairs are strong', () => {
  const weak = scanGlobalConflicts([
    ep('ev_1', '默认端口是 8080，监听在本地服务上，启动命令不变'),
    ep('ev_2', '默认端口是 9090，监听在本地服务上，启动命令不变'),
  ], { limit: 40 });
  assert.equal(weak.candidates.length, 1);
  assert.deepEqual(weak.candidates[0].reasons, ['number-mismatch']);
  assert.equal(weak.candidates[0].strength, 'weak');

  const strong = scanGlobalConflicts([
    ep('ev_3', '必须启用 WAL 模式，否则写入会丢失数据'),
    ep('ev_4', '不能启用 WAL 模式，否则写入会丢失数据'),
  ], { limit: 40 });
  assert.equal(strong.candidates.length, 1);
  assert.ok(strong.candidates[0].reasons.includes('negation'));
  assert.equal(strong.candidates[0].strength, 'strong');
});
