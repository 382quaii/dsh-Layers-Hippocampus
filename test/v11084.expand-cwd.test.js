/** v1.17.4 — memory_expand file: anchors resolve against the session's cwd (header cwd), not process.cwd(). */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import { readSessionCwd } from '../src/sessionIngest.js';

const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');

test('v11084 readSessionCwd returns the session header cwd and null when unknown', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hippo-cwd-'));
  const dir = path.join(root, '--D-Demo-project--', 'session-abc123');
  fs.mkdirSync(dir, { recursive: true });
  const lines = [
    JSON.stringify({ type: 'session', version: 4, id: 'session-abc123', cwd: 'D:\\Demo\\project' }),
    JSON.stringify({ type: 'user/message', seq: 1, data: { content: [{ type: 'text', text: 'hi' }] } }),
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(lines, 'utf8')));
  assert.equal(readSessionCwd('abc123', { sessionsRoot: root }), 'D:\\Demo\\project');
  assert.equal(readSessionCwd('session-abc123', { sessionsRoot: root }), 'D:\\Demo\\project');
  assert.equal(readSessionCwd('missing', { sessionsRoot: root }), null);
  assert.equal(readSessionCwd('', { sessionsRoot: root }), null);
  fs.rmSync(root, { recursive: true, force: true });
});

test('v11084 memory_expand file: branch resolves relative to the session cwd', () => {
  assert.ok(plugin.includes("import { readSessionCwd } from './src/sessionIngest.js';"));
  assert.ok(plugin.includes('const sessionCwd = sid ? readSessionCwd(sid) : null;'));
  assert.ok(plugin.includes("if (sessionCwd) { base = sessionCwd; baseSource = 'session-cwd'; }"));
  assert.ok(plugin.includes('const full = pathmod.isAbsolute(rel) ? rel : pathmod.resolve(base, rel);'));
  assert.ok(plugin.includes('cwd: base, cwdSource: baseSource'));
});
