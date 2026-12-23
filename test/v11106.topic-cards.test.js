/** v1.18.10 — topic cards (段记索引卡): cheap time-gap grouped index, no model call. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { buildTopicCards } from '../src/topicCards.js';

const H = 3600 * 1000;
const t0 = new Date('2026-12-23T10:00:00+08:00').getTime();
const ep = (id, minutes, content, tags = []) => ({ event_id: id, event_time: t0 + minutes * 60 * 1000, content, tags });

test('v11106 time-gap grouping: bursts become cards with counts, top tags (internal tags excluded), clue and eventIds', () => {
  const episodes = [
    ep('e1', 0, '修复海马体面板渲染错误', [{ tag: 'project:dsh-memory' }, { tag: 'bug:ui' }]),
    ep('e2', 5, '海马体面板 UI 修复验证', [{ tag: 'project:dsh-memory' }, { tag: 'bug:ui' }, { tag: 'status:resolved' }]),
    ep('e3', 10, '海马体面板测试通过', [{ tag: 'project:dsh-memory' }]),
    ep('e4', 120, '讨论召回排序权重', [{ tag: 'recall' }]),
    ep('e5', 125, '继续召回排序讨论', [{ tag: 'recall' }, { tag: 'lesson:old' }]),
    ep('e_single', 400, '孤立的一条', [{ tag: 'orphan' }]),
  ];
  const report = buildTopicCards(episodes, { gapMinutes: 45, minEpisodes: 2 });
  assert.equal(report.totalCards, 2);
  assert.equal(report.cards.length, 2);
  const first = report.cards[0];
  assert.equal(first.count, 3);
  assert.equal(first.startAt, t0);
  assert.equal(first.endAt, t0 + 10 * 60 * 1000);
  assert.deepEqual(first.topTags[0], { tag: 'project:dsh-memory', count: 3 });
  assert.equal(first.eventIds.join(','), 'e1,e2,e3');
  assert.ok(first.topTags.every((t) => !t.tag.startsWith('status:')));
  assert.ok(first.title.includes('project:dsh-memory'));
  const second = report.cards[1];
  assert.equal(second.count, 2);
  assert.equal(second.eventIds.join(','), 'e4,e5');
  assert.equal(second.topTags.every((t) => t.tag !== 'lesson:old'), true, 'lesson tags are not topic tags');
});

test('v11106 maxCards keeps the newest cards; empty input is safe', () => {
  const eps = [];
  for (let g = 0; g < 5; g += 1) for (let k = 0; k < 2; k += 1) eps.push(ep(`e${g}_${k}`, g * 200 + k, `第${g}组的对话内容`, [{ tag: `topic:${g}` }]));
  const report = buildTopicCards(eps, { maxCards: 2 });
  assert.equal(report.totalCards, 5);
  assert.equal(report.cards.length, 2);
  assert.equal(report.cards[1].startAt > report.cards[0].startAt, true);
  assert.equal(buildTopicCards([]).cards.length, 0);
});

test('v11106 plugin exposes memory_admin action=topics wired to buildTopicCards', () => {
  const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(plugin, /import \{ buildTopicCards \} from '\.\/src\/topicCards\.js';/);
  assert.match(plugin, /action === 'topics'/);
  assert.match(plugin, /buildTopicCards\(allEpisodes, \{ maxCards: 30 \}\)/);
  assert.match(plugin, /'conflicts', 'topics'[^\]]*\]/);
});
