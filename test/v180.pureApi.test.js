/**
 * v1.8.0 — pure, path-addressed API contract.
 *
 * These tests lock the "dumb database" surface: one physical `dataDir`, ids
 * only, no business routing. They also carry the vocabulary lock, which keeps
 * business words (`Global` / `Project` / `Scope`) out of the plugin's own code
 * while leaving them available to comments and docs.
 */

import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { write_event, recall } from '../src/db/pureApi.js';
import { LogStore } from '../src/log/logStore.js';
import { tempDir, T0 } from './helpers.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('v180 pureApi: write_event rejects a non-absolute dataDir and empty content', async () => {
  const dir = tempDir();
  await assert.rejects(
    () => write_event('relative/dir', { content: 'x' }),
    (err) => err.code === 'MEM_E_INVALID_INPUT',
  );
  await assert.rejects(
    () => write_event(12345, { content: 'x' }),
    (err) => err.code === 'MEM_E_INVALID_INPUT',
  );
  await assert.rejects(
    () => write_event(dir, { content: '   ' }),
    (err) => err.code === 'MEM_E_INVALID_INPUT',
  );
  await assert.rejects(
    () => write_event(dir, {}),
    (err) => err.code === 'MEM_E_INVALID_INPUT',
  );
});

test('v180 pureApi: write_event then recall round-trips one event', async () => {
  const dir = tempDir();
  const written = await write_event(dir, {
    content: 'the mitochondria is the powerhouse of the cell',
    tags: ['biology', 'Cells'],
    salience: 0.75,
    eventTime: T0,
  });

  assert.equal(written.ok, true);
  assert.match(written.eventId, /^ev_[0-9a-f]{26}$/);
  assert.equal(written.dataDir, path.resolve(dir));
  assert.equal(written.eventTime, T0);

  const result = recall(dir, { tags: ['cells'] });
  assert.equal(result.ok, true);
  assert.equal(result.dataDir, path.resolve(dir));
  assert.equal(result.total, 1);
  assert.equal(result.scanned, 1);
  assert.equal(result.hits.length, 1);
  const [hit] = result.hits;
  assert.equal(hit.eventId, written.eventId);
  assert.equal(hit.content, 'the mitochondria is the powerhouse of the cell');
  assert.deepEqual(hit.tags, ['biology', 'cells']);
  assert.equal(hit.sessionId, null);
  assert.equal(hit.eventTime, T0);
  assert.ok(hit.score > 0);
});

test('v180 pureApi: recall on an empty or missing dataDir returns zero hits', () => {
  const dir = tempDir();
  const fresh = path.join(dir, 'never-created');
  for (const target of [dir, fresh]) {
    const result = recall(target);
    assert.deepEqual(result.hits, []);
    assert.equal(result.total, 0);
    assert.equal(result.scanned, 0);
  }
});

test('v180 pureApi: sessionId filter is strict and optional', async () => {
  const dir = tempDir();
  const a1 = await write_event(dir, { content: 'alpha from A', sessionId: 'A', eventTime: T0 });
  const a2 = await write_event(dir, { content: 'beta from A', sessionId: 'A', eventTime: T0 + 1 });
  const b1 = await write_event(dir, { content: 'alpha from B', sessionId: 'B', eventTime: T0 + 2 });

  const onlyA = recall(dir, {}, { sessionId: 'A' });
  assert.equal(onlyA.total, 2);
  assert.deepEqual(
    onlyA.hits.map((hit) => hit.eventId).sort(),
    [a1.eventId, a2.eventId].sort(),
  );
  assert.ok(onlyA.hits.every((hit) => hit.sessionId === 'A'));

  const onlyB = recall(dir, {}, { sessionId: 'B' });
  assert.equal(onlyB.total, 1);
  assert.equal(onlyB.hits[0].eventId, b1.eventId);
  assert.equal(onlyB.hits[0].sessionId, 'B');

  const everything = recall(dir, {});
  assert.equal(everything.total, 3);
  assert.equal(everything.hits.length, 3);

  const nullFilter = recall(dir, {}, { sessionId: null });
  assert.equal(nullFilter.total, 3);

  // Text and tag queries must never escape the session filter.
  const textScoped = recall(dir, { text: 'alpha' }, { sessionId: 'A' });
  assert.equal(textScoped.total, 1);
  assert.equal(textScoped.hits[0].eventId, a1.eventId);

  const tagScoped = recall(dir, { tags: ['alpha'] }, { sessionId: 'B' });
  assert.equal(tagScoped.total, 0);

  const unknown = recall(dir, {}, { sessionId: 'does-not-exist' });
  assert.equal(unknown.total, 0);
  assert.deepEqual(unknown.hits, []);
});

test('v180 pureApi: sessionId also survives inside meta for older readers', async () => {
  const dir = tempDir();
  const written = await write_event(dir, { content: 'meta session', sessionId: 'A', eventTime: T0 });
  const store = new LogStore({ root: path.join(dir, 'log') });
  try {
    const { records } = await store.snapshot();
    assert.equal(records.length, 1);
    const [record] = records;
    assert.equal(record.event_id, written.eventId);
    assert.equal(record.sessionId, 'A');
    assert.equal(record.meta.sessionId, 'A');
    assert.equal(record.kind, 'note');
  } finally {
    store.close();
  }
});

test('v180 pureApi: two dataDirs are fully isolated', async () => {
  const dir1 = tempDir();
  const dir2 = tempDir();
  await write_event(dir1, { content: 'only in dir one', tags: ['one'], sessionId: 'A', eventTime: T0 });
  const result = recall(dir2, { text: 'only in dir one' }, { sessionId: 'A' });
  assert.equal(result.total, 0);
  assert.deepEqual(result.hits, []);
  assert.equal(result.scanned, 0);
  // Nothing was created in the untouched directory either.
  assert.equal(fs.existsSync(path.join(dir2, 'log', 'CURRENT')), false);
});

test('v180 pureApi: recall honours topK, since, until and kinds', async () => {
  const dir = tempDir();
  for (let i = 0; i < 5; i += 1) {
    await write_event(dir, { content: `event ${i}`, eventTime: T0 + i * 1000 });
  }
  await write_event(dir, { content: 'a task', kind: 'task', eventTime: T0 + 5000 });

  const capped = recall(dir, { topK: 2 });
  assert.equal(capped.total, 6);
  assert.equal(capped.hits.length, 2);

  const windowed = recall(dir, {}, { since: T0 + 1000, until: T0 + 3000 });
  assert.equal(windowed.total, 3);
  assert.deepEqual(
    windowed.hits.map((hit) => hit.content).sort(),
    ['event 1', 'event 2', 'event 3'],
  );

  const kinds = recall(dir, {}, { kinds: ['task'] });
  assert.equal(kinds.total, 1);
  assert.equal(kinds.hits[0].content, 'a task');
});

test('v180 pureApi: identical content at the same instant gets distinct ids', async () => {
  const dir = tempDir();
  const first = await write_event(dir, { content: 'same text', eventTime: T0 });
  const second = await write_event(dir, { content: 'same text', eventTime: T0 });
  assert.notEqual(first.eventId, second.eventId);
  const result = recall(dir);
  assert.equal(result.total, 2);
  assert.equal(new Set(result.hits.map((hit) => hit.eventId)).size, 2);
});

test('v180 pureApi: text ranking puts the matching event first', async () => {
  const dir = tempDir();
  await write_event(dir, { content: 'unrelated note about weather', eventTime: T0 });
  const target = await write_event(dir, { content: 'deploying the hippocampus database', salience: 0.9, eventTime: T0 + 1 });
  await write_event(dir, { content: 'hippocampus notes, low salience', salience: 0.1, eventTime: T0 + 2 });
  const result = recall(dir, { text: 'hippocampus' });
  assert.equal(result.total, 2);
  assert.equal(result.hits[0].eventId, target.eventId);
  assert.ok(result.hits[0].score > result.hits[1].score);
});

/* ------------------------------------------------------------------ */
/* Vocabulary lock                                                     */
/* ------------------------------------------------------------------ */

/** Strip block comments, then per-line `//` comments outside string literals. */
function stripComments(source) {
  let out = '';
  let i = 0;
  const n = source.length;
  // Block comments first: they are the only construct that can span lines.
  let withoutBlocks = '';
  while (i < n) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i += 2;
      withoutBlocks += ' ';
      continue;
    }
    withoutBlocks += ch;
    i += 1;
  }
  // Line comments: track quotes so a `//` inside a literal is preserved.
  for (const line of withoutBlocks.split('\n')) {
    let quote = null;
    let escaped = false;
    let cut = -1;
    for (let k = 0; k < line.length; k += 1) {
      const ch = line[k];
      if (quote) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
        continue;
      }
      if (ch === '/' && line[k + 1] === '/') {
        cut = k;
        break;
      }
    }
    out += `${cut === -1 ? line : line.slice(0, cut)}\n`;
  }
  return out;
}

function walkSources(dir) {
  const out = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'test' || entry.name === 'docs' || entry.name === 'node_modules') continue;
      out.push(...walkSources(full));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      out.push(full);
    }
  }
  return out;
}

test('v180 vocabulary: plugin code carries no business words in executable source', () => {
  const roots = [path.join(REPO_ROOT, 'plugin.js'), path.join(REPO_ROOT, 'src'), path.join(REPO_ROOT, 'ui', 'client.js')];
  const files = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    if (fs.statSync(root).isDirectory()) files.push(...walkSources(root));
    else files.push(root);
  }
  assert.ok(files.length > 20, `expected to scan the plugin source, scanned ${files.length} files`);

  const forbidden = /\b(Global|Project|Scope)\b/g;
  const offenders = [];
  for (const file of files) {
    const code = stripComments(fs.readFileSync(file, 'utf8'));
    for (const match of code.matchAll(forbidden)) {
      const line = code.slice(0, match.index).split('\n').length;
      offenders.push(`${path.relative(REPO_ROOT, file)}:${line} ${match[0]}`);
    }
  }
  assert.deepEqual(offenders, [], `business vocabulary leaked into code: ${offenders.join(', ')}`);
});

test('v180 vocabulary: the pure modules are path-based only', () => {
  const raw = [
    fs.readFileSync(path.join(REPO_ROOT, 'src', 'db', 'pureApi.js'), 'utf8'),
    fs.readFileSync(path.join(REPO_ROOT, 'src', 'db', 'dropbox.js'), 'utf8'),
  ].join('\n');
  for (const forbidden of ['spaceId', 'targetSpaceId', 'spaces.run']) {
    assert.equal(raw.includes(forbidden), false, `pure layer must not reference ${forbidden}`);
  }
});
