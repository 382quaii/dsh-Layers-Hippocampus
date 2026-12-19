/**
 * v1.17.0 — Work mode task dossier (L0 "big picture").
 *
 * One small JSON file (state/work.json) maps a session id to the current task doc:
 *   { goal, phase, done[], next[], decisions[], risks[], files[], createdAt, updatedAt }
 *
 * The outline is injected at the top of the per-turn memory state whenever a doc
 * exists for that session. It is deliberately tiny (≤ ~1200 chars) and is a
 * document, not a memory dump. Detail stays in recall / the conversation.
 */
import fs from 'node:fs';
import path from 'node:path';

const MAX_FIELD = 400;
const MAX_LIST_ITEMS = 12;
const MAX_ITEM_CHARS = 240;
const MAX_OUTLINE_CHARS = 1200;
const MAX_DETAIL_CHARS = 2000;
const MAX_TOTAL_DETAIL_CHARS = 8000;

export const WORK_SECTIONS = ['goal', 'phase', 'done', 'next', 'decisions', 'risks', 'files'];
export const WORK_SECTION_LABELS = {
  goal: '目标', phase: '阶段', done: '已完成', next: '下一步', decisions: '关键决定', risks: '风险/未决', files: '相关文件',
};

function fileFor(dataDir) {
  return path.join(String(dataDir ?? ''), 'state', 'work.json');
}

function cleanText(value, max = MAX_FIELD) {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Arrays may arrive as arrays, newline/semicolon-separated strings, or be missing. */
function cleanList(value) {
  if (value === undefined || value === null) return undefined;
  const raw = Array.isArray(value) ? value : [value];
  const items = [];
  for (const entry of raw) {
    const parts = typeof entry === 'string' ? entry.split(/\r?\n|[;；]\s*/) : [entry];
    for (const part of parts) {
      const text = cleanText(typeof part === 'object' && part !== null ? (part.text ?? JSON.stringify(part)) : part, MAX_ITEM_CHARS);
      if (text) items.push(text);
      if (items.length >= MAX_LIST_ITEMS) break;
    }
    if (items.length >= MAX_LIST_ITEMS) break;
  }
  return items;
}

function freshDoc(now) {
  return { goal: '', phase: '', done: [], next: [], decisions: [], risks: [], files: [], codeRefs: [], details: {}, createdAt: now, updatedAt: now };
}

// v1.17.3: L1 details per section. { [section]: text }; null deletes a key.
function cleanDetails(value) {
  if (value === undefined) return undefined;
  const out = {};
  for (const key of Object.keys(value && typeof value === 'object' ? value : {})) {
    if (!WORK_SECTIONS.includes(key)) continue;
    if (value[key] === null) {
      out[key] = null;
    } else {
      const text = String(value[key] ?? '').trim().slice(0, MAX_DETAIL_CHARS);
      out[key] = text || null;
    }
  }
  return out;
}

function readAll(dataDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(fileFor(dataDir), 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.sessions && typeof parsed.sessions === 'object') return parsed;
  } catch {
    /* missing or unreadable file → start empty; never fail a prompt assembly */
  }
  return { version: 1, sessions: {} };
}

function writeAll(dataDir, data) {
  const file = fileFor(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

export function getWorkDoc(dataDir, sessionId) {
  if (!sessionId) return null;
  const data = readAll(dataDir);
  const doc = data.sessions[sessionId];
  return doc && typeof doc === 'object' ? doc : null;
}

/**
 * Merge a patch into the session's dossier. Only supplied fields change; arrays
 * replace (the model is expected to pass the complete list for that field).
 */
export function updateWorkDoc(dataDir, sessionId, patch = {}, now = Date.now()) {
  if (!sessionId) throw new Error('work mode needs a session id');
  const data = readAll(dataDir);
  const base = data.sessions[sessionId] ?? freshDoc(now);
  const next = { ...base };
  for (const key of ['goal', 'phase']) {
    if (patch[key] !== undefined) next[key] = cleanText(patch[key], key === 'phase' ? 40 : MAX_FIELD);
  }
  for (const key of ['done', 'next', 'decisions', 'risks', 'files', 'codeRefs']) {
    const list = cleanList(patch[key]);
    if (list !== undefined) next[key] = list;
  }
  const cleaned = cleanDetails(patch.details);
  if (cleaned !== undefined) {
    const details = { ...(base.details && typeof base.details === 'object' ? base.details : {}) };
    for (const [key, value] of Object.entries(cleaned)) {
      if (value === null) delete details[key];
      else details[key] = value;
    }
    // hard cap the total so L1 can never grow into a dump
    const bounded = {};
    let total = 0;
    for (const key of WORK_SECTIONS) {
      if (!details[key]) continue;
      const room = MAX_TOTAL_DETAIL_CHARS - total;
      if (room <= 0) break;
      bounded[key] = details[key].slice(0, Math.min(MAX_DETAIL_CHARS, room));
      total += bounded[key].length;
    }
    next.details = bounded;
  }
  next.updatedAt = now;
  next.createdAt = next.createdAt ?? now;
  data.sessions[sessionId] = next;
  if (!data.version) data.version = 1;
  writeAll(dataDir, data);
  return next;
}

export function removeWorkDoc(dataDir, sessionId) {
  if (!sessionId) return false;
  const data = readAll(dataDir);
  if (!Object.prototype.hasOwnProperty.call(data.sessions, sessionId)) return false;
  delete data.sessions[sessionId];
  writeAll(dataDir, data);
  return true;
}

const LIST_LABELS = [
  ['done', '已完成'],
  ['next', '下一步'],
  ['decisions', '关键决定'],
  ['risks', '风险/未决'],
  ['files', '相关文件'],
];

/** Render the L0 big picture. Fixed order, bounded size, no raw history. */
export function renderWorkOutline(doc, { maxChars = MAX_OUTLINE_CHARS } = {}) {
  if (!doc) return '';
  const lines = ['[工作模式 · 任务大局图]'];
  if (doc.goal) lines.push(`目标：${doc.goal}`);
  if (doc.phase) lines.push(`阶段：${doc.phase}`);
  for (const [key, label] of LIST_LABELS) {
    const list = Array.isArray(doc[key]) ? doc[key] : [];
    if (list.length > 0) lines.push(`${label}：${list.join('；')}`);
  }
  // v1.17.11 (P0-4): code pointers live right under the big picture, not inside L1 prose.
  const codeRefs = Array.isArray(doc.codeRefs) ? doc.codeRefs.filter(Boolean) : [];
  if (codeRefs.length > 0) lines.push(`代码指针：${codeRefs.slice(0, 6).join('；')}`);
  const details = doc.details && typeof doc.details === 'object' ? doc.details : {};
  const expandable = WORK_SECTIONS.filter((key) => typeof details[key] === 'string' && details[key].length > 0);
  if (expandable.length > 0) {
    lines.push(`可展开：${expandable.map((key) => `work:${key}`).join(' ')}`);
  }
  if (lines.length === 1) {
    lines.push('（空白档案：先和用户确认目标/下一步，再用 memory_work action=update 写入。）');
  }
  lines.push('（展开：memory_expand pointer="work:<节>" 或 "file:<代码指针>"；更新：memory_work action=update；细节：memory_recall。）');
  let text = lines.join('\n');
  if (text.length > maxChars) text = `${text.slice(0, maxChars - 1)}…`;
  return text;
}

/** True when the session has an active work dossier. */
export function hasWorkDoc(dataDir, sessionId) {
  return getWorkDoc(dataDir, sessionId) !== null;
}

/**
 * v1.17.3 — the L1 expand protocol for a work dossier section.
 * pointer = "work:<section>". Never invents text: missing details → empty:true.
 */
export function expandWorkDoc(dataDir, sessionId, pointer) {
  const key = String(pointer ?? '').replace(/^work:/, '');
  if (!WORK_SECTIONS.includes(key)) {
    return { ok: false, layer: 'L1', pointer: `work:${key}`, error: 'unknown work section; use ' + WORK_SECTIONS.map((k) => `work:${k}`).join(' | ') };
  }
  const doc = getWorkDoc(dataDir, sessionId);
  if (!doc) {
    return { ok: true, layer: 'L1', pointer: `work:${key}`, section: key, label: WORK_SECTION_LABELS[key], empty: true, note: '本会话没有工作模式档案' };
  }
  const raw = doc[key];
  const items = Array.isArray(raw) ? raw : (raw ? [raw] : []);
  const text = doc.details && typeof doc.details[key] === 'string' ? doc.details[key] : '';
  if (!text) {
    return {
      ok: true, layer: 'L1', pointer: `work:${key}`, section: key, label: WORK_SECTION_LABELS[key],
      items, text: '', empty: true, note: '该节没有登记展开内容（只有 L0 条目），不要编造',
    };
  }
  return { ok: true, layer: 'L1', pointer: `work:${key}`, section: key, label: WORK_SECTION_LABELS[key], items, text, empty: false };
}
