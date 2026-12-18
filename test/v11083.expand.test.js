/** v1.17.3 — L1 expand protocol: work dossier details, honest empty, memory_expand wiring. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { getWorkDoc, updateWorkDoc, renderWorkOutline, expandWorkDoc } from '../src/workMode.js';

const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hippo-expand-'));

test('v11083 work details: update merges, null deletes, L0 outline only lists expandable sections', () => {
  const d = dir();
  updateWorkDoc(d, 's1', { next: ['补测试'], details: { next: '步骤：先写测试，再跑全套，最后更新 CHANGELOG。' } }, 1000);
  assert.equal(getWorkDoc(d, 's1').details.next, '步骤：先写测试，再跑全套，最后更新 CHANGELOG。');
  updateWorkDoc(d, 's1', { details: { decisions: '选 A 因为快' } }, 2000);
  assert.equal(getWorkDoc(d, 's1').details.next.length > 0, true, 'omitted detail kept');
  assert.equal(getWorkDoc(d, 's1').details.decisions, '选 A 因为快');
  updateWorkDoc(d, 's1', { details: { decisions: null } }, 3000);
  assert.equal('decisions' in getWorkDoc(d, 's1').details, false, 'null deletes a detail');
  const outline = renderWorkOutline(getWorkDoc(d, 's1'));
  assert.ok(outline.includes('可展开：work:next'));
  assert.ok(outline.includes('memory_expand pointer="work:<节>"'));
  assert.equal(outline.includes('选 A'), false, 'L1 detail never enters the L0 outline');
});

test('v11083 expandWorkDoc returns L1 detail, and is honest when nothing was registered', () => {
  const d = dir();
  updateWorkDoc(d, 's2', { next: ['补测试'], details: { next: '详细步骤…' } });
  const hit = expandWorkDoc(d, 's2', 'work:next');
  assert.equal(hit.ok, true);
  assert.equal(hit.layer, 'L1');
  assert.equal(hit.text, '详细步骤…');
  assert.deepEqual(hit.items, ['补测试']);
  assert.equal(hit.empty, false);

  const empty = expandWorkDoc(d, 's2', 'work:decisions');
  assert.equal(empty.ok, true);
  assert.equal(empty.empty, true);
  assert.equal(empty.text, '');
  assert.match(empty.note, /不要编造/);

  const none = expandWorkDoc(d, 'no-session', 'work:next');
  assert.equal(none.ok, true);
  assert.equal(none.empty, true);
  const bad = expandWorkDoc(d, 's2', 'work:nope');
  assert.equal(bad.ok, false);
});

test('v11083 plugin wires memory_expand (work/evidence/file) and advertises details on memory_work', () => {
  assert.ok(plugin.includes('name: `${config.toolPrefix}_expand`'));
  assert.match(plugin, /await runtime\.memory\.logStore\.snapshot\(\)/);
  assert.match(plugin, /layer: 'L2'/);
  assert.match(plugin, /from '\.\/src\/workMode\.js'/);
  assert.match(plugin, /expandWorkDoc\(config\.dataDir, sid, pointer\)/);
  assert.match(plugin, /const file = \/\^file:/);
  assert.ok(plugin.includes('details: { type: \'object\''));
});
