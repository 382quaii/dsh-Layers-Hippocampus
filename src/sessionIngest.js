/**
 * v1.13.0 — "收录本会话"：first-run ingestion of an existing DSH session.
 *
 * A first-time user already has conversations, but the memory hierarchy only fills as
 * new turns arrive. This module reads one DSH session log (session.v4.jsonl.zstd) and
 * produces the turns the host can write into chosen layers:
 *
 *   raw     — verbatim turns (append-only archive)
 *   tags    — L1 episodes (searchable, tagged)
 *   diary   — L1.5 tag tree / day diary (maintenance)
 *   monthly — monthly memo (maintenance)
 *   dream   — offline Dream / L2 merge (maintenance)
 *
 * Pure collect + tiny disk reader so the route and tests share one implementation.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

export const INGEST_TARGETS = Object.freeze(['raw', 'tags', 'diary', 'monthly', 'dream']);

function textOf(content) {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .filter((part) => part && typeof part === 'object' && part.type === 'text')
    .map((part) => String(part.text ?? ''))
    .join('\n')
    .trim();
}

/** Keep only real user/assistant prose: catalogs, system reminders and tool chatter stay out. */
export function collectSessionTurns(events = []) {
  const turns = [];
  for (const event of Array.isArray(events) ? events : []) {
    const type = event?.type;
    if (type !== 'user/message' && type !== 'assistant/message') continue;
    if (type === 'user/message') {
      const sourceKind = event?.data?.source?.kind;
      if (sourceKind && sourceKind !== 'user') continue;
    }
    const message = event?.data?.message ?? event?.data ?? {};
    const text = textOf(message.content ?? event?.data?.content);
    if (!text) continue;
    turns.push({
      role: type === 'user/message' ? 'user' : 'assistant',
      text,
      at: Number.isFinite(event?.time) ? event.time : null,
      seq: event?.seq ?? turns.length,
    });
  }
  return turns;
}

function findSessionDir(root, sessionId) {
  // Accept every spelling seen in the wild: bare uuid, session-<uuid>, or the reverse.
  const raw = String(sessionId ?? '').trim();
  const bare = raw.replace(/^session-/, '');
  const names = new Set([raw, bare, `session-${bare}`]);
  const queue = [{ dir: root, depth: 0 }];
  while (queue.length > 0) {
    const { dir, depth } = queue.shift();
    if (depth > 4) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
      if (names.has(entry.name)) return full;
      queue.push({ dir: full, depth: depth + 1 });
    }
  }
  return null;
}

/**
 * v1.17.4: the session's real working directory (session header `cwd`).
 * Used by memory_expand file:<relative> anchors: resolve against the session cwd, not the
 * DSH process cwd. Returns null when the session file cannot be read (caller falls back).
 */
export function readSessionCwd(sessionId, { sessionsRoot = null } = {}) {
  if (!sessionId) return null;
  const root = sessionsRoot ?? path.join(os.homedir(), '.dsh', 'sessions');
  const dir = findSessionDir(root, sessionId);
  if (!dir) return null;
  try {
    const file = path.join(dir, 'session.v4.jsonl.zstd');
    const text = zlib.zstdDecompressSync(fs.readFileSync(file)).toString('utf8');
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        const event = JSON.parse(line);
        if (event && event.type === 'session' && typeof event.cwd === 'string' && event.cwd) return event.cwd;
      } catch {
        /* skip malformed line */
      }
    }
  } catch {
    /* unreadable/absent session file */
  }
  return null;
}

/**
 * v1.13.4: list sessions that can be ingested (like dsh-context's session picker).
 * Reads the DSH session store; returns newest first: { id, dirName, workspace, updatedAt, sizeBytes }.
 */
export function listSessions({ sessionsRoot = null, limit = 100 } = {}) {
  const root = sessionsRoot ?? path.join(os.homedir(), '.dsh', 'sessions');
  const found = [];
  let workspaces = [];
  try {
    workspaces = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  } catch {
    return [];
  }
  for (const workspace of workspaces) {
    const wp = path.join(root, workspace.name);
    let entries = [];
    try {
      entries = fs.readdirSync(wp, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const bare = entry.name.replace(/^session-/, '');
      if (!/^[A-Za-z0-9._-]{4,}$/.test(bare)) continue;
      const file = path.join(wp, entry.name, 'session.v4.jsonl.zstd');
      try {
        const stat = fs.statSync(file);
        // v1.13.5: skip empty "shell" sessions (e.g. _no-cwd probes: ~278-321 B, no turns).
        // Only tiny files are decompressed for the check; big logs are never loaded here.
        if (stat.size < 4096) {
          try {
            const probe = zlib.zstdDecompressSync(fs.readFileSync(file)).toString('utf8');
            const events = probe.split('\n').filter(Boolean).map((line) => JSON.parse(line));
            if (collectSessionTurns(events).length === 0) continue;
          } catch {
            continue;
          }
        }
        found.push({
          id: bare,
          dirName: entry.name,
          workspace: workspace.name.replace(/^--|--$/g, ''),
          updatedAt: stat.mtimeMs,
          sizeBytes: stat.size,
        });
      } catch {
        /* an empty/incomplete session dir is not listed */
      }
    }
  }
  found.sort((a, b) => b.updatedAt - a.updatedAt);
  return found.slice(0, Math.max(1, Math.min(500, Number(limit) || 100)));
}

/** Read a session's turns from the DSH session store. Returns `{turns, file, reason}`. */
export function loadSessionTurns(sessionId, { sessionsRoot = null } = {}) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    return { turns: [], file: null, reason: 'missing-session-id' };
  }
  const root = sessionsRoot ?? path.join(os.homedir(), '.dsh', 'sessions');
  const dir = findSessionDir(root, sessionId.trim());
  if (!dir) return { turns: [], file: null, reason: 'session-not-found' };
  const file = path.join(dir, 'session.v4.jsonl.zstd');
  if (!fs.existsSync(file)) return { turns: [], file, reason: 'session-log-missing' };
  try {
    const events = [];
    const text = zlib.zstdDecompressSync(fs.readFileSync(file)).toString('utf8');
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        events.push(JSON.parse(line));
      } catch {
        /* a torn trailing line must not fail the whole import */
      }
    }
    return { turns: collectSessionTurns(events), file, reason: null };
  } catch (error) {
    return { turns: [], file, reason: `unreadable:${String(error?.code || error?.message || error)}` };
  }
}
