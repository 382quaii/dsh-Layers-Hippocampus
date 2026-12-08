/**
 * P13.0 — 模糊召回基线（用真实 episode + 30 条构造查询）。
 *
 * 基线不是目标：它记录"当前实现到底有多差"，后续 M1/M2 的 n-gram/fallback 改动要把它压下去。
 * 数据来源：
 *   fixtures/real-episodes.json  120 条真实 episode（来自 live log，内容截断到 400 字）
 *   fixtures/fuzzy-eval.json     30 条查询：typo 10 / reorder 8 / mixed 6 / omission 6
 * 查询构造保证"不是原文子串"——否则严格 includes() 会直接命中，测不到模糊能力。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { T0, makeMemory } from './helpers.js';

const fixturesDir = new URL('./fixtures/', import.meta.url);
const episodes = JSON.parse(fs.readFileSync(new URL('real-episodes.json', fixturesDir), 'utf8'));
const queries = JSON.parse(fs.readFileSync(new URL('fuzzy-eval.json', fixturesDir), 'utf8'));

function idsOf(result) {
  return (result.hits || []).map((hit) => hit.eventId ?? hit.id ?? null).filter(Boolean);
}

test('P13.0 baseline: fixtures are complete and each query is NOT an exact substring', () => {
  assert.equal(episodes.length, 120);
  assert.equal(queries.length, 30);
  const counts = queries.reduce((acc, query) => {
    acc[query.category] = (acc[query.category] || 0) + 1;
    return acc;
  }, {});
  assert.deepEqual(counts, { typo: 10, reorder: 8, mixed: 6, omission: 6 });
  const byId = new Map(episodes.map((episode) => [episode.eventId, episode.content]));
  for (const query of queries) {
    const content = byId.get(query.expectedEventIds[0]);
    assert.ok(content, `expected episode exists for ${query.query}`);
    assert.equal(content.includes(query.query), false, `query must not be a substring: ${query.query}`);
  }
});

test('P13.0 baseline: strict substring recall still works; fuzzy recall is measured', async () => {
  const { memory, cleanup } = await makeMemory();
  try {
    // Fixture contents were truncated to 400 chars, so the stored event id is derived
    // from the truncated content: keep the original->stored mapping for scoring.
    const idMap = new Map();
    for (const episode of episodes) {
      const stored = await memory.remember({
        content: episode.content,
        tags: episode.tags.slice(0, 3),
        salience: 0.6,
        // One day/block: recall's candidate pool is block-coarse (top-N blocks), which is
        // a ranking concern, not a text-matching one. Same-block seeding isolates the
        // text-similarity baseline this test is about.
        eventTime: T0,
      });
      idMap.set(episode.eventId, stored.eventId);
    }
    const byId = new Map(episodes.map((episode) => [episode.eventId, episode.content]));

    // Sanity on a SMALL fixture: the token path must still work (digits are tokens).
    // A separate fixture avoids recall's salience-ordered scan cap (maxTopK) hiding the
    // probe in the 120-episode baseline store — that cap itself is recorded as a finding.
    const digitCount = new Map();
    for (const episode of episodes) {
      for (const digits of episode.content.match(/\d{6,}/g) ?? []) {
        digitCount.set(digits, (digitCount.get(digits) || 0) + 1);
      }
    }
    // Seed all probes first, then query them: recall reads an index snapshot, and the
    // incremental-after-write path is a different concern than this sanity check.
    const probeList = [];
    for (const episode of episodes) {
      if (probeList.length >= 10) break;
      const digits = (episode.content.match(/\d{6,}/g) ?? []).find((token) => digitCount.get(token) === 1);
      if (!digits) continue;
      probeList.push({ digits, episode });
    }
    let strictHit = 0;
    let probes = 0;
    const sanity = await makeMemory();
    try {
      const storedIds = [];
      for (const entry of probeList) {
        const stored = await sanity.memory.remember({
          content: entry.episode.content,
          tags: entry.episode.tags.slice(0, 3),
          salience: 0.6,
          eventTime: T0,
        });
        storedIds.push(stored.eventId);
      }
      for (let index = 0; index < probeList.length; index += 1) {
        probes += 1;
        const result = await sanity.memory.recall({ text: probeList[index].digits, topK: 5 });
        if (idsOf(result).includes(storedIds[index])) strictHit += 1;
      }
    } finally {
      sanity.cleanup();
    }
    assert.ok(probes >= 8, `found only ${probes} unique numeric probes`);
    assert.ok(strictHit >= probes - 1, `token path found ${strictHit}/${probes} unique digit tokens`);

    // Fuzzy baseline.
    let zero = 0;
    let at5 = 0;
    const perCategory = {};
    for (const query of queries) {
      const result = await memory.recall({ text: query.query, topK: 5 });
      const ids = idsOf(result);
      const expected = idMap.get(query.expectedEventIds[0]);
      const hit = ids.includes(expected);
      if (ids.length === 0) zero += 1;
      if (hit) at5 += 1;
      perCategory[query.category] = perCategory[query.category] || { total: 0, hit: 0, zero: 0 };
      perCategory[query.category].total += 1;
      if (hit) perCategory[query.category].hit += 1;
      if (ids.length === 0) perCategory[query.category].zero += 1;
    }
    const zeroRate = zero / queries.length;
    const hitRate = at5 / queries.length;
    // eslint-disable-next-line no-console
    console.log(
      `[P13.0 baseline] zeroHit=${(zeroRate * 100).toFixed(1)}% recall@5=${(hitRate * 100).toFixed(1)}% byCategory=` +
        JSON.stringify(perCategory),
    );
    // After M1 (v1.11.24: CJK bigrams + lexical prefilter + stronger lexical boost):
    //   zeroHit = 0% (still fills topK; honesty is M2)
    //   recall@5 = 60% (typo 8/10, reorder 4/8, mixed 3/6, omission 3/6) — target >= 50%.
    assert.equal(zeroRate, 0, `baseline zero-hit rate changed: ${zeroRate}`);
    assert.ok(hitRate >= 0.5, `M1 target is recall@5 >= 50%, got ${hitRate}`);
    assert.ok(hitRate <= 0.95, `recall@5 jumped unexpectedly: ${hitRate} — update the baseline doc`);
  } finally {
    cleanup();
  }
});
