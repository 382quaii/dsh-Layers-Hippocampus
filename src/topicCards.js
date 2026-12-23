/**
 * v1.18.10 — 段记索引卡（topic cards）: a cheap, rule-based index of the conversation record.
 *
 * NOT a summary and no model call: episodes sorted by time are grouped when the gap between
 * neighbours is <= gapMinutes (default 45m), then each group becomes a one-line card:
 *   time range · 条数 · top tags/topics · one-line clue · pointer eventIds
 * Long conversations get more / longer cards; short chats still get one card per burst if they
 * have >= minEpisodes episodes. Cards are a derived index and can always be rebuilt.
 */

const INTERNAL_TAG = /^(status:|session:|ingest:|check:|l2-merged$|dream$|lesson:)/i;

function tagName(t) { return typeof t === 'string' ? t : t && t.tag; }

export function buildTopicCards(episodes, { gapMinutes = 45, minEpisodes = 2, maxCards = 300, now = Date.now() } = {}) {
  const gapMs = Math.max(1, gapMinutes) * 60 * 1000;
  const list = [];
  for (const ep of episodes ?? []) {
    if (!ep || !ep.event_id || typeof ep.content !== 'string') continue;
    const time = Number(ep.event_time ?? ep.log_time ?? 0);
    if (!Number.isFinite(time) || time <= 0) continue;
    list.push({ id: ep.event_id, time, content: ep.content, tags: Array.isArray(ep.tags) ? ep.tags : [] });
  }
  list.sort((a, b) => a.time - b.time);

  const groups = [];
  let current = [];
  for (const ep of list) {
    if (current.length > 0 && ep.time - current[current.length - 1].time > gapMs) {
      groups.push(current);
      current = [];
    }
    current.push(ep);
  }
  if (current.length > 0) groups.push(current);

  const cards = [];
  for (const group of groups) {
    if (group.length < minEpisodes) continue;
    const counts = new Map();
    for (const ep of group) {
      for (const rawTag of ep.tags) {
        const name = tagName(rawTag);
        if (!name || INTERNAL_TAG.test(name)) continue;
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
    const topTags = [...counts.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, 4).map(([name, n]) => ({ tag: name, count: n }));
    const first = group[0];
    const clueSource = group.find((ep) => ep.content.trim().length > 0)?.content ?? '';
    const clue = clueSource.replace(/\s+/g, ' ').trim().slice(0, 64);
    cards.push({
      startAt: group[0].time,
      endAt: group[group.length - 1].time,
      count: group.length,
      topTags,
      title: topTags.length > 0 ? topTags.map((t) => t.tag).join(' · ') : clue.slice(0, 30),
      clue,
      eventIds: group.slice(0, 12).map((ep) => ep.id),
    });
  }
  const limited = cards.slice(Math.max(0, cards.length - Math.max(1, maxCards)));
  return { builtAt: now, gapMinutes, minEpisodes, totalCards: cards.length, cards: limited };
}
