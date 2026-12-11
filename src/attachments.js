/**
 * v1.12.7: attachment descriptors → L1 episodes.
 *
 * Raw keeps the descriptor line; this builds a tiny searchable projection so
 * `memory_recall` can answer "那张架构图 / 报告.docx / demo.mp4 / 录音.mp3 / 素材.zip"
 * without deep_raw. Pure function: no I/O, no clock, no store access.
 *
 * Kind inference is deliberately broader than the provider block type: a generic
 * `file` block carrying `audio/mpeg` or `application/zip` must still be findable.
 */
const MEDIA_KINDS = ['image', 'video', 'audio', 'document'];
const EXPLICIT_KIND = { pdf: 'document', document: 'document', image: 'image', video: 'video', audio: 'audio' };
const EXT_KIND = {
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image', svg: 'image', heic: 'image',
  mp4: 'video', mov: 'video', webm: 'video', mkv: 'video', avi: 'video',
  mp3: 'audio', wav: 'audio', m4a: 'audio', ogg: 'audio', flac: 'audio', aac: 'audio', opus: 'audio',
  pdf: 'document', doc: 'document', docx: 'document', xls: 'document', xlsx: 'document',
  ppt: 'document', pptx: 'document', odt: 'document', ods: 'document', odp: 'document',
  csv: 'document', txt: 'document', md: 'document', rtf: 'document', epub: 'document',
  zip: 'archive', '7z': 'archive', rar: 'archive', gz: 'archive', tgz: 'archive', tar: 'archive',
};

function kindFromMime(mime) {
  const value = String(mime ?? '').toLowerCase();
  if (value.startsWith('image/')) return 'image';
  if (value.startsWith('video/')) return 'video';
  if (value.startsWith('audio/')) return 'audio';
  if (value.startsWith('application/pdf')) return 'document';
  if (value.startsWith('text/')) return 'document';
  if (/(word|excel|powerpoint|officedocument|opendocument)/.test(value)) return 'document';
  if (/(zip|compressed|7z|x-rar|x-tar)/.test(value)) return 'archive';
  return null;
}

export function inferAttachmentKind(type, mime, name) {
  const explicit = EXPLICIT_KIND[String(type ?? '').toLowerCase()];
  if (explicit) return explicit;
  const byMime = kindFromMime(mime);
  if (byMime) return byMime;
  const ext = name ? /\.([A-Za-z0-9]{1,8})$/.exec(name) : null;
  if (ext) return EXT_KIND[ext[1].toLowerCase()] ?? null;
  return null;
}

export function attachmentEpisodesFrom(turn, { sessionId = null, seq = null, now = Date.now() } = {}) {
  const text = typeof turn?.text === 'string' ? turn.text : '';
  if (!text.includes('[附件:')) return [];
  const lines = text.split('\n').filter((line) => line.startsWith('[附件:'));
  const episodes = [];
  for (const line of lines) {
    const typeMatch = /^\[附件:([^,\]]+)/.exec(line);
    const mimeMatch = /^\[附件:[^,]+, (["']?)([^,"'\]]+)\1(?:,|\])/.exec(line);
    const nameMatch = /name=([^,\]]+)/.exec(line);
    const srcMatch = /src=([^,\]]+)/.exec(line);
    const type = typeMatch ? typeMatch[1].trim() : 'attachment';
    const mime = mimeMatch ? mimeMatch[2].trim() : null;
    const name = nameMatch ? nameMatch[1].trim() : null;
    const src = srcMatch ? srcMatch[1].trim() : null;

    const extMatch = name ? /\.([A-Za-z0-9]{1,8})$/.exec(name) : null;
    const kind = inferAttachmentKind(type, mime, name);
    const tag = extMatch ? `file:${extMatch[1].toLowerCase()}` : `attachment:${kind ?? type}`;
    const mediaType = kind && MEDIA_KINDS.includes(kind) ? kind : null;
    const absolute = typeof src === 'string' && (/^https?:\/\//i.test(src) || /^([A-Za-z]:[\\/]|\\\\)/.test(src));
    const mediaUrl = mediaType && absolute ? src : null;
    const origin = [sessionId ? `session=${sessionId}` : null, seq ? `seq=${seq}` : null].filter(Boolean).join(' ');

    const kindHint = kind ? `[类别:${kind}]` : '';
    episodes.push({
      content: `${line}${kindHint ? ` ${kindHint}` : ''}${origin ? `（来源 ${origin}）` : ''}`,
      tags: ['attachment', tag, ...(kind && !extMatch ? [`attachment:${kind}`] : [])],
      salience: 0.45,
      eventTime: now,
      ...(mediaUrl ? { mediaUrl, mediaType } : {}),
    });
  }
  return episodes;
}
