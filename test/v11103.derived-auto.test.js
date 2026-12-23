/** v1.18.6 (P0-3 remainder) — L2 merge / Dream summaries auto-link derived_from to their sources. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

test('v11103 L2 merge and Dream remember call sites auto-record derived_from in the shared trust ledger', () => {
  const memory = fs.readFileSync(new URL('../src/memory.js', import.meta.url), 'utf8');
  assert.match(memory, /import \{ TrustLedger \} from '\.\/trust\.js';/);
  assert.match(memory, /this\.trustLedger = new TrustLedger\(\{ file: path\.join\(this\.paths\.state, 'trust\.json'\)/);

  const l2 = fs.readFileSync(new URL('../src/l2Merge.js', import.meta.url), 'utf8');
  assert.match(l2, /this\.memory\.trustLedger\?\.record\(result\.eventId, \{ provenance: 'model_summary', derivedFrom: sourceEventIds \}\)/);

  const dream = fs.readFileSync(new URL('../src/dream.js', import.meta.url), 'utf8');
  assert.match(dream, /this\.memory\.trustLedger\?\.record\(eventId, \{/);
  assert.match(dream, /provenance: distilledBy === 'llm' \? 'model_summary' : 'inference'/);
  assert.match(dream, /derivedFrom: sourceEventIds/);

  const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(plugin, /if \(mem\.trustLedger\) return mem\.trustLedger;/);
});
