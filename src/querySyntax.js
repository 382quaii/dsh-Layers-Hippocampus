/**
 * v1.16.4 — optional search syntax for memory_recall's indexed path.
 *
 * It is sugar only: plain text keeps working exactly as before, and anything not
 * recognised as an operator stays part of the text. Operators (case-insensitive):
 *
 *   tag:lesson:npm-publish        required tag (multiple tag filters = any-of, OR)
 *   -tag:task:old                 exclude a tag
 *   before:2026-12-16             only hits on/before (date → end of that local day)
 *   after:2026-12-16              only hits on/after  (date → start of that local day)
 *   within:7d                     after = now - 7d (d / h / m)
 *   pinned:true | false           only pinned (or only unpinned)
 *   limit:10                      override top_k
 *   "exact phrase"                quoted terms are joined back into the text phrase
 *
 * `OR` between tag: filters is a no-op because tag filters are any-of. `OR` between
 * plain words is not a boolean operator: it is kept as a literal token.
 */

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DURATION = /^(\d+)([dhm])$/i;

function startOfLocalDay(y, m, d) {
  const date = new Date(Number(y), Number(m) - 1, Number(d), 0, 0, 0, 0);
  return date.getTime();
}

function boundToEpoch(value, side) {
  const v = String(value ?? '').trim();
  const dateOnly = DATE_ONLY.exec(v);
  if (dateOnly) {
    const start = startOfLocalDay(dateOnly[1], dateOnly[2], dateOnly[3]);
    if (!Number.isFinite(start)) return null;
    // end of the local day for `before`, start for `after`
    return side === 'before' ? start + 24 * 3600 * 1000 - 1 : start;
  }
  const parsed = Date.parse(v);
  return Number.isFinite(parsed) ? parsed : null;
}

function durationToEpoch(value, now) {
  const match = DURATION.exec(String(value ?? '').trim());
  if (!match) return null;
  const unit = { d: 86400000, h: 3600000, m: 60000 }[match[2].toLowerCase()];
  return now - Number(match[1]) * unit;
}

/** Split on whitespace while keeping "quoted phrases" together. */
function tokenize(input) {
  const tokens = [];
  const re = /"([^"]*)"|(\S+)/g;
  let match;
  while ((match = re.exec(input))) {
    tokens.push({ quoted: match[1] !== undefined, value: match[1] !== undefined ? match[1] : match[2] });
  }
  return tokens;
}

export function parseRecallQuery(input = '', now = Date.now()) {
  const raw = String(input ?? '');
  const tokens = tokenize(raw);
  const tags = [];
  const excludeTags = [];
  const terms = [];
  let before = null;
  let after = null;
  let pinned = null;
  let limit = null;
  let usedSyntax = false;
  let ignored = 0;

  for (const token of tokens) {
    if (token.quoted) {
      if (token.value.trim()) terms.push(token.value.trim());
      continue;
    }
    const value = token.value;
    if (/^OR$/i.test(value)) {
      // Tags are already any-of; OR between tag filters is covered by that.
      if (tags.length > 0) continue;
      terms.push(value);
      continue;
    }
    const minus = /^-tag:(.+)$/i.exec(value);
    if (minus) {
      excludeTags.push(minus[1].trim());
      usedSyntax = true;
      continue;
    }
    const tag = /^tag:(.+)$/i.exec(value);
    if (tag) {
      tags.push(tag[1].trim());
      usedSyntax = true;
      continue;
    }
    const limitMatch = /^(?:limit|top_k):(\d+)$/i.exec(value);
    if (limitMatch) {
      limit = Number(limitMatch[1]);
      usedSyntax = true;
      continue;
    }
    const pinnedMatch = /^pinned:(true|false)$/i.exec(value);
    if (pinnedMatch) {
      pinned = pinnedMatch[1].toLowerCase() === 'true';
      usedSyntax = true;
      continue;
    }
    const beforeMatch = /^before:(.+)$/i.exec(value);
    if (beforeMatch) {
      const relative = durationToEpoch(beforeMatch[1], now);
      const epoch = relative ?? boundToEpoch(beforeMatch[1], 'before');
      if (epoch !== null) {
        before = before === null ? epoch : Math.min(before, epoch);
        usedSyntax = true;
      } else ignored += 1;
      continue;
    }
    const afterMatch = /^after:(.+)$/i.exec(value);
    if (afterMatch) {
      const relative = durationToEpoch(afterMatch[1], now);
      const epoch = relative ?? boundToEpoch(afterMatch[1], 'after');
      if (epoch !== null) {
        after = after === null ? epoch : Math.max(after, epoch);
        usedSyntax = true;
      } else ignored += 1;
      continue;
    }
    const withinMatch = /^within:(.+)$/i.exec(value);
    if (withinMatch) {
      const epoch = durationToEpoch(withinMatch[1], now);
      if (epoch !== null) {
        after = after === null ? epoch : Math.max(after, epoch);
        usedSyntax = true;
      } else ignored += 1;
      continue;
    }
    terms.push(value);
  }

  // An operator token we could not parse is still an operator token: the leftover
  // bare terms become the query text (e.g. `before:bogus 关键词` searches 关键词).
  const hadOperatorToken = usedSyntax || ignored > 0;
  return {
    text: hadOperatorToken ? terms.join(' ').trim() : raw.trim(),
    tags: [...new Set(tags.filter(Boolean))],
    excludeTags: [...new Set(excludeTags.filter(Boolean))],
    before,
    after,
    pinned,
    limit,
    usedSyntax: hadOperatorToken,
    ignoredOperators: ignored,
  };
}
