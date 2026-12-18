/** v1.13.0 — 首次使用「收录本会话」：选择层，导入已有会话。 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import { collectSessionTurns, listSessions, loadSessionTurns } from '../src/sessionIngest.js';
import { makeMemory, T0 } from './helpers.js';

const EVENTS = [
  {
    type: 'user/message',
    seq: 1,
    time: T0,
    data: { source: { kind: 'user' }, message: { role: 'user', content: [{ type: 'text', text: '这是第一次收录的测试内容，讲的是缓存命中率。' }] } },
  },
  {
    type: 'assistant/message',
    seq: 2,
    time: T0 + 1000,
    data: { message: { role: 'assistant', content: [{ type: 'text', text: '收到，我把这段整理进记忆。' }] } },
  },
  {
    type: 'user/message',
    seq: 3,
    time: T0 + 2000,
    data: { source: { kind: 'catalog' }, message: { role: 'user', content: [{ type: 'text', text: '[skills] 这是注入目录，不该收录' }] } },
  },
];

test('v11075 collectSessionTurns keeps real prose and drops injected catalogs', () => {
  const turns = collectSessionTurns(EVENTS);
  assert.equal(turns.length, 2);
  assert.equal(turns[0].role, 'user');
  assert.ok(turns[0].text.includes('第一次收录'));
  assert.equal(turns[1].role, 'assistant');
  assert.ok(!turns.some((turn) => turn.text.includes('注入目录')));
});

test('v11075 loadSessionTurns reads a zstd session log', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hippo-sessions-'));
  try {
    const dir = path.join(root, 'workspace-x', 'session-abc123');
    fs.mkdirSync(dir, { recursive: true });
    const body = EVENTS.map((event) => JSON.stringify(event)).join('\n') + '\n';
    fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(body, 'utf8')));
    const loaded = loadSessionTurns('abc123', { sessionsRoot: root });
    assert.equal(loaded.reason, null);
    assert.equal(loaded.turns.length, 2);
    assert.equal(loadSessionTurns('missing', { sessionsRoot: root }).reason, 'session-not-found');
    // The storage dir is `session-<uuid>`; both forms must resolve.
    assert.equal(loadSessionTurns('session-abc123', { sessionsRoot: root }).turns.length, 2);
    const listed = listSessions({ sessionsRoot: root });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, 'abc123');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('v11075 ingestSession writes the chosen layers', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hippo-sessions-'));
  const { memory, cleanup } = await makeMemory();
  try {
    const dir = path.join(root, 'workspace-x', 'session-abc123');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'session.v4.jsonl.zstd'),
      zlib.zstdCompressSync(Buffer.from(EVENTS.map((event) => JSON.stringify(event)).join('\n') + '\n', 'utf8')),
    );
    const result = await memory.ingestSession({ sessionId: 'abc123', sessionsRoot: root, targets: ['tags', 'raw'] });
    assert.equal(result.ok, true);
    assert.equal(result.turns, 2);
    assert.equal(result.remembered, 2);
    assert.equal(result.rawWritten, 2);

    // v1.17.6: the same session recorded twice must not add anything.
    const again = await memory.ingestSession({ sessionId: 'abc123', sessionsRoot: root, targets: ['tags', 'raw'] });
    assert.equal(again.ok, true);
    assert.equal(again.remembered, 0, 'no duplicate episodes on a repeated 收录');
    assert.equal(again.skippedDuplicates, 2);
    assert.equal(again.rawWritten, 0, 'no duplicate raw turns on a repeated 收录');
    assert.equal(again.rawSkipped, 2);

    await memory.maintain({ reason: 'ingest-test' });
    const recall = await memory.recall({ text: '第一次收录的测试内容', topK: 3 });
    assert.ok(recall.hits.length >= 1, 'ingested episode is searchable');

    await assert.rejects(() => memory.ingestSession({ sessionId: 'abc123', sessionsRoot: root, targets: [] }), /targets/);
  } finally {
    cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('v11075 the panel exposes the ingest card and route', () => {
  const client = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');
  assert.match(client, /function SessionIngestCard\(/);
  assert.match(client, /API\.ingestSession/);
  assert.match(client, /API\.ingestSessions/);
  assert.match(client, /选择会话/);
  const route = fs.readFileSync(new URL('../src/webRoutes.js', import.meta.url), 'utf8');
  assert.match(route, /ingestSession: '\/api\/hippocampus\/ingest-session'/);
  assert.match(route, /runtime\.memory\.ingestSession\(/);
});
