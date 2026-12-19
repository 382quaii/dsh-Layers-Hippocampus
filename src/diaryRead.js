/**
 * v1.17.12 (P0-5) — Dream diary / monthly memo reading for non-work AI.
 *
 * Source of truth (read-only, never writes):
 *   - diary:  view.diary.blocks  (daily L1.5 diary blocks: day, eventCount, tags, cover[].snippet)
 *   - monthly: view.events tagged status:monthly + month:YYYY-MM
 *
 * Exposed as `memory_diary` ONLY when config.diaryTool === true (default false):
 * while off, no tool schema is registered → zero extra prompt tokens.
 */

const MAX_HIGHLIGHT_CHARS = 200;
const MAX_MONTH_CHARS = 1200;

function tagTexts(tags) {
  return (Array.isArray(tags) ? tags : []).map((tag) => (typeof tag === 'string' ? tag : tag?.tag ?? '')).filter(Boolean);
}

function viewOf(memory) {
  try {
    const view = memory?.indexManager?.snapshot?.() ?? memory?.indexStore?.current?.() ?? null;
    return view ?? null;
  } catch {
    return null;
  }
}

function normalizeLimit(limit) {
  const n = Number(limit);
  return Number.isFinite(n) ? Math.max(1, Math.min(10, Math.trunc(n))) : 5;
}

function monthList(view) {
  const set = new Set();
  for (const event of view?.events ?? []) {
    for (const tag of tagTexts(event?.tags)) if (tag.startsWith('month:')) set.add(tag.slice(6));
  }
  for (const block of view?.diary?.blocks ?? []) {
    if (typeof block?.day === 'string' && block.day.length >= 7) set.add(block.day.slice(0, 7));
  }
  return [...set].filter((month) => /^\d{4}-\d{2}$/.test(month)).sort();
}

/**
 * @param {object} memory  the Memory instance (uses indexManager.snapshot())
 * @param {{action?:'list'|'day'|'month', day?:string, month?:string, limit?:number}} args
 */
export function readDiary(memory, { action = 'list', day = null, month = null, limit = 5 } = {}) {
  const view = viewOf(memory);
  if (!view) return { ok: false, found: false, error: 'index-not-ready' };
  const sortByDay = (a, b) => String(a?.day ?? '').localeCompare(String(b?.day ?? ''));
  const blocks = (Array.isArray(view.diary?.blocks) ? [...view.diary.blocks] : []).sort(sortByDay);
  const months = monthList(view);

  const memos = (view.events ?? []).filter((event) => tagTexts(event?.tags).includes('status:monthly'));
  const memoMonths = [...new Set(memos.flatMap((event) => tagTexts(event?.tags).filter((tag) => tag.startsWith('month:')).map((tag) => tag.slice(6))))]
    .filter((month) => /^\d{4}-\d{2}$/.test(month)).sort();

  if (action === 'list') {
    return {
      ok: true,
      action: 'list',
      days: blocks.slice(-60).map((block) => ({ day: block.day, eventCount: block.eventCount ?? 0, tags: (block.tags ?? []).slice(0, 6) })),
      months,
      memoMonths,
      hint: 'action:"day" 看某天（默认最新）；action:"month" 看某月（默认最新有月记的月份）。',
    };
  }

  if (action === 'day') {
    const wanted = typeof day === 'string' && day.trim() ? day.trim() : blocks.length > 0 ? blocks[blocks.length - 1].day : null;
    const block = blocks.find((b) => b.day === wanted) ?? null;
    if (!block) return { ok: true, found: false, action: 'day', day: wanted, note: '没有这一天的日记（可能未生成/未收录）' };
    const n = normalizeLimit(limit);
    return {
      ok: true,
      found: true,
      action: 'day',
      day: block.day,
      eventCount: block.eventCount ?? 0,
      tags: block.tags ?? [],
      highlights: (block.cover ?? []).slice(0, n).map((item) => ({
        eventId: item.eventId,
        snippet: String(item.snippet ?? '').slice(0, MAX_HIGHLIGHT_CHARS),
      })),
      note: 'snippet 只是线索；要全文用 memory_recall({eventId}) 或把 eventId 当文本再 recall。',
    };
  }

  if (action === 'month') {
    const wanted = typeof month === 'string' && month.trim() ? month.trim() : memoMonths.length > 0 ? memoMonths[memoMonths.length - 1] : null;
    if (!wanted) return { ok: true, found: false, action: 'month', note: '还没有月记（每月结束后生成）' };
    const memo = memos.find((event) => tagTexts(event?.tags).includes(`month:${wanted}`));
    if (!memo) return { ok: true, found: false, action: 'month', month: wanted, note: '没有该月的月记（可能未生成）' };
    return {
      ok: true,
      found: true,
      action: 'month',
      month: wanted,
      eventId: memo.eventId,
      content: String(memo.content ?? '').slice(0, MAX_MONTH_CHARS),
      truncated: String(memo.content ?? '').length > MAX_MONTH_CHARS,
    };
  }

  return { ok: false, found: false, error: 'unknown action: use list|day|month' };
}
