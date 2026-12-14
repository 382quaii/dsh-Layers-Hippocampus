/**
 * v1.14.0 (教训层 / procedural lessons).
 *
 * Lessons (`lesson:*` / `rule:*`) must NOT compete with semantic facts for L3's
 * 100-entry LRU. They get their own ledger (`state/lessons.json`), evidence counted
 * only from INDEPENDENT root records (L2/Dream derivatives do not count again), and
 * hard lessons are injected every prompt so they do not depend on recall.
 *
 * Borrowed from SOP.md: trails strengthen on confirmation, dead ends become a hard
 * red shield, soft trails decay; dynamic evidence never pollutes the static text.
 */
import fs from 'node:fs';
import path from 'node:path';

export const LESSON_TAG_RE = /^(lesson|rule):/;

/** Explicitly crowned hard rules (user-confirmed cross-session, expensive to violate). */
export const HARD_LESSON_TAGS = Object.freeze(new Set(['lesson:npm-publish']));

export function lessonTagsOf(tags = []) {
  const list = Array.isArray(tags) ? tags : [];
  return list
    .map((tag) => (typeof tag === 'string' ? tag : tag?.tag ?? tag?.name ?? ''))
    .filter((tag) => LESSON_TAG_RE.test(String(tag)));
}

export function isLessonLike(tags = []) {
  return lessonTagsOf(tags).length > 0;
}

function dayOf(event) {
  const ms = Number(event?.event_time ?? event?.eventTime ?? event?.eventTimeMs ?? event?.log_time ?? 0);
  return ms > 0 ? new Date(ms).toISOString().slice(0, 10) : 'unknown';
}

/**
 * Aggregate lesson records into a rule ledger.
 * Independent evidence = a lesson record that is a ROOT (not l2_merged / dream).
 * Derived records are kept as `derivedRecords` but never count toward strength.
 */
export function buildLessonLedger(events = [], { now = Date.now() } = {}) {
  const groups = new Map();
  for (const event of events) {
    const tags = lessonTagsOf(event?.tags ?? []);
    if (tags.length === 0) continue;
    const meta = event?.meta ?? {};
    const derived = Boolean(meta.l2_merged || meta.dream);
    const id = event?.event_id ?? event?.eventId ?? null;
    const date = dayOf(event);
    for (const tag of tags) {
      if (!groups.has(tag)) groups.set(tag, { tag, derived: 0, pinned: false, evidence: new Map(), sessions: new Set(), texts: [] });
      const group = groups.get(tag);
      if (meta.pinned || meta.merged_pinned) group.pinned = true;
      if (derived) {
        group.derived += 1;
        continue;
      }
      if (id) group.evidence.set(id, date);
      // v1.14.2: session provenance (when present) — distinct sessions are stronger
      // evidence than distinct calendar days; older records fall back to days only.
      if (meta.sourceSession) group.sessions.add(String(meta.sourceSession));
      const content = String(event?.content ?? '').replace(/\s+/g, ' ').trim();
      if (content) group.texts.push({ date, content });
    }
  }

  const rules = [...groups.values()].map((group) => {
    const days = [...new Set([...group.evidence.values()])].sort();
    const evidenceIds = [...group.evidence.keys()];
    const count = evidenceIds.length;
    const dayCount = days.filter((day) => day !== 'unknown').length;
    // v1.14.0: auto-hardening by count proved unsafe (diagnosis hit 3 roots/2 days but is
    // a methodology, not a hard rule). Only explicitly crowned tags are hard for now.
    const hard = HARD_LESSON_TAGS.has(group.tag);
    const status = hard ? 'hard' : count >= 2 ? 'confirmed' : 'candidate';
    // Oldest-first: the original correction usually states the rule most sharply.
    group.texts.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const directives = [];
    for (const entry of group.texts) {
      for (const piece of entry.content.split(/(?<=[。；;！!])|\n/)) {
        const snippet = piece.trim();
        if (!snippet || snippet.length < 8 || snippet.length > 220) continue;
        if (!/(不要|禁止|必须|绝不|不得|切记|绝对不能|只能)/.test(snippet)) continue;
        if (directives.some((known) => known.includes(snippet) || snippet.includes(known))) continue;
        directives.push(snippet);
        if (directives.length >= 2) break;
      }
      if (directives.length >= 2) break;
    }
    const fallback = [...group.texts].sort((a, b) => b.content.length - a.content.length)[0]?.content ?? '';
    return {
      tag: group.tag,
      status,
      hard,
      evidenceCount: count,
      evidenceDays: dayCount,
      evidenceSessions: group.sessions.size,
      evidenceIds,
      derivedRecords: group.derived,
      pinned: group.pinned,
      lastDay: days.length > 0 ? days[days.length - 1] : null,
      title: (directives.length > 0 ? directives.join(' ') : fallback).slice(0, 320),
    };
  });
  rules.sort((a, b) => Number(b.hard) - Number(a.hard) || b.evidenceCount - a.evidenceCount || a.tag.localeCompare(b.tag));
  return { version: 1, builtAt: now, total: rules.length, hardCount: rules.filter((rule) => rule.hard).length, rules };
}

/** Read every JSONL event under the log dir and build the ledger. */
export function buildLessonLedgerFromDir(logDir, options = {}) {
  const events = [];
  const walk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.jsonl')) {
        let text = '';
        try {
          text = fs.readFileSync(full, 'utf8');
        } catch {
          continue;
        }
        for (const line of text.split('\n')) {
          if (!line) continue;
          try {
            events.push(JSON.parse(line));
          } catch {
            /* skip torn line */
          }
        }
      }
    }
  };
  walk(logDir);
  return buildLessonLedger(events, options);
}

/** The always-on, compact block: ONLY hard lessons, capped. */
export function renderHardLessons(ledger, { maxChars = 900 } = {}) {
  const hard = (ledger?.rules ?? []).filter((rule) => rule.hard === true);
  if (hard.length === 0) return '';
  const lines = ['[Hard Lessons · 必须遵守，不依赖 recall]'];
  for (const rule of hard) {
    lines.push(
      `- ${rule.tag}（证据 ${rule.evidenceCount} 条/跨 ${rule.evidenceDays} 天${rule.evidenceSessions > 0 ? `/会话 ${rule.evidenceSessions}` : ''}）: ${rule.title}`,
    );
  }
  return lines.join('\n').slice(0, maxChars);
}
