/**
 * v1.17.9 (P0-2) — 指代补全: a short follow-up ("继续", "上次那个", "它呢") carries
 * almost no lexical signal on its own. Use the PREVIOUS user message(s) of this
 * session as context for the recall query — purely inside dsh-memory, no new tools.
 *
 * Only triggers on short text (<= 30 chars) that contains a deictic/referring word.
 * Long or self-contained queries are untouched.
 */

export const DEICTIC_PATTERN = /(继续|接着|上次|上回|前面|上面|上述|刚才|那个|这个|那些|这些|它们|它|同样|再来|然后呢|接下来|往下|继续做|继续吧|还有呢)/;

const MAX_CURRENT_CHARS = 30;
const MAX_PRIOR_CHARS = 140;

/** Trim punctuation/deictic words from the current follow-up so only real content remains. */
function stripDeictic(text) {
  return String(text ?? '')
    .replace(DEICTIC_PATTERN, ' ')
    .replace(/[？?。!！，,；;：:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {string} currentText   the text the user just typed ("继续", "上次那个呢")
 * @param {string[]} previousUserTexts  earlier user messages of this session (old → new), NOT including current
 * @returns {{applied:boolean, text?:string, original?:string, prior?:string, label?:string}}
 */
export function contextualQuery(currentText, previousUserTexts = [], { maxPriorChars = MAX_PRIOR_CHARS } = {}) {
  const current = String(currentText ?? '').trim();
  if (!current || current.length > MAX_CURRENT_CHARS) return { applied: false };
  if (!DEICTIC_PATTERN.test(current)) return { applied: false };
  const history = (Array.isArray(previousUserTexts) ? previousUserTexts : [])
    .map((item) => String(item ?? '').trim())
    .filter(Boolean);
  if (history.length === 0) return { applied: false };
  // Use the most recent prior message; the tail of a long one is where the subject usually is.
  const prior = history[history.length - 1].slice(-maxPriorChars).trim();
  if (!prior) return { applied: false };
  const residual = stripDeictic(current);
  const text = `${prior} ${residual}`.trim();
  if (!text) return { applied: false };
  return { applied: true, label: 'deictic', original: current, prior, text };
}
