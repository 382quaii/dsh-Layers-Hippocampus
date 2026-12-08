/**
 * v1.9.8 — source locks for the handoff refactor.
 *
 * A concurrency fix is only worth anything if the seventh call site cannot quietly
 * re-introduce a direct `checkHandoff()`. These assertions are deliberately textual:
 * they fail on the SHAPE of the code, not on a behaviour a future test might forget to
 * exercise.
 *
 * The two allowed call sites:
 *   - `src/memory.js` — the engine's own standalone fallback inside `_maybeAutoHandoff`
 *     (used when `Memory` is constructed without the Host, e.g. by the fixtures).
 *   - `index.js` — the single wiring of the coordinator's `run()` executor.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

const SOURCES = [path.join(ROOT, 'plugin.js'), ...walk(path.join(ROOT, 'src'))];

function rel(file) {
  return path.relative(ROOT, file).replace(/\\/g, '/');
}

/**
 * Strip whole-line comments only. A comment that NAMES checkHandoff must not count as a
 * call, but a trailing comment on a code line must not hide one either — so inline
 * comments are left in place and the patterns below stay specific.
 */
function codeOf(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*');
    })
    .join('\n');
}

function count(text, pattern) {
  return (text.match(pattern) ?? []).length;
}

test('v198 a bare checkHandoff call exists ONLY in the engine fallback and the wiring', () => {
  const tally = new Map();
  for (const file of SOURCES) {
    const n = count(codeOf(file), /\.checkHandoff\s*\(/g);
    if (n > 0) tally.set(rel(file), n);
  }
  assert.deepEqual(
    Object.fromEntries([...tally.entries()].sort()),
    { 'plugin.js': 1, 'src/memory.js': 1 },
    'a new direct call site must be routed through runtime.handoff.request()/offer() instead',
  );
});

test('v198 the coordinator does not call the engine itself (dependency-free by contract)', () => {
  const text = codeOf(path.join(ROOT, 'src/handoff/coordinator.js'));
  assert.equal(count(text, /checkHandoff/g), 0, 'the coordinator decides; the engine executes');
  assert.equal(count(text, /from '\.\.\/memory\.js'/g), 0, 'no engine import');
  assert.equal(count(text, /from 'node:/g), 0, 'no node built-ins either: the clock is injected');
});

test('v198 no automatic path may pass a boolean force any more', () => {
  const index = codeOf(path.join(ROOT, 'plugin.js'));
  // `force: true` still legitimately exists for captureRaw (a different knob). What may
  // not exist is a BOOLEAN force reaching the handoff machinery.
  const offenders = index
    .split('\n')
    .filter((line) => /force:\s*true/.test(line))
    .filter((line) => !/captureRaw/.test(line));
  assert.deepEqual(offenders, [], 'use FORCE.EARLY / FORCE.MANUAL; the boolean is the ambiguity this release removed');
  assert.equal(count(index, /force:\s*false/g), 0, 'force:"none" is the explicit spelling');
  assert.ok(count(index, /FORCE\.EARLY/g) >= 2, 'the once-fold and hard-stop paths must use the narrowed verb');
  assert.equal(count(index, /force:\s*FORCE\.MANUAL/g), 1, 'only the human command may skip the re-handoff delta');
});

test('v198 the legacy in-flight flag lives in the engine only', () => {
  const offenders = [];
  for (const file of SOURCES) {
    if (rel(file) === 'src/memory.js') continue;
    if (count(codeOf(file), /_handoffInFlight/g) > 0) offenders.push(rel(file));
  }
  assert.deepEqual(offenders, [], 'single flight belongs to the coordinator; the flag is only the standalone fallback');
});

test('v198 every automatic path is labelled with a source (for /memory status and logs)', () => {
  const index = codeOf(path.join(ROOT, 'plugin.js'));
  const callSites = count(index, /runtime\.handoff\.(request|offer)\(\{/g);
  const sources = count(index, /source:\s*'(?:once-fold|hard-stop|fail-fast|command|tool-boundary|turn-boundary)'/g);
  assert.equal(callSites, sources, 'every request()/offer() call site must declare which path it is');
  for (const expected of ['once-fold', 'hard-stop', 'fail-fast', 'command', 'tool-boundary', 'turn-boundary']) {
    assert.match(index, new RegExp(`source: '${expected}'`), `missing source label: ${expected}`);
  }
});
