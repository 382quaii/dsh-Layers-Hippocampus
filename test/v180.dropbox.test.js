/**
 * v1.8.0 — dumb dropbox contract.
 *
 * A mailbox, nothing more: append, read verbatim, clear. No dedupe, no
 * summarisation, no archival — those belong to the orchestrator.
 */

import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

import { append_to_dropbox, clear_dropbox, dropboxPath, read_dropbox } from '../src/db/dropbox.js';
import { tempDir } from './helpers.js';

test('v180 dropbox: path is <dataDir>/state/dropbox.jsonl and needs an absolute dir', () => {
  const dir = tempDir();
  assert.equal(dropboxPath(dir), path.join(path.resolve(dir), 'state', 'dropbox.jsonl'));
  assert.throws(() => dropboxPath('relative/dir'), (err) => err.code === 'MEM_E_INVALID_INPUT');
  assert.throws(() => read_dropbox('relative/dir'), (err) => err.code === 'MEM_E_INVALID_INPUT');
  assert.throws(() => append_to_dropbox('relative/dir', {}), (err) => err.code === 'MEM_E_INVALID_INPUT');
  assert.throws(() => clear_dropbox('relative/dir'), (err) => err.code === 'MEM_E_INVALID_INPUT');
});

test('v180 dropbox: append two, read two in order, clear, read zero', () => {
  const dir = tempDir();
  const first = append_to_dropbox(dir, { topic: 'first', body: 'alpha' });
  const second = append_to_dropbox(dir, { topic: 'second', body: 'beta' });

  assert.equal(first.ok, true);
  assert.equal(first.path, dropboxPath(dir));
  assert.equal(first.count, 1);
  assert.match(first.id, /^dr_[0-9a-f]{24}$/);

  assert.equal(second.count, 2);
  assert.notEqual(first.id, second.id);

  const read = read_dropbox(dir);
  assert.equal(read.ok, true);
  assert.equal(read.items.length, 2);
  assert.deepEqual(
    read.items.map((item) => item.topic),
    ['first', 'second'],
  );
  assert.equal(read.items[0].body, 'alpha');
  assert.equal(read.items[0].id, first.id);
  assert.equal(read.items[1].id, second.id);
  assert.equal(typeof read.items[0].at, 'number');

  const cleared = clear_dropbox(dir);
  assert.equal(cleared.ok, true);
  assert.equal(cleared.cleared, 2);
  assert.equal(fs.statSync(dropboxPath(dir)).size, 0);
  assert.deepEqual(read_dropbox(dir).items, []);
  // Clearing twice is harmless.
  assert.equal(clear_dropbox(dir).cleared, 0);
});

test('v180 dropbox: content appended after a clear survives, nothing is retained', () => {
  const dir = tempDir();
  append_to_dropbox(dir, { body: 'consumed' });
  clear_dropbox(dir);
  append_to_dropbox(dir, { body: 'fresh' });
  const read = read_dropbox(dir);
  assert.equal(read.items.length, 1);
  assert.equal(read.items[0].body, 'fresh');
});

test('v180 dropbox: a missing file reads as an empty mailbox', () => {
  const dir = tempDir();
  const read = read_dropbox(dir);
  assert.equal(read.ok, true);
  assert.deepEqual(read.items, []);
  assert.equal(fs.existsSync(path.join(dir, 'state')), false);
});

test('v180 dropbox: corrupt and blank lines are skipped, valid ones survive', () => {
  const dir = tempDir();
  append_to_dropbox(dir, { body: 'kept-one' });
  fs.appendFileSync(dropboxPath(dir), '{not json at all\n\n');
  fs.appendFileSync(dropboxPath(dir), '[1,2,3]\n');
  append_to_dropbox(dir, { body: 'kept-two' });

  const read = read_dropbox(dir);
  assert.equal(read.items.length, 2);
  assert.deepEqual(
    read.items.map((item) => item.body),
    ['kept-one', 'kept-two'],
  );
});

test('v180 dropbox: a caller-supplied id wins and the payload survives verbatim', () => {
  const dir = tempDir();
  const { id } = append_to_dropbox(dir, { id: 'caller-id', nested: { a: 1 }, list: [1, 2] });
  assert.equal(id, 'caller-id');
  const [item] = read_dropbox(dir).items;
  assert.equal(item.id, 'caller-id');
  assert.deepEqual(item.nested, { a: 1 });
  assert.deepEqual(item.list, [1, 2]);
});

test('v180 dropbox: two dataDirs hold independent mailboxes', () => {
  const dir1 = tempDir();
  const dir2 = tempDir();
  append_to_dropbox(dir1, { body: 'one' });
  assert.deepEqual(read_dropbox(dir2).items, []);
  append_to_dropbox(dir2, { body: 'two' });
  assert.deepEqual(
    read_dropbox(dir1).items.map((item) => item.body),
    ['one'],
  );
  assert.deepEqual(
    read_dropbox(dir2).items.map((item) => item.body),
    ['two'],
  );
});
