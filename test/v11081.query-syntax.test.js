/** v1.16.4 — optional recall query operators (tag:, -tag:, before:, after:, within:, pinned:, limit:, "phrase"). */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { parseRecallQuery } from '../src/querySyntax.js';

const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');

test('v11081 plain text is untouched (no syntax → usedSyntax false)', () => {
  const parsed = parseRecallQuery('发布 门禁 要加退避');
  assert.equal(parsed.text, '发布 门禁 要加退避');
  assert.deepEqual(parsed.tags, []);
  assert.deepEqual(parsed.excludeTags, []);
  assert.equal(parsed.before, null);
  assert.equal(parsed.after, null);
  assert.equal(parsed.pinned, null);
  assert.equal(parsed.usedSyntax, false);
});

test('v11081 full operator set parses (tags, exclude, dates, pinned, limit, quoted phrase)', () => {
  const now = new Date(2026, 11, 17, 12, 0, 0).getTime();
  const parsed = parseRecallQuery(
    'tag:lesson:npm-publish -tag:old before:2026-12-16 after:2026-12-01 "发布 门禁" pinned:true limit:3',
    now,
  );
  assert.equal(parsed.text, '发布 门禁');
  assert.deepEqual(parsed.tags, ['lesson:npm-publish']);
  assert.deepEqual(parsed.excludeTags, ['old']);
  assert.equal(parsed.pinned, true);
  assert.equal(parsed.limit, 3);
  assert.equal(parsed.before, new Date(2026, 11, 16, 23, 59, 59, 999).getTime());
  assert.equal(parsed.after, new Date(2026, 11, 1, 0, 0, 0, 0).getTime());
  assert.equal(parsed.usedSyntax, true);
});

test('v11081 relative durations and tag OR', () => {
  const now = 1_800_000_000_000;
  const parsed = parseRecallQuery('tag:lesson:a OR tag:lesson:b within:7d pinned:false', now);
  assert.deepEqual(parsed.tags, ['lesson:a', 'lesson:b']);
  assert.equal(parsed.after, now - 7 * 24 * 3600 * 1000);
  assert.equal(parsed.pinned, false);
  assert.equal(parsed.text, '');

  const before = parseRecallQuery('before:24h', now);
  assert.equal(before.before, now - 24 * 3600 * 1000);

  const bad = parseRecallQuery('before:not-a-date 关键词', now);
  assert.equal(bad.before, null);
  assert.equal(bad.ignoredOperators, 1);
  assert.equal(bad.text, '关键词');
});

test('v11081 plugin wires the parser into indexed recall (tags merged, hits filtered)', () => {
  assert.match(plugin, /import \{ parseRecallQuery \} from '\.\/src\/querySyntax\.js'/);
  assert.match(plugin, /const parsed = parseRecallQuery\(args\.text \?\? ''\)/);
  assert.match(plugin, /parsed\.usedSyntax \? parsed\.text : \(args\.text \?\? ''\)/);
  assert.match(plugin, /parsed\.excludeTags\.some/);
  assert.match(plugin, /parsed\.pinned \? hit\.pinned === true/);
  assert.match(plugin, /result\.parsedQuery = \{/);
  assert.ok(plugin.includes('Optional operators in text: tag:lesson:npm-publish'));
});
