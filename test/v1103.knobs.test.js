/**
 * v1.9.13 — the three-way contract for the newly writable knobs.
 *
 * A settings control is honest only when FOUR things agree:
 *   1. `EDITABLE_CONFIG_KEYS` accepts the key (webRoutes),
 *   2. the save patch actually sends it,
 *   3. `draftFromConfig` reads it back,
 *   4. `resolveConfig` produces it on the resolved config the runtime reads.
 *
 * Miss (1) and the save is rejected; miss (4) and the save is accepted, persisted, and
 * silently ignored — the worst outcome, because the UI says "saved". This test locks all
 * four for every key this release exposed, so a control can never render and not work.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { resolveConfig } from '../src/config.js';
import { EDITABLE_CONFIG_KEYS } from '../src/webRoutes.js';
import { uiConfig } from '../index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT = fs.readFileSync(path.join(ROOT, 'ui', 'client.js'), 'utf8');

/**
 * key: the dotted config path the route writes.
 * draft: the path inside the form draft that the control edits.
 * read: how draftFromConfig reads it (only asserted textually).
 * value: a legal value used to prove the resolver round-trips it.
 */
const KNOBS = [
  { key: 'context.ownership', draft: 'context.ownership', value: 'lone' },
  { key: 'context.smartPrune.enabled', draft: 'context.smartPruneEnabled', value: false },
  { key: 'context.smartPrune.onceFoldAt', draft: 'context.smartPruneOnceFoldAt', value: 0.5 },
  { key: 'context.liveCompact.enabled', draft: 'context.liveCompactEnabled', value: false },
  { key: 'handoff.minIntervalMs', draft: 'handoff.minIntervalMs', value: 30_000 },
  { key: 'handoff.requestBudgetMs', draft: 'handoff.requestBudgetMs', value: 900 },
  { key: 'handoff.failFastBudgetMs', draft: 'handoff.failFastBudgetMs', value: 400 },
];

function setPath(target, dotted, value) {
  const parts = dotted.split('.');
  let node = target;
  for (const part of parts.slice(0, -1)) {
    if (!node[part] || typeof node[part] !== 'object') node[part] = {};
    node = node[part];
  }
  node[parts[parts.length - 1]] = value;
  return target;
}

function getPath(source, dotted) {
  return dotted.split('.').reduce((node, part) => (node === undefined || node === null ? undefined : node[part]), source);
}

test('v1101 every exposed knob is whitelisted, drafted, saved and form-bound', () => {
  for (const knob of KNOBS) {
    assert.ok(EDITABLE_CONFIG_KEYS.includes(knob.key), `${knob.key} must be in EDITABLE_CONFIG_KEYS`);
    // (2) the save patch sends it
    assert.ok(CLIENT.includes(`'${knob.key}':`), `${knob.key} must appear in the save patch`);
    // (3) the form edits a draft path — either a direct edit() call or (v1.11.17+, the
    // schema-driven table) a `draft:` entry the renderer binds.
    const bound =
      CLIENT.includes(`edit('${knob.draft}'`) ||
      CLIENT.includes(`alias: '${knob.draft}'`) ||
      CLIENT.includes(`draft: '${knob.draft}'`);
    assert.ok(bound, `${knob.key} must have a bound control (edit/alias/draft '${knob.draft}')`);
    // (4) the resolver produces it — the part that used to be missing
    const resolved = resolveConfig(setPath({}, knob.key, knob.value));
    assert.deepEqual(getPath(resolved, knob.key), knob.value, `${knob.key} must survive resolveConfig`);
    // (5) and the GET /config view carries it back. Without this the form renders
    // DEFAULTS, so the next Save overwrites the profile with them — a silent write.
    assert.deepEqual(getPath(uiConfig(resolved), knob.key), knob.value, `${knob.key} must round-trip through uiConfig`);
  }
});

test('v1101 the defaults match what the runtime used before the knobs existed', () => {
  const config = resolveConfig({});
  assert.equal(config.context.ownership, 'auto');
  assert.equal(config.context.smartPrune.enabled, true);
  assert.equal(config.context.smartPrune.onceFoldAt, 0.65);
  assert.equal(config.context.liveCompact.enabled, true);
  assert.equal(config.handoff.minIntervalMs, 0);
  assert.equal(config.handoff.requestBudgetMs, 1500);
  assert.equal(config.handoff.failFastBudgetMs, 800);
  assert.equal(config.handoff.commandBudgetMs, 10_000);
  assert.equal(config.handoff.maxRunMs, 15_000);
});

test('v1101 an illegal value fails fast instead of being clamped', () => {
  // ownership is an enum: a typo must not silently become `auto`.
  assert.throws(() => resolveConfig({ context: { ownership: 'everyone' } }), /ownership/i);
  // The request budget is bounded: 10ms would make every handoff a no-op.
  assert.throws(() => resolveConfig({ handoff: { requestBudgetMs: 10 } }), /requestBudgetMs/);
  assert.throws(() => resolveConfig({ handoff: { minIntervalMs: -1 } }), /minIntervalMs/);
});

test('v1101 the runtime reads the ownership mode from the RESOLVED config first', () => {
  const source = fs.readFileSync(path.join(ROOT, 'plugin.js'), 'utf8');
  const resolvedFirst = /mode = runtime\.config\?\.context\?\.ownership \?\? runtime\.rawConfig\?\.context\?\.ownership/;
  assert.match(source, resolvedFirst, 'a saved ownership must win over a stale raw config');
});
