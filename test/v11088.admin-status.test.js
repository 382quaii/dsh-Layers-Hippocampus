/** v1.17.7 — memory_admin status is compact by default; sections opt-in; config is gone. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { ADMIN_STATUS_SECTIONS, parseStatusSections, buildAdminStatusView, summarizeAdminStatus } from '../src/adminStatus.js';

const status = {
  panel: {
    global: { events: 5, activeTags: 2, indexTruncated: 0 },
    generations: { indexGen: 'gen-000001' },
    tokens: { contextTokens: 100, contextMaxTokens: 1000, cumulativeSavedTokens: 12 },
  },
  boot: { ready: true },
  briefing: 'habit:release briefing',
  policyHash: 'abc',
  config: { huge: 'must never be returned' },
  fold: { gate: { full: 'old-shape' } },
};
const runtime = {
  phaseView: () => ({ phase: 'ready' }),
  lastFoldGate: { allowed: true, ratio: 0.2, reason: 'below-threshold', at: 1, hugeInternal: 'x' },
  lastSmartPrune: { folded: 3, shadowedTokenCount: 55, skipped: 'below-min-release', at: 2, pointers: ['very long'] },
  foldBackoff: { reason: 'below-min-release', until: 999, savedTokens: 4 },
  lastCompactionChannel: { channel: 'pointer' },
};
const view = (sections) => buildAdminStatusView({ status, runtime, sections });

test('v11088 default status is the compact summary: counters + fold state, no config/panel/briefing', () => {
  const out = view(undefined);
  assert.equal(out.ok, true);
  assert.deepEqual(out.sections, ['summary']);
  assert.ok(out.hint && out.hint.includes('sections'));
  assert.equal('config' in out, false, 'config is never in the status view');
  assert.equal('panel' in out, false);
  assert.equal('briefing' in out, false);
  assert.equal(out.summary.events, 5);
  assert.equal(out.summary.activeTags, 2);
  assert.equal(out.summary.indexGen, 'gen-000001');
  assert.equal(out.summary.contextTokens, 100);
  assert.deepEqual(out.summary.phase, { phase: 'ready' });
  assert.equal(out.summary.fold.gate.allowed, true);
  assert.equal(out.summary.fold.gate.hugeInternal, undefined, 'gate is projected, not the whole object');
  assert.equal(out.summary.fold.last.folded, 3);
  assert.equal(out.summary.fold.last.pointers, undefined);
  assert.equal(out.summary.fold.backoff.until, 999);
  assert.ok(JSON.stringify(out).length < 1500, 'default stays small');
});

test('v11088 sections are opt-in and may be comma-separated or an array', () => {
  const panelOnly = view('panel');
  assert.deepEqual(panelOnly.sections, ['panel']);
  assert.equal(panelOnly.panel.global.events, 5);
  assert.equal('summary' in panelOnly, false);
  assert.equal('config' in panelOnly, false);

  const two = view('fold, panel');
  assert.deepEqual(two.sections, ['fold', 'panel']);
  assert.equal(two.panel.briefing, undefined);
  assert.equal(two.fold.gate.ratio, 0.2);
  assert.equal('config' in two, false);

  const viaArray = view(['briefing', 'policyHash']);
  assert.equal(viaArray.briefing, 'habit:release briefing');
  assert.equal(viaArray.policyHash, 'abc');

  const all = view('all');
  assert.deepEqual(all.sections, ADMIN_STATUS_SECTIONS);
  assert.equal('config' in all, false, 'even all does not expose config');
  assert.equal(all.briefing, 'habit:release briefing');
  assert.equal(all.panel.global.events, 5);
});

test('v11088 unknown sections fail with the allowed list; parsing handles blanks', () => {
  assert.deepEqual(parseStatusSections(''), { all: false, list: ['summary'], invalid: [] });
  assert.deepEqual(parseStatusSections(' '), { all: false, list: ['summary'], invalid: [] });
  assert.deepEqual(parseStatusSections('all'), { all: true, list: [...ADMIN_STATUS_SECTIONS], invalid: [] });
  const bad = view('nope,panel');
  assert.match(bad.error.message, /unknown status section: nope/);
  assert.deepEqual(bad.error.allowed, ADMIN_STATUS_SECTIONS);
  assert.ok(bad.error.hint.includes('summary'));
});

test('v11088 the plugin wires sections through the tool and no longer returns config in status', () => {
  const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(plugin, /buildAdminStatusView\(\{/);
  assert.match(plugin, /sections: args\.sections,/);
  assert.match(plugin, /sections: \{\n\s+type: 'string',/);
  assert.equal(plugin.includes("config: uiConfig(config),"), false);
  assert.equal(typeof summarizeAdminStatus, 'function');
});
