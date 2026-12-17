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
  return { goal: '', phase: '', done: [], next: [], decisions: [], risks: [], files: [], createdAt: now, updatedAt: now };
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
  for (const key of ['done', 'next', 'decisions', 'risks', 'files']) {
    const list = cleanList(patch[key]);
    if (list !== undefined) next[key] = list;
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
  if (lines.length === 1) {
    lines.push('（空白档案：先和用户确认目标/下一步，再用 memory_work action=update 写入。）');
  }
  lines.push('（要细节：memory_recall 检索；要更新：memory_work action=update。）');
  let text = lines.join('\n');
  if (text.length > maxChars) text = `${text.slice(0, maxChars - 1)}…`;
  return text;
}

/** True when the session has an active work dossier. */
export function hasWorkDoc(dataDir, sessionId) {
  return getWorkDoc(dataDir, sessionId) !== null;
}
