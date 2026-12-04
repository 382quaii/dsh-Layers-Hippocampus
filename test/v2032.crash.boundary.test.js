/**
 * v1.10.14 —— 边界取证 + 旧标记归属，两件“插件不该把宿主带走”的事。
 *
 * 现场（2026-12-04）：一条会话在上下文 50–60% 时开始吞输入 —— `turn/start` 落盘、
 * `user/message` 没有、`turn/end` 也没有；把海马体插件关掉即消失。抛出点只可能在
 * prompt 组装 / 事件监听 / request 网关，而宿主日志我们看不到。
 *
 * 这一版不猜是哪一处：三个入口都加边界，异常写进 `<dataDir>/state/crash-log.jsonl`
 * 后继续；同时把“写给别的会话的旧交接标记”挡在 prompt 之外（`state/handoff.json`
 * 里那张 12-02 的标记属于 session-341231cd，却会被任何会话读到）。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { CRASH_LOG_NAME, appendCrashLog } from '../src/diagnostics.js';
import { markerBelongsToConversation } from '../src/handoff/markerScope.js';
import { tempDir } from './helpers.js';

/* --------------------------------------------------------------- 取证日志 */

test('P0 the crash log records where/code/message/stack, one JSON line per entry', () => {
  const dir = tempDir('crash-log');
  const error = Object.assign(new Error('Cannot read properties of undefined (reading \'kind\')'), {
    code: 'MEM_E_TEST',
  });
  const result = appendCrashLog(dir, 'systemPrompt/context:memory-state', error, { now: 1_796_400_000_000 });
  assert.equal(result.ok, true);
  const file = path.join(dir, 'state', CRASH_LOG_NAME);
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  const record = JSON.parse(lines[0]);
  assert.equal(record.where, 'systemPrompt/context:memory-state');
  assert.equal(record.code, 'MEM_E_TEST');
  assert.match(record.message, /reading 'kind'/);
  assert.match(record.stack, /Error/);
  assert.equal(record.at, 1_796_400_000_000);
  assert.equal('content' in record, false, 'never record memory content');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('P0 the crash log is bounded: an oversized file is rotated, not appended forever', () => {
  const dir = tempDir('crash-log-rotate');
  const result = appendCrashLog(dir, 'agent/request', new Error('first'), { maxBytes: 1 });
  assert.equal(result.ok, true);
  const file = path.join(dir, 'state', CRASH_LOG_NAME);
  appendCrashLog(dir, 'agent/request', new Error('second'), { maxBytes: 1 });
  assert.equal(fs.existsSync(`${file}.1`), true, 'the previous file is kept as .1');
  const current = fs.readFileSync(file, 'utf8');
  assert.match(current, /second/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('P0 writing the crash log never throws, even with an unusable data directory', () => {
  const dir = tempDir('crash-log-bad');
  const blocker = path.join(dir, 'blocker');
  fs.writeFileSync(blocker, 'not a directory');
  const result = appendCrashLog(blocker, 'session/event', new Error('boom'));
  assert.equal(result.ok, false, 'it reports failure instead of escaping');
  assert.equal(appendCrashLog('', 'session/event', new Error('boom')).ok, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

/* ----------------------------------------------------------- 标记归属 */

test('P0 a marker written for another conversation cannot speak in this one', () => {
  assert.equal(markerBelongsToConversation('session-a', 'session-b'), false);
  assert.equal(markerBelongsToConversation('session-a', 'session-a'), true);
});

test('P0 a marker without an owner stays allowed (unknown is not a conviction)', () => {
  assert.equal(markerBelongsToConversation(null, 'session-b'), true);
  assert.equal(markerBelongsToConversation('session-a', null), true);
  assert.equal(markerBelongsToConversation(undefined, undefined), true);
  assert.equal(markerBelongsToConversation('', ''), true);
});
