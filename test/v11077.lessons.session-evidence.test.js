/** v1.14.2 — 证据带上来源会话：跨会话 ≠ 跨天；工具 wrapper 写入 sourceSession。 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { buildLessonLedger } from '../src/lessons.js';

const root = (id, day, session, extra = {}) => ({
  event_id: id,
  type: 'episode',
  content: '不要自己编 OTP',
  event_time: Date.parse(`${day}T08:00:00Z`),
  tags: [{ tag: 'lesson:npm-publish' }],
  meta: session ? { sourceSession: session } : {},
  ...extra,
});

test('v11077 evidence sessions are counted distinctly from days', () => {
  const ledger = buildLessonLedger([
    root('e1', '2026-11-22', 'session-aaa'),
    root('e2', '2026-11-22', 'session-bbb'),
    root('e3', '2026-11-29', 'session-aaa'),
  ]);
  const npm = ledger.rules.find((rule) => rule.tag === 'lesson:npm-publish');
  assert.equal(npm.evidenceCount, 3);
  assert.equal(npm.evidenceDays, 2);
  assert.equal(npm.evidenceSessions, 2, 'same session on two days is one session');

  const legacy = buildLessonLedger([root('l1', '2026-11-22', null), root('l2', '2026-11-29', null)]);
  assert.equal(legacy.rules.find((rule) => rule.tag === 'lesson:npm-publish').evidenceSessions, 0, 'old records have no provenance');
});

test('v11077 the tool wrapper passes the calling session into memory_remember meta', () => {
  const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(plugin, /context\?\.sessionId \?\? context\?\.session\?\.id/);
  assert.match(plugin, /__sourceSession: sourceSession/);
  assert.match(plugin, /sourceSession \? \{ \.\.\.\(baseMeta \?\? \{\}\), sourceSession \}/);
});
