/**
 * v1.20.1 (p5-guard) — work mode is read-only.
 *
 * While a session has a work-mode dossier (state/work.json), file-modifying tools
 * are denied for that session. memory_* tools and shell/read tools stay allowed.
 * The guard is intentionally conservative: only explicit file-edit tool names are
 * blocked; unknown shapes fail open (never break unrelated tools).
 */
import { getWorkDoc } from './workMode.js';

export const WORK_READONLY_TOOL = /^(?:write|edit|apply_patch|multi_edit|write_file|edit_file|create_file|delete_file|str_replace|str_replace_editor|notebook_edit|patch|overwrite_file)$/i;

function candidateSessionIds(execution) {
  const raw = [
    execution?.sessionId,
    execution?.session?.id,
    execution?.session?.sessionId,
    execution?.session,
    execution?.context?.sessionId,
    execution?.call?.sessionId,
    execution?.arguments?.sessionId,
    execution?.args?.sessionId,
  ].filter((v) => typeof v === 'string' && v);
  const ids = new Set();
  for (const value of raw) {
    ids.add(value);
    const bare = value.replace(/^session-/, '');
    ids.add(bare);
    ids.add(`session-${bare}`);
  }
  return [...ids];
}

/**
 * @returns {string|undefined} denial reason, or undefined to allow.
 */
export function evaluateWorkModeReadOnly(execution, dataDir) {
  try {
    const name = String(execution?.name ?? execution?.tool ?? '');
    if (!WORK_READONLY_TOOL.test(name)) return undefined;
    for (const id of candidateSessionIds(execution)) {
      const doc = getWorkDoc(dataDir, id);
      if (doc) {
        return '工作模式只读：当前会话处于工作模式，禁止写代码/文件（write/edit/apply_patch 等）。'
          + '如确需修改，请先关闭工作模式（memory_work action="off"）并让用户确认。';
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}
