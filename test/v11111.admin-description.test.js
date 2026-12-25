/** v1.18.15 (P1-3) — memory_admin tool description slimmed (descriptions live in docs, core actions first). */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

test('v11111 memory_admin description is short, puts core actions first, and still exposes all action names', () => {
  const src = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  const admin = src.indexOf('name: `${config.toolPrefix}_admin`');
  assert.ok(admin > 0);
  const descStart = src.indexOf('description:', admin);
  const paramsStart = src.indexOf('parameters:', descStart);
  const expr = src.slice(descStart, paramsStart);
  const desc = [...expr.matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1]).join('');
  assert.ok(desc.length < 500, `description should be < 500 chars, got ${desc.length}`);
  assert.ok(desc.length > 150, 'description should still say what the tool is for');
  assert.match(desc, /Core:.*status.*health.*maintain.*active_task/s);
  assert.match(desc, /Advanced.*quarantine.*restore.*conflicts.*topics.*trust_gc/);
  const enumStart = src.indexOf("enum: ['status'", admin);
  const enumLine = src.slice(enumStart, src.indexOf(']', enumStart));
  for (const action of ['status', 'maintain', 'active_tags', 'semantic', 'active_task', 'reviews', 'pending_deletes', 'reset_session', 'health', 'export_7z', 'quarantine', 'restore', 'conflicts', 'topics', 'trust_gc']) {
    assert.ok(enumLine.includes(`'${action}'`), `${action} still in the action enum`);
  }
});
