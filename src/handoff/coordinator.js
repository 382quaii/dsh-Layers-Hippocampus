/**
 * v1.9.8 — the ONE handoff entry point.
 *
 * Before this module, six independent paths called `memory.checkHandoff()` and only
 * `_maybeAutoHandoff()` carried a concurrency guard. `recordToolCall()`, the one-shot
 * fold, the folding hard stop, the fail-fast path and `/memory handoff` could all fire
 * in the same tick: two `_distillHandoffTail()` runs, two `clearHandoff()` +
 * `writeJsonAtomic()` pairs, and up to two blocking LLM distillations for one event.
 * The 2026-12-01 incident ("no crash, no reply") is structurally explained by that.
 *
 * The coordinator owns the DECISION and the QUEUE; the engine keeps the EXECUTION
 * (`checkHandoff`). Consequences, all deliberate:
 *
 *  - **Single flight.** At most one distillation runs at a time. A second awaited
 *    request becomes at most ONE pending entry (latest wins); a fire-and-forget offer
 *    is simply dropped while a run is in flight.
 *  - **Budgets are per path.** The provider call must not wait for a distillation:
 *    the request path reads the result within `requestBudgetMs` and returns, while the
 *    run itself finishes in the background and publishes the marker for the NEXT turn.
 *  - **`force` is narrowed.** `'early'` bypasses ONLY the threshold gate. The
 *    re-handoff delta still applies, so a forced call can no longer re-distill a
 *    marker that is already active. `'manual'` (a human typing `/memory handoff`) is
 *    the only verb that skips the delta, and it is named so it cannot be reached by
 *    accident. The old boolean `true` is accepted but demoted to `'early'`.
 *  - **Never throws into the caller.** A handoff is best-effort; a failure is a value.
 *
 * This module is deliberately dependency-free (no cordis, no store access): the host
 * injects `probe()` and `run()`, and tests inject fakes.
 */

/** The three force verbs. There is no fourth way to start a distillation. */
export const FORCE = Object.freeze({
  /** Respect every gate (threshold + re-handoff delta). Default for automatic paths. */
  NONE: 'none',
  /** Bypass the THRESHOLD only; the re-handoff delta still applies. */
  EARLY: 'early',
  /** A human asked (`/memory handoff`): skip the delta too. Still respects single-flight. */
  MANUAL: 'manual',
});

/** Every terminal outcome carries one of these. A caller must not have to infer. */
export const HANDOFF_STATUS = Object.freeze({
  DONE: 'done',
  DEGRADED: 'degraded',
  ERROR: 'error',
  COALESCED: 'coalesced',
  SUPERSEDED: 'superseded',
  THROTTLED: 'throttled',
  DEDUPED: 'deduped',
  BELOW_GATE: 'below-gate',
  ALREADY_ACTIVE: 'already-active',
  BUDGET_EXCEEDED: 'budget-exceeded',
  WATCHDOG: 'watchdog',
  /**
   * v1.10.12 (field, 2026-12-03): the session was mid-turn, so the handoff would have
   * written into the same surface a folder was rewriting. Deferred, not failed: the
   * turn-end offer retries it when the surface is quiet.
   */
  TURN_OPEN: 'turn-open',
});

export const DEFAULT_HANDOFF_POLICY = Object.freeze({
  /**
   * Wall-clock spacing between two STARTED handoffs. Default 0 (off) on purpose:
   * the real anti-repeat rule is the 5-point re-handoff delta, and a wall-clock gate
   * would reject a genuine growth that happens two seconds later (v197 asserts that
   * growth re-handoffs). Set it only if a profile wants a hard floor.
   */
  minIntervalMs: 0,
  /** The provider call waits this long for a handoff before it goes out anyway. */
  requestBudgetMs: 1500,
  /** Fail-fast has less time: the request is already known not to fit. */
  failFastBudgetMs: 800,
  /** A human command may wait longer; it is interactive, not per-turn. */
  commandBudgetMs: 10_000,
  /**
   * Absolute ceiling for one run. `checkHandoff` has its own HANDOFF_TIMEOUT_MS (5s),
   * so this only fires when the injected runner ignores its own contract. It exists so
   * a hung run can never leave the single-flight lock held forever.
   */
  maxRunMs: 15_000,
  /** Re-handoff needs real growth past the marker's own ratio (same as windowGuard). */
  rehandoffDelta: 0.05,
  /** Above this the re-handoff is unconditional (do not argue with a full window). */
  nearLimitRatio: 0.95,
  /**
   * How many AWAITED requests may wait for the run in flight. Default 0 = pure
   * coalescing: the run that is already going writes the marker for the next turn, so
   * a second distillation started the moment it finishes is exactly the duplicate work
   * this release exists to remove. Raise it only for a profile that must eventually
   * succeed at a specific trigger.
   */
  maxPending: 0,
});

const BUDGET = Symbol('handoff-budget');

function normalizePolicy(policy) {
  const raw = (typeof policy === 'function' ? policy() : policy) ?? {};
  const merged = { ...DEFAULT_HANDOFF_POLICY };
  for (const [key, value] of Object.entries(raw)) {
    if (Number.isFinite(value)) merged[key] = value;
  }
  return merged;
}

function normalizeForce(force) {
  if (force === FORCE.EARLY || force === FORCE.MANUAL) return force;
  // v1.9.4 callers passed `true` meaning "skip every gate". Demote it: the boolean is
  // exactly the ambiguity this release removes, and no automatic path may keep it.
  if (force === true) return FORCE.EARLY;
  return FORCE.NONE;
}

/**
 * @param {object} deps
 * @param {{ now(): number }} deps.clock
 * @param {object|null} [deps.logger]
 * @param {() => object} [deps.policy]        live policy (config-backed); may change
 * @param {() => object|null} [deps.probe]    current pressure/marker snapshot
 * @param {(input: { force: string, reason: string, runId: number, context: object|null }) => Promise<object>} deps.run
 */
export function createHandoffCoordinator({ clock, logger = null, policy = () => ({}), probe = null, run, onStart = null, onSettle = null } = {}) {
  if (typeof run !== 'function') throw new TypeError('createHandoffCoordinator requires a run() executor');

  const now = () => {
    try {
      const value = typeof clock?.now === 'function' ? clock.now() : null;
      if (Number.isFinite(value)) return value;
    } catch {
      /* a broken clock must not fail a handoff decision */
    }
    return Date.now();
  };

  /** `{ runId, source, startedAt, promise }` while a distillation is running. */
  let inFlight = null;
  /** At most one queued request: `{ request, context, decision, deferred }`. */
  let pending = null;
  let lastStartedAt = null;
  /** Last settled outcome, for `/memory status` and tests. */
  let lastResult = null;
  let runCounter = 0;
  /** sessionId -> pressure bucket of the last STARTED run (R5). */
  const lastBucketBySession = new Map();

  const warn = (message) => {
    try {
      logger?.warn?.(`hippocampus: handoff ${message}`);
    } catch {
      /* logging must never break the queue */
    }
  };

  /**
   * v1.9.10: the two visibility seams. `onStart` fires SYNCHRONOUSLY before the runner
   * is invoked (so a notice explaining "this may take a moment" is already in the
   * conversation before the blocking part), and `onSettle` fires when the run really
   * finishes — including after the caller's budget expired, which is the only way the
   * person can still learn that the memory was written. Both are best-effort.
   */
  const fireHook = (hook, payload) => {
    if (typeof hook !== 'function') return;
    try {
      hook(payload);
    } catch (error) {
      warn(`hook failed: ${error?.message ?? error}`);
    }
  };

  function snapshotContext(context) {
    if (context && typeof context === 'object') return context;
    try {
      return probe?.() ?? null;
    } catch {
      return null;
    }
  }

  /**
   * v1.10.12 (R0, field follow-up): is a turn open RIGHT NOW?
   *
   * The call sites build their own context (gate ratio, marker, agent) and have no
   * reason to know about turns, so asking each of them to pass `turnOpen` is a rule
   * someone will forget — the first cut of R0 did exactly that and stayed inert on
   * 2026-12-03 21:10:55 (notice injected 145 ms after `turn/start`). The probe is the
   * single source of truth for "what the session looks like", so R0 reads it whenever
   * the caller did not state the fact itself.
   *
   * A probe that throws means "unknown": the previous behaviour (proceed) is closer to
   * correct than deferring every handoff for the rest of the process.
   */
  function turnIsOpen(context) {
    if (typeof context?.turnOpen === 'boolean') return context.turnOpen;
    try {
      return probe?.()?.turnOpen === true;
    } catch {
      return false;
    }
  }

  /**
   * The rules, in order. Deliberately synchronous: two triggers arriving in the same
   * tick must both observe the same pre-run state, so nothing here awaits.
   */
  /** The pressure band a context belongs to (used by R5 and by coalesced outcomes). */
  function bandOf(context) {
    const ratio = Number.isFinite(context?.projectedRatio) ? context.projectedRatio : null;
    return { bucket: ratio === null ? null : Math.round(ratio * 100), sessionId: context?.sessionId ?? null };
  }

  function evaluate(request, context, activePolicy) {
    const sessionId = context?.sessionId ?? null;
    const ratio = Number.isFinite(context?.projectedRatio) ? context.projectedRatio : null;
    const marker = context?.marker ?? null;
    const sameSession = !marker?.sessionId || !sessionId || marker.sessionId === sessionId;
    const bucket = ratio === null ? null : Math.round(ratio * 100);
    const base = { bucket, sessionId, ratio, marker, sameSession };

    // R0 — the surface is MID-TURN. A handoff writes into the same session surface a
    // folder is rewriting (summary event + visible notice), so doing it between
    // `turn/start` and the request going out lets a `surfaceOp` replace range and a
    // freshly injected message interleave. Field 2026-12-03 21:01:02 (session-341231cd):
    // context-fold pruned 6 blocks at .659, the handoff injected its notice at .677, and
    // from then on every projection of that session threw
    // `Cannot read properties of undefined (reading 'kind')` — the turn never ran.
    // Automatic triggers defer to the turn-end offer; a HUMAN command still runs.
    if (request.force !== FORCE.MANUAL && turnIsOpen(context)) {
      return { ...base, status: HANDOFF_STATUS.TURN_OPEN };
    }

    // R2 — wall-clock spacing (off by default; never applies to a human command).
    if (activePolicy.minIntervalMs > 0 && request.force !== FORCE.MANUAL && lastStartedAt !== null) {
      const elapsed = now() - lastStartedAt;
      if (elapsed < activePolicy.minIntervalMs) {
        return { ...base, status: HANDOFF_STATUS.THROTTLED, retryInMs: activePolicy.minIntervalMs - elapsed };
      }
    }

    // R3 — the threshold. `'early'` bypasses THIS and nothing else.
    if (request.force === FORCE.NONE && context && context.rolloverDue !== true && context.hardExceeded !== true) {
      return { ...base, status: HANDOFF_STATUS.BELOW_GATE };
    }

    // R4 — re-handoff inside the same session needs real growth past the marker.
    // Applies to 'early' as well: forcing must not re-distil a live marker.
    if (marker?.active === true && sameSession && request.force !== FORCE.MANUAL) {
      const markerRatio = Number.isFinite(marker.ratio) ? marker.ratio : null;
      if (markerRatio !== null && ratio !== null) {
        const growth = ratio - markerRatio;
        if (growth < activePolicy.rehandoffDelta && ratio < activePolicy.nearLimitRatio) {
          return { ...base, status: HANDOFF_STATUS.ALREADY_ACTIVE, growth };
        }
      }
    }

    // R5 — same pressure band, same session: the summary for this band already exists.
    if (request.force !== FORCE.MANUAL && sessionId && bucket !== null && lastBucketBySession.get(sessionId) === bucket) {
      return { ...base, status: HANDOFF_STATUS.DEDUPED };
    }

    return { ...base, status: null };
  }

  function buildOutcome({ status, runId = null, source = null, decision = null, result = null, error = null, waitedMs = 0, retryInMs = null, coalesced = false }) {
    const handoff = result?.handoff ?? null;
    const resolved = status === HANDOFF_STATUS.DONE && handoff?.degraded === true ? HANDOFF_STATUS.DEGRADED : status;
    return {
      status: resolved,
      source,
      runId,
      bucket: decision?.bucket ?? null,
      retryInMs,
      coalesced,
      waitedMs,
      forced: result?.forced === true,
      handoff,
      diagnostic: result?.diagnostic ?? null,
      result,
      error: error ? { code: error?.code ?? 'MEM_E_HANDOFF_FAILED', message: error?.message ?? String(error) } : null,
    };
  }

  /** Resolve the queued request (if any) now that the lock is free. */
  function pumpPending() {
    if (!pending || inFlight) return;
    const next = pending;
    pending = null;
    startRun(next.request, next.context, next.decision).then(next.resolve, next.reject);
  }

  function releaseRun(runId) {
    if (inFlight?.runId === runId) inFlight = null;
  }

  /**
   * Start ONE run. The returned promise settles at `budgetMs` at the latest, but the
   * underlying distillation is NOT cancelled: the marker it writes is what the next
   * turn reads, so letting it finish is the point.
   */
  function startRun(request, context, decision) {
    const activePolicy = normalizePolicy(policy);
    const startedAt = now();
    runCounter += 1;
    const runId = runCounter;
    const sessionId = decision?.sessionId ?? null;
    if (sessionId && decision?.bucket !== null && decision?.bucket !== undefined) {
      lastBucketBySession.set(sessionId, decision.bucket);
    }
    lastStartedAt = startedAt;

    // v1.9.10: the notice must exist BEFORE the blocking distillation starts.
    fireHook(onStart, { source: request.source, context, force: request.force, runId });

    const execute = Promise.resolve().then(() =>
      run({ force: request.force, reason: request.source, runId, context }),
    );
    inFlight = { runId, source: request.source, startedAt, promise: execute };

    // Absolute ceiling: a runner that ignores its own timeout must not wedge the queue.
    let watchdog = null;
    if (activePolicy.maxRunMs > 0) {
      watchdog = setTimeout(() => {
        if (inFlight?.runId !== runId) return;
        warn(`watchdog: ${request.source} did not settle within ${activePolicy.maxRunMs}ms`);
        releaseRun(runId);
        const outcome = buildOutcome({ status: HANDOFF_STATUS.WATCHDOG, runId, source: request.source, decision, waitedMs: now() - startedAt });
        lastResult = outcome;
        fireHook(onSettle, { source: request.source, context, outcome });
        pumpPending();
      }, activePolicy.maxRunMs);
      watchdog.unref?.();
    }

    const settled = execute.then(
      (result) => {
        if (watchdog) clearTimeout(watchdog);
        releaseRun(runId);
        const outcome = buildOutcome({
          status: HANDOFF_STATUS.DONE,
          runId,
          source: request.source,
          decision,
          result,
          waitedMs: now() - startedAt,
        });
        lastResult = outcome;
        fireHook(onSettle, { source: request.source, context, outcome });
        pumpPending();
        return outcome;
      },
      (error) => {
        if (watchdog) clearTimeout(watchdog);
        releaseRun(runId);
        const outcome = buildOutcome({
          status: HANDOFF_STATUS.ERROR,
          runId,
          source: request.source,
          decision,
          error,
          waitedMs: now() - startedAt,
        });
        lastResult = outcome;
        warn(`failed (${request.source}): ${outcome.error.code}`);
        fireHook(onSettle, { source: request.source, context, outcome });
        pumpPending();
        return outcome;
      },
    );
    // The budget race below may abandon `settled`; it must never look unhandled.
    settled.catch(() => {});

    const budgetMs = Number.isFinite(request.budgetMs) ? request.budgetMs : activePolicy.requestBudgetMs;
    if (!(budgetMs > 0)) return settled;

    const budget = new Promise((resolve) => {
      const timer = setTimeout(() => resolve(BUDGET), budgetMs);
      timer.unref?.();
    });
    return Promise.race([settled, budget.then((marker) => marker)]).then((value) => {
      if (value === BUDGET) {
        // The run keeps going; the caller gets the truth about WHY it has no answer.
        return buildOutcome({
          status: HANDOFF_STATUS.BUDGET_EXCEEDED,
          runId,
          source: request.source,
          decision,
          waitedMs: budgetMs,
        });
      }
      return value;
    });
  }

  /**
   * Awaited entry point. Never rejects: every refusal and every failure is a status.
   *
   * @param {{ source?: string, force?: string|boolean, budgetMs?: number, context?: object|null, awaitable?: boolean }} options
   */
  async function request(options = {}) {
    const request_ = {
      source: String(options.source ?? 'unknown'),
      force: normalizeForce(options.force),
      budgetMs: options.budgetMs,
    };
    const context = snapshotContext(options.context);
    const activePolicy = normalizePolicy(policy);

    // R1 FIRST. While a run is in flight, the only correct answer is "coalesce": the
    // gates below describe a NEW run, and one is already happening. (Checking the gates
    // first used to answer `deduped` for a trigger that was actually concurrent.)
    if (inFlight) {
      if (activePolicy.maxPending > 0) {
        if (pending) {
          // Latest wins: the queued request is superseded, not stacked behind.
          const previous = pending;
          pending = null;
          previous.resolve(
            buildOutcome({ status: HANDOFF_STATUS.SUPERSEDED, source: previous.request.source, decision: previous.decision }),
          );
        }
        return new Promise((resolve, reject) => {
          pending = { request: request_, context, decision: bandOf(context), resolve, reject };
        });
      }
      const coalesced = buildOutcome({
        status: HANDOFF_STATUS.COALESCED,
        source: request_.source,
        decision: bandOf(context),
        coalesced: true,
      });
      lastResult = coalesced;
      return coalesced;
    }

    const decision = evaluate(request_, context, activePolicy);
    if (decision.status !== null) {
      const outcome = buildOutcome({ status: decision.status, source: request_.source, decision, retryInMs: decision.retryInMs ?? null });
      lastResult = outcome;
      return outcome;
    }

    return startRun(request_, context, decision);
  }

  /**
   * Fire-and-forget entry point for a tool boundary: it must cost nothing and it must
   * not queue. If a run is in flight this is dropped — the run that is already going
   * will produce the marker anyway.
   */
  function offer(options = {}) {
    const request_ = { source: String(options.source ?? 'tool-boundary'), force: normalizeForce(options.force), budgetMs: 0 };
    const context = snapshotContext(options.context);
    const activePolicy = normalizePolicy(policy);
    if (inFlight) {
      return { status: HANDOFF_STATUS.COALESCED, source: request_.source, coalesced: true, bucket: bandOf(context).bucket };
    }
    const decision = evaluate(request_, context, activePolicy);
    if (decision.status !== null) {
      return { status: decision.status, source: request_.source, bucket: decision.bucket ?? null };
    }
    startRun(request_, context, decision).catch(() => {});
    return { status: HANDOFF_STATUS.DONE, source: request_.source, bucket: decision.bucket ?? null, started: true };
  }

  function state() {
    return {
      inFlight: inFlight ? { runId: inFlight.runId, source: inFlight.source, startedAt: inFlight.startedAt } : null,
      pending: pending ? { source: pending.request.source } : null,
      lastStartedAt,
      lastResult,
      buckets: Object.fromEntries(lastBucketBySession),
      runs: runCounter,
      policy: normalizePolicy(policy),
    };
  }

  return { request, offer, state, policy: () => normalizePolicy(policy) };
}
