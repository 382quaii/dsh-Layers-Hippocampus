/**
 * v1.6.3 — real context-window guard (pure functions).
 *
 * The 2026-11-14 incident: a request carried 854,668 message tokens and reserved
 * 256,000 completion tokens (`DEFAULT_MAX_TOKENS` of the llm-deepseek provider).
 * 854,668 + 256,000 = 1,110,668 > 1,048,576, so the provider answered
 * `CONTEXT_WINDOW_EXCEEDED` — after the prompt was already paid for. The memory
 * plugin had been measuring the session against `context.nativeTokenLimit: 8000`
 * (a hand-written config value), i.e. against the wrong denominator entirely, and
 * it never reserved room for the completion.
 *
 * This module is deliberately dependency-free and synchronous: it takes numbers in
 * and returns a decision. The HOST half (service probes) lives in index.js; the
 * engine asks for those numbers through injected callbacks.
 */

/** Where the effective window came from. Surfaced so a panel can explain itself. */
export const WINDOW_SOURCE = Object.freeze({ HOST: 'host', CONFIG: 'config', DEFAULT: 'default' });

/**
 * Pick the denominator for every pressure calculation.
 *
 * Precedence: the model's REAL window (host adapter) always wins; the config value
 * is demoted to a user override that only applies when the host cannot answer (an
 * older host, a test double, a headless CLI). This is the whole point of the fix:
 * `context.nativeTokenLimit` must never be able to masquerade as the real window.
 *
 * @param {{ hostWindow?: number|null, configuredWindow?: number|null, fallback?: number }} input
 * @returns {{ window: number, source: string, hostWindow: number|null, configuredWindow: number|null }}
 */
export function resolveWindow({ hostWindow = null, configuredWindow = null, fallback = 8000 } = {}) {
  const host = positive(hostWindow);
  const configured = positive(configuredWindow);
  const base = positive(fallback) ?? 8000;
  const window = host ?? configured ?? base;
  const source = host !== null ? WINDOW_SOURCE.HOST : configured !== null ? WINDOW_SOURCE.CONFIG : WINDOW_SOURCE.DEFAULT;
  return { window, source, hostWindow: host, configuredWindow: configured };
}

/**
 * The ONE request-pressure calculation.
 *
 * `projected` is what the provider will actually be billed for: the prompt plus the
 * output budget the request reserves. Measuring only the prompt is what let a
 * "comfortable" 60% prompt turn into an over-window request.
 *
 * @param {object} input
 * @param {number} input.usedTokens         prompt-side occupancy (host-reported when available)
 * @param {number} [input.reservedTokens]   completion budget the request reserves
 * @param {number} input.window             real model window
 * @param {number} [input.threshold]        handoff trigger fraction (default 0.85)
 * @returns {object} an immutable decision record
 */
export function requestPressure({ usedTokens, reservedTokens = 0, window, threshold = 0.85 }) {
  const used = clampCount(usedTokens);
  const reserved = clampCount(reservedTokens);
  const limit = positive(window) ?? 8000;
  const ratio = round4(used / limit);
  const projected = used + reserved;
  const projectedRatio = round4(projected / limit);
  const trigger = Number.isFinite(threshold) && threshold > 0 && threshold <= 1 ? threshold : 0.85;
  const handoffAt = Math.round(trigger * limit);
  return {
    usedTokens: used,
    reservedTokens: reserved,
    projectedTokens: projected,
    window: limit,
    threshold: trigger,
    ratio,
    projectedRatio,
    handoffAtTokens: handoffAt,
    /** The handoff point is reached by prompt + reserved output. */
    handoffDue: projected >= handoffAt,
    /** The request provably cannot fit: block it locally instead of paying for a rejection. */
    hardExceeded: projected >= limit,
    /** Room left before the handoff point (never negative). */
    remainingTokens: Math.max(0, handoffAt - projected),
    /** Room left before the hard limit (never negative). */
    remainingToLimit: Math.max(0, limit - projected),
  };
}

function positive(value) {
  return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

/**
 * v1.9.21: the host has SEVERAL window surfaces, and they can disagree.
 *
 * 2026-12-01: `llm.resolveModelInfo()` advertised 1,048,576 for the live model while
 * the provider's own request guard refused the same request at 262,144
 * ("request does not fit the model window … window source: host"). The plugin
 * measured 418k / 1,048,576 = 40% and never handed over; every turn was rejected.
 *
 * The rule is therefore: never assume more room than the SMALLEST number any host
 * surface reports. `resolveWindow` still names the winner; this picks the numbers.
 *
 * @param {Array<{source?: string, provider?: string|null, model?: string|null, window?: number}>} candidates
 * @returns {{source?: string, provider?: string|null, model?: string|null, window: number}|null}
 */
export function pickWindow(candidates) {
  const valid = (Array.isArray(candidates) ? candidates : [])
    .map((entry) => ({
      source: entry?.source ?? 'host',
      provider: entry?.provider ?? null,
      model: entry?.model ?? null,
      window: positive(entry?.window),
    }))
    .filter((entry) => entry.window !== null);
  if (valid.length === 0) return null;
  return valid.reduce((best, entry) => (entry.window < best.window ? entry : best), valid[0]);
}

function clampCount(value) {
  return Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function round4(value) {
  return Math.round(value * 10_000) / 10_000;
}

/**
 * How much a handoff marker may be "topped up" before it must be re-distilled.
 *
 * v1.6.3 removed the `autoNewSession` controller, so a conversation keeps its
 * session id across a handoff. The old `if (marker.active) return` therefore froze
 * the state machine forever after the FIRST handoff. Re-handing-off inside the same
 * conversation is allowed once pressure grew this much past the marker's own ratio
 * (5 percentage points) — enough to mean "real growth", small enough to stay useful.
 */
export const REHANDOFF_DELTA = 0.05;

/**
 * Decide whether an ACTIVE marker must be re-distilled in the same conversation.
 *
 * @param {{ markerRatio?: number|null, projectedRatio: number, sameSession: boolean }} input
 * @returns {{ rehandoff: boolean, reason: string }}
 */
export function rehandoffDecision({ markerRatio = null, projectedRatio = 0, sameSession = true }) {
  if (!sameSession) return { rehandoff: false, reason: 'different-session' };
  const base = Number.isFinite(markerRatio) && markerRatio > 0 ? markerRatio : 0;
  if (projectedRatio >= 0.95) return { rehandoff: true, reason: 'near-hard-limit' };
  if (projectedRatio - base >= REHANDOFF_DELTA) return { rehandoff: true, reason: 'pressure-growth' };
  return { rehandoff: false, reason: 'below-delta' };
}

/**
 * v1.7.4: when does an ACTIVE handoff marker stop being true?
 *
 * `checkHandoff()` used to run only on the fail-fast path, and since 1.6.3 a
 * conversation keeps its session id across a handoff, so the stale-session branch
 * never fired either: once a marker went active NOTHING cleared it. The prompt then
 * announced "context near the native window limit" on every single turn — even after
 * the host compacted this conversation down to ~10% — and the model duly handed off
 * early. Relief is observable: pressure below half the window, or a 30-point drop
 * against the marker's own ratio, means the marker is no longer telling the truth.
 */
export const HANDOFF_CLEAR_RATIO = 0.5;

/**
 * v1.9.4: the FOLDING STOP LINE.
 *
 * Folding is a fake relief: it makes the prompt smaller without reducing what was
 * actually said, so a conversation that folds indefinitely can never reach the handoff
 * point — pressure is always reset just before the trigger. At this share of the window
 * folding is BLOCKED and the handoff is forced instead, so "shrink the surface" can
 * never substitute for "hand the person over to a new conversation".
 */
export const FOLD_HARD_STOP_RATIO = 0.85;

/**
 * Is folding allowed at this pressure?
 *
 * @param {{ projectedRatio?: number, hardStop?: number }} input
 * @returns {{ allowed: boolean, reason: string }}
 */
export function foldBlocked({ projectedRatio = 0, hardStop = FOLD_HARD_STOP_RATIO } = {}) {
  const limit = Number.isFinite(hardStop) && hardStop > 0 && hardStop <= 1 ? hardStop : FOLD_HARD_STOP_RATIO;
  const ratio = Number.isFinite(projectedRatio) ? projectedRatio : 0;
  if (ratio >= limit) return { allowed: false, reason: 'hard-stop' };
  return { allowed: true, reason: 'below-hard-stop' };
}

/** How far pressure must fall below the marker's own ratio to count as relief. */
export const RELIEF_COLLAPSE_DELTA = 0.3;

/**
 * A 批 (2026-12-02): the smallest fold that is worth its own churn.
 *
 * Field report (billion-context #2671): folding in a loop that frees almost nothing
 * burns CPU and rewrites the surface on every request — a "fold storm" — while the
 * window looks unchanged. A single pass must free at least this share of the window
 * or it is refused and backed off.
 */
export const FOLD_MIN_RELEASE_RATIO = 0.02;

/**
 * Is this fold pass worth keeping? No window means no veto (a test double or an old
 * host must not be blocked by a number we do not have).
 *
 * v1.12.4 (field: 69% and folding "not working"): `2% of the real window` is
 * unachievable on a 1M window when one pass is bounded by `maxNodes` (8) small nodes.
 * The guard then parked the folder for 15 minutes after EVERY pass — a soft lock, not
 * storm protection. `capTokens` lets the caller say "this is the most one pass can
 * reasonably free"; the minimum becomes the smaller of the ratio and that capacity.
 *
 * @param {{ savedTokens?: number, window?: number|null, capTokens?: number|null }} input
 * @returns {{ allowed: boolean, reason: string, minTokens: number }}
 */
export function foldReleaseGuard({ savedTokens = 0, window = null, capTokens = null } = {}) {
  const saved = Number.isFinite(savedTokens) && savedTokens > 0 ? savedTokens : 0;
  const limit = Number.isFinite(window) && window > 0 ? window : null;
  if (limit === null) return { allowed: true, reason: 'no-window', minTokens: 0 };
  const ratioMin = Math.max(1, Math.round(limit * FOLD_MIN_RELEASE_RATIO));
  const capacity = Number.isFinite(capTokens) && capTokens > 0 ? Math.round(capTokens) : null;
  const minTokens = capacity === null ? ratioMin : Math.min(ratioMin, Math.max(256, capacity));
  if (saved < minTokens) return { allowed: false, reason: 'below-min-release', minTokens };
  return { allowed: true, reason: 'above-min-release', minTokens };
}

/**
 * @param {{ markerRatio?: number|null, projectedRatio?: number, threshold?: number }} input
 * @returns {{ relieved: boolean, reason: string }}
 */
export function relievedDecision({ markerRatio = null, projectedRatio = 0, threshold = HANDOFF_CLEAR_RATIO }) {
  const limit = Number.isFinite(threshold) && threshold > 0 && threshold < 1 ? threshold : HANDOFF_CLEAR_RATIO;
  const base = Number.isFinite(markerRatio) && markerRatio > 0 ? markerRatio : null;
  if (projectedRatio <= limit) return { relieved: true, reason: 'below-clear-ratio' };
  if (base !== null && projectedRatio <= base - RELIEF_COLLAPSE_DELTA) {
    return { relieved: true, reason: 'pressure-collapsed' };
  }
  return { relieved: false, reason: 'pressure-still-high' };
}
