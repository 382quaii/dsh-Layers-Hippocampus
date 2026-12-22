/**
 * v1.17.11 (P0-4) — automatic work dossier + code pointers.
 *
 * The work doc is no longer something the model must remember to call: when a
 * code-editing tool call is observed in the session stream, we
 *   - create the dossier if the session has none (goal from the last user text,
 *     phase=实现, files/codeRefs from the edit target);
 *   - or merge the edited path into files[] and codeRefs[].
 *
 * codeRefs render directly under the L0 outline so the model can drill with
 * memory_expand("file:<path>[:line]") without writing an L1 prose document.
 */

import path from 'node:path';

import { getWorkDoc, updateWorkDoc } from './workMode.js';

const EDIT_TOOL_NAMES = new Set([
  'write', 'edit', 'apply_patch', 'multi_edit', 'write_file', 'edit_file',
  'create_file', 'str_replace_editor', 'replace_in_file', 'write_to_file',
]);

export function isCodeEditTool(name) {
  return EDIT_TOOL_NAMES.has(String(name ?? '').trim().toLowerCase());
}

function parseArguments(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || raw.trim() === '') return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : { input: raw };
  } catch {
    return { input: raw };
  }
}

/**
 * Pull edited file paths out of write/edit/apply_patch style tool-call arguments.
 * Returns distinct raw paths (absolute or relative as given).
 */
export function extractEditedPaths(event) {
  const data = event?.data ?? event ?? {};
  const name = String(data.name ?? '').trim().toLowerCase();
  if (!isCodeEditTool(name)) return [];
  const args = parseArguments(data.arguments ?? data.args ?? data.input ?? null);
  const paths = new Set();
  const add = (value) => {
    if (typeof value === 'string' && value.trim()) paths.add(value.trim());
  };
  for (const key of ['file_path', 'filePath', 'path', 'file', 'filename', 'target_file']) add(args[key]);
  const patchText = [args.input, args.patch, args.diff, args.raw].filter((v) => typeof v === 'string').join('\n');
  if (patchText) {
    for (const match of patchText.matchAll(/^\*\*\* (?:Update|Add|Delete) File:\s*(.+?)\s*$/gm)) add(match[1]);
  }
  return [...paths];
}

/** Relative path when the file is inside the session cwd; otherwise the path as-is. */
export function toCodeRef(rawPath, cwd = null) {
  const file = String(rawPath ?? '').trim();
  if (!file) return '';
  if (cwd && path.isAbsolute(file)) {
    const rel = path.relative(cwd, file);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
  }
  return file.split(path.sep).join('/');
}

export function cleanGoal(userText) {
  // v1.17.15: the captured "last user text" can contain the host's <system-reminder>
  // blocks; they are not the user's goal. Strip injected reminders/XML tags first.
  let text = String(userText ?? '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, ' ')
    .replace(/<system-reminder>[\s\S]*$/i, ' ')
    .replace(/<system-reminder>/gi, ' ')
    .replace(/<\/system-reminder>/gi, ' ')
    .replace(/<[^>\n]{1,120}>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  // The reminder body itself starts with this sentence; if it leaked through (old
  // truncated goals or a partial strip), it is not a user goal.
  if (/^The following information describes your current session\b/i.test(text)) return '';
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

/**
 * Record one code-editing tool call into this session's work dossier.
 * - no dossier yet → create one (auto goal from last user text; phase 实现);
 * - existing dossier → merge files + codeRefs (dedupe, bounded);
 * - malformed event / no session → {updated:false} (never throws).
 */
export function recordCodeActivity({ dataDir, sessionId, event, cwd = null, userText = '', now = Date.now() } = {}) {
  try {
    if (!dataDir || !sessionId) return { updated: false, reason: 'no-session' };
    const data = event?.data ?? event ?? {};
    if (!isCodeEditTool(data.name)) return { updated: false, reason: 'not-code-edit' };
    const refs = extractEditedPaths(event).map((p) => toCodeRef(p, cwd)).filter(Boolean);
    if (refs.length === 0) return { updated: false, reason: 'no-paths' };
    const existing = getWorkDoc(dataDir, sessionId);
    const files = [...new Set([...(Array.isArray(existing?.files) ? existing.files : []), ...refs])].slice(0, 12);
    const codeRefs = [...new Set([...(Array.isArray(existing?.codeRefs) ? existing.codeRefs : []), ...refs])].slice(0, 20);
    const patch = { files, codeRefs };
    if (!existing) {
      patch.goal = cleanGoal(userText) || `自动建档：修改 ${refs[0]}`;
      patch.phase = '实现';
    }
    const doc = updateWorkDoc(dataDir, sessionId, patch, now);
    return { updated: true, created: !existing, doc };
  } catch {
    return { updated: false, reason: 'error' };
  }
}
