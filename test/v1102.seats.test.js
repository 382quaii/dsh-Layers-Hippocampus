/**
 * v1.9.12 — slot seats must exist, and that has to be enforceable without a browser.
 *
 * v1.9.12 mounted the panel into `sidebar.panellist` and concluded from an empty
 * screen that the seat was gone, then moved the entry to `sidebar.footer.action`.
 * v1.9.16 corrects the record: the seat EXISTS and renders (eight active occupants:
 * dsh-market ×2, workspace-control ×4, dsh-context, rice-guard). What the entry was
 * missing is the PAIR — a `sidebar.panellist` id is a panel icon that addresses the
 * `main` slot with the SAME id. That is the contract dsh-market follows, and one
 * half alone is an icon that dispatches nothing.
 *
 * `cordis_inspect_query(client, Slots, listSubTree)` is the authority for which
 * seats exist. This test pins the mounted set so a new seat must be verified in
 * BOTH places, and locks the pair invariant plus the fallback discipline: if the
 * real icon ever stops rendering, the footer entry is what keeps the panel
 * reachable — the failure mode that cost weeks of "the sidebar is empty".
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT = path.join(ROOT, 'ui', 'client.js');

/** Seats verified live in this DSH slot tree (client Slots listSubTree). */
const LIVE_SEATS = [
  'main',
  'settings.section',
  'shell.overlay',
  'sidebar.footer.action',
  'sidebar.panellist',
];

const source = fs.readFileSync(CLIENT, 'utf8');

function mountedSeats(text) {
  const seats = new Set();
  const pattern = /(?:mountDirect|mount)\('([^']+)'/g;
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

test('v1101 the sidebar entry is a PAIR: one id, one icon, one main panel', () => {
  // One constant, used by both halves. Two literals would drift the moment one is
  // edited, and the drift is invisible: the icon renders and clicking it is a no-op.
  assert.match(source, /const MEMORY_PANEL_ID = '([^']+)'/);
  const id = /const MEMORY_PANEL_ID = '([^']+)'/.exec(source)[1];
  assert.ok(
    new RegExp(`mount\\('main', \\{ key: MEMORY_PANEL_ID \\}`).test(source),
    'the main panel must be registered under MEMORY_PANEL_ID',
  );
  assert.ok(
    new RegExp(`mount\\('sidebar\\.panellist', \\{ id: MEMORY_PANEL_ID`).test(source),
    'the icon must be registered under the SAME id as the main panel',
  );
  // v1.9.22: the pair must register THROUGH inject (deferred until the seat exists);
  // a direct register at apply time is dropped on a cold boot.
  assert.equal(/mountDirect\(/.test(source), false, 'no direct registration path');
  assert.ok(id.length > 0);
});

test('v1101 every mounted component is actually defined in the bundle', () => {
  for (const name of [
    'SidebarMemoryAction',
    'MemoryOverlay',
    'MemorySettings',
    'MemoryPanelHost',
    'MemoryPanelIcon',
  ]) {
    assert.match(source, new RegExp(`function ${name}\\b`), `${name} must be defined`);
  }
});

test('v1101 (P8.3) the drawer is always available; the main copy is a browser switch', () => {
  // The old render-time seat probe is gone: no register-then-hide dance.
  for (const symbol of ['markPanelSeat', 'usePanelSeat', 'panelSeatStore']) {
    assert.equal(source.includes(symbol), false, `${symbol} must not exist`);
  }
  // Drawer entry + sheet + settings are unconditional; main/panellist sit behind the flag.
  assert.match(source, /mount\('sidebar\.footer\.action'[^;]*\);/);
  assert.match(source, /mount\('shell\.overlay'[^;]*\);/);
  assert.match(source, /mount\('settings\.section'[^;]*\);/);
  assert.match(source, /if \(readMainPanelEnabled\(\)\) \{/);
  assert.match(source, /const MAIN_PANEL_KEY = 'hippocampus:main-panel';/);
  // The overlay body is its own scroll viewport (the 2026-12-07 unscrollable-drawer bug).
  assert.match(source, /overflowY: 'auto', overscrollBehavior: 'contain'/);
});

test('v1101 (P8.3) the icon stays hook-free and the overlay closes on Esc', () => {
  const iconStart = source.indexOf('function MemoryPanelIcon');
  assert.notEqual(iconStart, -1);
  const iconBody = source.slice(iconStart, source.indexOf('function ', iconStart + 10));
  assert.equal(/React\.useEffect|React\.useState|useRef\(/.test(iconBody), false, 'the icon must not use hooks');
  assert.match(source, /event\.key === 'Escape'/);
});
