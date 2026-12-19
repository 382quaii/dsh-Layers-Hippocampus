/** v1.17.10 (P0-3) — automatic session admission: bind + ingest tags on turn end. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import { createSessionAdmitter } from '../src/sessionAutoAdmit.js';

function makeFixture(root, id = 'abc12345', text = '自动入库的唯一关键词：折叠修复。') {
  const dir = path.join(root, '--workspace-x--', `session-${id}`);
  fs.mkdirSync(dir, { recursive: true });
  const events = [
    { type: 'session', version: 4, id, cwd: 'D:\\fixtures\\workspace-x' },
    { type: 'user/message', seq: 1, time: 1797678000000, data: { source: { kind: 'user' }, message: { role: 'user', content: [{ type: 'text', text }] } } },
    { type: 'assistant/message', seq: 2, time: 1797678001000, data: { message: { role: 'assistant', content: [{ type: 'text', text: '收到。' }] } } },
  ];
  const file = path.join(dir, 'session.v4.jsonl.zstd');
  fs.writeFileSync(file, zlib.zstdCompressSync(Buffer.from(events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8')));
  return file;
}

test('v11091 admit binds the session to its workspace and ingests tags only when changed', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hippo-autoadmit-'));
  try {
    const file = makeFixture(root);
    const calls = [];
    const binds = [];
    const admitter = createSessionAdmitter({
      memory: { ingestSession: async (input) => { calls.push(input); return { ok: true, file: input.sessionsRoot ? file : file, remembered: 2 }; } },
      orchestrator: { bindSession: (input) => binds.push(input) },
    });
    const first = await admitter.admit('abc12345', { sessionsRoot: root });
    assert.equal(first.ok, true);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { sessionId: 'abc12345', targets: ['tags'], sessionsRoot: root });
    assert.equal(binds.length, 1);
    assert.equal(binds[0].sessionId, 'abc12345');
    assert.equal(binds[0].workspacePath, 'D:\\fixtures\\workspace-x');

    // unchanged (same size & mtime) -> skipped, no second ingest.
    const second = await admitter.admit('abc12345', { sessionsRoot: root });
    assert.equal(second.skipped, 'unchanged');
    assert.equal(calls.length, 1);
    // bind is idempotent / attempts at most once per admit call; not a failure.
    // force always re-ingests.
    await admitter.admit('abc12345', { sessionsRoot: root, force: true });
    assert.equal(calls.length, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('v11091 admit never throws into the host: memory errors become a report, bind errors are isolated', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hippo-autoadmit-err-'));
  try {
    makeFixture(root);
    const admitter = createSessionAdmitter({
      memory: { ingestSession: async () => { throw new Error('boom'); } },
      orchestrator: { bindSession: () => { throw new Error('bind-boom'); } },
      logger: { warn: () => {} },
    });
    const out = await admitter.admit('abc12345', { sessionsRoot: root });
    assert.equal(out.ok, false);
    assert.equal(out.reason, 'error');
    assert.match(out.message, /boom/);
    // missing session id is a quiet no-op
    assert.equal((await admitter.admit('')).ok, false);
    assert.equal((await admitter.admit('', {})).reason, 'no-session');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('v11091 schedule debounces, runs after the delay, and dispose cancels pending timers', async () => {
  let n = 0;
  const admitter = createSessionAdmitter({
    memory: { ingestSession: async () => { n += 1; return { ok: true }; } },
    delayMs: 10,
  });
  assert.equal(admitter.schedule('s1'), true);
  assert.equal(admitter.schedule('s1'), false, 'debounced per session');
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(n, 1);
  assert.equal(admitter.pending(), 0);
  assert.equal(admitter.inflight(), 0);

  admitter.schedule('s2');
  admitter.dispose();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(n, 1, 'a disposed admitter does not run the pending timer');

  // empty ids are ignored
  assert.equal(admitter.schedule(''), false);
  admitter.dispose();
});
