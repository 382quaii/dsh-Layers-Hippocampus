/** v1.18.12 — trust_gc runs inside every Maintenance.run (manual, cron, boot, forget paths). */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

test('v11108 Maintenance receives trustLedger and calls archiveStale inside _runLocked', () => {
  const maintenance = fs.readFileSync(new URL('../src/maintenance.js', import.meta.url), 'utf8');
  assert.match(maintenance, /trustLedger = null,/);
  assert.match(maintenance, /this\.trustLedger = trustLedger;/);
  assert.match(maintenance, /this\.trustLedger\.archiveStale\(\{ now: startedAt \}\)/);
  assert.match(maintenance, /trustGc,\n/);
  assert.match(maintenance, /trust-archived:\$\{trustGc\.archived\}/);

  const memory = fs.readFileSync(new URL('../src/memory.js', import.meta.url), 'utf8');
  assert.match(memory, /stateFile: path\.join\(this\.paths\.state, 'maintenance\.json'\),\n\s+trustLedger: this\.trustLedger,/);
});
