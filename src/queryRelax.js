/**
 * v1.17.8 (P0-1) — recall auto-relax plan.
 *
 * Only used when the original query produced ZERO hits. A strict hit never goes
 * through this path (100% old behaviour).
 *
 * Relaxation order (least destructive first):
 *   1. drop-time      —— before/after removed
 *   2. drop-exclude   —— -tag: constraints removed
 *   3. drop-tags      —— tag constraints removed
 *   4. drop-pinned    —— pinned filter removed
 *   5. fewer-terms    —— keep the longest half of whitespace/punctuation-separated terms
 *   6. or-terms       —— try individual terms (longest first)
 *   7. or-bigrams     —— a Chinese run with no spaces: try a handful of CJK bigrams as OR words
 *
 * No pinyin layer: IMEs already do phonetic correction; this is wording tolerance only.
 */

const STOP_CHARS = new Set('的了是在我你他它这那有和就也很要会可吗呢吧啊上下个中为与及或而但并且把被给让对从到');

export function splitTerms(text) {
  return String(text ?? '')
    .split(/[\s,，。；;、|/\\]+/u)
    .map((term) => term.trim())
    .filter(Boolean);
}

function longestTerms(terms, count) {
  return [...terms].sort((a, b) => b.length - a.length).slice(0, Math.max(1, count));
}

/** Chinese bigrams that are not pure stop-char noise; ordered, de-duplicated. */
export function relaxBigrams(text) {
  const runs = String(text ?? '').match(/[\u4e00-\u9fff]+/gu) ?? [];
  const out = [];
  const seen = new Set();
  for (const run of runs) {
    if (run.length < 2) continue;
    for (let i = 0; i + 1 < run.length; i += 1) {
      const gram = run.slice(i, i + 2);
      if (seen.has(gram)) continue;
      if (STOP_CHARS.has(gram[0]) && STOP_CHARS.has(gram[1])) continue;
      seen.add(gram);
      out.push(gram);
    }
  }
  return out;
}

/**
 * Build the ordered list of relaxed query variants (each has a `label`).
 * A variant is cumulative: after "drop-time", later steps keep time dropped.
 */
export function relaxationPlan(base = {}) {
  const cur = {
    text: String(base.text ?? ''),
    tags: [...(base.tags ?? [])],
    excludeTags: [...(base.excludeTags ?? [])],
    before: base.before ?? NaN,
    after: base.after ?? NaN,
    pinned: base.pinned ?? null,
  };
  const plan = [];
  const add = (label) => plan.push({ ...cur, tags: [...cur.tags], excludeTags: [...cur.excludeTags], label });

  if (Number.isFinite(cur.before) || Number.isFinite(cur.after)) {
    cur.before = NaN;
    cur.after = NaN;
    add('drop-time');
  }
  if (cur.excludeTags.length > 0) {
    cur.excludeTags = [];
    add('drop-exclude');
  }
  if (cur.tags.length > 0) {
    cur.tags = [];
    add('drop-tags');
  }
  if (cur.pinned !== null && cur.pinned !== undefined) {
    cur.pinned = null;
    add('drop-pinned');
  }

  const terms = splitTerms(cur.text);
  if (terms.length > 1) {
    cur.text = longestTerms(terms, Math.ceil(terms.length / 2)).join(' ');
    add('fewer-terms');
    for (const term of longestTerms(splitTerms(cur.text), 3)) {
      plan.push({ ...cur, text: term, tags: [], excludeTags: [], label: 'or-term:' + term });
    }
  } else if (terms.length === 1) {
    const grams = relaxBigrams(terms[0]);
    if (grams.length >= 2) {
      const picked = grams.slice(0, 6);
      plan.push({ ...cur, text: picked.join(' '), tags: [], excludeTags: [], label: 'or-bigrams' });
    }
  }
  return plan;
}
