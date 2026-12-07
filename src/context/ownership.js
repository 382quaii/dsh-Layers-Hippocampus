/**
 * v1.9.9 — who owns "make the context smaller"?
 *
 * A profile can mount more than one component that rewrites the same context surface:
 * this plugin (smartPrune + liveCompact), `dsh-context-fold` (tool-result folding and a
 * compaction ledger), the host's own `tool-result-pruner`, and `compaction-basic`. Each
 * has its own threshold and its own measure, so the moment one of them folds, the
 * others' pressure ratio describes a surface that no longer exists.
 *
 * 1.9.4 already argued that folding is FAKE relief (it shrinks the prompt without
 * reducing what was said) and made the handoff the thing that carries a conversation
 * forward. Four writers make that argument impossible to hold: any of them can reset
 * pressure just before our trigger. So the rule is now explicit and configurable:
 *
 *   - `auto`   (default) — exactly one component folds. If a foreign folder is present,
 *              hippocampus YIELDS folding entirely and keeps the handoff. Yielding means
 *              not calling the folder at all: a "quieter" fold is still a fold.
 *   - `lone`   — hippocampus folds regardless of peers, and reports the conflict.
 *   - `shared` — observe only: no folding, no handoff. For diagnosing a profile.
 *
 * This module is pure: it takes the mode and a peer snapshot, and returns a decision.
 * Reading the loader is `peerProbe.js`; using the decision is `index.js`.
 */

export const OWNERSHIP_MODE = Object.freeze({ AUTO: 'auto', LONE: 'lone', SHARED: 'shared' });

const SWITCH = Object.freeze({ ON: 'on', OFF: 'off' });

/** Longest reason code rendered into the prompt's `[Task State]` line. */
const MAX_REASON = 24;

function normalizeMode(mode) {
  const value = String(mode ?? '').toLowerCase();
  if (value === OWNERSHIP_MODE.LONE || value === OWNERSHIP_MODE.SHARED) return value;
  return OWNERSHIP_MODE.AUTO;
}

function foreignFoldersOf(peers) {
  const list = Array.isArray(peers?.foreignFolders) ? peers.foreignFolders : [];
  return list
    .filter((entry) => entry && entry.foldEnabled !== false)
    .map((entry) => String(entry.id ?? entry.name ?? 'peer'));
}

/**
 * @param {{ mode?: string, peers?: object|null }} input
 * @returns {{
 *   mode: string,
 *   smartPrune: 'on'|'off',
 *   liveCompact: 'on'|'off',
 *   handoff: 'on'|'off',
 *   reason: string,
 *   conflict: boolean,
 *   foreignFolders: string[],
 *   peers: object|null
 * }}
 */
export function decideOwnership({ mode = OWNERSHIP_MODE.AUTO, peers = null } = {}) {
  const normalizedMode = normalizeMode(mode);
  const foreign = foreignFoldersOf(peers);
  const decision = (smartPrune, liveCompact, handoff, reason, conflict = false) => ({
    mode: normalizedMode,
    smartPrune,
    liveCompact,
    handoff,
    reason: String(reason).slice(0, MAX_REASON),
    conflict,
    foreignFolders: foreign,
    peers,
  });

  // `lone` is the escape hatch for a profile where the sibling folder is broken or
  // unwanted. It is loud: the conflict is reported, not hidden.
  //
  // v1.11.7: `lone` also has an UNINSTALL-SAFETY caveat worth surfacing. The profile
  // may enable lone so the hippocampus folds at its own threshold; if the operator then
  // disables/deletes this plugin, the host compaction is the only remaining folder.
  // Keep it enabled. We cannot control the host's setting from here, but we can say
  // loudly in the decision reason that no host fallback was detected.
  if (normalizedMode === OWNERSHIP_MODE.LONE) {
    const noHostFallback = peers?.probed === true && peers?.hostCompaction !== 'enabled';
    return decision(
      SWITCH.ON,
      SWITCH.ON,
      SWITCH.ON,
      noHostFallback ? 'lone(no-host-fallback)' : 'lone',
      foreign.length > 0,
    );
  }
  // `shared` exists so an operator can watch what the other component does.
  if (normalizedMode === OWNERSHIP_MODE.SHARED) {
    return decision(SWITCH.OFF, SWITCH.OFF, SWITCH.OFF, 'shared');
  }

  // ---- auto ---------------------------------------------------------------
  // An unreadable loader is NOT a detected peer. Yielding on "unknown" would silently
  // remove folding on every host that does not expose `configEditor` — a much larger
  // and quieter failure than the one this release fixes. So: yield only on DETECTION,
  // and make the blind state visible (`probe-unavailable`) so it can be diagnosed.
  if (peers?.probed !== true) {
    return decision(SWITCH.ON, SWITCH.ON, SWITCH.ON, 'probe-unavailable');
  }
  if (foreign.length > 0) {
    return decision(SWITCH.OFF, SWITCH.OFF, SWITCH.ON, `peer:${foreign[0]}`);
  }
  if (peers?.hostCompaction === 'enabled') {
    return decision(SWITCH.OFF, SWITCH.OFF, SWITCH.ON, 'host-compaction');
  }
  // The host pruner only rewrites individual oversized tool results; it does not fold
  // turns, so R3/R5-style decisions keep describing the same surface. Our own
  // liveCompact, however, would be the second writer on that exact surface.
  if (peers?.hostPruner === true) {
    return decision(SWITCH.ON, SWITCH.OFF, SWITCH.ON, 'host-pruner');
  }
  return decision(SWITCH.ON, SWITCH.ON, SWITCH.ON, 'owner');
}
