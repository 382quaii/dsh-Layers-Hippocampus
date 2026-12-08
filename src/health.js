/**
 * v1.11.27 (P13.4) — index health inspection.
 *
 * Answers one question: "is what recall reads still the truth?" A generation can be
 * present but behind the log (debounced publish), built under an older retrieval spec,
 * or carrying truncated postings. We surface all three instead of silently under-matching.
 */
import fs from 'node:fs';
import path from 'node:path';

import { RETRIEVAL_SPEC } from './retrieval.js';

/** A generation may lag the log by up to this long before it counts as stale. */
export const INDEX_STALE_GRACE_MS = 60_000;

function latestLogMtime(dir) {
  let latest = 0;
  let file = null;
  if (typeof dir !== 'string' || !dir) return { latest, file };
  const walk = (current) => {
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith('.jsonl')) {
        try {
          const mtime = fs.statSync(full).mtimeMs;
          if (mtime > latest) {
            latest = mtime;
            file = full;
          }
        } catch {
          /* a race with log rotation is not a health failure */
        }
      }
    }
  };
  walk(dir);
  return { latest, file };
}

export function inspectIndexHealth({ view = null, logDir = null, indexDir = null, now = Date.now(), retrievalSpec = RETRIEVAL_SPEC } = {}) {
  const report = {
    ok: false,
    issues: [],
    events: 0,
    activeTags: 0,
    generation: null,
    builtAt: null,
    logLatestMtime: null,
    logLatestFile: null,
    spec: null,
    retrievalSpec,
    truncatedPostings: 0,
    droppedPostings: 0,
    refreshedAt: now,
  };
  if (!view) {
    report.issues.push({ code: 'INDEX_MISSING', hint: 'run memory_admin action=maintain' });
    return report;
  }
  const builtAt = Number(view.builtAt) || 0;
  const { latest, file } = latestLogMtime(logDir);
  report.generation = view.generation ?? null;
  report.builtAt = builtAt || null;
  report.events = Array.isArray(view.events) ? view.events.length : 0;
  report.activeTags = view.activeSet?.entries?.length ?? 0;
  report.spec = view.retrievalSpec ?? null;
  report.logLatestMtime = latest || null;
  report.logLatestFile = file;
  report.truncatedPostings = Number(view.postingsTruncated) || 0;
  report.droppedPostings = Number(view.postingsDropped) || 0;

  const stale = (() => {
    // Prefer the filesystem domain on BOTH sides: manifest mtime vs log mtime. `builtAt`
    // comes from the injected clock and may share no epoch with fs mtimes (tests use a
    // FakeClock), so it is only the fallback when the manifest is unavailable.
    if (typeof indexDir === 'string' && indexDir && view.generation) {
      try {
        const manifest = path.join(indexDir, String(view.generation), 'manifest.json');
        const indexMtime = fs.statSync(manifest).mtimeMs;
        return latest > indexMtime + INDEX_STALE_GRACE_MS;
      } catch {
        /* fall through to builtAt */
      }
    }
    return builtAt > 0 && latest > builtAt + INDEX_STALE_GRACE_MS;
  })();
  if (stale) {
    report.issues.push({ code: 'INDEX_STALE', builtAt, latestLogMtime: latest, file });
  }
  if (Number(view.retrievalSpec) !== retrievalSpec) {
    report.issues.push({ code: 'INDEX_SPEC_MISMATCH', built: view.retrievalSpec ?? null, current: retrievalSpec });
  }
  if (report.events === 0) report.issues.push({ code: 'INDEX_EMPTY' });
  if (report.truncatedPostings > 0) {
    report.issues.push({ code: 'POSTINGS_TRUNCATED', tags: report.truncatedPostings, dropped: report.droppedPostings });
  }
  report.ok = report.issues.length === 0;
  return report;
}
