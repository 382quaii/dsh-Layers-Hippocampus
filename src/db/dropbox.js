/**
 * A dumb, path-addressed mailbox for the hippocampus.
 *
 * RED LINE — a mailbox only. The hippocampus must NOT dedupe, summarise,
 * distil or archive dropbox content. It appends opaque lines and hands them
 * back verbatim. All interpretation belongs to the orchestrator
 * (`dsh-orchestrator`), which owns the cycle:
 *
 *   read_dropbox(dataDir) -> LLM / business logic -> write_event(dataDir, ...)
 *   -> clear_dropbox(dataDir)
 *
 * Storage is `<dataDir>/state/dropbox.jsonl`, one JSON object per line.
 * Like `pureApi.js`, this module is addressed by a physical `dataDir` only:
 * no spaces, no projects, no config, no singleton state.
 */

import crypto from 'node:crypto';
import path from 'node:path';

import { invalidInput } from '../errors.js';
import { appendLineDurable, readText, writeFileAtomic } from '../util.js';

/** Reject anything that is not an absolute physical directory string. */
function assertDataDir(dataDir) {
  if (typeof dataDir !== 'string' || !dataDir.trim() || !path.isAbsolute(dataDir)) {
    throw invalidInput('dataDir must be an absolute path string', { dataDir });
  }
  return path.resolve(dataDir);
}

/**
 * Absolute path of the dropbox JSONL file for one `dataDir`.
 *
 * @param {string} dataDir absolute physical directory
 * @returns {string} `<dataDir>/state/dropbox.jsonl`
 */
export function dropboxPath(dataDir) {
  return path.join(assertDataDir(dataDir), 'state', 'dropbox.jsonl');
}

/** Parse JSONL tolerantly: blank and corrupt lines are skipped, never thrown. */
function parseItems(text) {
  if (!text) return [];
  const items = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    try {
      const value = JSON.parse(line);
      if (value && typeof value === 'object' && !Array.isArray(value)) items.push(value);
    } catch {
      /* a handler's half-written line must not break the mailbox */
    }
  }
  return items;
}

/**
 * Append one item to the mailbox, creating `state/` when needed.
 *
 * The item is stored as `{ at, ...payload }`; `at` is the append time and a
 * caller-supplied `payload.at` is overridden. `id` is generated unless the
 * payload already carries a non-empty string one.
 *
 * @param {string} dataDir absolute physical directory
 * @param {object} payload arbitrary JSON object, stored verbatim
 * @returns {{ok: true, id: string, path: string, count: number}} count = items now queued
 */
export function append_to_dropbox(dataDir, payload = {}) {
  const file = dropboxPath(dataDir);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw invalidInput('payload must be an object');
  }
  const givenId = typeof payload.id === 'string' && payload.id.trim() ? payload.id : null;
  const id = givenId ?? `dr_${crypto.randomBytes(12).toString('hex')}`;
  const item = { at: Date.now(), ...payload, id };
  appendLineDurable(file, `${JSON.stringify(item)}\n`);
  return { ok: true, id, path: file, count: parseItems(readText(file)).length };
}

/**
 * Read every queued item, in append order.
 *
 * A missing file reads as an empty mailbox; corrupt lines are skipped.
 *
 * @param {string} dataDir absolute physical directory
 * @returns {{ok: true, items: object[], path: string}}
 */
export function read_dropbox(dataDir) {
  const file = dropboxPath(dataDir);
  return { ok: true, items: parseItems(readText(file)), path: file };
}

/**
 * Truncate the mailbox to zero bytes.
 *
 * Items appended after the clear start a fresh mailbox; content that was
 * already consumed is gone by design (the orchestrator clears only after it
 * has handled every item).
 *
 * @param {string} dataDir absolute physical directory
 * @returns {{ok: true, cleared: number, path: string}} cleared = items dropped
 */
export function clear_dropbox(dataDir) {
  const file = dropboxPath(dataDir);
  const cleared = parseItems(readText(file)).length;
  writeFileAtomic(file, '');
  return { ok: true, cleared, path: file };
}
