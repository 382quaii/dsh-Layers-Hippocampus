/**
 * v1.12.6: attachment descriptors → L1 episodes.
 *
 * Raw keeps the descriptor line; this builds a tiny searchable projection so
 * `memory_recall` can answer "那张架构图 / 报告.docx / demo.mp4" without deep_raw.
 * Pure function: no I/O, no clock, no store access.
 */
export function attachmentEpisodesFrom(turn, { sessionId = null, seq = null, now = Date.now() } = {}) {
  const text = typeof turn?.text === 'string' ? turn.text : '';
  if (!text.includes('[附件:')) return [];
  const lines = text.split('\n').filter((line) => line.startsWith('[附件:'));
  const episodes = [];
  for (const line of lines) {
    const typeMatch = /^\[附件:([^,\]]+)/.exec(line);
    const nameMatch = /name=([^,\]]+)/.exec(line);
    const srcMatch = /src=([^,\]]+)/.exec(line);
    const type = typeMatch ? typeMatch[1].trim() : 'attachment';
    const name = nameMatch ? nameMatch[1].trim() : null;
    const src = srcMatch ? srcMatch[1].trim() : null;
    const extMatch = name ? /\.([A-Za-z0-9]{1,8})$/.exec(name) : null;
    const tag = extMatch ? `file:${extMatch[1].toLowerCase()}` : `attachment:${type}`;
    const mediaType = ['image', 'video', 'audio', 'document'].includes(type) ? type : null;
    const absolute = typeof src === 'string' && (/^https?:\/\//i.test(src) || /^([A-Za-z]:[\\/]|\\\\)/.test(src));
    const mediaUrl = mediaType && absolute ? src : null;
    const origin = [sessionId ? `session=${sessionId}` : null, seq ? `seq=${seq}` : null].filter(Boolean).join(' ');
    episodes.push({
      content: `${line}${origin ? `（来源 ${origin}）` : ''}`,
      tags: ['attachment', tag],
      salience: 0.45,
      eventTime: now,
      ...(mediaUrl ? { mediaUrl, mediaType } : {}),
    });
  }
  return episodes;
}
