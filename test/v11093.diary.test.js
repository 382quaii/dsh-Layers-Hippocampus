/** v1.17.12 (P0-5) — Dream diary / monthly memo reader is opt-in (zero schema tokens when off). */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { readDiary } from '../src/diaryRead.js';
import { EDITABLE_CONFIG_KEYS } from '../src/webRoutes.js';

const view = {
  diary: {
    blocks: [
      { day: '2026-12-18', eventCount: 3, tags: ['a'], cover: [{ eventId: 'ev_1', snippet: '昨天做了 A' }] },
      { day: '2026-12-19', eventCount: 5, tags: ['b'], cover: [{ eventId: 'ev_2', snippet: '今天修了折叠' }, { eventId: 'ev_3', snippet: '第二段' }] },
    ],
  },
  events: [
    { eventId: 'ev_m', content: '月度记忆 2026-11：…', tags: ['status:monthly', 'month:2026-11'] },
  ],
};
const memory = { indexManager: { snapshot: () => view } };

test('v11093 diary list/day/month read the Dream artifacts read-only', () => {
  const list = readDiary(memory, { action: 'list' });
  assert.equal(list.ok, true);
  assert.deepEqual(list.days.map((d) => d.day), ['2026-12-18', '2026-12-19']);
  assert.deepEqual(list.months, ['2026-11', '2026-12']);
  assert.deepEqual(list.memoMonths, ['2026-11']);

  const latest = readDiary(memory, { action: 'day' });
  assert.equal(latest.found, true);
  assert.equal(latest.day, '2026-12-19');
  assert.equal(latest.highlights[0].eventId, 'ev_2');
  assert.match(latest.highlights[0].snippet, /折叠/);
  assert.ok(latest.highlights.length <= 5);

  const day = readDiary(memory, { action: 'day', day: '2026-12-18' });
  assert.equal(day.eventCount, 3);
  assert.equal(day.highlights[0].snippet, '昨天做了 A');

  const month = readDiary(memory, { action: 'month' });
  assert.equal(month.found, true);
  assert.equal(month.month, '2026-11');
  assert.equal(month.eventId, 'ev_m');
  assert.match(month.content, /月度记忆/);

  assert.equal(readDiary(memory, { action: 'day', day: '1999-01-01' }).found, false);
  assert.equal(readDiary(memory, { action: 'month', month: '1999-01' }).found, false);
  assert.equal(readDiary(memory, { action: 'nope' }).ok, false);
  assert.equal(readDiary(null, {}).ok, false);
});

test('v11093 diaryTool is a boolean config flag, default OFF, and the tool is only registered when ON', () => {
  const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  const config = fs.readFileSync(new URL('../src/config.js', import.meta.url), 'utf8');
  const client = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');
  assert.match(config, /diaryTool: false,/);
  assert.ok(EDITABLE_CONFIG_KEYS.includes('diaryTool'));
  assert.match(plugin, /if \(config\.diaryTool === true\) \{/);
  assert.match(plugin, /readDiary\(runtime\.memory, args\)/);
  assert.match(client, /diaryTool: Boolean\(source\.diaryTool\)/);
  assert.match(client, /日记 \/ 月记工具（diaryTool）/);
  // default-off means no `_diary` schema is registered unless the flag is explicitly true.
  assert.ok(plugin.indexOf("if (config.diaryTool === true)") < plugin.indexOf("${config.toolPrefix}_diary"));
});
