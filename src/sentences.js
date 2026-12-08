/**
 * v1.11.28 (P13.3) — sentence windows.
 *
 * A recall hit returns the whole event content today; a 400-char summary often has the
 * match buried in one sentence. Windows let callers point at the exact span
 * (`charStart`/`charEnd`) instead of re-reading the record. Pure, bounded, no I/O.
 */
const SENTENCE_END = /[。！？；!?;\n]/g;

/** Split `content` into sentence-sized windows (long sentences hard-cut at maxChars). */
export function sentenceWindows(content, { maxChars = 200 } = {}) {
  const text = String(content ?? '');
  if (!text) return [];
  const limit = Math.max(20, Math.min(2000, Number(maxChars) || 200));
  const cuts = [];
  SENTENCE_END.lastIndex = 0;
  let match;
  while ((match = SENTENCE_END.exec(text))) cuts.push(match.index + 1);
  if (cuts.length === 0 || cuts[cuts.length - 1] !== text.length) cuts.push(text.length);

  const windows = [];
  let cursor = 0;
  for (const end of cuts) {
    let piece = cursor;
    while (end - piece > limit) {
      windows.push({ charStart: piece, charEnd: piece + limit });
      piece += limit;
    }
    windows.push({ charStart: piece, charEnd: end });
    cursor = end;
  }
  return windows.map((window) => ({
    ...window,
    text: text.slice(window.charStart, window.charEnd),
  }));
}
