/** v1.12.0 — P14 分层冷档压缩：时间档位选择 + 配置校验。 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { pickTierEngine } from '../src/compression.js';
import { resolveConfig } from '../src/config.js';
import { monthAgeDays } from '../src/rawArchive.js';

test('v11068 pickTierEngine: largest minAgeDays <= age wins; fallback without tiers', () => {
  const tiers = [
    { minAgeDays: 0, engine: 'gzip' },
    { minAgeDays: 120, engine: 'brotli' },
    { minAgeDays: 240, engine: 'zstd' },
  ];
  assert.equal(pickTierEngine(10, tiers, 'brotli'), 'gzip');
  assert.equal(pickTierEngine(119, tiers, 'brotli'), 'gzip');
  assert.equal(pickTierEngine(120, tiers, 'brotli'), 'brotli');
  assert.equal(pickTierEngine(239, tiers, 'brotli'), 'brotli');
  assert.equal(pickTierEngine(500, tiers, 'brotli'), 'zstd');
  assert.equal(pickTierEngine(500, null, 'brotli'), 'brotli');
  // Out-of-order tiers are fine: selection is by matches, not by array order.
  assert.equal(pickTierEngine(300, [{ minAgeDays: 240, engine: 'zstd' }, { minAgeDays: 0, engine: 'gzip' }], 'brotli'), 'zstd');
});

test('v11068 monthAgeDays: measured from the month end, never negative', () => {
  const now = Date.UTC(2026, 11, 8); // 2026-12-08
  const oct = monthAgeDays('2026-10', now);
  const nov = monthAgeDays('2026-11', now);
  assert.ok(oct > nov);
  assert.ok(oct >= 30 && oct <= 40);
  assert.equal(monthAgeDays('2027-01', now), 0);
  assert.equal(monthAgeDays('bad', now), 0);
});

test('v11068 config.raw.compressionTiers: validated, sorted, and a 0-day tier is guaranteed', () => {
  const defaults = resolveConfig({});
  assert.deepEqual(defaults.raw.compressionTiers, [{ minAgeDays: 0, engine: 'brotli' }]);

  const custom = resolveConfig({
    raw: {
      compressionTiers: [
        { minAgeDays: 120, engine: 'brotli' },
        { minAgeDays: 0, engine: 'gzip' },
      ],
    },
  });
  assert.deepEqual(custom.raw.compressionTiers, [
    { minAgeDays: 0, engine: 'gzip' },
    { minAgeDays: 120, engine: 'brotli' },
  ]);

  // A tier list without 0 gets one prepended, keeping the earliest engine.
  const prepended = resolveConfig({ raw: { compressionTiers: [{ minAgeDays: 30, engine: 'zstd' }] } });
  assert.deepEqual(prepended.raw.compressionTiers, [
    { minAgeDays: 0, engine: 'zstd' },
    { minAgeDays: 30, engine: 'zstd' },
  ]);

  assert.throws(() => resolveConfig({ raw: { compressionTiers: [] } }), /compressionTiers/);
  assert.throws(() => resolveConfig({ raw: { compressionTiers: [{ minAgeDays: 10, engine: 'zip' }] } }), /engine/);
  assert.throws(
    () =>
      resolveConfig({
        raw: {
          compressionTiers: [
            { minAgeDays: 10, engine: 'gzip' },
            { minAgeDays: 10, engine: 'brotli' },
          ],
        },
      }),
    /duplicate/,
  );
});
