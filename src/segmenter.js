/**
 * v1.11.25 — optional Chinese dictionary segmentation (interface only).
 *
 * We do NOT ship a dictionary: the operator downloads one and points
 * `retrieval.segmenterPath` at it. Format: UTF-8, one word per line, `#` comments allowed.
 * When disabled or missing, the recall path stays on the pure bigram scorer.
 *
 * Design note: segmentation trades typo tolerance for semantic precision. The scorer keeps
 * bigram as a floor (`max(bigram, 0.4*bigram + 0.6*word)`), so a dictionary can only help.
 */
import fs from 'node:fs';

/** Longest-match forward segmentation over a fixed word set. Pure and dependency-free. */
export function createDictionarySegmenter(words, { maxWordLen = 12 } = {}) {
  const dict = new Set(
    (Array.isArray(words) ? words : [])
      .map((word) => String(word ?? '').trim().toLowerCase())
      .filter((word) => word.length > 0),
  );
  if (dict.size === 0) return null;
  let longest = 1;
  for (const word of dict) longest = Math.max(longest, word.length);
  const limit = Math.max(1, Math.min(maxWordLen, longest));
  return {
    size: dict.size,
    maxWordLen: limit,
    segment(text) {
      const source = String(text ?? '').toLowerCase();
      const out = [];
      let i = 0;
      while (i < source.length) {
        let matched = null;
        for (let len = Math.min(limit, source.length - i); len >= 2; len -= 1) {
          const candidate = source.slice(i, i + len);
          if (dict.has(candidate)) {
            matched = candidate;
            break;
          }
        }
        if (matched) {
          out.push(matched);
          i += matched.length;
        } else {
          out.push(source[i]);
          i += 1;
        }
      }
      return out;
    },
  };
}

/**
 * Load a user-provided dictionary file. Returns null (never throws) on any failure; callers
 * keep the bigram path and log the reason.
 */
export function loadDictionarySegmenter(filePath, { logger = null, maxWords = 200_000 } = {}) {
  if (typeof filePath !== 'string' || !filePath.trim()) return { segmenter: null, reason: 'no-path' };
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const words = [];
    for (const line of raw.split(/\r?\n/)) {
      const word = line.split('#')[0].trim();
      if (!word || word.length > 32) continue;
      words.push(word);
      if (words.length >= maxWords) break;
    }
    const segmenter = createDictionarySegmenter(words);
    if (!segmenter) return { segmenter: null, reason: 'empty-dictionary' };
    return { segmenter, reason: null };
  } catch (error) {
    logger?.warn?.(`hippocampus: dictionary segmenter unavailable (${String(error?.code || error?.message || error)})`);
    return { segmenter: null, reason: 'unreadable' };
  }
}
