/**
 * v1.9.12 — slot seats must exist, and that has to be enforceable without a browser.
 *
 * The sidebar entry mounted into `sidebar.panellist`. This DSH has no such seat: the
 * registration was accepted (slot names are open strings), nothing ever rendered, and
 * the memory panel became unreachable — a whole feature silently missing for weeks.
 *
 * `cordis_inspect_query(client, Slots, listSubTree)` is the authority for which seats
 * exist. This test pins the list so adding a seat requires updating BOTH places, and a
 * removed seat fails here instead of in production.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT = path.join(ROOT, 'ui', 'client.js');

/** Seats verified live in this DSH slot tree (client Slots listSubTree). */
const LIVE_SEATS = ['sidebar.footer.action', 'shell.overlay', 'settings.section'];

const source = fs.readFileSync(CLIENT, 'utf8');

function mountedSeats(text) {
  const seats = new Set();
  const pattern = /mount\('([^']+)'/g;
  let match = pattern.exec(text);
  while (match !== null) {
    seats.add(match[1]);
    match = pattern.exec(text);
  }
  return [...seats].sort();
}

test('v1101 the client mounts ONLY into seats this DSH actually renders', () => {
  assert.deepEqual(mountedSeats(source), [...LIVE_SEATS].sort());
});

test('v1101 the dead seat is gone and stays gone', () => {
  assert.equal(source.includes("mount('sidebar.panellist'"), false);
  assert.equal(LIVE_SEATS.includes('sidebar.panellist'), false);
  // The old panel entry lived here; a comment may mention it, a mount may not.
  assert.equal(/mount\('main'/.test(source), false, 'the keyed `main` seat was unreachable without a sidebar entry');
});

test('v1101 every mounted component is actually defined in the bundle', () => {
  for (const name of ['SidebarMemoryAction', 'MemoryOverlay', 'MemorySettings']) {
    assert.match(source, new RegExp(`function ${name}\\b`), `${name} must be defined`);
  }
});

test('v1101 the overlay is reachable from the entry (one store, not two components owning state)', () => {
  assert.match(source, /const memoryPanelStore = \{ open: false, listeners: new Set\(\) \}/);
  // The entry opens it, the sheet closes it, and Esc closes it.
  assert.match(source, /setMemoryPanelOpen\(!memoryPanelStore\.open\)/);
  assert.match(source, /event\.key === 'Escape'/);
});
