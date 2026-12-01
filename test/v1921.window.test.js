/**
 * v1.9.21 — the host reports several context windows, and the SMALLEST one is the
 * one that gets enforced.
 *
 * 2026-12-01, live: `llm.resolveModelInfo()` advertised 1,048,576 for the model the
 * panel was reading, while a request through the same agent was refused at 262,144.
 * The plugin locked in whichever surface answered first (`resolveModelInfo`) and only
 * used `tokenMeter.contextPressure().contextWindow` as a fallback — so it measured
 * 418k / 1,048,576 = 40%, never handed over, and the conversation died at the limit.
 *
 * These cases pin the rule: candidates are collected, the minimum wins, garbage is
 * ignored rather than trusted.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { pickWindow } from '../src/context/windowGuard.js';

test('pickWindow: the smallest reported window wins', () => {
  const picked = pickWindow([
    { source: 'model-info', provider: 'deepseek', model: 'v3', window: 1_048_576 },
    { source: 'token-meter', provider: 'deepseek', model: 'v3', window: 262_144 },
  ]);
  assert.equal(picked.window, 262_144);
  assert.equal(picked.source, 'token-meter');
});

test('pickWindow: order does not matter, and a later smaller value still wins', () => {
  const a = pickWindow([{ source: 'token-meter', window: 262_144 }, { source: 'model-info', window: 1_048_576 }]);
  const b = pickWindow([{ source: 'model-info', window: 1_048_576 }, { source: 'token-meter', window: 262_144 }]);
  assert.equal(a.window, 262_144);
  assert.equal(b.window, 262_144);
});

test('pickWindow: garbage is ignored instead of trusted', () => {
  const picked = pickWindow([
    { source: 'model-info', window: null },
    { source: 'token-meter', window: 0 },
    { source: 'token-meter', window: -5 },
    { source: 'token-meter', window: Number.NaN },
    { source: 'config', window: 262_144 },
  ]);
  assert.equal(picked.window, 262_144);
  assert.equal(picked.source, 'config');
});

test('pickWindow: nothing usable answers null (the caller then falls back to config)', () => {
  assert.equal(pickWindow([]), null);
  assert.equal(pickWindow(null), null);
  assert.equal(pickWindow([{ window: null }, { window: 'big' }]), null);
});
