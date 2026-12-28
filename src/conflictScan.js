/**
 * v1.18.8 — all-library conflict candidate scan.
 *
 * The user explicitly asked for full-library detection instead of only same-`subject`
 * claims. This is intentionally cheap and local (no embeddings, no model calls):
 *   - build a character-bigram / word term set per episode
 *   - use an inverted index (ignore ubiquitous terms) to shortlist pairs
 *   - keep pairs with Jaccard similarity >= minSimilarity and a contradiction signal
 *     (negation polarity mismatch, differing numbers, or a small antonym cue table)
 * It returns CANDIDATES for review only and never auto-marks memories: false positives
 * are expected because lexical similarity is not entailment.
 */

import fs from 'node:fs';
import path from 'node:path';

const NEGATION = ['不', '没', '未', '禁', '勿', '避免', '不能', '不要', '无需', '不用', '禁止', '无法', '不必'];
const ANTONYMS = [['应该', '不必'], ['可以', '不能'], ['支持', '反对'], ['推荐', '不要'], ['必须', '无需'], ['是', '不是'], ['有', '没有']];

export function conflictTerms(content) {
  const text = String(content ?? '');
  const terms = new Set();
  for (const run of text.match(/[\u4e00-\u9fff]+/g) ?? []) {
    for (let i = 0; i < run.length - 1; i += 1) terms.add(run.slice(i, i + 2));
  }
  for (const word of text.toLowerCase().match(/[a-z][a-z0-9_-]{2,}/g) ?? []) terms.add(word);
  return terms;
}

function numbersOf(text) {
  return new Set((String(text ?? '').match(/\d+(?:\.\d+)?/g) ?? []).slice(0, 24));
}

function hasNegation(text) {
  return NEGATION.some((word) => String(text ?? '').includes(word));
}

function antonymSignal(a, b) {
  for (const [x, y] of ANTONYMS) {
    const aX = a.includes(x) && !a.includes(y);
    const aY = a.includes(y) && !a.includes(x);
    const bX = b.includes(x) && !b.includes(y);
    const bY = b.includes(y) && !b.includes(x);
    if ((aX && bY) || (aY && bX)) return true;
  }
  return false;
}

/** Heuristic conflict candidates over an array of episodes `{event_id, content, tags, event_time}`. */
export function scanGlobalConflicts(episodes, { minSimilarity = 0.35, minShared = 6, limit = 20 } = {}) {
  const startedAt = Date.now();
  const docs = [];
  for (const ep of episodes ?? []) {
    if (!ep || !ep.event_id || typeof ep.content !== 'string' || ep.content.trim().length < 12) continue;
    // Fold placeholders / injected reminder blocks are not claims — they used to dominate the scan
    // with number-mismatch pairs like "raw:turn_1 vs raw:turn_2".
    const c0 = ep.content.trim();
    if (/^\[System[:：]/i.test(c0) || /^<system-reminder>/i.test(c0) || /^\[Slimmed\]/i.test(c0) || /^\[Memory Index\]/i.test(c0)) continue;
    if (/^交接摘要\s*\(/.test(c0)) continue; // handoff headers differ only by token counters — not conflicts
    // v1.19.2: L2 "经验·<tag>" merged summaries repeat the same body under different tag
    // headings. They look 0.85 similar to each other but are the same source restated, not
    // a contradiction — and comparing them only produces number-mismatch noise.
    if (/^(经验·|经验:|L2经验合并)/.test(c0)) continue;
    const terms = conflictTerms(ep.content);
    if (terms.size < 4) continue;
    docs.push({ ep, terms });
  }
  const n = docs.length;
  if (n < 2) return { scanned: n, comparedPairs: 0, candidates: [], truncated: false, elapsedMs: Date.now() - startedAt };

  const df = new Map();
  docs.forEach((d, i) => { for (const t of d.terms) { if (!df.has(t)) df.set(t, []); df.get(t).push(i); } });
  const maxDf = Math.max(12, Math.floor(n * 0.25));
  const inverted = new Map();
  for (const [t, list] of df) if (list.length <= maxDf) inverted.set(t, list);

  const shared = new Map();
  docs.forEach((d, i) => {
    for (const t of d.terms) {
      const list = inverted.get(t);
      if (!list) continue;
      for (const j of list) {
        if (j <= i) continue;
        const key = i + '|' + j;
        shared.set(key, (shared.get(key) ?? 0) + 1);
      }
    }
  });

  const candidates = [];
  let comparedPairs = 0;
  for (const [key, common] of shared) {
    if (common < minShared) continue;
    comparedPairs += 1;
    const [i, j] = key.split('|').map(Number);
    const a = docs[i]; const b = docs[j];
    const union = a.terms.size + b.terms.size - common;
    const similarity = Math.round((common / union) * 1000) / 1000;
    if (similarity < minSimilarity) continue;
    const reasons = [];
    if (hasNegation(a.ep.content) !== hasNegation(b.ep.content)) reasons.push('negation');
    const na = numbersOf(a.ep.content); const nb = numbersOf(b.ep.content);
    if (na.size > 0 && nb.size > 0 && [...na].sort().join(',') !== [...nb].sort().join(',')) reasons.push('number-mismatch');
    if (antonymSignal(a.ep.content, b.ep.content)) reasons.push('antonym');
    if (reasons.length === 0) continue;
    // v1.19.2: number-mismatch-only candidates are mostly dates/paths/template copies
    // (weekly reports, crash-log pointers). Keep them out of the default review queue.
    const strong = reasons.some((r) => r === 'negation' || r === 'antonym');
    candidates.push({
      a: { eventId: a.ep.event_id, snippet: a.ep.content.replace(/\s+/g, ' ').slice(0, 120), eventTime: a.ep.event_time ?? null },
      b: { eventId: b.ep.event_id, snippet: b.ep.content.replace(/\s+/g, ' ').slice(0, 120), eventTime: b.ep.event_time ?? null },
      similarity,
      sharedTerms: common,
      reasons,
      strength: strong ? 'strong' : 'weak',
    });
  }
  candidates.sort((x, y) => y.similarity - x.similarity || y.sharedTerms - x.sharedTerms);
  const truncated = candidates.length > limit;
  return { scanned: n, comparedPairs, candidates: candidates.slice(0, Math.max(1, limit)), truncated, elapsedMs: Date.now() - startedAt };
}

/** Read episodes from the current generation log directory (seg-*.jsonl / *.jsonl). */
export function readEpisodesFromLog(logDir) {
  const out = [];
  const byId = new Map();
  const dirs = [logDir];
  try {
    // memory.paths.log is the log ROOT; the JSONL segments live in gen-NNNNNN/ subdirectories.
    for (const entry of fs.readdirSync(logDir, { withFileTypes: true })) {
      if (entry.isDirectory() && /^gen-\d+$/.test(entry.name)) dirs.push(path.join(logDir, entry.name));
    }
  } catch { /* missing root → empty */ }
  for (const dir of dirs) {
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch { continue; }
    for (const file of files) {
      let text = '';
      try { text = fs.readFileSync(path.join(dir, file), 'utf8'); } catch { continue; }
      for (const line of text.split('\n')) {
        if (!line || !line.includes('"type":"episode"')) continue;
        try {
          const rec = JSON.parse(line);
          if (rec && rec.type === 'episode' && rec.event_id && typeof rec.content === 'string' && !byId.has(rec.event_id)) {
            byId.set(rec.event_id, rec);
          }
        } catch { /* skip */ }
      }
    }
  }
  for (const rec of byId.values()) out.push(rec);
  return out;
}
