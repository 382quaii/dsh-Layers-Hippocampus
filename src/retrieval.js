/**
 * Retrieval — three stages, all served from the derived read model.
 *
 *   1. coarse:  day-diary blocks ranked by block decay x salience mass
 *   2. recall:  events inside the chosen blocks / tag postings
 *   3. score:   salience x time-decay x tag affinity x lexical similarity
 *
 * Rules enforced here:
 *   - The online path NEVER adjudicates. It reads the resident active set and the
 *     snapshot; it does not compute priorities, merge synonyms (that was done at
 *     build time) or archive tags.
 *   - The online path NEVER scans the full log. Candidates come from tag postings
 *     and from at most `blockTopK` (or, degraded, `degradedRecentBlocks`) day blocks.
 *   - An empty active set is not an error and not an empty answer: it degrades to
 *     "recent blocks + tag prefix matching" and says so in `mode`/`degradedReason`.
 *   - `topK` is capped by policy; the default is 20 and the ceiling 100.
 */

import { decayFactor } from './decay.js';
import { ErrorCodes, MemoryError } from './errors.js';
import { normaliseTagToken } from './policy.js';
import { classifyHit, parseTagPath, DAY_MS } from './tagTreeRebuild.js';
import { assertAssociativeHops } from './tagGraph.js';
import { sentenceWindows } from './sentences.js';

/** v1.12.1 (P13.2): route weights for Reciprocal Rank Fusion. */
export const RRF_ROUTE_WEIGHTS = Object.freeze({ text: 1, tags: 0.7, recency: 0.4, salience: 0.3 });

/**
 * Reciprocal Rank Fusion over the text / tag / recency / salience routes.
 *
 * Each route ranks the candidates it can speak about (a hit with lexical 0 simply does
 * not enter the text route); a pinned hit gets a fixed bonus. Returns a NEW array so the
 * caller's pre-filter list keeps its weighted order for `minScore` accounting.
 */
export function reciprocalRankFusion(hits = [], { k = 60, weights = RRF_ROUTE_WEIGHTS } = {}) {
  if (!Array.isArray(hits) || hits.length === 0) return [];
  // v1.20.1 (P6-rrf hard-hit lock): RRF was ranking tag-only / salience-only hits
  // against hits that actually matched the text — a noise hit ranked #1 on the tags
  // route had equal voting power to an exact textual hit. When any lexical hit
  // exists, only lexical hits are fused; non-lexical hits are appended after them.
  // Pinned hits keep their leading position (same guarantee as weighted mode).
  const lexicalHits = hits.filter((hit) => (hit.lexical ?? 0) > 0);
  const pool = lexicalHits.length > 0 ? lexicalHits : hits;
  const routes = {
    text: (hit) => (hit.lexical ?? 0),
    tags: (hit) => ((hit.tagAffinity ?? 1) > 1 ? hit.tagAffinity : 0),
    recency: (hit) => Number(hit.anchorTime ?? hit.eventTime ?? 0),
    salience: (hit) => Number(hit.salience ?? 0),
  };
  const fused = new Map(pool.map((hit) => [hit.eventId, 0]));
  for (const [route, key] of Object.entries(routes)) {
    const ranked = pool
      .filter((hit) => key(hit) > 0)
      .sort((a, b) => key(b) - key(a) || String(a.eventId).localeCompare(String(b.eventId)));
    ranked.forEach((hit, index) => {
      fused.set(hit.eventId, fused.get(hit.eventId) + (weights[route] ?? 0) / (k + index + 1));
    });
  }
  for (const hit of pool) {
    if (hit.pinned === true) fused.set(hit.eventId, fused.get(hit.eventId) + 2 / (k + 1));
  }
  const fusedSorted = pool
    .slice()
    .sort((a, b) => (fused.get(b.eventId) ?? 0) - (fused.get(a.eventId) ?? 0) || b.score - a.score);
  if (lexicalHits.length === 0 || lexicalHits.length === hits.length) return fusedSorted;
  const rest = hits.filter((hit) => (hit.lexical ?? 0) <= 0);
  const pinnedRest = rest.filter((hit) => hit.pinned === true).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const plainRest = rest.filter((hit) => hit.pinned !== true).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  return [...pinnedRest, ...fusedSorted, ...plainRest];
}
import { PRIVACY_SECRET_TAG } from './privacy.js';
import { clamp, round, snippet } from './util.js';

const TOKEN_RE = /[a-z0-9]{2,}|[\u4e00-\u9fff]{1,}/gi;
/** Default penalty for an event reached through a graph neighbour. */
const ASSOCIATION_PENALTY = 0.5;
/**
 * v1.7.0: hard upper bound factor for per-record score. Every factor is bounded:
 *   tagAffinity ≤ 3, lexicalBoost ≤ 1, association ≤ 1, handoff ≤ 1, decay ≤ 1,
 *   salience ≤ 1, timeBoost ≤ 1.5 (v1.6.9 raised it from 1.3 for the recent-window
 *   boost), so `salience × 4.5` is the true upper bound. Raising the boost without
 *   this constant would let the bound-based early exit drop real hits.
 */
const PRUNE_BOUND_FACTOR = 4.5;
/** v1.6.9 recent-window boost: inside the window, 1.2× … 1.5× by recency. */
const RECENT_BOOST_MIN = 1.2;
const RECENT_BOOST_MAX = 1.5;
/** Hard bound on the entity-tag scan done to find associative seeds (module 2). */
export const ASSOCIATIVE_SEED_SCAN_CAP = 200;
/** Monthly memos never decay, and win ties on fuzzy historical queries. */
const MONTHLY_TAG = 'status:monthly';
/**
 * Handoff summaries are state-machine bookkeeping, not memories a user asks for.
 * They are ranked at 2% weight (v1.5.4) so real facts always outrank them; they
 * remain reachable if a query explicitly names their tags.
 */
const HANDOFF_INTERNAL_TAG = 'status:handoff';
const HANDOFF_INTERNAL_PENALTY = 0.02;
const FUZZY_TIME_RE = /(上个月|本月|这个月|去年|前年|今年|月度|monthly|\d{4}\s*[-年/]\s*\d{1,2})/i;

/**
 * Tag-explosion defence (v1.5.0): three thresholds, three layers.
 *
 * A tag mentioned by hundreds of episodes is not a filter, it is a dump. Expanding
 * its posting list floods the candidate pool and pushes the one precise memory out of
 * the top-k — the model then answers from noise. The same flood exists one layer down
 * in deep_raw, so the numbers are shared vocabulary, not per-call tuning knobs:
 *
 *   - TAG_OVERFLOW_THRESHOLD: an EXPLICIT query tag above this size is not expanded
 *     into candidates at all; recall returns a structured hint asking for a precise
 *     time window instead.
 *   - OVERSIZED_TAG_RECENT: if the caller insists on that tag, it gets this many of
 *     the most recent events — a bounded preview, never the full posting list.
 *   - SUPER_TAG_THRESHOLD: a tag this large makes deep_raw require a time window,
 *     because an unbounded forensic scan is the same explosion with raw turns.
 */
export const TAG_OVERFLOW_THRESHOLD = 50;
export const OVERSIZED_TAG_RECENT = 3;
export const SUPER_TAG_THRESHOLD = 500;

export function tokenize(text) {
  if (typeof text !== 'string' || !text) return [];
  const matches = text.toLowerCase().match(TOKEN_RE);
  return matches ? matches : [];
}

/** Set-based Jaccard similarity over lowercased tokens. Deterministic, dependency-free. */
export function similarity(a, b) {
  const left = new Set(tokenize(a));
  const right = new Set(tokenize(b));
  if (left.size === 0 || right.size === 0) return 0;
  let intersection = 0;
  for (const token of left) if (right.has(token)) intersection += 1;
  const union = left.size + right.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

const CJK_RUN = /[\u4e00-\u9fff]{1,}/g;

/** v1.11.26: below this best lexical match a text query is honestly answered with no hits. */
export const NO_MATCH_LEXICAL_FLOOR = 0.3;

/**
 * v1.19.0 (p5-abstain, conservative): evidence-support hint for queries that carry
 * explicit latin/number anchors (version, path, code, error name). If none of those
 * anchors is found in the returned hits, the hits are likely only theme-overlap
 * noise — flag them as low confidence instead of silently pretending they answer.
 * NEVER drops hits and NEVER sets noMatch; callers may still read the candidates.
 */
export function assessEvidenceSupport(queryText, hitContents = []) {
  const anchors = [...new Set((String(queryText || '').match(/[A-Za-z0-9]{2,}/g) || []).map((a) => a.toLowerCase()))];
  if (anchors.length === 0) return null;
  const squeeze = (s) => String(s || '').toLowerCase().replace(/[_\-\/.:\s]+/g, '');
  const haystack = hitContents.map(squeeze).join(' ');
  const matched = anchors.filter((anchor) => haystack.includes(squeeze(anchor)));
  const missing = anchors.filter((anchor) => !matched.includes(anchor));
  return {
    anchors,
    matched,
    missing,
    lowSupport: missing.length > 0,
  };
}

/**
 * v1.20.0 (P6 exact-anchor): hard identifiers in a query — versions, error codes,
 * paths, flags, numbers. Only "hard" tokens (containing . _ - / digit, or ALLCAPS,
 * or camelCase) qualify: generic words like `rust` / `sqlite` / quoted Chinese
 * aliases are NOT anchors (boosting on them promoted bridge docs over answers).
 */
export function extractHardAnchors(queryText) {
  const out = new Set();
  const text = String(queryText ?? '');
  for (const match of text.matchAll(/[A-Za-z0-9][A-Za-z0-9_.\-\/]{1,}/g)) {
    const raw = match[0].replace(/[._\-\/]+$/, '');
    const hard = /[0-9_.\-\/]/.test(raw) || (/^[A-Z0-9]{4,}$/.test(raw) && /[A-Z]/.test(raw)) || /[a-z][A-Z]/.test(raw);
    if (raw.length >= 3 && hard) out.add(raw.toLowerCase());
  }
  return [...out];
}

/** Separator-insensitive anchor match: `DEFAULT_BUDGET_RATIO` matches `budgetRatio`. */
export function anchorMatches(anchors, content) {
  if (!Array.isArray(anchors) || anchors.length === 0) return [];
  const squeeze = (value) => String(value || '').toLowerCase().replace(/[_\-/:.\s]+/g, '');
  const haystack = squeeze(content);
  return anchors.filter((anchor) => haystack.includes(squeeze(anchor)));
}

/**
 * v1.20.1 (P7-evidence): why did this hit match? Compact reasons derived from the
 * signals actually used for ranking (not a new scorer, no model).
 */
export function explainHit(hit) {
  const reasons = [];
  if (Array.isArray(hit?.exactAnchors) && hit.exactAnchors.length > 0) reasons.push(`anchor:${hit.exactAnchors.join(',')}`);
  if (typeof hit?.lexical === 'number' && hit.lexical > 0) reasons.push(`text:${Math.round(hit.lexical * 100)}%`);
  if ((hit?.tagAffinity ?? 0) > 1.001) reasons.push(`tag:${Number(hit.tagAffinity).toFixed(2)}`);
  if (hit?.pinned === true) reasons.push('pinned');
  if (hit?.monthly === true) reasons.push('monthly');
  if (hit?.association) reasons.push('association');
  if (hit?.reinforcementCount > 0) reasons.push(`reinforced:${hit.reinforcementCount}`);
  return reasons.length > 0 ? reasons : ['salience'];
}

const NEGATION_CONSTRAINT_RE = /(?:不是|不要|不能|禁止|无需|没有|并非|≠|!=|\bnot\b|\bnever\b|\bwithout\b|\bavoid\b|\bexcept\b)/i;

/**
 * v1.20.2 (P6-query): detect hard query constraints. Versions/codes/paths/flags
 * (hard anchors) mean the answer is an exact-lookup — a tag-only or fuzzy hit must
 * not displace the anchored answer. Negation is noted (never rewritten): the reader
 * should check polarity, we do not guess with a model.
 */
export function detectQueryConstraints(text) {
  const anchors = extractHardAnchors(text);
  const negation = NEGATION_CONSTRAINT_RE.test(String(text || ''));
  return { strict: anchors.length > 0 || negation, anchors, negation };
}

/** v1.11.27: query-side matching spec version (bigram + adjacency + honest empty). */
export const RETRIEVAL_SPEC = 2;

/**
 * v1.11.24 (P13.M1): CJK character bigrams.
 *
 * The tokenizer keeps a whole Chinese run as ONE token, so a 10-char query is a different
 * token from the 40-char sentence it came from and scores 0. Bigrams make 错字/词序/省略
 * degrade gracefully (one wrong char breaks two bigrams, not every match).
 */
export function cjkGrams(text) {
  const grams = new Set();
  const runs = String(text ?? '').toLowerCase().match(CJK_RUN) ?? [];
  for (const run of runs) {
    if (run.length === 1) {
      grams.add(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i += 1) grams.add(run.slice(i, i + 2));
  }
  return grams;
}

/** Optional dictionary segmenter (v1.11.25). `null` = pure bigram path. */
let activeSegmenter = null;

/** Install (or clear) a user-provided segmenter. Interface only: no dictionary ships. */
export function setSegmenter(segmenter) {
  activeSegmenter = segmenter && typeof segmenter.segment === 'function' ? segmenter : null;
  return activeSegmenter;
}

export function getSegmenter() {
  return activeSegmenter;
}

/**
 * v1.11.24/25 (P13): lexical match score.
 *
 * exact substring = 1; otherwise latin/digit token coverage + CJK bigram coverage with an
 * adjacency bonus (adjacent query bigrams present in the document = contiguous phrase).
 * When a user segmenter is installed, word coverage is blended: max(bigram, .4 bigram + .6 word).
 */
export function textMatchScore(query, content) {
  const q = String(query ?? '').trim().toLowerCase();
  const body = String(content ?? '').toLowerCase();
  if (!q || !body) return 0;
  if (body.includes(q)) return 1;
  const qTokens = tokenize(q).filter((token) => !/^[\u4e00-\u9fff]+$/.test(token));
  const bodyTokens = new Set(tokenize(body));
  const tokenHits = qTokens.filter((token) => bodyTokens.has(token)).length;
  const bodyGrams = cjkGrams(body);

  // Ordered CJK bigrams, adjacency computed WITHIN a run only: two separate 2-char runs
  // must not fake a contiguous phrase just because they sit next to each other in the query.
  const runs = q.match(CJK_RUN) ?? [];
  let totalGrams = 0;
  let gramHits = 0;
  let pairTotal = 0;
  let pairHits = 0;
  for (const run of runs) {
    let previousMatched = null;
    for (let i = 0; i + 1 < run.length; i += 1) {
      const gram = run.slice(i, i + 2);
      const matched = bodyGrams.has(gram);
      totalGrams += 1;
      if (matched) gramHits += 1;
      if (previousMatched !== null) {
        pairTotal += 1;
        if (previousMatched && matched) pairHits += 1;
      }
      previousMatched = matched;
    }
  }
  const gramScore = totalGrams > 0 ? gramHits / totalGrams : 0;
  const adjacencyBonus = pairTotal > 0 ? (pairHits / pairTotal) * 0.15 : 0;

  const parts = [];
  if (qTokens.length > 0) parts.push({ weight: 1, score: tokenHits / qTokens.length });
  if (totalGrams > 0) parts.push({ weight: 1.5, score: Math.min(1, gramScore * 0.85 + adjacencyBonus) });

  let bigramScore = 0;
  if (parts.length > 0) {
    const totalWeight = parts.reduce((sum, part) => sum + part.weight, 0);
    bigramScore = parts.reduce((sum, part) => sum + part.weight * part.score, 0) / totalWeight;
  }
  if (!activeSegmenter) return bigramScore;

  const qWords = new Set(activeSegmenter.segment(q));
  if (qWords.size === 0) return bigramScore;
  const bodyWords = new Set(activeSegmenter.segment(body));
  let wordHits = 0;
  for (const word of qWords) if (bodyWords.has(word)) wordHits += 1;
  const wordScore = wordHits / qWords.size;
  return Math.max(bigramScore, 0.4 * bigramScore + 0.6 * wordScore);
}

function uniqueSorted(values) {
  return [...new Set(values)].sort();
}

/**
 * @param {object} input
 * @param {object|null} input.index derived view (published generation + overlay merge)
 * @param {object} [input.query] { text?, tags?, topK? }
 * @param {Readonly<object>} input.policy
 * @param {number} input.now epoch ms from the injected clock
 * @param {object[]} [input.semantic] folded semantic summaries
 * @param {object[]} [input.tempSemantic] folded L2.5 quarantine entries
 */

// NOTE (v1.5.3): the `minInjectConfidence` / `applyConfidence` pass was REMOVED.
// It never demonstrably saved tokens (0.6 and 0 produced byte-identical output on
// homogeneous corpora) while every added hit-shaping pass is permanent token tax
// and a misleading config knob. Recall now returns ranked hits as-is; the only
// payload reduction is the token-budget slimmer, which has a measured effect.

function isoTimestamp(epochMs) {
  return new Date(epochMs).toISOString();
}

/**
 * Ghost-mid degradation: anti-hallucination on a fading branch.
 *
 * A hit whose tags reach it ONLY through a mid-level tag (`tech/frontend`) is not
 * concrete evidence once that mid is in its grace window — the leaf-level facts
 * below it are dead, and injecting a broad summary as if it were a remembered
 * detail is exactly how a model starts inventing the specifics. Such hits are
 * removed from `hits` (body, snippet and score never reach the prompt) and replaced
 * by one metadata hint per mid: path, count, remaining grace and the exact
 * `deep_raw` time window that WOULD return the verbatim turns.
 *
 * Hits that carry a leaf path or a flat tag stay direct: a specific memory is
 * specific, whatever state its siblings are in.
 *
 * A query that EXPLICITLY names a fading mid (`tags: ["tech/frontend"]`) but finds
 * no live episode under it is not an empty answer either: it gets the same metadata
 * hint (count 0) instead of silence, so the model knows a fuzzy memory exists and
 * where the verbatim turns are.
 *
 * @param {Array<object>} hits retrieval hits (tags are canonical tag strings)
 * @param {Array<{name: string, parentId?: string|null, graceUntil?: number|null}>} ghosts
 * @param {{now?: number, queryTags?: string[]}} [options]
 */
export function degradeGhostHits(hits = [], ghosts = [], { now = 0, queryTags = [] } = {}) {
  const list = Array.isArray(hits) ? hits : [];
  const ghostList = (Array.isArray(ghosts) ? ghosts : []).filter(
    (ghost) => ghost && typeof ghost.name === 'string' && ghost.name.length > 0,
  );
  if (ghostList.length === 0) return { hits: list, ghostHints: [], notes: [] };

  const byName = new Map(ghostList.map((ghost) => [ghost.name, ghost]));
  // Ghosts are matched by FULL path when the root is known: two namespaces can both
  // have a mid called `frontend`, and `web/frontend` must not be degraded because
  // `tech/frontend` is fading. A ghost without a root falls back to its name.
  const ghostPathOf = (ghost) => {
    const rootName = typeof ghost?.parentId === 'string' ? ghost.parentId.replace(/^root:/, '') : null;
    return rootName ? `${rootName}/${ghost.name}` : null;
  };
  const byPath = new Map();
  for (const ghost of ghostList) {
    const path = ghostPathOf(ghost);
    if (path !== null && !byPath.has(path)) byPath.set(path, ghost);
  }
  const ghostForPath = (root, mid) => {
    if (!root || !mid) return null;
    const byFull = byPath.get(`${root}/${mid}`);
    if (byFull) return byFull;
    // A rootless ghost is a last resort: the tree could not name its root.
    const byNameGhost = byName.get(mid) ?? null;
    return byNameGhost && ghostPathOf(byNameGhost) === null ? byNameGhost : null;
  };
  const kept = [];
  const groups = new Map();

  const groupFor = (ghost) => {
    const ghostPath = ghostPathOf(ghost) ?? ghost.name;
    let group = groups.get(ghostPath);
    if (group) return group;
    group = {
      mid: ghost.name,
      path: ghostPath,
      count: 0,
      tags: new Set(),
      start: null,
      end: null,
      graceUntil: Number.isFinite(ghost?.graceUntil) ? ghost.graceUntil : null,
    };
    groups.set(ghostPath, group);
    return group;
  };

  // Query-scoped hint: only when the recall found nothing at all. If concrete hits
  // exist they already answer the query, and the per-hit rule above decides.
  if (list.length === 0) {
    for (const tag of Array.isArray(queryTags) ? queryTags : []) {
      if (typeof tag !== 'string') continue;
      const path = parseTagPath(tag);
      if (!path || !path.mid) continue;
      const ghost = ghostForPath(path.root, path.mid);
      if (ghost) groupFor(ghost).tags.add(tag);
    }
  }

  for (const hit of list) {
    const tags = Array.isArray(hit?.tags) ? hit.tags.filter((tag) => typeof tag === 'string') : [];
    if (classifyHit(tags, ghostList) !== 'path-only') {
      kept.push(hit);
      continue;
    }
    let ghost = null;
    const matchedTags = [];
    for (const tag of tags) {
      const path = parseTagPath(tag);
      if (!path || !path.mid) continue;
      const candidate = ghostForPath(path.root, path.mid);
      if (!candidate) continue;
      if (ghost === null) ghost = candidate;
      if (candidate === ghost) matchedTags.push(tag);
    }
    if (ghost === null) {
      // Same mid name, different namespace: classifyHit is name-keyed, but the full
      // path decides whether THIS hit really sits under a fading branch.
      kept.push(hit);
      continue;
    }
    const group = groupFor(ghost);
    group.count += 1;
    for (const tag of matchedTags) group.tags.add(tag);
    // The deep_raw hint must point at a REAL time window: the raw shards are filed
    // by the day the turn was logged, so use the diary `day` (anchor time). The
    // event_time coordinate can be content-hash derived and is not a wall-clock fact.
    const day = typeof hit?.day === 'string' ? hit.day : null;
    const dayStart = day ? Date.parse(`${day}T00:00:00.000Z`) : null;
    const at = Number.isFinite(dayStart) ? dayStart : Number.isFinite(hit?.eventTime) ? hit.eventTime : null;
    if (at !== null) {
      group.start = group.start === null ? at : Math.min(group.start, at);
      const endAt = Number.isFinite(dayStart) ? dayStart + DAY_MS - 1 : at;
      group.end = group.end === null ? endAt : Math.max(group.end, endAt);
    }
  }

  if (groups.size === 0) return { hits: list, ghostHints: [], notes: [] };

  const ghostHints = [...groups.values()]
    .sort((a, b) => b.count - a.count || a.mid.localeCompare(b.mid))
    .map((group) => {
      const daysLeft = group.graceUntil === null ? null : Math.max(0, Math.ceil((group.graceUntil - now) / DAY_MS));
      const window = group.start === null ? null : { start: group.start, end: group.end };
      const range =
        window === null
          ? 'start_time="<起>", end_time="<止>"'
          : `start_time="${isoTimestamp(window.start)}", end_time="${isoTimestamp(window.end)}"`;
      const found = group.count > 0 ? `共 ${group.count} 条` : '索引中已无实体命中';
      return {
        mid: group.mid,
        path: group.path,
        count: group.count,
        tags: [...group.tags].sort(),
        graceUntil: group.graceUntil,
        graceDaysLeft: daysLeft,
        window,
        hint: `检测到关于[${group.mid}]的模糊记忆（路径 ${group.path}），${found}；具体摘要未注入以防幻觉，请使用 memory_recall(mode="deep_raw", ${range}) 查阅原话`,
      };
    });

  const degraded = list.length - kept.length;
  return {
    hits: kept,
    ghostHints,
    notes: [degraded > 0 ? `ghost-degraded:${degraded}:mids=${ghostHints.length}` : `ghost-hints:${ghostHints.length}`],
  };
}

/**
 * Event-time span of a tag's postings, so an oversized-tag hint can hand the caller
 * a range that actually contains data. Postings store the anchor time (recency
 * coordinate), matching what decay uses.
 */
/** Entity tags whose word appears in the query text (bounded scan, module 2). */
function entitySeedsMentioned({ index, text }) {
  const haystack = String(text ?? '').toLowerCase();
  if (!haystack) return [];
  const tags = index?.tags && typeof index.tags === 'object' ? Object.keys(index.tags) : [];
  const seeds = [];
  let scanned = 0;
  for (const tag of tags) {
    // v1.7.0 (M3): a secret tag never becomes a seed, so its neighbours cannot be
    // used to reach the secret sideways through graph association.
    if (tag === PRIVACY_SECRET_TAG) continue;
    if (!tag.startsWith('entity:')) continue;
    if (scanned >= ASSOCIATIVE_SEED_SCAN_CAP) break;
    scanned += 1;
    const word = tag.slice(7).toLowerCase();
    if (word.length >= 2 && haystack.includes(word)) seeds.push(tag);
  }
  return seeds;
}

function postingsWindow(postings) {
  if (!Array.isArray(postings) || postings.length === 0) return null;
  let start = Infinity;
  let end = -Infinity;
  for (const posting of postings) {
    const at = posting?.eventTime;
    if (!Number.isFinite(at)) continue;
    if (at < start) start = at;
    if (at > end) end = at;
  }
  return start === Infinity ? null : { start, end };
}

/**
 * The refusal must be actionable: it says how big the tag is AND the two ways out
 * (a precise window, or deep_raw for the verbatim turns). Silence would look like an
 * empty memory; an unbounded dump would look like a working one.
 */
function oversizedTagHint(tag, total, window, { recent = false } = {}) {
  return {
    tag,
    total,
    code: 'MEM_E_TAG_OVERFLOW',
    hint: `[系统提示] 发现关于 [${tag}] 的记忆共 ${total} 条，数据量过大。请提供更精确的 startTime/endTime 或使用 deep_raw 查阅。`,
    window,
    ...(recent ? { recent: true } : {}),
  };
}

/**
 * The N most recent events carrying one tag, scanned from the event list rather than
 * from `index.tags[tag].postings`: the posting list is physically capped, so the
 * newest events are exactly what a salience-ranked cap may have dropped.
 */
function recentEventsForTag(events, tag, limit) {
  const matches = [];
  for (const event of events) {
    if (!Array.isArray(event?.tags)) continue;
    if (event.tags.some((item) => (item?.tag ?? item) === tag)) matches.push(event);
  }
  matches.sort(
    (a, b) =>
      (b.anchorTime ?? b.eventTime) - (a.anchorTime ?? a.eventTime) || a.eventId.localeCompare(b.eventId),
  );
  return matches.slice(0, limit);
}

export function recall({
  index,
  query = {},
  policy,
  now,
  semantic = [],
  tempSemantic = [],
  associations = [],
  // v1.6.9 (module 2): O(1) one-hop expansion. `adjacency` is a Map produced by
  // `buildAdjacency()`; `maxAssociativeHops` is validated here so every caller —
  // HTTP, tool, tests — gets the same refusal for a graph walk.
  adjacency = null,
  maxAssociativeHops = undefined,
  associativeLimit = 2,
  // v1.6.9 (module 2.2): `{start, end}` epoch ms of the recent-turn window.
  recentWindow = null,
}) {
  const hops = assertAssociativeHops(maxAssociativeHops);
  const topK = Math.round(clamp(Number(query.topK) || policy.candidates.topK, 1, policy.candidates.maxTopK));
  const text = typeof query.text === 'string' ? query.text.trim() : '';
  const rawTags = Array.isArray(query.tags) ? query.tags : query.tags ? [query.tags] : [];
  const aliases = index?.aliases ?? {};
  const canonicalise = (tag) => {
    const token = normaliseTagToken(tag);
    if (!token) return '';
    return aliases[token] ?? token;
  };
  const queryTags = uniqueSorted(rawTags.map(canonicalise).filter(Boolean));

  const base = {
    query: { text, tags: queryTags, topK },
    generation: index?.generation ?? null,
    builtAt: index?.builtAt ?? null,
    notes: [],
    // Always present, possibly empty: a caller reads this field, not a maybe-key.
    oversizedTagHints: [],
  };

  // Semantic recall is independent of episode lifetime: an empty (or fully
  // purged) event index must still answer with patterns distilled earlier.
  const semanticHits = rankSemantic({ semantic, queryTags, text, now, policy });

  // L2.5 is recallable, but never on equal footing with a promoted trait: every
  // temp hit carries an explicit penalty and its remaining TTL, so a caller that
  // ignores the penalty still sees why it should not.
  const tempHits = rankTempSemantic({ tempEntries: tempSemantic, queryTags, text, now, policy });

  if (!index || !Array.isArray(index.events) || index.events.length === 0) {
    return {
      ...base,
      mode: 'degraded',
      degradedReason: index ? 'empty-index' : 'no-index',
      hits: [],
      semantic: semanticHits,
      tempSemantic: tempHits,
      scanned: { blocks: 0, candidates: 0, scored: 0 },
    };
  }

  const active = index.activeSet?.entries ?? [];
  const degraded = active.length === 0;
  const mode = degraded ? 'degraded' : 'active';
  const degradedReason = degraded ? 'empty-active-set' : undefined;
  const activeTags = new Set(active.map((entry) => entry.tag));
  const eventById = new Map(index.events.map((event) => [event.eventId, event]));

  // ---- oversized explicit tags (v1.5.0) -----------------------------------
  // Only EXPLICIT query tags are guarded: a free-text token or a graph neighbour
  // reaching a big tag still narrows a real question, but a literal `tags: ['big']`
  // over the threshold means "dump that tag", and expanding it would crowd every
  // precise hit out of the top-k.
  const oversizedTagHints = [];
  const oversizedTags = new Set();
  const oversizedRecentIds = new Set();
  let insensitiveOversizedTags = 0;
  for (const tag of queryTags) {
    const entry = index.tags[tag];
    if (!entry || !(Number(entry.eventCount) > TAG_OVERFLOW_THRESHOLD)) continue;
    oversizedTags.add(tag);
    const window = postingsWindow(entry.postings);
    if (query.allowOversizedTags === true) {
      // The caller insisted. Honour the intent but bound the damage: a fixed preview
      // of the newest events read from the event list, never the whole posting list.
      const recent = recentEventsForTag(index.events, tag, OVERSIZED_TAG_RECENT);
      for (const event of recent) oversizedRecentIds.add(event.eventId);
      oversizedTagHints.push(oversizedTagHint(tag, entry.eventCount, window, { recent: true }));
      base.notes.push(`oversized-tag-recent:${recent.length}`);
    } else {
      insensitiveOversizedTags += 1;
      oversizedTagHints.push(oversizedTagHint(tag, entry.eventCount, window));
    }
    // No exact hit, no posting accumulation and no prefix/child expansion for this
    // tag: children are a broadening of the same overloaded subject and would
    // silently bypass the guard.
  }
  if (insensitiveOversizedTags > 0) base.notes.push(`oversized-tag:${insensitiveOversizedTags}`);

  // ---- tag matching (exact, hierarchical, then prefix) ---------------------
  /** @type {Map<string, number>} tag -> match weight */
  const tagHits = new Map();
  const addHit = (tag, weight) => {
    if (!index.tags[tag]) return;
    tagHits.set(tag, Math.max(tagHits.get(tag) ?? 0, weight));
  };

  for (const tag of queryTags) {
    if (oversizedTags.has(tag)) continue;
    addHit(tag, 1);
    for (const candidate of Object.keys(index.tags)) {
      if (candidate === tag) continue;
      if (candidate.startsWith(`${tag}:`) || candidate.startsWith(`${tag}/`) || candidate.startsWith(`${tag}.`)) {
        addHit(candidate, 0.9);
      } else if (tag.length >= 3 && candidate.startsWith(tag)) {
        addHit(candidate, 0.5);
      }
    }
  }
  if (text) {
    // Tags mentioned inside free text still narrow the candidate set.
    for (const token of tokenize(text)) {
      if (index.tags[token]) addHit(token, 0.8);
    }
  }

  // ---- candidate accumulation ---------------------------------------------
  /** @type {Map<string, number>} eventId -> accumulated affinity */
  const affinity = new Map();
  for (const [tag, weight] of tagHits) {
    const multiplier = activeTags.size === 0 ? 1 : activeTags.has(tag) ? 1 : 0.6;
    for (const posting of index.tags[tag].postings) {
      affinity.set(posting.eventId, (affinity.get(posting.eventId) ?? 0) + posting.strength * weight * multiplier);
    }
  }

  // ---- graph association (online wake-up) ---------------------------------
  // Neighbours of a matched tag enter the pool with a fixed penalty. An event
  // reached ONLY through a neighbour is marked and charged the penalty again at
  // scoring time, so an associative hit can never outrank a direct one.
  //
  // v1.6.9: two sources feed this, in order of trust:
  //   1. `associations` — pre-resolved pairs handed in by the caller (unchanged);
  //   2. `adjacency`    — the O(1) lookup table, expanded here for ONE hop only.
  // The expansion is a single `Map.get` per query tag; there is no queue, no
  // visited set and no walk, which is why `maxAssociativeHops > 1` throws above.
  const associationOf = new Map(); // eventId -> { via, penalty }
  // v1.6.9: work on a copy — the caller's array is an INPUT, not scratch space.
  const associationSeeds = Array.isArray(associations) ? [...associations] : [];
  const directCandidates = new Set(affinity.keys());
  const associativeSeeds = uniqueSorted([
    ...queryTags,
    ...(text ? tokenize(text).filter((token) => index.tags[token]) : []),
    // v1.6.9 (module 2): an entity NAMED in the incoming message is the most natural
    // seed of all ("今天吃了红薯" carries no tag but means entity:红薯). Entity tags
    // are a small subset, so this scan stays far below the cost of a graph walk.
    ...(text ? entitySeedsMentioned({ index, text }) : []),
  ]);
  const associativeTags = new Set();
  if (hops >= 1) {
    for (const seed of associativeSeeds) {
      // A seed that is itself rejected by the oversized guard must not smuggle its
      // hub neighbours in either — that guard is only as strong as its weakest path.
      if (oversizedTags.has(seed)) continue;
      const neighbours = adjacency instanceof Map ? adjacency.get(seed) : null; // O(1)
      if (!neighbours || neighbours.length === 0) continue;
      for (const neighbour of neighbours) {
        const tag = neighbour?.tag;
        if (!tag || !index.tags[tag]) continue;
        if (oversizedTags.has(tag) || Number(index.tags[tag].eventCount) > TAG_OVERFLOW_THRESHOLD) continue;
        if (associativeTags.has(tag)) continue;
        associativeTags.add(tag);
        associationSeeds.push({ tag, via: seed, weight: neighbour.weight ?? 0, penalty: ASSOCIATION_PENALTY, hops: 1 });
        break; // ONE hop: the strongest neighbour of this seed, then stop.
      }
    }
  }
  for (const association of associationSeeds) {
    const tag = association?.tag;
    if (!tag || !index.tags[tag]) continue;
    // The graph must not smuggle an oversized tag's postings back into the pool:
    // the explicit-tag guard above is worthless if a neighbour re-expands it.
    if (oversizedTags.has(tag)) continue;
    if (Number(index.tags[tag].eventCount) > TAG_OVERFLOW_THRESHOLD) continue;
    const penalty = Number.isFinite(association.penalty) ? association.penalty : ASSOCIATION_PENALTY;
    for (const posting of index.tags[tag].postings) {
      affinity.set(posting.eventId, (affinity.get(posting.eventId) ?? 0) + posting.strength * penalty);
      if (!directCandidates.has(posting.eventId) && !associationOf.has(posting.eventId)) {
        associationOf.set(posting.eventId, { via: association.via ?? tag, penalty });
      }
    }
    tagHits.set(tag, Math.max(tagHits.get(tag) ?? 0, penalty));
  }

  // v1.6.9 (module 2.1): an associated tag's strongest SUMMARIES come along as
  // "associative memory" — lower weight, clearly labelled, never at the cost of a
  // direct hit. Bounded by `associativeLimit` (default 2) and by the same penalty.
  const associativeSemantic = [];
  if (associativeTags.size > 0 && Array.isArray(semantic) && semantic.length > 0) {
    const ranked = rankSemantic({
      semantic,
      queryTags: [...associativeTags],
      text: '',
      now,
      policy,
      limit: Math.max(1, Math.trunc(associativeLimit) || 2),
    });
    for (const hit of ranked) {
      if (associativeSemantic.length >= (Math.max(1, Math.trunc(associativeLimit) || 2))) break;
      associativeSemantic.push({
        ...hit,
        score: (Number(hit.score) || 0) * ASSOCIATION_PENALTY,
        association: { via: [...associativeTags][0] ?? null, penalty: ASSOCIATION_PENALTY, hops: 1 },
      });
    }
  }

  const blocks = index.diary?.blocks ?? [];
  const blockByEvent = new Map();
  for (const block of blocks) for (const id of block.eventIds) blockByEvent.set(id, block.day);

  const blockWeight = (block) => block.decay * block.salienceMass;

  /** @type {Set<string>} */
  const candidates = new Set(affinity.keys());
  // The insist preview is a candidate even though its tag's postings were not
  // expanded — these ids came straight from the event list.
  for (const eventId of oversizedRecentIds) candidates.add(eventId);
  if (candidates.size === 0 && !degraded && oversizedTagHints.length === 0) {
    // Stage 1 coarse recall in the normal path: no tag hit at all -> rank day
    // blocks by decayed salience mass and take the top few.
    //
    // Deliberately skipped when the query was degraded to oversized-tag hints: the
    // recent blocks of a dumped tag ARE that dump, so falling back here would
    // silently undo the guard and answer the flood anyway.
    const ranked = blocks
      .slice()
      .sort((a, b) => blockWeight(b) - blockWeight(a) || (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
    for (const block of ranked.slice(0, policy.candidates.blockTopK)) for (const id of block.eventIds) candidates.add(id);
    base.notes.push(`no-tag-match:coarse-blocks=${Math.min(policy.candidates.blockTopK, ranked.length)}`);
  }

  if (degraded) {
    // Explicit degradation: the N most recent diary blocks (newest by day, never
    // "highest weight" — a heavy old block must not hijack the fallback) plus the
    // tag prefix matches already accumulated above. Bounded on both sides.
    const newest = blocks
      .slice()
      .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))
      .slice(0, policy.retrieval.degradedRecentBlocks);
    for (const block of newest) for (const id of block.eventIds) candidates.add(id);
    base.notes.push(`degraded:empty-active-set:recentBlocks=${newest.length}`);
  }

  // Monthly memos are summaries, not residents: they are pulled in when the query
  // asks about a fuzzy historical period ("上个月", "2023-10", "去年" …), which is
  // exactly the case where day-block paging cannot answer.
  const monthlyEvents = index.events.filter((event) => (event.tags ?? []).some((tag) => (tag.tag ?? tag) === MONTHLY_TAG));
  if (monthlyEvents.length > 0 && text && FUZZY_TIME_RE.test(text)) {
    for (const event of monthlyEvents) candidates.add(event.eventId);
    base.notes.push(`monthly-candidates:${monthlyEvents.length}:fuzzy-time`);
  }

  // ---- scoring ------------------------------------------------------------
  // v1.7.0: bound-based early exit (see docs/PERFORMANCE-AUDIT). Every score is
  //   salience × decay × tagAffinity(≤3) × lexicalBoost(≤1) × association(≤1)
  //   × timeBoost(≤1.3) × handoff(≤1)
  // so `salience × 3.9` is a hard upper bound. We visit candidates in salience
  // DESC order and stop as soon as that bound cannot beat the current k-th score.
  // Pinned hits bypass pruning: they must be scored and returned first.
  const halfLife = policy.decay.halfLifeDays;
  const floor = policy.decay.floor;
  const topKSort = (left, right) => right.score - left.score || left.eventId.localeCompare(right.eventId);
  let scored = [];
  let pruned = 0;
  const pruning = [];
  const deferred = [];
  for (const eventId of candidates) {
    const event = eventById.get(eventId);
    if (!event) continue;
    if (event.pinned === true) {
      deferred.push(eventId);
      continue;
    }
    pruning.push({ eventId, salience: Number(event.salience) || 0 });
  }
  pruning.sort((left, right) => right.salience - left.salience || left.eventId.localeCompare(right.eventId));
  // v1.11.24 (P13.M1): the salience-ordered loop below stops early (bound pruning) and
  // could skip a text-matching event entirely. Score text matches FIRST so a match is
  // never "not considered" just because it sits past the cap.
  const lexicalFirst = [];
  if (text && !degraded) {
    const limit = Math.min(index.events.length, policy.retrieval.maxScannedEvents);
    const requireTag = queryTags.length > 0;
    for (let i = 0; i < limit; i += 1) {
      const event = index.events[i];
      if (!event || event.pinned === true) continue;
      if (requireTag) {
        const eventTags = Array.isArray(event.tags) ? event.tags.map((tag) => tag.tag ?? tag) : [];
        if (!queryTags.some((tag) => eventTags.includes(tag))) continue;
      }
      const match = textMatchScore(text, event.content);
      if (match > 0) lexicalFirst.push({ eventId: event.eventId, match });
    }
    lexicalFirst.sort((a, b) => b.match - a.match || a.eventId.localeCompare(b.eventId));
  }
  const scoreOne = (event, affinityValue) => {
    const eventId = event.eventId;
    const tags = event.tags.map((t) => t.tag);
    const monthly = tags.includes(MONTHLY_TAG);
    // v1.5.4: internal handoff summaries are heavily down-ranked, never banned.
    // Without this a 0.9-salience recursive summary outranks real facts on almost
    // every query (the exact incident that motivated this patch).
    const handoffInternal = tags.includes(HANDOFF_INTERNAL_TAG);
    const handoffFactor = handoffInternal ? HANDOFF_INTERNAL_PENALTY : 1;
    // A monthly memo is a stable summary, not a fading episode: no decay at all,
    // and a small boost when the query is about a fuzzy historical period.
    // v1.5.6: pinned records never decay either — they are lessons, not episodes.
    // v1.5.7: a per-record decay multiplier (generic; no tag inspection anywhere)
    // stretches/shrinks the effective half-life for this event only.
    const pinned = event.pinned === true;
    const eventHalfLife =
      Number.isFinite(event.decayRate) && event.decayRate > 0 ? halfLife / event.decayRate : halfLife;
    const decay = monthly || pinned
      ? 1
      : decayFactor({
          eventTime: event.anchorTime ?? event.eventTime,
          lastReinforcedAt: event.lastReinforcedAt,
          now,
          halfLifeDays: eventHalfLife,
          floor,
        });
    const tagScore = affinityValue;
    const tagAffinity = 1 + Math.min(2, tagScore);
    const lexical = text ? textMatchScore(text, event.content) : 0;
    // v1.11.24 (P13.M1): a full lexical match must clearly outrank "no match at equal
    // salience" — the old 0.6..1.0 range let eventId tie-breaking decide.
    const lexicalBoost = text ? 0.3 + 0.7 * lexical : 1;
    const association = associationOf.get(eventId) ?? null;
    const associationFactor = association ? association.penalty : 1;
    // v1.6.9 (module 2.2): a recent-window boost. Under fixed salience/decay a
    // week-old fact and a turn-old fact score the same; the caller passes the epoch
    // range of the last N turns, and everything inside it earns 1.2×–1.5× by how
    // close to "now" it sits. Outside the window nothing changes, and the monthly
    // fuzzy-time boost is combined with `max` so no record can stack two boosts.
    let timeBoost = monthly && text && FUZZY_TIME_RE.test(text) ? 1.3 : 1;
    if (recentWindow && Number.isFinite(recentWindow.start) && Number.isFinite(recentWindow.end)) {
      const anchor = Number(event.anchorTime ?? event.eventTime);
      const span = recentWindow.end - recentWindow.start;
      if (Number.isFinite(anchor) && anchor >= recentWindow.start && span > 0) {
        const closeness = clamp((anchor - recentWindow.start) / span, 0, 1);
        timeBoost = Math.max(timeBoost, RECENT_BOOST_MIN + (RECENT_BOOST_MAX - RECENT_BOOST_MIN) * closeness);
      }
    }
    const score = event.salience * decay * tagAffinity * lexicalBoost * associationFactor * timeBoost * handoffFactor;
    // v1.11.28 (P13.3): point at the exact sentence that matched, when there is a text query.
    let matchWindow = null;
    if (text && lexical > 0) {
      for (const window of sentenceWindows(event.content)) {
        const windowScore = textMatchScore(text, window.text);
        if (windowScore > 0 && (!matchWindow || windowScore > matchWindow.score)) {
          matchWindow = { ...window, score: windowScore };
        }
      }
    }
    return {
      eventId,
      eventTime: event.eventTime,
      anchorTime: Number(event.anchorTime ?? event.eventTime) || 0,
      day: event.day ?? blockByEvent.get(eventId) ?? null,
      score,
      salience: event.salience,
      decay,
      tagAffinity: round(tagAffinity, 4),
      lexical: round(lexical, 4),
      tags,
      monthly,
      ...(event.pinned === true ? { pinned: true } : {}),
      ...(association ? { association } : {}),
      // Marks the two hits that exist because the caller insisted on an oversized
      // tag, so the model knows this is a bounded preview, not the answer set.
      ...(oversizedRecentIds.has(eventId) ? { oversizedRecent: true } : {}),
      reinforcementCount: event.reinforcementCount ?? 0,
      ...(event.media ? { media: event.media } : {}),
      snippet: snippet(event.content, 400),
      ...(matchWindow ? { charStart: matchWindow.charStart, charEnd: matchWindow.charEnd, windowText: matchWindow.text } : {}),
    };
  };
  // Keep the best k (k = topK) so the pruning bound is exact, not approximate.
  let best = [];
  // v1.11.24: lexical matches are scored before the salience-ordered sweep.
  const lexicalSeen = new Set();
  for (const entry of lexicalFirst.slice(0, Math.max(topK * 4, 1))) {
    const event = eventById.get(entry.eventId);
    if (!event) continue;
    lexicalSeen.add(entry.eventId);
    best.push(scoreOne(event, affinity.get(entry.eventId) ?? 0));
    best.sort(topKSort);
    if (best.length > topK) best = best.slice(0, topK);
  }
  for (let index = 0; index < pruning.length; index += 1) {
    const { eventId, salience } = pruning[index];
    if (lexicalSeen.has(eventId)) continue;
    // `bound <` (strict): a tie must still be visited so eventId tie-breaking is exact.
    if (best.length >= topK && salience * PRUNE_BOUND_FACTOR < best[best.length - 1].score) {
      pruned = pruning.length - index;
      break;
    }
    const event = eventById.get(eventId);
    if (!event) continue;
    best.push(scoreOne(event, affinity.get(eventId) ?? 0));
    best.sort(topKSort);
    if (best.length > topK) best = best.slice(0, topK);
  }
  // Pinned hits are never pruned; score them all and merge (pinned-first later).
  for (const eventId of deferred) {
    const event = eventById.get(eventId);
    if (!event) continue;
    scored.push(scoreOne(event, affinity.get(eventId) ?? 0));
  }
  scored.push(...best);
  base.pruned = pruned;
  if (pruned > 0) base.notes.push(`pruned:${pruned}`);


  scored.sort((a, b) => b.score - a.score || a.eventId.localeCompare(b.eventId));
  // v1.5.6: a pinned record that matches the query is returned FIRST, before any
  // higher-scoring episode — that is the whole point of "pinned".
  if (scored.some((hit) => hit.pinned === true)) {
    scored = [
      ...scored.filter((hit) => hit.pinned === true),
      ...scored.filter((hit) => hit.pinned !== true),
    ];
    base.notes.push(`pinned-first:${scored.filter((hit) => hit.pinned === true).length}`);
  }
  if (scored.length > policy.retrieval.maxScannedEvents) {
    base.notes.push(`scan-capped:${policy.retrieval.maxScannedEvents}`);
    scored = scored.slice(0, policy.retrieval.maxScannedEvents);
  }

  const minScore = policy.candidates.minScore;
  // v1.11.26 (P13.M2): a text query must not be answered with "closest noise". Keep a hit
  // only when the text actually matched (lexical > 0), a tag matched, or it is pinned.
  let filtered = scored.filter((hit) => hit.pinned === true || hit.score >= minScore);
  if (text) {
    filtered = filtered.filter(
      (hit) => (hit.lexical ?? 0) > 0 || (hit.tagAffinity ?? 1) > 1 || hit.pinned === true || hit.monthly === true,
    );
  }
  const bestLexical = Math.max(lexicalFirst[0]?.match ?? 0, ...scored.map((hit) => hit.lexical ?? 0));
  const noMatch =
    text.length > 0 && filtered.length === 0 && scored.length > 0 && bestLexical < NO_MATCH_LEXICAL_FLOOR;
  if (noMatch) base.notes.push('no-match');
  if (filtered.length === 0 && scored.length > 0 && !noMatch) {
    // Never silently return nothing when there is a legitimate non-text reason: return it,
    // say so. With a text query and no lexical evidence we do NOT resurrect noise.
    filtered = scored;
    base.notes.push(`min-score-relaxed:${minScore}`);
  }

  // v1.12.1 (P13.2): optional multi-route fusion for text queries. The min-score filter
  // already ran on the weighted score; RRF only re-orders the survivors (pinned wins).
  const fusionMode = policy.retrieval?.fusion === 'rrf' && text.length > 0;
  let ordered = fusionMode ? reciprocalRankFusion(filtered, { k: policy.retrieval.rrfK ?? 60 }) : filtered;
  // v1.20.0 (P6-anchor): query's hard identifiers (versions/error codes/paths/flags)
  // are a stronger intent than generic bigram overlap. Stable: pinned first, then by
  // number of matched hard anchors, then the previous order (weighted score or RRF).
  const hardAnchors = text.length > 0 ? extractHardAnchors(text) : [];
  const queryConstraints = text.length > 0 ? detectQueryConstraints(text) : null;
  if (queryConstraints?.strict) {
    base.notes.push(`query-constraint:${hardAnchors.length > 0 ? 'anchors' : 'negation'}`);
  }
  if (hardAnchors.length > 0) {
    ordered = ordered
      .map((hit, index) => {
        const matched = anchorMatches(hardAnchors, eventById.get(hit.eventId)?.content ?? '');
        return { hit, index, matched };
      })
      .sort((a, b) => Number(b.hit.pinned === true) - Number(a.hit.pinned === true)
        || b.matched.length - a.matched.length
        || a.index - b.index)
      .map(({ hit, matched }) => (matched.length > 0 ? { ...hit, exactAnchors: matched } : hit));
    // v1.20.2 (P6-query): strict short-circuit — when a hard identifier is present,
    // hits that actually contain it are the whole candidate set (if there are any).
    if (queryConstraints?.strict) {
      const anchoredOnly = ordered.filter((hit) => (hit.exactAnchors?.length ?? 0) > 0);
      if (anchoredOnly.length > 0) ordered = anchoredOnly;
    }
  } else if (queryConstraints?.strict) {
    // Negation-only strict query: tag-only/no-lexical noise must not displace text hits.
    const lexicalOnly = ordered.filter((hit) => (hit.lexical ?? 0) > 0 || hit.pinned === true);
    if (lexicalOnly.length > 0) ordered = lexicalOnly;
  }
  ordered = ordered.map((hit) => ({ ...hit, whyMatched: explainHit(hit) }));
  const hits = ordered.slice(0, topK).map((hit) => ({
    ...hit,
    score: round(hit.score, 6),
  }));

  if (hits.length === 0) base.notes.push('no-candidates');

  // v1.19.0 (p5-abstain): conservative evidence-support hint. Hits stay intact;
  // only flag + annotate so the model can treat them as weak leads.
  let evidenceSupport = null;
  if (text.length > 0 && hits.length > 0) {
    const hitContents = hits.map((hit) => eventById.get(hit.eventId)?.content ?? '');
    evidenceSupport = assessEvidenceSupport(text, hitContents);
    if (evidenceSupport?.lowSupport) {
      base.notes.push(`low-support:missing-anchor:${evidenceSupport.missing.join(',')}`);
    }
  }

  return {
    ...base,
    mode,
    degradedReason,
    hits,
    ...(text.length > 0 ? { noMatch } : {}),
    ...(evidenceSupport ? { evidenceSupport } : {}),
    ...(evidenceSupport?.lowSupport ? { needsMoreEvidence: true } : {}),
    semantic: semanticHits,
    tempSemantic: tempHits,
    oversizedTagHints,
    // v1.6.9: the 1-hop projection. `hits` keeps its shape; this is the extra,
    // explicitly-labelled associative material (tag summaries + the seed that pulled
    // them in), so a caller that ignores it loses nothing.
    associative: {
      hops,
      tags: [...associativeTags].sort(),
      // v1.6.9: `associativeSeeds` holds TAGS (strings), so the neighbours are checked
    // against the tag itself — reading `entry.via` here silently reported no seeds.
    seeds: hops >= 1 ? associativeSeeds.filter((tag) => adjacency instanceof Map && adjacency.has(tag)) : [],
      semantic: associativeSemantic,
    },
    ...(recentWindow ? { recentWindow } : {}),
    scanned: {
      blocks: blocks.length,
      candidates: candidates.size,
      scored: scored.length,
      tagHits: tagHits.size,
      associations: associationSeeds.length,
      monthly: scored.filter((hit) => hit.monthly).length,
    },
    candidateTags: [...tagHits.keys()].sort(),
  };
}

/**
 * Super-tag detection for the forensic layer (v1.5.0).
 *
 * `deepRaw` without a time window is an unbounded scan of raw turns. When the query
 * names a tag carried by more than `threshold` events, that scan is the tag
 * explosion one layer down — so Memory.deepRaw refuses and demands a window, using
 * this list to say WHY and which tags are responsible.
 *
 * A tag can be named two ways and both count: an explicit `tags` entry, or a token
 * in the free text (canonicalised through the index's own alias map, so a synonym
 * cannot slip past the gate). Pure read: a missing or partial index means "no super
 * tags", never a throw — the gate must not turn a degraded index into a failed call.
 */
export function superTagAssociations({ index, text = '', tags = [], threshold = SUPER_TAG_THRESHOLD } = {}) {
  if (!index || typeof index !== 'object' || !index.tags || typeof index.tags !== 'object') return [];
  const limit = Number.isFinite(threshold) ? threshold : SUPER_TAG_THRESHOLD;
  try {
    const aliases = index.aliases ?? {};
    const canonicalise = (tag) => {
      const token = normaliseTagToken(tag);
      if (!token) return '';
      return aliases[token] ?? token;
    };
    const explicit = Array.isArray(tags) ? tags : tags ? [tags] : [];
    const candidates = new Set([...explicit.map(canonicalise), ...tokenize(text).map(canonicalise)].filter(Boolean));
    const found = [];
    for (const tag of candidates) {
      const eventCount = Number(index.tags[tag]?.eventCount);
      if (!Number.isFinite(eventCount) || eventCount <= limit) continue;
      found.push({ tag, eventCount });
    }
    found.sort((a, b) => b.eventCount - a.eventCount || a.tag.localeCompare(b.tag));
    return found;
  } catch {
    return [];
  }
}

/**
 * Semantic layer retrieval. Patterns outlive episodes, so they are scored on their
 * own slower curve and carry confidence instead of salience.
 */
export function rankSemantic({ semantic, queryTags, text, now, policy, limit = 3 }) {
  if (!Array.isArray(semantic) || semantic.length === 0) return [];
  const querySet = new Set(queryTags);
  const scored = [];
  for (const summary of semantic) {
    const tagOverlap = (summary.tags ?? []).filter((tag) => querySet.has(normaliseTagToken(tag))).length;
    const lexical = text ? similarity(text, `${summary.title ?? ''} ${summary.text ?? ''}`) : 0;
    if (queryTags.length > 0 && tagOverlap === 0 && lexical === 0) continue;
    if (queryTags.length === 0 && text && lexical === 0) continue;
    const decay = decayFactor({
      eventTime: summary.updatedAt ?? summary.firstSeenAt ?? now,
      now,
      halfLifeDays: policy.decay.semanticHalfLifeDays,
      floor: policy.decay.floor,
    });
    const confidence = Number.isFinite(summary.confidence) ? summary.confidence : 0.5;
    scored.push({
      summaryId: summary.summaryId,
      title: summary.title,
      text: snippet(summary.text ?? '', 400),
      confidence: round(confidence, 4),
      decay,
      tags: summary.tags ?? [],
      updatedAt: summary.updatedAt ?? null,
      score: round(confidence * decay * (1 + tagOverlap + lexical), 6),
    });
  }
  scored.sort((a, b) => b.score - a.score || String(a.summaryId).localeCompare(String(b.summaryId)));
  return scored.slice(0, limit);
}

/**
 * L2.5 retrieval: quarantined trends are retrievable but deliberately
 * disadvantaged. Three guards travel with every hit:
 *   - `priority: 'temp'` so a caller can filter them out wholesale;
 *   - `penalty` (policy.temp.retrievalPenalty) applied to the score;
 *   - `expiresAt` / `ttlDays` so the caller can see the hypothesis is on a clock.
 * Expired entries are not served at all — they are awaiting adjudication, and
 * serving them would make the TTL a lie.
 */
export function rankTempSemantic({ tempEntries = [], queryTags = [], text = '', now, policy, limit = 3 }) {
  if (!Array.isArray(tempEntries) || tempEntries.length === 0) return [];
  const penalty = policy.temp?.retrievalPenalty ?? 0.4;
  const querySet = new Set(queryTags);
  const scored = [];

  for (const entry of tempEntries) {
    if (entry.status && entry.status !== 'temp') continue;
    if (Number.isFinite(entry.expiresAt) && now >= entry.expiresAt) continue;
    const tags = entry.tags ?? [];
    const tagOverlap = tags.filter((tag) => querySet.has(normaliseTagToken(tag))).length;
    const lexical = text ? similarity(text, entry.content ?? '') : 0;
    if (queryTags.length > 0 && tagOverlap === 0 && lexical === 0) continue;
    if (queryTags.length === 0 && text && lexical === 0) continue;
    const decay = decayFactor({
      eventTime: entry.createdAt ?? entry.lastHitAt ?? now,
      now,
      halfLifeDays: policy.decay.halfLifeDays,
      floor: policy.decay.floor,
    });
    // 0.5 base: a quarantine entry is a hypothesis, never evidence.
    scored.push({
      tempId: entry.tempId,
      status: 'temp',
      priority: 'temp',
      content: snippet(entry.content ?? '', 400),
      tags,
      hitCount: entry.hitCount ?? 0,
      ttlDays: entry.ttlDays ?? policy.temp?.ttlDays ?? 30,
      expiresAt: entry.expiresAt ?? null,
      decay,
      penalty,
      score: round(0.5 * (1 + tagOverlap + lexical) * decay * penalty, 6),
    });
  }

  scored.sort((a, b) => b.score - a.score || String(a.tempId).localeCompare(String(b.tempId)));
  return scored.slice(0, limit);
}
