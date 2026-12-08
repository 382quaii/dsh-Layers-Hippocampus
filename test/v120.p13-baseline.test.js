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
    let strictHit = 0;
    let probes = 0;
    const sanity = await makeMemory();
    try {
      for (const episode of episodes) {
        if (probes >= 10) break;
        const digits = episode.content.match(/\d{6,}/);
        if (!digits) continue;
        probes += 1;
        const stored = await sanity.memory.remember({
          content: episode.content,
          tags: episode.tags.slice(0, 3),
          salience: 0.6,
          eventTime: T0,
        });
        const result = await sanity.memory.recall({ text: digits[0], topK: 5 });
        if (idsOf(result).includes(stored.eventId)) strictHit += 1;
      }
    } finally {
      sanity.cleanup();
    }
    assert.ok(probes >= 8, `found only ${probes} numeric probes`);
    assert.ok(strictHit >= probes - 2, `token path found ${strictHit}/${probes} digit tokens`);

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
    // Recorded baseline (2026-12-08, v1.11.23):
    //   zeroHit = 0%  — recall ALWAYS returns up to topK hits, even when none match, so
    //                   "0 命中" is not observable; the noise is the real problem.
    //   recall@5 = 6.7% — essentially chance (2/30, both accidental single-char overlap).
    // Update these constants deliberately when the recall path changes; silent drift is
    // exactly what this test exists to catch.
    assert.equal(zeroRate, 0, `baseline zero-hit rate changed: ${zeroRate}`);
    assert.ok(hitRate <= 0.15, `baseline recall@5 changed unexpectedly: ${hitRate}`);
  } finally {
    cleanup();
  }
});
