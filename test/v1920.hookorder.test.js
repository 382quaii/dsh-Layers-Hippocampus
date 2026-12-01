/**
 * v1.9.20 — the panel was blank because of React error #310, not because of a seat.
 *
 * `useLayers` was called AFTER the panel's phase early returns:
 *
 *     if (state.state === 'migrating') return …
 *     if (!ready) return …                 // pending render: N hooks
 *     const layerState = useLayers(...)    // ready render:   N + 2 hooks
 *
 * React rejects that with "Rendered more hooks than during the previous render"
 * (#310), the slot owner unmounts an occupant that throws, and the main column goes
 * blank with no message anywhere — which is why three releases were spent blaming
 * the seat. A hook after a conditional return is always this bug, so this test scans
 * every component in the bundle for it.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const source = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');

/** Top-level function bodies in this bundle are indented by six spaces. */
function bodies(text) {
  return text
    .split(/\n {6}function /)
    .slice(1)
    .map((chunk) => ({ name: chunk.slice(0, chunk.indexOf('(')), text: chunk }));
}

test('no component calls a hook after a conditional return (React #310)', () => {
  const offenders = [];
  for (const { name, text } of bodies(source)) {
    const firstReturn = text.search(/\n {8}if \([^\n]*\) \{\n {10}return /);
    if (firstReturn < 0) continue;
    const hooks = text.slice(firstReturn).match(/\buse[A-Z][A-Za-z]*\s*\(/g) ?? [];
    if (hooks.length > 0) offenders.push(`${name}: ${hooks.join(', ')}`);
  }
  assert.deepEqual(offenders, [], `hooks must run before the first early return: ${offenders.join(' | ')}`);
});

test('the layered view keeps its hook fn before the phase early returns', () => {
  const panel = bodies(source).find((entry) => entry.name === 'MemoryPanel');
  assert.ok(panel, 'MemoryPanel exists');
  const hookAt = panel.text.indexOf('const layerState = useLayers(');
  const firstReturn = panel.text.search(/\n {8}if \(state\.state === 'migrating'\)/);
  assert.notEqual(hookAt, -1, 'useLayers is called');
  assert.notEqual(firstReturn, -1, 'the migrating early return exists');
  assert.ok(hookAt < firstReturn, 'useLayers must be hoisted above the early returns');
});
