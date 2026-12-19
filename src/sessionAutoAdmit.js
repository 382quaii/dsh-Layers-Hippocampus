/**
 * v1.17.10 (P0-3) — 自动会话入库.
 *
 * DSH session logs are not automatically part of the indexed memory: a whole session
 * (e.g. the one that fixed fold) can exist only as a session log and never be found
 * by memory_recall. This admitter runs after a turn ends (scheduled by the host
 * capture listener) and:
 *
 *   1. binds the session to its workspace project through the Orchestrator service
 *      (when Orchestrator is installed; never creates a new AI tool);
 *   2. calls memory.ingestSession({sessionId, targets:['tags']}) — the same path as
 *      the manual 收录 button, with the v1.17.6 content-hash dedupe;
 *   3. skips unchanged session logs via (size, mtime) and never throws into the host.
 *
 * The admitter is deliberately optional/diagnostic: tests can call admit() directly
 * with a sessionsRoot fixture; production schedules it from the capture listener.
 */

import fs from 'node:fs';
import { readSessionCwd } from './sessionIngest.js';

export function createSessionAdmitter({
  memory = null,
  getMemory = null,
  orchestrator = null,
  readCwd = readSessionCwd,
  statFile = (file) => fs.statSync(file),
  logger = null,
  delayMs = 4000,
} = {}) {
  const lastStat = new Map();
  const lastPath = new Map();
  const timers = new Map();
  const inflight = new Set();
  const results = new Map();
  const pendingTimers = () => [...timers.values()];

  const getMem = () => (typeof getMemory === 'function' ? getMemory() : memory);
  const getOrch = () => (typeof orchestrator === 'function' ? orchestrator() : orchestrator);

  async function admit(sessionId, { sessionsRoot = null, force = false } = {}) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
      return { ok: false, reason: 'no-session' };
    }
    // Auto-bind through Orchestrator when available. Isolation: a bind failure must
    // not stop the memory ingestion (and vice versa).
    try {
      const orch = getOrch();
      if (orch && typeof orch.bindSession === 'function') {
        const cwd = readCwd(sessionId, { sessionsRoot });
        if (cwd) orch.bindSession({ sessionId, workspacePath: cwd });
      }
    } catch (error) {
      try { logger?.warn?.(`hippocampus: auto-bind failed: ${error?.message ?? error}`); } catch { /* ignore */ }
    }
    const mem = getMem();
    if (!mem || typeof mem.ingestSession !== 'function') return { ok: false, reason: 'memory-not-ready' };
    if (!force) {
      const before = lastStat.get(sessionId);
      const file = lastPath.get(sessionId);
      if (before && file) {
        try {
          const st = statFile(file);
          if (st.size === before.size && st.mtimeMs === before.mtimeMs) {
            const prev = results.get(sessionId);
            return { ...(prev ?? { ok: true }), skipped: 'unchanged' };
          }
        } catch { /* file rotated -> ingest again */ }
      }
    }
    try {
      const res = await mem.ingestSession({ sessionId, targets: ['tags'], sessionsRoot });
      results.set(sessionId, res);
      if (res?.file) {
        lastPath.set(sessionId, res.file);
        try {
          const st = statFile(res.file);
          lastStat.set(sessionId, { size: st.size, mtimeMs: st.mtimeMs });
        } catch { /* best effort */ }
      }
      return res;
    } catch (error) {
      try { logger?.warn?.(`hippocampus: auto-session-admit failed: ${error?.message ?? error}`); } catch { /* ignore */ }
      return { ok: false, reason: 'error', message: error?.message ?? String(error) };
    }
  }

  /** Schedule an admit after a turn ends (debounced per session). Returns true if armed. */
  function schedule(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') return false;
    if (timers.has(sessionId) || inflight.has(sessionId)) return false;
    const timer = setTimeout(() => {
      timers.delete(sessionId);
      inflight.add(sessionId);
      admit(sessionId)
        .catch(() => null)
        .finally(() => inflight.delete(sessionId));
    }, delayMs);
    timer.unref?.();
    timers.set(sessionId, timer);
    return true;
  }

  function dispose() {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    inflight.clear();
  }

  return {
    admit,
    schedule,
    dispose,
    lastResult: (sessionId) => results.get(sessionId) ?? null,
    pending: () => pendingTimers().length,
    inflight: () => inflight.size,
  };
}
