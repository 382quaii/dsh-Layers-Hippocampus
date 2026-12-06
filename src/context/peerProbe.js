/**
 * v1.9.9 — read the loader and report which components could fold this conversation.
 *
 * The probe is deliberately defensive: every fact it reports is "best effort", and the
 * ONLY thing the caller may conclude from a failure is `probed: false` (which makes
 * `decideOwnership()` yield folding — see ownership.js for why that direction is safe).
 *
 * Two independent sources, because neither is always present:
 *   1. `ctx.get('configEditor').entries()` — the loader rows. This is how a disabled
 *      row, a renamed row id and a row's own Config are all visible. index.js already
 *      uses this seam to persist config, so it is a known-good dependency.
 *   2. Service presence — `toolResultPruner` (host pruner) and `compaction` (whichever
 *      backend holds the slot). A service can exist without a row we can read.
 */

/** Ids we recognise as "someone else folds turns". */
const FOREIGN_FOLDER_NAMES = ['dsh-context-fold', 'context-fold', 'dsh-compaction-weave', 'compaction-weave'];
const HOST_COMPACTION_NAMES = ['dsh-compaction-basic', 'compaction-basic'];

/**
 * v1.10.11: loader row statuses that mean "this plugin is NOT running".
 *
 * Field incident (2026-12-02): the profile listed
 * `{ id: 'include:context-fold', name: 'dsh-context-fold', status: 'absent' }` — the
 * package was not installed — yet the plugin reported `fold=off(peer:context-fold)` and
 * yielded folding to it. With the host's compaction seam also unavailable, that machine
 * had NO folding at all and the session kept growing into handoff after handoff.
 */
const DEAD_ROW_STATUSES = new Set(['absent', 'unsupported', 'missing']);

function rowOf(entry) {
  const options = entry?.options ?? entry ?? {};
  return {
    id: options.id ?? entry?.id ?? null,
    name: options.name ?? entry?.name ?? null,
    disabled: options.disabled === true || entry?.disabled === true,
    status: String(entry?.status ?? options.status ?? '').toLowerCase(),
    config: options.config && typeof options.config === 'object' ? options.config : {},
  };
}

function matches(row, names) {
  const id = String(row.id ?? '');
  const name = String(row.name ?? '');
  return names.some((candidate) => id === candidate || name === candidate || name.includes(candidate) || id.includes(candidate));
}

/**
 * @param {{ ctx?: object|null, logger?: object|null }} input
 * @returns {{
 *   probed: boolean,
 *   rows: number,
 *   foreignFolders: Array<{id: string, name: string|null, foldEnabled: boolean}>,
 *   hostPruner: boolean,
 *   hostCompaction: 'enabled'|'disabled'|'unknown'
 * }}
 */
export function probeContextPeers({ ctx = null, logger = null } = {}) {
  const peers = {
    probed: false,
    rows: 0,
    foreignFolders: [],
    hostPruner: false,
    hostCompaction: 'unknown',
  };

  const get = (name) => {
    try {
      return typeof ctx?.get === 'function' ? ctx.get(name) : null;
    } catch {
      return null;
    }
  };

  peers.hostPruner = Boolean(get('toolResultPruner'));

  let entries = null;
  try {
    const editor = get('configEditor');
    if (editor && typeof editor.entries === 'function') entries = editor.entries();
  } catch (error) {
    logger?.debug?.(`hippocampus/ownership: configEditor.entries failed: ${error?.message ?? error}`);
  }

  if (Array.isArray(entries)) {
    peers.probed = true;
    peers.rows = entries.length;
    for (const entry of entries) {
      const row = rowOf(entry);
      if (matches(row, FOREIGN_FOLDER_NAMES)) {
        peers.foreignFolders.push({
          id: String(row.id ?? row.name ?? 'context-fold'),
          name: row.name ?? null,
          // A mounted row that is disabled, a `mode: off`, or a row whose package is not
          // even loaded (`absent` / `unsupported` / `missing`) is not folding anything.
          foldEnabled:
            row.disabled !== true &&
            !DEAD_ROW_STATUSES.has(row.status) &&
            row.config?.mode !== 'off' &&
            row.config?.pruner?.enabled !== false,
          status: row.status || null,
        });
      }
      if (matches(row, HOST_COMPACTION_NAMES)) {
        peers.hostCompaction = row.disabled === true ? 'disabled' : 'enabled';
      }
    }
  }

  // Service fallback: a compaction backend can hold the slot without a row we could
  // read (a bundle row, an unlisted entry). Only used when the rows said nothing.
  if (peers.hostCompaction === 'unknown' && get('compaction')) peers.hostCompaction = 'enabled';

  return peers;
}
