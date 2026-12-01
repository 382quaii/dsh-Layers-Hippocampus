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
const FOREIGN_FOLDER_NAMES = ['dsh-context-fold', 'context-fold'];
const HOST_COMPACTION_NAMES = ['dsh-compaction-basic', 'compaction-basic'];

function rowOf(entry) {
  const options = entry?.options ?? entry ?? {};
  return {
    id: options.id ?? entry?.id ?? null,
    name: options.name ?? entry?.name ?? null,
    disabled: options.disabled === true,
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
          // A mounted row that is disabled, or a `mode: off`, is not folding anything.
          foldEnabled: row.disabled !== true && row.config?.mode !== 'off' && row.config?.pruner?.enabled !== false,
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
