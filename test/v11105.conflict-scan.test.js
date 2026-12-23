/** v1.18.8 — all-library conflict candidate scan (local heuristic, candidates only). */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { scanGlobalConflicts, readEpisodesFromLog, conflictTerms } from '../src/conflictScan.js';

const ep = (id, content) => ({ event_id: id, content, event_time: 1 });

test('v11105 finds negation and number conflicts among similar episodes and ignores unrelated claims', () => {
  const episodes = [
    ep('ev_a', 'npm 发布必须使用浏览器安全密钥认证'),
    ep('ev_b', 'npm 发布不能使用浏览器安全密钥认证'),
    ep('ev_c', '本地默认端口是 8080 供调试使用'),
    ep('ev_d', '本地默认端口是 9090 供调试使用'),
    ep('ev_e', '今天中午吃了西红柿炒鸡蛋和米饭'),
    ep('ev_f', '今年冬天的第一场雪来了'),
  ];
  const report = scanGlobalConflicts(episodes);
  assert.equal(report.scanned >= 4, true);
  const ab = report.candidates.find((c) => [c.a.eventId, c.b.eventId].sort().join() === 'ev_a,ev_b');
  assert.ok(ab, 'negation pair is a candidate');
  assert.ok(ab.reasons.includes('negation'));
  const cd = report.candidates.find((c) => [c.a.eventId, c.b.eventId].sort().join() === 'ev_c,ev_d');
  assert.ok(cd, 'number pair is a candidate');
  assert.ok(cd.reasons.includes('number-mismatch'));
  assert.equal(report.candidates.some((c) => c.a.eventId.includes('ev_e') || c.b.eventId.includes('ev_e')), false);
  assert.equal(report.candidates.length <= 20, true);
});

test('v11105 conflict scan never mutates/auto-flags: same text without a signal is not a candidate; terms include CJK bigrams', () => {
  const t = conflictTerms('中文测试 abc');
  assert.ok(t.has('中文') && t.has('文测') && t.has('测试') && t.has('abc'));
  const report = scanGlobalConflicts([
    ep('ev_1', '这里是一条完全重复没有冲突的完全相同内容的声明'),
    ep('ev_2', '这里是一条完全重复没有冲突的完全相同内容的声明'),
  ]);
  assert.equal(report.candidates.length, 0, 'no contradiction signal → not reported');
  assert.equal('trust' in report, false);
});

test('v11105 readEpisodesFromLog descends into gen-NNNNNN dirs, dedupes by event_id, and scan skips fold placeholders / handoff summaries', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cscan2-'));
  try {
    const gen = path.join(dir, 'gen-000002');
    fs.mkdirSync(gen);
    const lines = [
      JSON.stringify({ type: 'episode', event_id: 'ev_a', content: 'npm 发布必须使用浏览器安全密钥认证', event_time: 1 }),
      JSON.stringify({ type: 'episode', event_id: 'ev_b', content: 'npm 发布不能使用浏览器安全密钥认证', event_time: 2 }),
      // duplicate id in another generation should not double-count
      JSON.stringify({ type: 'episode', event_id: 'ev_a', content: 'npm 发布必须使用浏览器安全密钥认证', event_time: 1 }),
    ];
    fs.writeFileSync(path.join(gen, 'seg-000001.jsonl'), lines.join('\n'), 'utf8');
    const eps = readEpisodesFromLog(dir);
    assert.equal(eps.length, 2);
    const report = scanGlobalConflicts(eps);
    assert.ok(report.candidates.some((c) => c.reasons.includes('negation')));

    const noisy = [
      { event_id: 'ev_1', content: '[System: 此段包含1 轮关于 [未标注] 的细节,已折叠。原文 ID: raw:turn_1]' },
      { event_id: 'ev_2', content: '[System: 此段包含1 轮关于 [未标注] 的细节,已折叠。原文 ID: raw:turn_2]' },
      { event_id: 'ev_h1', content: '交接摘要(2026-12-01,tokens≈657707/1048576,ratio=0.6272);要点:月度记忆' },
      { event_id: 'ev_h2', content: '交接摘要(2026-12-01,tokens≈687180/1048576,ratio=0.6553);要点:月度记忆' },
    ];
    const r2 = scanGlobalConflicts(noisy);
    assert.equal(r2.scanned, 0, 'fold placeholders and handoff summaries are not claims');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v11105 readEpisodesFromLog reads only episode records; plugin exposes memory_admin action=conflicts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cscan-'));
  try {
    const lines = [
      JSON.stringify({ type: 'episode', event_id: 'ev_x', content: '内容', event_time: 1 }),
      JSON.stringify({ type: 'working-memory', event_id: 'wm', content: 'x' }),
      'not json',
    ];
    fs.writeFileSync(path.join(dir, 'seg-000001.jsonl'), lines.join('\n'), 'utf8');
    const eps = readEpisodesFromLog(dir);
    assert.equal(eps.length, 1);
    assert.equal(eps[0].event_id, 'ev_x');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(plugin, /import \{ scanGlobalConflicts, readEpisodesFromLog \} from '\.\/src\/conflictScan\.js';/);
  assert.match(plugin, /action === 'conflicts'/);
  assert.match(plugin, /scanGlobalConflicts\(episodes, \{ limit: 20 \}\)/);
  assert.match(plugin, /'restore', 'conflicts'[^\]]*\]/);
});
