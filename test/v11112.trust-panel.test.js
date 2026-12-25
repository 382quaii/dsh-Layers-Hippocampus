/** v1.18.16 (P1-4) — advanced panel shows trust + 记错了/恢复 via POST /api/hippocampus/trust. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

test('v11112 backend trust route + runtime enrichment + client advanced controls are wired', () => {
  const web = fs.readFileSync(new URL('../src/webRoutes.js', import.meta.url), 'utf8');
  assert.match(web, /trust: '\/api\/hippocampus\/trust'/);
  assert.match(web, /const trustHandler = async/);
  assert.match(web, /runtime\.setTrustStatus\(/);
  assert.match(web, /\{ kind: 'exact', path: MEMORY_API\.trust, handler: trustHandler \}/);

  const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(plugin, /runtime\.setTrustStatus = \(\{ eventId, action, reason \}/);
  assert.match(plugin, /ev\.trust = t \? \{/);
  assert.match(plugin, /provenance: 'unrecorded', verified: false, status: 'active'/);

  const client = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');
  assert.match(client, /trust: '\/api\/hippocampus\/trust'/);
  assert.match(client, /显示来源与纠错（高级）/);
  assert.match(client, /记错了/);
  assert.match(client, /'恢复'/);
  assert.match(client, /来源：\$\{trustProvenanceLabel/);
  assert.match(client, /changeTrust\(item\.eventId, 'quarantine'\)/);
  assert.match(client, /changeTrust\(item\.eventId, 'restore'\)/);
});
