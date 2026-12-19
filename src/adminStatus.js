/**
 * v1.17.7 — compact `memory_admin action="status"`.
 *
 * Old behaviour dumped `{ panel, boot, fold, briefing, policyHash, phase, config }`
 * (config = whole uiConfig) -> tens of thousands of characters for a single call.
 * New behaviour: default = tiny diagnostic summary; opt into sections with
 *   sections: "panel,boot,fold,briefing,phase,policyHash"  (or "all")
 * and `config` is gone from the admin status surface entirely.
 */

export const ADMIN_STATUS_SECTIONS = ['summary', 'panel', 'boot', 'fold', 'briefing', 'phase', 'policyHash'];
export const ADMIN_STATUS_HINT = '默认只给 summary（数行）。要更多用 sections:"fold,panel"（可逗号分隔），或 "all"。status 不再返回 config。';

function pick(source, keys) {
  if (!source || typeof source !== 'object') return source ?? null;
  const out = {};
  for (const key of keys) if (source[key] !== undefined) out[key] = source[key];
  return out;
}

/** null/undefined -> default summary. "a,b" or ["a","b"] -> list. "all" -> everything. */
export function parseStatusSections(input) {
  if (input === undefined || input === null) return { all: false, list: ['summary'], invalid: [] };
  const canonical = new Map(ADMIN_STATUS_SECTIONS.map((name) => [name.toLowerCase(), name]));
  const asCanonical = (name) => canonical.get(name) ?? name;
  const parts = (Array.isArray(input) ? input : String(input).split(/[,\s]+/))
    .map((item) => String(item).trim().toLowerCase())
    .filter(Boolean)
    .map(asCanonical);
  const unique = [...new Set(parts)];
  if (unique.length === 0) return { all: false, list: ['summary'], invalid: [] };
  if (unique.includes('all')) return { all: true, list: [...ADMIN_STATUS_SECTIONS], invalid: [] };
  return { all: false, list: unique, invalid: unique.filter((name) => !ADMIN_STATUS_SECTIONS.includes(name)) };
}

/** The compact diagnostic first screen: counters + fold state, no config, no big objects. */
export function summarizeAdminStatus(status, runtime) {
  const panel = status?.panel ?? {};
  const gate = pick(runtime?.lastFoldGate, ['allowed', 'reason', 'ratio', 'hardStop', 'softLimit', 'at']);
  const last = pick(runtime?.lastSmartPrune, [
    'at', 'skipped', 'reason', 'threshold', 'ratioBefore', 'ratioAfter', 'folded', 'foldedNodes',
    'shadowedTokenCount', 'releasedTokens', 'passes', 'until',
  ]);
  const backoff = pick(runtime?.foldBackoff, ['reason', 'until', 'savedTokens']);
  return {
    phase: runtime?.phaseView?.() ?? null,
    events: panel.global?.events ?? null,
    activeTags: panel.global?.activeTags ?? null,
    indexTruncated: panel.global?.indexTruncated ?? null,
    indexGen: panel.generations?.indexGen ?? null,
    contextTokens: panel.tokens?.contextTokens ?? null,
    contextMaxTokens: panel.tokens?.contextMaxTokens ?? null,
    savedTokens: panel.tokens?.cumulativeSavedTokens ?? null,
    fold: { gate, last, backoff },
  };
}

/**
 * Build the admin status payload.
 * - default: { ok, summary, sections:['summary'], hint }
 * - explicit sections: only those sections (+ok)
 * - all: all sections except config
 */
export function buildAdminStatusView({ status, runtime, sections }) {
  const parsed = parseStatusSections(sections);
  if (parsed.invalid.length > 0) {
    return { error: { code: 'MEM_E_INVALID_INPUT', message: `unknown status section: ${parsed.invalid.join(', ')}`, allowed: ADMIN_STATUS_SECTIONS, hint: ADMIN_STATUS_HINT } };
  }
  const available = {
    summary: () => summarizeAdminStatus(status, runtime),
    panel: () => status?.panel ?? null,
    boot: () => status?.boot ?? null,
    fold: () => ({
      gate: runtime?.lastFoldGate ?? null,
      last: runtime?.lastSmartPrune ?? null,
      backoff: runtime?.foldBackoff ?? null,
      channel: runtime?.lastCompactionChannel ?? null,
    }),
    briefing: () => status?.briefing ?? null,
    phase: () => runtime?.phaseView?.() ?? null,
    policyHash: () => status?.policyHash ?? null,
  };
  const list = parsed.all ? [...ADMIN_STATUS_SECTIONS] : parsed.list;
  const view = { ok: true, sections: list };
  for (const name of list) view[name] = available[name]();
  if (!parsed.all && list.length === 1 && list[0] === 'summary' && sections === undefined) view.hint = ADMIN_STATUS_HINT;
  return view;
}
